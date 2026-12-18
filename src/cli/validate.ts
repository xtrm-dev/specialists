import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { SpecialistLoader, type SpecialistSummary } from '../specialist/loader.js';
import { SpecialistSchema, validateSpecialist } from '../specialist/schema.js';
import { compatGuard } from '../specialist/script-runner.js';
import {
  CLAUDE_BRIDGE_SWITCH_KEY,
  GLOBAL_OVERRIDE_REQUIRED_LEAVES,
  analyzeOverrideEntry,
  getGlobalUserConfigPath,
  requiredLeafPaths,
  unknownKeyPaths,
} from '../specialist/global-config.js';

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;

export interface ParsedArgs {
  value: string;
  json?: boolean;
  target?: 'script';
  /** Completeness layer (SPECIALISTS-4401): override = global user.json entries, specialist = one definition file. */
  layer?: 'override' | 'specialist';
  /** Walk every entry of `--layer` in one pass (SPECIALISTS-4401). */
  all?: boolean;
}

export class ArgParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgParseError';
  }
}

const VALIDATE_USAGE = 'Usage: specialists validate <name|path> [--target=<surface>] [--json]';

export function parseArgs(argv: string[]): ParsedArgs {
  const flagValue = (name: string): string | undefined => {
    const flag = argv.find(arg => arg === name || arg.startsWith(`${name}=`));
    if (!flag) return undefined;
    return flag.includes('=') ? flag.split('=', 2)[1] : argv[argv.indexOf(flag) + 1];
  };
  const target = flagValue('--target');
  if (target && target !== 'script') {
    throw new ArgParseError(VALIDATE_USAGE);
  }
  const layerRaw = flagValue('--layer');
  if (layerRaw && layerRaw !== 'override' && layerRaw !== 'specialist') {
    throw new ArgParseError(`${VALIDATE_USAGE} [--layer override|specialist] [--all]`);
  }
  const layer = (layerRaw ?? undefined) as ParsedArgs['layer'];
  const all = argv.includes('--all');
  if (target === 'script' && (layer || all)) {
    throw new ArgParseError(`${VALIDATE_USAGE} [--layer override|specialist] [--all]`);
  }
  if (all && !layer) {
    throw new ArgParseError(`${VALIDATE_USAGE} [--layer override|specialist] [--all]`);
  }
  // The value is the first positional token; flag values are consumed.
  let value: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--target' || token === '--layer') { i++; continue; }
    if (token.startsWith('--')) continue;
    value = token;
    break;
  }
  if (!all && !value) {
    throw new ArgParseError(VALIDATE_USAGE);
  }
  return { value: value ?? '', json: argv.includes('--json'), target: target === 'script' ? 'script' : undefined, layer, all: all || undefined };
}

export interface CompletenessEntry {
  name: string;
  layer: 'override' | 'specialist';
  file: string;
  valid: boolean;
  missing: string[];
  required: string[];
  unknown: string[];
  passthrough: string[];
}

function absoluteFile(path: string): string {
  const resolved = resolve(path);
  try { return realpathSync(resolved); } catch { return resolved; }
}

function leafAbsent(raw: unknown, dotPath: string): boolean {
  let current: unknown = raw;
  for (const part of dotPath.split('.')) {
    if (typeof current !== 'object' || current === null || !(part in (current as Record<string, unknown>))) return true;
    current = (current as Record<string, unknown>)[part]; // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop
    if (current === undefined) return true;
  }
  return false;
}

/**
 * Emit the completeness envelope (SPECIALISTS-4401): the legacy
 * {valid, errors, warnings, file, source} keys stay intact and the versioned
 * envelope is additive. JSON mode prints ONLY this document to stdout.
 */
function emitCompleteness(
  base: { valid: boolean; errors: Array<{ path: string; message: string }>; file: string; source: string },
  entries: CompletenessEntry[],
  ok: boolean,
): never {
  console.log(JSON.stringify({
    valid: base.valid,
    errors: base.errors,
    warnings: [],
    file: base.file,
    source: base.source,
    schema: 'xtrm.specialists.completeness.v1',
    ok,
    entries,
  }, null, 2));
  process.exit(ok ? 0 : 1);
}

async function runOverrideCompleteness(args: ParsedArgs): Promise<never> {
  const location = getGlobalUserConfigPath();
  const file = absoluteFile(location.path);
  let raw: Record<string, unknown> = {};
  let loadError: string | null = null;
  if (!location.exists) {
    loadError = `Override file not found: ${file}`;
  } else {
    try {
      const parsed = JSON.parse(readFileSync(location.path, 'utf-8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
      else loadError = `Override file is not a JSON object: ${file}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      loadError = `Could not read override file ${file}: ${message}`;
    }
  }
  const allEntries = Object.entries(raw).filter(([name]) => !name.startsWith('_') && name !== CLAUDE_BRIDGE_SWITCH_KEY);
  const selected = args.all ? allEntries : allEntries.filter(([name]) => name === args.value);
  const required = [...GLOBAL_OVERRIDE_REQUIRED_LEAVES];
  const entries: CompletenessEntry[] = selected.map(([name, entry]) => {
    const analysis = analyzeOverrideEntry(entry);
    return { name, layer: 'override', file, valid: analysis.valid, missing: analysis.missing, required, unknown: analysis.unknown, passthrough: [] };
  });
  const notFound = !args.all && selected.length === 0;
  const emptyAll = args.all && selected.length === 0 && !loadError;
  const ok = !loadError && !emptyAll && !notFound && entries.every(entry => entry.valid);
  let errors: Array<{ path: string; message: string }>;
  if (loadError) {
    errors = [{ path: 'file', message: loadError }];
  } else if (notFound) {
    errors = [{ path: 'name', message: `Specialist not found in override layer: ${args.value}` }];
  } else if (emptyAll) {
    errors = [{ path: 'file', message: `No specialist entries in override file: ${file}` }];
  } else {
    errors = entries.flatMap(entry => [
      ...entry.missing.map(leaf => ({ path: `${entry.name}.${leaf}`, message: `${entry.name}.${leaf}: Required` })),
      ...entry.unknown.map(key => ({ path: `${entry.name}.${key}`, message: `${entry.name}.${key}: Unrecognized key` })),
    ]);
  }
  if (args.json) {
    return emitCompleteness({ valid: ok, errors, file, source: 'global/override' }, entries, ok);
  }
  console.log(`\n${bold('Completeness: override layer')} ${dim(`(${file})`)}\n`);
  if (loadError) console.log(`  ${red('✗')} ${loadError}`);
  else if (notFound) console.log(`  ${red('✗')} ${args.value}: not found in override layer`);
  else if (emptyAll) console.log(`  ${red('✗')} No specialist entries in override file: ${file}`);
  for (const entry of entries) {
    console.log(entry.valid
      ? `  ${green('✓')} ${entry.name}`
      : `  ${red('✗')} ${entry.name}: missing ${entry.missing.join(', ') || '(invalid)'}${entry.unknown.length ? `; unknown ${entry.unknown.join(', ')}` : ''}`);
  }
  console.log();
  process.exit(ok ? 0 : 1);
}

async function runSpecialistCompleteness(args: ParsedArgs): Promise<never> {
  const file = absoluteFile(args.value);
  let raw: unknown;
  try {
    const content = readFileSync(file, 'utf-8');
    raw = /\.ya?ml$/i.test(file) ? parseYaml(content) : JSON.parse(content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (args.json) {
      return emitCompleteness({ valid: false, errors: [{ path: 'file', message }], file, source: 'file/specialist' }, [], false);
    }
    console.error(`${red('✗')} ${message}`);
    process.exit(1);
  }
  const parsed = SpecialistSchema.safeParse(raw);
  const required = requiredLeafPaths(SpecialistSchema);
  const name = (raw as { specialist?: { metadata?: { name?: unknown } } } | null)?.specialist?.metadata?.name;
  const entry: CompletenessEntry = {
    name: typeof name === 'string' && name ? name : basename(file),
    layer: 'specialist',
    file,
    valid: parsed.success,
    missing: required.filter(leaf => leafAbsent(raw, leaf)),
    required,
    unknown: [],
    passthrough: unknownKeyPaths(SpecialistSchema, raw),
  };
  const errors = parsed.success
    ? []
    : parsed.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }));
  if (args.json) {
    return emitCompleteness({ valid: entry.valid, errors, file, source: 'file/specialist' }, [entry], entry.valid);
  }
  console.log(`\n${bold('Completeness: specialist')} ${cyan(entry.name)} ${dim(`(${file})`)}\n`);
  console.log(entry.valid
    ? `  ${green('✓')} schema validation passed`
    : `  ${red('✗')} missing ${entry.missing.join(', ') || '(invalid)'}`);
  console.log();
  process.exit(entry.valid ? 0 : 1);
}

function getSourceLabel(summary: SpecialistSummary): string {
  return `${summary.scope}/${summary.source}`;
}

async function findSpecialist(name: string): Promise<SpecialistSummary | undefined> {
  const loader = new SpecialistLoader();
  const list = await loader.list();
  return list.find(item => item.name === name);
}

async function loadSpecFromFile(filePath: string) {
  const content = await readFile(filePath, 'utf-8');
  const raw = filePath.endsWith('.yaml') || filePath.endsWith('.yml') ? parseYaml(content) : JSON.parse(content);
  return SpecialistSchema.parseAsync(raw);
}

function formatCompatGuardError(message: string): string {
  if (message.includes('interactive')) return 'compatGuard: interactive';
  if (message.includes('worktree')) return 'compatGuard: requires_worktree';
  if (message.includes('permission_required')) return 'compatGuard: permission_required';
  if (message.includes('scripts not allowed')) return 'compatGuard: scripts';
  return `compatGuard: ${message}`;
}

function printStructuredErrors(filePath: string, errors: Array<{ path: string; message: string }>): void {
  for (const error of errors) {
    console.error(`${filePath}:${error.path} ${error.message}`);
  }
}

export async function run(): Promise<void> {
  let args: ParsedArgs;

  try {
    args = parseArgs(process.argv.slice(3));
  } catch (err) {
    if (err instanceof ArgParseError) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  if (args.layer === 'override') {
    return runOverrideCompleteness(args);
  }
  if (args.layer === 'specialist') {
    return runSpecialistCompleteness(args);
  }

  if (args.target === 'script') {
    try {
      const spec = await loadSpecFromFile(args.value);
      compatGuard(spec);
      console.log(`PASS ${args.value} script`);
      process.exit(0);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'exit:0') throw err;
      if (args.json) {
        console.log(JSON.stringify({ valid: false, errors: [{ path: 'target.script', message: formatCompatGuardError(message), code: 'compat_guard_error' }] }, null, 2));
      } else {
        console.error(`${red('✗')} ${args.value}: ${formatCompatGuardError(message)}`);
      }
      process.exit(1);
    }
  }

  const summary = await findSpecialist(args.value);

  if (!summary) {
    if (args.json) {
      console.log(JSON.stringify({ valid: false, errors: [{ path: 'name', message: `Specialist not found: ${args.value}`, code: 'not_found' }] }));
    } else {
      console.error(`${red('✗')} Specialist not found: ${cyan(args.value)}`);
    }
    process.exit(1);
  }

  if (!existsSync(summary.filePath)) {
    const message = `Failed to read file: ${summary.filePath}`;
    if (args.json) {
      console.log(JSON.stringify({ valid: false, errors: [{ path: 'file', message, code: 'read_error' }] }));
    } else {
      console.error(`${red('✗')} ${message}`);
    }
    process.exit(1);
  }

  const content = await readFile(summary.filePath, 'utf-8');
  const result = await validateSpecialist(content);

  if (args.json) {
    console.log(JSON.stringify({
      valid: result.valid,
      errors: result.errors,
      warnings: result.warnings,
      file: summary.filePath,
      source: getSourceLabel(summary),
    }, null, 2));
    process.exit(result.valid ? 0 : 1);
  }

  console.log(`\n${bold('Validating')} ${cyan(args.value)} ${dim(`(${summary.filePath})`)} ${dim(`[${getSourceLabel(summary)}]`)}\n`);

  if (result.valid) {
    console.log(`${green('✓')} Schema validation passed\n`);
  } else {
    console.log(`${red('✗')} Schema validation failed:\n`);
    for (const error of result.errors) {
      console.log(`  ${red('•')} ${error.message}`);
      if (error.path && error.path !== 'json') {
        console.log(`    ${dim(`path: ${error.path}`)}`);
      }
    }
    console.log();
  }

  if (result.warnings.length > 0) {
    console.log(`${yellow('Warnings')}:\n`);
    for (const warning of result.warnings) {
      console.log(`  ${yellow('⚠')} ${warning}`);
    }
    console.log();
  }

  process.exit(result.valid ? 0 : 1);
}
