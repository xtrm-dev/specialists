import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import * as z from 'zod';
import { SpecialistLoader, type SpecialistSummary } from '../specialist/loader.js';
import { SpecialistSchema } from '../specialist/schema.js';
import {
  ClaudeBridgeBlockSchema,
  CLAUDE_BRIDGE_SWITCH_KEY,
  GlobalSpecialistOverrideSchema,
  getGlobalUserConfigPath,
  listGlobalSpecialistNames,
  readGlobalUserConfig,
  validateGlobalUserConfig,
  writeGlobalUserConfig,
} from '../specialist/global-config.js';
import { loadPresets, type PresetDefinition } from '../specialist/preset-resolver.js';

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;

const LEGACY_FIELD_ALIASES: Record<string, string> = {
  model: 'specialist.execution.model',
  'fallback-model': 'specialist.execution.fallback_model',
  description: 'specialist.metadata.description',
  permission: 'specialist.execution.permission_required',
  timeout: 'specialist.execution.timeout_ms',
  tags: 'specialist.metadata.tags',
};

const ENUM_PATHS = new Set([
  'specialist.execution.permission_required',
  'specialist.execution.response_format',
  'specialist.execution.output_type',
  'specialist.execution.thinking_level',
  'specialist.beads_integration',
  'specialist.execution.mode',
]);

const MULTILINE_FILE_PATHS = new Set([
  'specialist.prompt.system',
  'specialist.prompt.task_template',
]);

type Action = 'get' | 'set' | 'append' | 'remove' | 'list-presets' | 'preset' | 'fork';

interface ParsedArgs {
  name?: string;
  all: boolean;
  scope?: 'default' | 'user';
  dryRun: boolean;
  action: Action;
  path?: string;
  value?: string;
  filePath?: string;
  preset?: string;
  forkFrom?: string;
  /** When true, target the global ~/.config/specialists/user.json override layer. */
  global: boolean;
}

interface ResolvedPath {
  normalizedPath: string;
  segments: string[];
  schema: z.ZodTypeAny;
}

function usage(): string {
  const aliasList = Object.keys(LEGACY_FIELD_ALIASES).map(v => `--${v}`).join(', ');
  return [
    'Usage:',
    '  specialists edit <name> <dot.path> <value> [options]',
    '  specialists edit <name> --set <dot.path> <value> [options]',
    '  specialists edit <name> --get <dot.path> [--scope <default|user>]',
    '  specialists edit <name> --fork-from <base-name> [--dry-run]',
    '  specialists edit --all --set <dot.path> <value> [options]',
    '  specialists edit --all --get <dot.path>',
    '  specialists edit <name> --preset <preset> [--dry-run]',
    '  specialists edit --global [<name>.<field.path> <value>]',
    '  specialists edit --global --get <name>.<field.path>',
    '  specialists edit --global --set <name>.<field.path> <value>',
    '  specialists edit --global                       # open in $EDITOR',
    '  specialists edit --list-presets',
    '',
    'Options:',
    '  --global              Edit ~/.config/specialists/user.json override layer',
    '  --append              Append value(s) to array field',
    '  --remove              Remove value(s) from array field',
    '  --file <path>         Read value from file (prompt.system/task_template)',
    '  --preset <name>       Apply a preset (bundle of field values)',
    '  --list-presets         Show available presets',
    '  --dry-run             Preview the change without writing',
    '  --scope <scope>       default | user (mutually exclusive with --global)',
    '  --name <specialist>   Alias for positional <name> (compat)',
    '',
    `Legacy aliases (compat): ${aliasList}`,
  ].join('\n');
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv: string[]): ParsedArgs {
  if (argv.includes('--list-presets')) {
    return { all: false, dryRun: false, action: 'list-presets', global: false };
  }

  let name: string | undefined;
  let all = false;
  let scope: 'default' | 'user' | undefined;
  let dryRun = false;
  let action: Action = 'set';
  let path: string | undefined;
  let value: string | undefined;
  let filePath: string | undefined;
  let pendingArrayOp: 'append' | 'remove' | undefined;
  let preset: string | undefined;
  let forkFrom: string | undefined;
  let global = false;

  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];

    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }

    if (token === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (token === '--all') {
      all = true;
      continue;
    }

    if (token === '--global') {
      if (scope !== undefined) {
        fail(`Error: --global cannot be combined with --scope\n\n${usage()}`);
      }
      global = true;
      continue;
    }

    if (token === '--scope') {
      if (global) {
        fail(`Error: --scope cannot be combined with --global\n\n${usage()}`);
      }
      const rawScope = argv[++i];
      if (rawScope !== 'default' && rawScope !== 'user') {
        fail(`Error: --scope must be "default" or "user", got: "${rawScope ?? ''}"`);
      }
      scope = rawScope;
      continue;
    }

    if (token === '--append') {
      pendingArrayOp = 'append';
      continue;
    }

    if (token === '--remove') {
      pendingArrayOp = 'remove';
      continue;
    }

    if (token === '--name') {
      const rawName = argv[++i];
      if (!rawName || rawName.startsWith('--')) {
        fail(`Error: --name requires a specialist name\n\n${usage()}`);
      }
      name = rawName;
      continue;
    }

    if (token === '--preset') {
      const presetName = argv[++i];
      if (!presetName || presetName.startsWith('--')) {
        fail(`Error: --preset requires a preset name\n\n${usage()}`);
      }
      preset = presetName;
      action = 'preset';
      continue;
    }

    if (token === '--fork-from') {
      const rawForkFrom = argv[++i];
      if (!rawForkFrom || rawForkFrom.startsWith('--')) {
        fail(`Error: --fork-from requires a specialist name\n\n${usage()}`);
      }
      forkFrom = rawForkFrom;
      continue;
    }

    if (token === '--file') {
      const rawFilePath = argv[++i];
      if (!rawFilePath || rawFilePath.startsWith('--')) {
        fail(`Error: --file requires a path\n\n${usage()}`);
      }
      filePath = rawFilePath;
      continue;
    }

    if (token === '--get') {
      action = 'get';
      const rawPath = argv[++i];
      if (!rawPath || rawPath.startsWith('--')) {
        fail(`Error: --get requires a dot-path\n\n${usage()}`);
      }
      path = rawPath;
      continue;
    }

    if (token === '--set') {
      action = 'set';
      const rawPath = argv[++i];
      const rawValue = argv[++i];
      if (!rawPath || rawPath.startsWith('--') || rawValue === undefined || rawValue.startsWith('--')) {
        fail(`Error: --set requires <dot.path> and <value>\n\n${usage()}`);
      }
      path = rawPath;
      value = rawValue;
      continue;
    }

    const legacyField = token.slice(2);
    const aliasPath = LEGACY_FIELD_ALIASES[legacyField];
    if (aliasPath) {
      action = 'set';
      path = aliasPath;
      value = argv[++i];
      if (value === undefined || value === '') {
        fail(`Error: --${legacyField} requires a value`);
      }
      continue;
    }

    fail(`Error: unknown option: ${token}\n\n${usage()}`);
  }

  if (!global && !name && positional.length > 0 && !positional[0].startsWith('--')) {
    name = positional.shift();
  }

  if (!path) {
    if (action === 'get' && positional.length >= 1) {
      path = positional.shift();
    } else if (positional.length >= 2) {
      path = positional.shift();
      value = positional.shift();
    }
  }

  if (action === 'set' && pendingArrayOp) {
    action = pendingArrayOp;
  }

  if (action === 'get' && value !== undefined) {
    fail(`Error: --get does not accept a value\n\n${usage()}`);
  }

  // Global mode: specialist name lives in the dot-path (<name>.<field.path>),
  // or no path means "open the file in $EDITOR".
  if (global) {
    if (all) fail('Error: --global cannot be combined with --all');
    if (preset) fail('Error: --global cannot be combined with --preset');
    if (forkFrom) fail('Error: --global cannot be combined with --fork-from');
    if (filePath) fail('Error: --global cannot be combined with --file');
    if (pendingArrayOp) fail('Error: --global does not support --append/--remove');
    if (!path) {
      // bare `sp edit --global` → open in $EDITOR
      return { all: false, dryRun, action: 'set', global };
    }
    if (action === 'get') {
      return { all: false, dryRun, action, path, value, global };
    }
    if (value === undefined || value === '') {
      fail(`Error: missing value\n\n${usage()}`);
    }
    return { all: false, dryRun, action, path, value, global };
  }

  if (!all && !name) {
    fail(`Error: missing specialist name. Use <name> or --all\n\n${usage()}`);
  }

  if (action === 'preset') {
    return { name, all, scope, dryRun, action, path, value, filePath, preset, forkFrom, global };
  }

  if (forkFrom && !path && action !== 'get') {
    // Standalone fork as advertised in usage(): copy base to user layer, no field edit.
    return { name, all, scope, dryRun, action: 'fork', forkFrom, global };
  }

  if (!path) {
    fail(`Error: missing dot-path\n\n${usage()}`);
  }

  if (action !== 'get' && !filePath && (value === undefined || value === '')) {
    fail(`Error: missing value\n\n${usage()}`);
  }

  if (action === 'get' && (pendingArrayOp || filePath)) {
    fail('Error: --get cannot be combined with --append/--remove/--file');
  }

  if (filePath && !existsSync(filePath)) {
    fail(`Error: file not found: ${filePath}`);
  }

  return { name, all, scope, dryRun, action, path, value, filePath, preset, forkFrom, global };
}

function unwrapSchema(schema: z.ZodTypeAny): z.ZodTypeAny {
  // Zod v4-native walk (SPECIALISTS-4559): v4 has no ZodEffects wrapper —
  // refinements live on the base schema (`def.checks`), transforms/preprocess
  // are `pipe` schemas (`def.out`). Optional/nullable/default unwrap via
  // `def.innerType`; anything else is the concrete schema.
  let current: any = schema;
  for (;;) {
    const def = current?.def;
    if (!def) return current as z.ZodTypeAny;
    if (def.type === 'optional' || def.type === 'nullable' || def.type === 'default') {
      current = def.innerType;
      continue;
    }
    if (def.type === 'pipe') {
      current = def.out;
      continue;
    }
    return current as z.ZodTypeAny;
  }
}

function resolvePath(path: string): ResolvedPath {
  const normalizedPath = path.startsWith('specialist.') ? path : `specialist.${path}`;
  const segments = normalizedPath.split('.').map(part => part.trim()).filter(Boolean);
  if (segments.length === 0) {
    fail(`Error: invalid path: ${path}`);
  }

  let schema: z.ZodTypeAny = SpecialistSchema;

  for (const segment of segments) {
    const unwrapped = unwrapSchema(schema);
    if (!(unwrapped instanceof z.ZodObject)) {
      fail(`Error: invalid path "${path}" ("${segment}" is not nested object field)`);
    }

    const shape = unwrapped.shape;
    if (!(segment in shape)) {
      const available = Object.keys(shape).sort().join(', ');
      fail(`Error: invalid path "${path}". Unknown segment "${segment}". Available: ${available}`);
    }

    schema = shape[segment];
  }

  return {
    normalizedPath,
    segments,
    schema: unwrapSchema(schema),
  };
}

function parseJsonValue(rawValue: string): unknown {
  try {
    return JSON.parse(rawValue);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(`Error: value must be valid JSON: ${message}`);
  }
}

function parseBoolean(rawValue: string): boolean {
  const lowered = rawValue.toLowerCase();
  if (lowered === 'true') return true;
  if (lowered === 'false') return false;
  fail('Error: value must be a boolean (true/false)');
}

function parseArray(rawValue: string, elementSchema: z.ZodTypeAny): unknown[] {
  if (rawValue.trim().startsWith('[')) {
    const parsed = parseJsonValue(rawValue);
    if (!Array.isArray(parsed)) {
      fail('Error: expected JSON array for array field');
    }
    return parsed.map(item => coerceValue(elementSchema, typeof item === 'string' ? item : JSON.stringify(item)));
  }

  return rawValue
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .map(item => coerceValue(elementSchema, item));
}

function coerceUnion(schema: z.ZodUnion<[z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]>, rawValue: string): unknown {
  for (const option of schema.options) {
    try {
      return coerceValue(option, rawValue);
    } catch {
      // try next option
    }
  }
  fail(`Error: value "${rawValue}" does not match any supported type for this field`);
}

function coerceValue(schema: z.ZodTypeAny, rawValue: string): unknown {
  const unwrapped = unwrapSchema(schema);

  if (unwrapped instanceof z.ZodNumber) {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) {
      fail(`Error: value must be a number, got: ${rawValue}`);
    }
    return parsed;
  }

  if (unwrapped instanceof z.ZodBoolean) {
    return parseBoolean(rawValue);
  }

  if (unwrapped instanceof z.ZodEnum) {
    const values = unwrapped.options;
    if (!values.includes(rawValue)) {
      fail(`Error: invalid enum value "${rawValue}". Allowed: ${values.join(', ')}`);
    }
    return rawValue;
  }

  if (unwrapped instanceof z.ZodArray) {
    return parseArray(rawValue, unwrapped.element as z.ZodTypeAny);
  }

  if (unwrapped instanceof z.ZodUnion) {
    return coerceUnion(unwrapped as z.ZodUnion<[z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]>, rawValue);
  }

  if (unwrapped instanceof z.ZodRecord || unwrapped instanceof z.ZodObject) {
    const parsed = parseJsonValue(rawValue);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      fail('Error: value must be a JSON object');
    }
    return parsed;
  }

  if (unwrapped instanceof z.ZodString) {
    return rawValue;
  }

  return rawValue;
}

function normalizeArrayValues(schema: z.ZodTypeAny, rawValue: string): unknown[] {
  const unwrapped = unwrapSchema(schema);
  if (!(unwrapped instanceof z.ZodArray)) {
    fail('Error: --append/--remove can only be used with array fields');
  }
  return parseArray(rawValue, unwrapped.element as z.ZodTypeAny);
}

function deepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function formatOutputValue(value: unknown): string {
  if (value === undefined) return '<unset>';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function getRawValue(args: ParsedArgs, resolvedPath: ResolvedPath): string {
  if (!args.filePath) {
    return args.value!;
  }

  if (!MULTILINE_FILE_PATHS.has(resolvedPath.normalizedPath)) {
    fail(`Error: --file is only supported for: ${Array.from(MULTILINE_FILE_PATHS).join(', ')}`);
  }

  return readFileSync(args.filePath, 'utf-8');
}

function getAtPath(root: unknown, segments: string[]): unknown {
  let current = root as Record<string, unknown> | undefined;
  for (const segment of segments) {
    if (!current || typeof current !== 'object') return undefined;
    current = current[segment] as Record<string, unknown> | undefined;
  }
  return current;
}

function setAtPath(root: Record<string, unknown>, segments: string[], value: unknown): void {
  let current = root;
  for (let index = 0; index < segments.length - 1; index++) {
    const segment = segments[index]!;
    const next = current[segment];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }
  current[segments[segments.length - 1]!] = value;
}

function applyMutation(
  jsonDoc: Record<string, unknown>,
  args: ParsedArgs,
  resolvedPath: ResolvedPath,
): unknown {
  if (args.action === 'get') {
    return getAtPath(jsonDoc, resolvedPath.segments);
  }

  const rawValue = getRawValue(args, resolvedPath);

  if (args.action === 'append' || args.action === 'remove') {
    const current = getAtPath(jsonDoc, resolvedPath.segments);
    const currentArray = Array.isArray(current) ? [...current] : [];
    const values = normalizeArrayValues(resolvedPath.schema, rawValue);

    const next = args.action === 'append'
      ? [...currentArray, ...values]
      : currentArray.filter(item => !values.some(value => deepEqual(item, value)));

    setAtPath(jsonDoc, resolvedPath.segments, next);
    return next;
  }

  const typedValue = coerceValue(resolvedPath.schema, rawValue);
  if (ENUM_PATHS.has(resolvedPath.normalizedPath)) {
    const enumSchema = unwrapSchema(resolvedPath.schema);
    if (enumSchema instanceof z.ZodEnum && !enumSchema.options.includes(String(typedValue))) {
      fail(`Error: invalid enum value "${typedValue}". Allowed: ${enumSchema.options.join(', ')}`);
    }
  }

  setAtPath(jsonDoc, resolvedPath.segments, typedValue);
  return typedValue;
}

type EditableSpecialistSummary = Exclude<SpecialistSummary, { scope: 'package' }>;

/** A fork target whose user-layer file does not exist yet (dry-run): content is virtual. */
type ForkTarget = EditableSpecialistSummary & { virtualContent?: string };

function printDryRun(filePath: string, before: string, after: string): void {
  console.log(`\n${bold(`[dry-run] ${filePath}`)}\n`);
  console.log(dim('--- current'));
  console.log(dim('+++ updated'));

  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  newLines.forEach((line, index) => {
    if (line !== oldLines[index]) {
      if (oldLines[index] !== undefined) {
        console.log(dim(`- ${oldLines[index]}`));
      }
      console.log(green(`+ ${line}`));
    }
  });

  console.log();
}


function readJsonFile(filePath: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      fail(`Error: specialist file must contain a JSON object (${filePath})`);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(`Error: failed to parse JSON in ${filePath}: ${message}`);
  }
}

function createUserFork(source: EditableSpecialistSummary, targetName: string, dryRun = false): ForkTarget {
  if (source.scope === 'user') return source;

  const targetDir = join(process.cwd(), '.specialists', 'user');
  const targetFile = join(targetDir, `${targetName}.specialist.json`);
  const doc = readJsonFile(source.filePath) as { specialist?: { metadata?: Record<string, unknown> } };
  doc.specialist = doc.specialist ?? {};
  doc.specialist.metadata = doc.specialist.metadata ?? {};
  doc.specialist.metadata.name = targetName;
  const content = `${JSON.stringify(doc, null, 2)}
`;
  if (dryRun) {
    // Dry-run must not write (SPECIALISTS-2319): carry the would-be fork
    // content virtually; the edit loop reads it instead of the filesystem.
    return { ...source, name: targetName, scope: 'user', source: 'user', filePath: targetFile, virtualContent: content };
  }
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(targetFile, content, 'utf-8');

  return { ...source, name: targetName, scope: 'user', source: 'user', filePath: targetFile };
}

async function resolveTargets(args: ParsedArgs): Promise<EditableSpecialistSummary[]> {
  const loader = new SpecialistLoader();
  const listedSpecialists = await loader.list();
  const allSpecialists = listedSpecialists.filter(
    (specialist): specialist is EditableSpecialistSummary => specialist.scope !== 'package',
  );

  if (args.all) {
    return allSpecialists;
  }

  const match = allSpecialists.find(
    specialist => specialist.name === args.name && (args.scope === undefined || specialist.scope === args.scope),
  );

  if (!match) {
    const packageMatch = args.scope === undefined
      ? listedSpecialists.find(specialist => specialist.name === args.name && specialist.scope === 'package')
      : undefined;
    if (packageMatch) {
      fail(
        `Error: specialist "${args.name}" lives in [package] tier and cannot be edited directly.\n` +
        `  Fork to user tier first:\n\n` +
        `    ${yellow(`specialists edit ${args.name} --fork-from ${args.name}`)}\n\n` +
        `  Then re-run your edit command.`,
      );
    }

    const hint = args.scope ? ` (scope: ${args.scope})` : '';
    fail(`Error: specialist "${args.name}" not found${hint}\n  Run ${yellow('specialists list')} to see available specialists`);
  }

  return [match];
}

// ── Global user-config editing (~/.config/specialists/user.json) ───────────────

interface ResolvedGlobalPath {
  specialistName: string;
  fieldSegments: string[];
  schema: z.ZodTypeAny;
  /** `claude_bridge` is machine configuration, not a Specialist name. */
  reserved: boolean;
}

/**
 * Resolve a global dot-path of the form <specialist>.<field.path> against the
 * override schema. The first segment is the specialist name (dynamic key);
 * remaining segments navigate GlobalSpecialistOverrideSchema.
 */
export function resolveGlobalPath(rawPath: string): ResolvedGlobalPath {
  const segments = rawPath.split('.').map(part => part.trim()).filter(Boolean);
  if (segments.length < 2) {
    fail(`Error: global path must be <specialist>.<field.path>, got: "${rawPath}"`);
  }

  const [specialistName, ...fieldSegments] = segments;
  // The reserved route block is not a Specialist: resolve it against its own schema before the
  // name-first parse below, or the switch stays hand-edited JSON (SPECIALISTS-4442, D2).
  if (specialistName === CLAUDE_BRIDGE_SWITCH_KEY) {
    return resolveClaudeBridgePath(rawPath, fieldSegments);
  }
  let schema: z.ZodTypeAny = GlobalSpecialistOverrideSchema;

  for (const segment of fieldSegments) {
    const unwrapped = unwrapSchema(schema);
    if (!(unwrapped instanceof z.ZodObject)) {
      fail(`Error: invalid global path "${rawPath}" ("${segment}" is not a nested object field)`);
    }
    const shape = unwrapped.shape;
    if (!(segment in shape)) {
      fail(`Error: invalid global path "${rawPath}". Unknown segment "${segment}". Available: ${Object.keys(shape).sort().join(', ')}`);
    }
    schema = shape[segment];
  }

  return {
    specialistName: specialistName!,
    fieldSegments,
    schema: unwrapSchema(schema),
    reserved: false,
  };
}

/**
 * Dot-path inside the reserved `claude_bridge` block:
 * `claude_bridge.enabled`, `claude_bridge.default_model`, `claude_bridge.specialists`,
 * `claude_bridge.models.<name>`. The per-name map is a record, so exactly one trailing segment is
 * accepted as its key.
 */
function resolveClaudeBridgePath(rawPath: string, fieldSegments: string[]): ResolvedGlobalPath {
  let schema: z.ZodTypeAny = ClaudeBridgeBlockSchema;

  for (let index = 0; index < fieldSegments.length; index += 1) {
    const segment = fieldSegments[index]!;
    const unwrapped = unwrapSchema(schema);
    if (unwrapped instanceof z.ZodRecord) {
      if (index !== fieldSegments.length - 1) {
        fail(`Error: invalid global path "${rawPath}" ("${segment}" is a map key, not a nested object field)`);
      }
      schema = (unwrapped as unknown as { def: { valueType: z.ZodTypeAny } }).def.valueType;
      continue;
    }
    if (!(unwrapped instanceof z.ZodObject)) {
      fail(`Error: invalid global path "${rawPath}" ("${segment}" is not a nested object field)`);
    }
    const shape = unwrapped.shape;
    if (!(segment in shape)) {
      fail(
        `Error: invalid global path "${rawPath}". Unknown segment "${segment}". ` +
        `Available: ${Object.keys(shape).sort().join(', ')}`,
      );
    }
    schema = shape[segment];
  }

  return {
    specialistName: CLAUDE_BRIDGE_SWITCH_KEY,
    fieldSegments,
    schema: unwrapSchema(schema),
    reserved: true,
  };
}

/**
 * Coerce a raw string value to the leaf type of a global override field.
 * The literal string "null" clears a field back to inherit.
 */
export function coerceGlobalValue(schema: z.ZodTypeAny, rawValue: string): unknown {
  if (rawValue === 'null') return null;

  const unwrapped = unwrapSchema(schema);

  if (unwrapped instanceof z.ZodNumber) {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) {
      fail(`Error: value must be a number, got: ${rawValue}`);
    }
    return parsed;
  }

  if (unwrapped instanceof z.ZodBoolean) {
    return parseBoolean(rawValue);
  }

  if (unwrapped instanceof z.ZodEnum) {
    if (!unwrapped.options.includes(rawValue)) {
      fail(`Error: invalid enum value "${rawValue}". Allowed: ${unwrapped.options.join(', ')}`);
    }
    return rawValue;
  }

  if (unwrapped instanceof z.ZodArray) {
    return parseArray(rawValue, unwrapped.element as z.ZodTypeAny);
  }

  if (unwrapped instanceof z.ZodString) {
    return rawValue;
  }

  return rawValue;
}

function openInEditor(filePath: string): void {
  if (!process.stdin.isTTY) {
    const setCommand = yellow('specialists edit --global --set <name>.<field.path> <value>');
    fail(`Error: --global without a path requires an interactive terminal.\nRun ${setCommand} in scripts.`);
  }

  const editor = process.env.EDITOR?.trim() || process.env.VISUAL?.trim() || 'vi';
  const result = spawnSync(editor, [filePath], { stdio: 'inherit' });
  if (result.error) {
    fail(`Error: failed to launch $EDITOR (${editor}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`Error: $EDITOR (${editor}) exited with status ${result.status}`);
  }
}

/**
 * `sp edit --global` entry: read/write the global user-config override layer.
 * Supports --get, --set (schema-validated), and bare invocation (open $EDITOR
 * with a validate-on-save pass).
 */
async function runGlobalEdit(args: ParsedArgs): Promise<void> {
  const location = getGlobalUserConfigPath();

  // Bare `sp edit --global` → open in $EDITOR, validate on save.
  if (!args.path) {
    if (!location.exists) {
      fail(`Error: global config not found at ${location.path}. Run ${yellow('specialists init --global')} first.`);
    }
    openInEditor(location.path);
    const content = readFileSync(location.path, 'utf-8');
    const validation = validateGlobalUserConfig(content);
    if (!validation.valid) {
      const errorList = validation.errors.map(e => `  • ${e.path}: ${e.message}`).join('\n');
      fail(`Error: global config failed validation after $EDITOR exit:\n${errorList}\n  Fix the file and re-run.`);
    }
    console.log(`${green('✓')} validated global config at ${location.path}`);
    return;
  }

  const resolvedPath = resolveGlobalPath(args.path);
  const existing = readGlobalUserConfig(location);
  if (existing === null) {
    fail(`Error: global config not found at ${location.path}. Run ${yellow('specialists init --global')} first.`);
  }

  const rawEntry = (existing as Record<string, unknown>)[resolvedPath.specialistName];
  let specialistOverride: unknown;
  if (resolvedPath.reserved) {
    // A missing block is created on --set, so enabling the route never requires hand-editing.
    const isObject = rawEntry !== null && typeof rawEntry === 'object' && !Array.isArray(rawEntry);
    if (!isObject && args.action === 'get') {
      console.log(
        `${yellow(resolvedPath.specialistName)}.${resolvedPath.fieldSegments.join('.')}: ${dim('(not set)')}`,
      );
      return;
    }
    specialistOverride = isObject ? rawEntry : {};
  } else {
    specialistOverride = rawEntry;
    if (specialistOverride === undefined) {
      const available = listGlobalSpecialistNames(existing as Record<string, unknown>).join(', ');
      fail(`Error: specialist "${resolvedPath.specialistName}" not in global config. Available: ${available || 'none'}`);
    }
  }

  if (args.action === 'get') {
    const value = getAtPath(specialistOverride, resolvedPath.fieldSegments);
    console.log(`${yellow(resolvedPath.specialistName)}.${resolvedPath.fieldSegments.join('.')}: ${formatOutputValue(value)}`);
    return;
  }

  const nextValue = coerceGlobalValue(resolvedPath.schema, args.value!);
  setAtPath(specialistOverride as Record<string, unknown>, resolvedPath.fieldSegments, nextValue);
  if (resolvedPath.reserved) {
    // The block may not have existed in the parsed file, so bind the (possibly new) object back.
    (existing as Record<string, unknown>)[resolvedPath.specialistName] = specialistOverride;
  }

  const updatedJson = `${JSON.stringify(existing, null, 2)}\n`;
  const validation = validateGlobalUserConfig(updatedJson);
  if (!validation.valid) {
    const errorList = validation.errors.map(e => `  • ${e.path}: ${e.message}`).join('\n');
    fail(`Error: change would make the global config invalid:\n${errorList}`);
  }

  if (args.dryRun) {
    printDryRun(location.path, `${JSON.stringify(readGlobalUserConfig(location), null, 2)}\n`, updatedJson);
    return;
  }

  writeFileSync(location.path, updatedJson, 'utf-8');
  console.log(
    `${green('✓')} ${bold(resolvedPath.specialistName)}.${yellow(resolvedPath.fieldSegments.join('.'))} = ${formatOutputValue(nextValue)}` +
    dim(` (${location.path})`),
  );
}

export async function run(): Promise<void> {
  const args = parseArgs(process.argv.slice(3));

  if (args.global) {
    return runGlobalEdit(args);
  }

  if (args.action === 'list-presets') {
    const presets = loadPresets();
    const entries = Object.entries(presets);
    if (entries.length === 0) {
      console.log('No presets found. Create config/presets.json to define presets.');
      return;
    }
    for (const [name, preset] of entries) {
      console.log(`${bold(name)}  ${dim(preset.description ?? '')}`);
      for (const [field, val] of Object.entries(preset.fields)) {
        console.log(`  ${yellow(field)} = ${formatOutputValue(val)}`);
      }
    }
    return;
  }

  if (args.action === 'preset') {
    const presets = loadPresets();
    const preset = presets[args.preset!];
    if (!preset) {
      const available = Object.keys(presets).join(', ');
      fail(`Error: preset "${args.preset}" not found. Available: ${available || 'none'}`);
    }

    const targets = await resolveTargets(args);
    for (const target of targets) {
      const raw = readFileSync(target.filePath, 'utf-8');
      const doc = JSON.parse(raw) as Record<string, unknown>;

      for (const [fieldPath, fieldValue] of Object.entries(preset.fields)) {
        const resolved = resolvePath(fieldPath);
        const rawVal = typeof fieldValue === 'string' ? fieldValue : JSON.stringify(fieldValue);
        const typedValue = coerceValue(resolved.schema, rawVal);
        setAtPath(doc, resolved.segments, typedValue);
      }

      const updated = `${JSON.stringify(doc, null, 2)}\n`;
      if (args.dryRun) {
        printDryRun(target.filePath, raw, updated);
        continue;
      }

      writeFileSync(target.filePath, updated, 'utf-8');
      const fieldList = Object.keys(preset.fields).map(f => yellow(f)).join(', ');
      console.log(`${green('✓')} ${bold(target.name)}: applied preset ${bold(args.preset!)} (${fieldList})`);
    }
    return;
  }

  if (args.action === 'fork') {
    const sourceLoader = new SpecialistLoader();
    const source = (await sourceLoader.list()).find(specialist => specialist.name === args.forkFrom);
    if (!source) fail(`Error: fork source not found: ${args.forkFrom}`);
    const target = createUserFork(source as EditableSpecialistSummary, args.name!, args.dryRun);
    if (args.dryRun) {
      printDryRun(target.filePath, '', target.virtualContent ?? readFileSync(target.filePath, 'utf-8'));
      return;
    }
    console.log(`${green('✓')} ${bold(args.name!)}: forked from ${bold(args.forkFrom!)}${dim(` (${target.filePath})`)}`);
    return;
  }

  const resolvedPath = resolvePath(args.path!);
  let targets = args.forkFrom
    ? []
    : await resolveTargets(args);
  if (args.forkFrom) {
    const sourceLoader = new SpecialistLoader();
    const source = (await sourceLoader.list()).find(specialist => specialist.name === args.forkFrom);
    if (!source) fail(`Error: fork source not found: ${args.forkFrom}`);
    targets = [createUserFork(source as EditableSpecialistSummary, args.name!, args.dryRun)];
  } else if (targets.length === 1 && targets[0]!.scope !== 'user') {
    targets = [createUserFork(targets[0]!, args.name!, args.dryRun)];
  }

  if (targets.length === 0) {
    fail('Error: no specialists found');
  }

  for (const target of targets) {
    const raw = (target as ForkTarget).virtualContent ?? readFileSync(target.filePath, 'utf-8');
    let doc: Record<string, unknown>;

    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        fail(`Error: specialist file must contain a JSON object (${target.filePath})`);
      }
      doc = parsed as Record<string, unknown>;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(`Error: failed to parse JSON in ${target.filePath}: ${message}`);
    }

    if (args.action === 'get') {
      const value = getAtPath(doc, resolvedPath.segments);
      console.log(`${yellow(target.name)}: ${formatOutputValue(value)}`);
      continue;
    }

    const nextValue = applyMutation(doc, args, resolvedPath);
    const updated = `${JSON.stringify(doc, null, 2)}\n`;

    if (args.dryRun) {
      printDryRun(target.filePath, raw, updated);
      continue;
    }

    writeFileSync(target.filePath, updated, 'utf-8');
    console.log(
      `${green('✓')} ${bold(target.name)}: ${yellow(resolvedPath.normalizedPath)} = ${formatOutputValue(nextValue)}` +
      dim(` (${target.filePath})`),
    );
  }
}
