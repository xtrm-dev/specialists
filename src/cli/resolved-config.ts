// Machine-readable resolved configuration surface (SPECIALISTS-129).
//
// `sp view <name> --json` emits the merged (effective) specialist config plus,
// per field leaf, provenance the human views do not carry: effective value,
// source layer, inherited-from-canonical state, allowed type/enum hint, and
// blocked state per writable layer. Built by REUSING the loader merge
// (getEffective), the console leaf helpers (describeLeaf) and the global
// allow/block constants — no second declaration of the schema or merge order.
// Contract: docs/resolved-config-contract.md (schema xtrm.specialists.config.v1).

import { readFileSync } from 'node:fs';
import { SpecialistLoader, readDottedPath, resolveClaudeBridgeRoute, type SpecialistSummary } from '../specialist/loader.js';
import {
  getGlobalSpecialistOverrideLeafPaths,
  getGlobalUserConfigPath,
  readClaudeBridgeBlock,
  readGlobalUserConfig,
} from '../specialist/global-config.js';
import { BLOCKED_OVERRIDE_FIELDS, type Specialist } from '../specialist/schema.js';
import { describeLeaf } from './console/config-source.js';
import { parse as parseYaml } from 'yaml';

export const RESOLVED_CONFIG_SCHEMA = 'xtrm.specialists.config.v1';
export const RESOLVED_CONFIG_VERSION = 1;

export type ResolvedSourceLayer = 'package' | 'global' | 'home' | 'user' | 'claude-bridge-block' | 'merged';

export interface ResolvedFieldRow {
  path: string;
  value: unknown;
  sourceLayer: ResolvedSourceLayer;
  inherited: boolean;
  allowedHint: string;
  isEnum: boolean;
  enumValues?: string[];
  blockedByLayer?: { global?: string; user?: string };
}

export interface ResolvedConfigView {
  schema: typeof RESOLVED_CONFIG_SCHEMA;
  version: typeof RESOLVED_CONFIG_VERSION;
  kind: 'resolved';
  name: string;
  resolved: Specialist['specialist'];
  fields: ResolvedFieldRow[];
  blocked_warnings: Array<{ field: string; source: string; severity: string }>;
}

export interface CatalogEntry {
  name: string;
  scope: SpecialistSummary['scope'];
  source: SpecialistSummary['source'];
  permission_required: SpecialistSummary['permission_required'];
  model: string | null;
}

export interface CatalogView {
  schema: typeof RESOLVED_CONFIG_SCHEMA;
  version: typeof RESOLVED_CONFIG_VERSION;
  kind: 'catalog';
  specialists: CatalogEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function deepEqual(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

function leafPathsOf(obj: Record<string, unknown>, prefix = '', out = new Set<string>()): Set<string> {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isRecord(value) && Object.keys(value).length > 0) leafPathsOf(value, path, out);
    else out.add(path);
  }
  return out;
}

interface LayerLeaves {
  layer: string;
  leaves: Record<string, unknown>;
}

function parseLayerFile(filePath: string, deprecatedYaml: boolean): Record<string, unknown> | null {
  try {
    const content = readFileSync(filePath, 'utf-8');
    const parsed: unknown = deprecatedYaml ? parseYaml(content) : JSON.parse(content);
    if (!isRecord(parsed)) return null;
    const inner = isRecord(parsed.specialist) ? parsed.specialist : parsed;
    return inner;
  } catch {
    return null;
  }
}

function isGloballyAllowed(path: string, allowed: ReadonlySet<string>): boolean {
  if (allowed.has(path)) return true;
  // Nested execution leaves (e.g. execution.extensions.<source>) are allowed
  // when an allowed parent path covers them.
  for (const allowedPath of allowed) {
    if (path.startsWith(`${allowedPath}.`)) return true;
  }
  return false;
}

/**
 * Build the resolved-config view for one specialist: the loader-merged spec
 * plus per-field provenance computed against the SAME layer files the merge
 * reads (listLayerFiles + the global user.json entry), in merge order
 * (package → global → home → repo user → claude-bridge block).
 */
export async function buildResolvedConfigView(
  loader: SpecialistLoader,
  name: string,
): Promise<ResolvedConfigView | null> {
  const effective = await loader.getEffective(name);
  if (!effective) return null;
  const effectiveSpecialist = effective.specialist as Record<string, unknown>;

  const hits = loader.listLayerFiles(name);
  const layers: LayerLeaves[] = [];
  hits.forEach((hit, index) => {
    const leaves = parseLayerFile(hit.filePath, hit.deprecatedYaml) ?? {};
    layers.push({ layer: hit.scope, leaves });
    if (index === 0) {
      // Global layer sits above the package base in the real merge.
      const location = getGlobalUserConfigPath();
      const globalEntry = location.exists ? readGlobalUserConfig(location)?.[name] : undefined;
      if (isRecord(globalEntry)) layers.push({ layer: 'global', leaves: globalEntry });
    }
  });

  const packageLeaves = layers.find((l) => l.layer === 'package')?.leaves;
  const allowedGlobal = new Set(getGlobalSpecialistOverrideLeafPaths());
  const universe = new Set<string>([...leafPathsOf(effectiveSpecialist), ...allowedGlobal]);

  const executionRecord = isRecord(effectiveSpecialist.execution) ? effectiveSpecialist.execution : undefined;
  const bridgeDecision = resolveClaudeBridgeRoute(name, executionRecord, readClaudeBridgeBlock());

  const fields: ResolvedFieldRow[] = [...universe].sort().map((path) => {
    const value = readDottedPath(effectiveSpecialist, path);
    let sourceLayer: ResolvedSourceLayer = 'merged';
    let preBlockValue: unknown;
    for (let i = layers.length - 1; i >= 0; i--) {
      const layerValue = readDottedPath(layers[i]!.leaves, path);
      if (preBlockValue === undefined && layerValue !== undefined && layerValue !== null) preBlockValue = layerValue;
      // Null leaves in OVERRIDE layers mean inherit (loader merge skips them),
      // so they can never be the provenance source; the base hit stays
      // eligible because its nulls are parsed base values. Without this a
      // null override over a null package value reported sourceLayer=user
      // with inherited=true (review round 3).
      if (layerValue !== undefined && !(i > 0 && layerValue === null) && deepEqual(layerValue, value)) {
        sourceLayer = layers[i]!.layer as ResolvedSourceLayer;
        break;
      }
    }
    // Bridge provenance only when the loader actually overwrote the field
    // (mirrors buildMergedSpec Layer 5): model only on 'listed';
    // claude_bridge on 'listed', on a pre-block true flag being forced off,
    // or on 'listed_model_mismatch'. An unlisted specialist's model keeps
    // its layer provenance (SPECIALISTS-129 review round 1).
    if (bridgeDecision.source === 'block') {
      if (path === 'execution.model' && bridgeDecision.reason === 'listed') {
        sourceLayer = 'claude-bridge-block';
      } else if (
        path === 'execution.claude_bridge'
        && (bridgeDecision.reason === 'listed' || bridgeDecision.reason === 'listed_model_mismatch' || preBlockValue === true)
      ) {
        sourceLayer = 'claude-bridge-block';
      }
    }
    const packageValue = packageLeaves !== undefined ? readDottedPath(packageLeaves, path) : undefined;
    const { hint, isEnum, enumValues } = describeLeaf(path);
    const blockedByLayer: NonNullable<ResolvedFieldRow['blockedByLayer']> = {};
    if (!isGloballyAllowed(path, allowedGlobal)) {
      blockedByLayer.global = 'not override-allowed at the global layer';
    }
    if ((BLOCKED_OVERRIDE_FIELDS as readonly string[]).includes(path)) {
      blockedByLayer.user = 'blocked at user layers (BLOCKED_OVERRIDE_FIELDS)';
    }
    return {
      path,
      value: value === undefined ? null : value,
      sourceLayer,
      inherited: packageValue !== undefined && deepEqual(packageValue, value),
      allowedHint: hint,
      isEnum,
      ...(enumValues ? { enumValues } : {}),
      ...(Object.keys(blockedByLayer).length > 0 ? { blockedByLayer } : {}),
    };
  });

  return {
    schema: RESOLVED_CONFIG_SCHEMA,
    version: RESOLVED_CONFIG_VERSION,
    kind: 'resolved',
    name,
    resolved: effective.specialist,
    fields,
    blocked_warnings: loader.getBlockedFieldWarnings(name).map((w) => ({ field: w.field, source: w.source, severity: w.severity })),
  };
}

export function buildCatalogView(summaries: readonly SpecialistSummary[]): CatalogView {
  return {
    schema: RESOLVED_CONFIG_SCHEMA,
    version: RESOLVED_CONFIG_VERSION,
    kind: 'catalog',
    specialists: summaries.map((s) => ({
      name: s.name,
      scope: s.scope,
      source: s.source,
      permission_required: s.permission_required,
      model: s.model || null,
    })),
  };
}
