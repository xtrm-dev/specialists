// ConfigView source: reads ~/.config/specialists/user.json and projects the
// override table for the console. Schema-driven allowed-input hints come
// from zod introspection where possible; primitive hints fall back to a
// static map co-located with the override leaf paths.
//
// READ-ONLY. writeGlobalUserConfig is intentionally NOT imported here.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolveCanonicalAssetDir } from '../../specialist/canonical-asset-resolver.js';
import { z } from 'zod';
import {
  CLAUDE_BRIDGE_SWITCH_KEY,
  getGlobalSpecialistOverrideLeafPaths,
  getGlobalUserConfigPath,
  GlobalSpecialistOverrideSchema,
  validateGlobalUserConfig,
  writeGlobalUserConfig,
  type GlobalConfigSource,
  type GlobalUserConfigPath,
} from '../../specialist/global-config.js';
import type { SpecialistLoader } from '../../specialist/loader.js';
import { errorClassOf, logError } from './log.js';

export type ConfigFieldHint = string;

export interface ConfigField {
  path: string;
  value: unknown;
  defaultValue?: unknown;
  allowedHint: ConfigFieldHint;
  isEnum: boolean;
  enumValues?: string[];
  isOverride: boolean;
  isBlocked: boolean;
}

export interface ConfigSpecialistRow {
  name: string;
  hasOverride: boolean;
  fields: ConfigField[];
  blockedWarnings: string[];
}

export interface ConfigSnapshot {
  path: string;
  displayPath: string;
  source: GlobalConfigSource;
  exists: boolean;
  parseError?: string;
  validationErrors: Array<{ path: string; message: string }>;
  specialists: ConfigSpecialistRow[];
}

// Hints describe format/units · plain-word operational effect. The value column
// already renders `inherit` when null, so the hint omits ` | null` and instead
// surfaces what flipping the field actually does at runtime.
const PRIMITIVE_HINT: Record<string, string> = {
  'execution.model': '<provider>/<id> · e.g. openai-codex/gpt-5.4-mini',
  'execution.fallback_model': '<provider>/<id> · single fallback model',
  'execution.fallback_models': 'JSON array · e.g. ["openai-codex/gpt-5.4-mini"]',
  'execution.timeout_ms': 'ms · total cap; e.g. 120000 (2m); 0=disabled',
  'execution.stall_timeout_ms': 'ms · idle cap; e.g. 300000 (5m); 0=disabled',
  'execution.interactive': 'true|false · default keep-alive/resume behavior',
  'execution.max_retries': 'count · transient-error retries; e.g. 3',
  'execution.prompt_limit_bytes': 'bytes · prompt cap; e.g. 4194304 (4 MiB)',
  'execution.stdout_limit_bytes': 'bytes · stdout cap; e.g. 33554432 (32 MiB)',
  'execution.extensions': 'object · keys are trusted extension sources; true adds repeated -e pairs, false/null skips; remote npm:/git:/http(s): sources disable --offline',
  'execution.extensions.serena': 'deprecated · accepted but ignored (Serena retired)',
  'execution.extensions.gitnexus': 'true|false · false disables GitNexus MCP',
  'stall_detection.waiting_auto_close_ms': 'ms · waiting auto-close; e.g. 3600000 (1h)',
  'beads_write_notes': 'true|false · legacy CLI only · false skips per-turn note append',
  'output_file': 'absolute path · always written when set',
  'skills.paths': 'string[] · extra skill folders, appended to spec',
};

// Plain-word gloss appended to enum hints so the operator sees what each value
// MEANS, not just which letters are valid.
const ENUM_GLOSS: Record<string, string> = {
  'execution.thinking_level': 'model reasoning depth',
  'prompt.system_prompt_mode': 'replace drops spec.prompt.system',
  'notes_mode': 'final-only skips per-turn appends',
};

export function readGlobalConfigSnapshot(loader?: SpecialistLoader): ConfigSnapshot {
  const location = getGlobalUserConfigPath();
  const exists = existsSync(location.path);
  const home = homedir();
  const displayPath = home && location.path.startsWith(home)
    ? location.path.replace(home, '~')
    : location.path;

  if (!exists) {
    return {
      path: location.path,
      displayPath,
      source: location.source,
      exists: false,
      validationErrors: [],
      specialists: [],
    };
  }

  let raw: string;
  try {
    raw = readFileSync(location.path, 'utf-8');
  } catch (error) {
    logConfigError('read', error);
    return {
      path: location.path,
      displayPath,
      source: location.source,
      exists,
      parseError: `read failed: ${describeError(error)}`,
      validationErrors: [],
      specialists: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    logConfigError('parse', error);
    return {
      path: location.path,
      displayPath,
      source: location.source,
      exists,
      parseError: `JSON parse error: ${describeError(error)}`,
      validationErrors: [],
      specialists: [],
    };
  }

  const validation = validateGlobalUserConfig(raw);
  const specialists = collectSpecialists(parsed, loader);
  return {
    path: location.path,
    displayPath,
    source: location.source,
    exists,
    validationErrors: validation.valid ? [] : validation.errors,
    specialists,
  };
}

function readPackageSpec(name: string): unknown {
  try {
    const dir = resolveCanonicalAssetDir('specialists');
    if (!dir) return undefined;
    const specPath = join(dir, `${name}.specialist.json`);
    if (!existsSync(specPath)) return undefined;
    return JSON.parse(readFileSync(specPath, 'utf-8'));
  } catch {
    return undefined;
  }
}

function collectSpecialists(
  parsedConfig: unknown,
  loader?: SpecialistLoader,
): ConfigSpecialistRow[] {
  const knownNames = safeListNames(loader);
  let userKeys: string[] = [];
  if (isRecord(parsedConfig)) {
    // Reserved machine-level keys are not Specialists: the Claude Code route switch lives in the
    // same file and must never render as a row (SPECIALISTS-4405).
    userKeys = Object.keys(parsedConfig).filter((k) => !k.startsWith('_') && k !== CLAUDE_BRIDGE_SWITCH_KEY);
  }
  const allNames = Array.from(new Set([...knownNames, ...userKeys])).sort();

  const leafPaths = getGlobalSpecialistOverrideLeafPaths();
  return allNames.map((name) => {
    const overrideObj = isRecord(parsedConfig) ? parsedConfig[name] : undefined;
    const hasOverride = isRecord(overrideObj);
    const packageSpec = readPackageSpec(name);
    const fields: ConfigField[] = leafPaths.map((path) => {
      const value = hasOverride ? readLeaf(overrideObj as Record<string, unknown>, path) : undefined;
      const { hint, isEnum, enumValues } = describeLeaf(path);
      const defaultValue = packageSpec !== undefined
        ? readLeaf(packageSpec as Record<string, unknown>, `specialist.${path}`)
        : undefined;
      return {
        path,
        value,
        defaultValue,
        allowedHint: hint,
        isEnum,
        enumValues,
        isOverride: hasOverride && value !== null && value !== undefined,
        isBlocked: false,
      };
    });

    const blockedWarnings = safeBlockedWarnings(loader, name);
    return { name, hasOverride, fields, blockedWarnings };
  });
}

function safeListNames(loader?: SpecialistLoader): string[] {
  if (!loader) return [];
  try {
    const fn = (loader as unknown as { list?: () => Array<{ name: string }> }).list;
    if (typeof fn !== 'function') return [];
    return fn.call(loader).map((entry) => entry.name);
  } catch {
    return [];
  }
}

function safeBlockedWarnings(loader: SpecialistLoader | undefined, name: string): string[] {
  if (!loader) return [];
  try {
    const fn = (loader as unknown as { getBlockedFieldWarnings?: (n: string) => string[] }).getBlockedFieldWarnings;
    if (typeof fn !== 'function') return [];
    return fn.call(loader, name) ?? [];
  } catch {
    return [];
  }
}

function readLeaf(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let cursor: unknown = obj;
  for (const part of parts) {
    if (!isRecord(cursor)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function describeLeaf(path: string): { hint: string; isEnum: boolean; enumValues?: string[] } {
  const enumValues = introspectEnumForPath(path);
  if (enumValues && enumValues.length > 0) {
    const gloss = ENUM_GLOSS[path];
    const head = `enum: ${enumValues.join('|')}`;
    const hint = gloss ? `${head} · ${gloss}` : head;
    return { hint, isEnum: true, enumValues };
  }
  return { hint: PRIMITIVE_HINT[path] ?? 'string · free text', isEnum: false };
}

function introspectEnumForPath(path: string): string[] | undefined {
  try {
    const rootShape = extractShape(GlobalSpecialistOverrideSchema as unknown as z.ZodTypeAny);
    if (!rootShape) return undefined;
    const parts = path.split('.');
    let node: z.ZodTypeAny | undefined = rootShape[parts[0]!];
    for (let i = 1; i < parts.length; i += 1) {
      if (!node) return undefined;
      const innerShape = extractShape(node);
      if (!innerShape) return undefined;
      node = innerShape[parts[i]!];
    }
    if (!node) return undefined;
    return extractEnumValues(node);
  } catch {
    return undefined;
  }
}

// Zod v4 introspection (SPECIALISTS-4559): discriminants live on `.def.type`
// (`object` carries `shape`; optional/nullable/default carry `innerType`;
// `pipe` carries `out`). The v3 `_def`/`typeName` surface is gone.
function schemaDef(node: unknown): Record<string, unknown> | undefined {
  return (node as { def?: Record<string, unknown> } | null | undefined)?.def;
}

function unwrapDefLayers(node: z.ZodTypeAny): z.ZodTypeAny {
  let current: any = node;
  for (let i = 0; i < 6 && current; i += 1) {
    const def = schemaDef(current);
    if (!def) return current;
    if (def.type === 'optional' || def.type === 'nullable' || def.type === 'default') {
      current = def.innerType;
      continue;
    }
    if (def.type === 'pipe') {
      current = def.out;
      continue;
    }
    return current;
  }
  return current;
}

function extractShape(node: z.ZodTypeAny): Record<string, z.ZodTypeAny> | undefined {
  const unwrapped = unwrapDefLayers(node);
  const def = schemaDef(unwrapped);
  if (def?.type !== 'object') return undefined;
  const shape = def.shape;
  if (typeof shape === 'function') return (shape as () => Record<string, z.ZodTypeAny>)();
  if (shape && typeof shape === 'object') return shape as Record<string, z.ZodTypeAny>;
  return undefined;
}

function enumValuesFromDef(def: Record<string, unknown>): string[] {
  // Zod v4 enum defs carry `entries` (name -> value); older shapes used
  // `values`. Normalise both, plus the instance `.options` array.
  const raw = (def.values ?? def.entries) as unknown;
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string');
  if (raw && typeof raw === 'object') {
    return Object.values(raw as Record<string, unknown>).filter((v): v is string => typeof v === 'string');
  }
  return [];
}

function extractEnumValues(node: z.ZodTypeAny): string[] | undefined {
  const def = schemaDef(unwrapDefLayers(node));
  if (def?.type !== 'enum') return undefined;
  const values = enumValuesFromDef(def);
  return values.length > 0 ? values : undefined;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function logConfigError(op: 'read' | 'parse', error: unknown): void {
  // step='read' vs 'parse' is dedupe-distinct via log.ts SEEN key so both
  // failure modes can surface inside the same session without spamming.
  logError('config', 'read_global_config', {
    step: op,
    errorClass: errorClassOf(error),
  });
}

export function formatConfigValue(value: unknown): string {
  if (value === undefined || value === null) return 'inherit';
  if (Array.isArray(value)) return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

// ---------- Phase 7: inline edit ----------

export interface CoerceResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

export function getLeafSchema(path: string): z.ZodTypeAny | undefined {
  try {
    const rootShape = extractShape(GlobalSpecialistOverrideSchema as unknown as z.ZodTypeAny);
    if (!rootShape) return undefined;
    const parts = path.split('.');
    let node: z.ZodTypeAny | undefined = rootShape[parts[0]!];
    for (let i = 1; i < parts.length; i += 1) {
      if (!node) return undefined;
      const unwrappedNode = unwrapNullableOptional(node).inner;
      const innerShape = extractShape(unwrappedNode);
      if (innerShape) {
        node = innerShape[parts[i]!];
        continue;
      }
      if (isZodRecord(unwrappedNode)) return getZodRecordValueType(unwrappedNode);
      return undefined;
    }
    return node;
  } catch {
    return undefined;
  }
}

function isZodRecord(node: z.ZodTypeAny): boolean {
  return schemaDef(node)?.type === 'record';
}

function getZodRecordValueType(node: z.ZodTypeAny): z.ZodTypeAny | undefined {
  return schemaDef(node)?.valueType as z.ZodTypeAny | undefined;
}

function unwrapNullableOptional(node: z.ZodTypeAny): { inner: z.ZodTypeAny; nullable: boolean } {
  let current: z.ZodTypeAny = node;
  let nullable = false;
  for (let i = 0; i < 6; i += 1) {
    const def = schemaDef(current);
    if (!def) break;
    if (def.type === 'nullable' || def.type === 'optional') {
      nullable = nullable || def.type === 'nullable';
      const inner = def.innerType as z.ZodTypeAny | undefined;
      if (!inner) break;
      current = inner;
      continue;
    }
    break;
  }
  return { inner: current, nullable };
}

export function coerceFieldValue(path: string, rawInput: string): CoerceResult {
  const node = getLeafSchema(path);
  if (!node) return { ok: false, error: `unknown leaf: ${path}` };
  const trimmed = rawInput.trim();
  const { inner, nullable } = unwrapNullableOptional(node);

  if (trimmed === '' || trimmed === 'null' || trimmed.toLowerCase() === 'inherit') {
    if (nullable) return { ok: true, value: null };
    return { ok: false, error: 'field is not nullable' };
  }

  const def = schemaDef(inner) ?? {};
  const typeName = def.type as string | undefined;

  switch (typeName) {
    case 'boolean': {
      if (/^(true|false)$/i.test(trimmed)) return { ok: true, value: trimmed.toLowerCase() === 'true' };
      return { ok: false, error: 'expected true|false' };
    }
    case 'number': {
      const parsed = trimmed.includes('.') ? Number.parseFloat(trimmed) : Number.parseInt(trimmed, 10);
      if (!Number.isFinite(parsed)) return { ok: false, error: 'expected a number' };
      return { ok: true, value: parsed };
    }
    case 'enum': {
      const values = enumValuesFromDef(def);
      const accepted = values.filter((v): v is string => typeof v === 'string');
      if (accepted.includes(trimmed)) return { ok: true, value: trimmed };
      return { ok: false, error: `expected one of: ${accepted.join('|')}` };
    }
    case 'array': {
      if (trimmed.startsWith('[')) {
        try {
          const arr = JSON.parse(trimmed) as unknown;
          if (!Array.isArray(arr)) return { ok: false, error: 'expected JSON array' };
          return { ok: true, value: arr };
        } catch {
          return { ok: false, error: 'invalid JSON array' };
        }
      }
      const items = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
      return { ok: true, value: items };
    }
    case 'string':
    default:
      return { ok: true, value: trimmed };
  }
}

/**
 * Segments that would walk (or replace) an object's prototype chain. They are never legitimate
 * field names in a specialist definition, and allowing them turned a dotted edit path into a
 * prototype-pollution primitive (CodeQL #21).
 */
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export class UnsafeFieldPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeFieldPathError';
  }
}

/** Split a dotted edit path, refusing empty and prototype-walking segments. */
export function safeFieldPathSegments(path: string): string[] {
  const parts = path.split('.').map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => part.length === 0)) {
    throw new UnsafeFieldPathError(`invalid field path "${path}": empty segment`);
  }
  const forbidden = parts.find((part) => FORBIDDEN_PATH_SEGMENTS.has(part));
  if (forbidden) {
    throw new UnsafeFieldPathError(`refusing field path "${path}": "${forbidden}" is not a field name`);
  }
  return parts;
}

function assertSafeSpecialistName(specialist: string): string {
  if (!specialist || FORBIDDEN_PATH_SEGMENTS.has(specialist)) {
    throw new UnsafeFieldPathError(`refusing specialist key "${specialist}"`);
  }
  return specialist;
}

export function applyFieldEdit(
  raw: Record<string, unknown>,
  specialist: string,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const clone: Record<string, unknown> = structuredClone(raw);
  const name = assertSafeSpecialistName(specialist);
  const top = (clone[name] as Record<string, unknown> | undefined) ?? {};
  const parts = safeFieldPathSegments(path);
  let cursor: Record<string, unknown> = top;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]!;
    const existing = cursor[key];
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
      cursor = existing as Record<string, unknown>;
    } else {
      const next: Record<string, unknown> = {};
      cursor[key] = next;
      cursor = next;
    }
  }
  cursor[parts[parts.length - 1]!] = value;
  clone[name] = top;
  return clone;
}

export interface WriteOutcome {
  ok: boolean;
  errors?: Array<{ path: string; message: string }>;
  errorClass?: string;
}

export function writeGlobalConfigSafe(
  rawObj: Record<string, unknown>,
  expectedMtimeMs?: number,
): WriteOutcome {
  const location = getGlobalUserConfigPath();
  if (typeof expectedMtimeMs === 'number' && existsSync(location.path)) {
    try {
      const stat = statSync(location.path);
      if (Math.floor(stat.mtimeMs) !== Math.floor(expectedMtimeMs)) {
        return { ok: false, errorClass: 'mtime_mismatch' };
      }
    } catch {
      return { ok: false, errorClass: 'stat_failed' };
    }
  }
  const validation = validateGlobalUserConfig(JSON.stringify(rawObj));
  if (!validation.valid) return { ok: false, errors: validation.errors };
  try {
    writeGlobalUserConfig({ ...location, exists: true } as GlobalUserConfigPath, rawObj as any);
    return { ok: true };
  } catch (error) {
    logConfigWriteError(error);
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return { ok: false, errorClass: code ?? (error instanceof Error ? error.name : 'unknown') };
  }
}

export function statConfigFileMtimeMs(): number | undefined {
  const location = getGlobalUserConfigPath();
  try {
    if (!existsSync(location.path)) return undefined;
    return statSync(location.path).mtimeMs;
  } catch {
    return undefined;
  }
}

function logConfigWriteError(error: unknown): void {
  logError('config', 'write_global_config', { errorClass: errorClassOf(error) });
}
