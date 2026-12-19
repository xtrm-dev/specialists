import { readFile } from 'node:fs/promises';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { SpecialistLoader, SpecialistMissingModelError, type SpecialistSummary } from '../specialist/loader.js';
import { buildCatalogView, buildResolvedConfigView } from './resolved-config.js';
import type { Specialist } from '../specialist/schema.js';

const ANSI_RESET = '\x1b[0m';
const bold = (value: string): string => `\x1b[1m${value}${ANSI_RESET}`;
const dim = (value: string): string => `\x1b[2m${value}${ANSI_RESET}`;
const cyan = (value: string): string => `\x1b[36m${value}${ANSI_RESET}`;
const green = (value: string): string => `\x1b[32m${value}${ANSI_RESET}`;
const yellow = (value: string): string => `\x1b[33m${value}${ANSI_RESET}`;
const blue = (value: string): string => `\x1b[34m${value}${ANSI_RESET}`;
const magenta = (value: string): string => `\x1b[35m${value}${ANSI_RESET}`;

const SECTION_ALIASES: Record<string, keyof Specialist['specialist'] | 'beads'> = {
  metadata: 'metadata',
  execution: 'execution',
  prompt: 'prompt',
  skills: 'skills',
  capabilities: 'capabilities',
  communication: 'communication',
  validation: 'validation',
  stall: 'stall_detection',
  'stall-detection': 'stall_detection',
  stall_detection: 'stall_detection',
  mandatory: 'mandatory_rules',
  'mandatory-rules': 'mandatory_rules',
  mandatory_rules: 'mandatory_rules',
  rules: 'mandatory_rules',
  beads: 'beads',
};

interface ParsedArgs {
  name?: string;
  section?: keyof Specialist['specialist'] | 'beads';
  surface?: string;
  raw: boolean;
  all: boolean;
  json: boolean;
}

class ArgParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgParseError';
  }
}

function permissionBadge(permission: SpecialistSummary['permission_required']): string {
  if (permission === 'READ_ONLY') return green('[READ_ONLY]');
  if (permission === 'LOW') return cyan('[LOW]');
  if (permission === 'MEDIUM') return yellow('[MEDIUM]');
  return magenta('[HIGH]');
}

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { raw: false, all: false, json: false };

  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];

    if (token === '--raw') {
      parsed.raw = true;
      continue;
    }

    if (token === '--all') {
      parsed.all = true;
      continue;
    }

    if (token === '--json') {
      parsed.json = true;
      continue;
    }

    if (token === '--surface') {
      const value = argv[index + 1];
      if (!value) {
        throw new ArgParseError('--surface requires a value');
      }
      parsed.surface = value;
      index += 1;
      continue;
    }

    if (token === '--section') {
      const value = argv[index + 1];
      if (!value) {
        throw new ArgParseError('--section requires a value');
      }
      const normalized = SECTION_ALIASES[value.toLowerCase()];
      if (!normalized) {
        throw new ArgParseError(`Unsupported section \"${value}\"`);
      }
      parsed.section = normalized;
      index += 1;
      continue;
    }

    if (token.startsWith('--')) {
      throw new ArgParseError(`Unknown flag: ${token}`);
    }

    if (!parsed.name) {
      parsed.name = token;
      continue;
    }

    throw new ArgParseError(`Unexpected argument: ${token}`);
  }

  if (parsed.all && parsed.name) {
    throw new ArgParseError('--all cannot be combined with a specialist name');
  }

  if (parsed.json && parsed.raw) {
    throw new ArgParseError('--raw cannot be combined with --json');
  }
  if (parsed.json && parsed.section) {
    throw new ArgParseError('--section cannot be combined with --json');
  }
  if (parsed.json && parsed.surface) {
    throw new ArgParseError('--surface cannot be combined with --json');
  }

  return parsed;
}

function formatPromptValue(value?: string): string {
  if (!value || value.trim().length === 0) {
    return dim('(empty)');
  }
  return value;
}

function formatValue(value: unknown): string {
  if (value === undefined) return dim('(unset)');
  if (value === null) return dim('null');
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

function printSectionHeader(title: string, color: (value: string) => string): void {
  console.log();
  console.log(color(bold(title)));
  console.log(color('─'.repeat(title.length)));
}

function printPromptSection(prompt: Specialist['specialist']['prompt']): void {
  printSectionHeader('prompt', magenta);
  console.log(`${bold('system')}:`);
  console.log(formatPromptValue(prompt.system));
  console.log();
  console.log(`${bold('task_template')}:`);
  console.log(formatPromptValue(prompt.task_template));

  if (prompt.skill_inherit !== undefined) {
    console.log();
    console.log(`${bold('skill_inherit')}: ${formatValue(prompt.skill_inherit)}`);
  }

  if (prompt.output_schema !== undefined) {
    console.log();
    console.log(`${bold('output_schema')}:`);
    console.log(formatValue(prompt.output_schema));
  }
}

function printGenericSection(title: string, color: (value: string) => string, value: unknown): void {
  printSectionHeader(title, color);
  console.log(formatValue(value));
}

function printHeader(summary: SpecialistSummary, model: string | null = summary.model): void {
  const scope = summary.scope === 'default' ? green('[default]') : summary.scope === 'package' ? blue('[package]') : summary.scope === 'home' ? cyan('[home]') : yellow('[user]');
  const source = dim(summary.source);
  console.log();
  console.log(`${bold(cyan(summary.name))} ${scope} ${permissionBadge(summary.permission_required)} ${source}`);
  console.log(dim(summary.description));
  // A null (or empty) model is a legitimate inspection finding: every shipped
  // canonical specialist leaves it unset until a global or repo override
  // supplies one. Report that explicitly instead of printing a bare null.
  console.log(`${dim('model:')} ${model || yellow('(unset)')}`);
  console.log(`${dim('version:')} ${summary.version}`);
  console.log(`${dim('source:')} ${summary.filePath}`);
}

function printCatalog(summaries: readonly SpecialistSummary[]): void {
  if (summaries.length === 0) {
    console.log('No specialists found.');
    return;
  }

  const rows = [...summaries].sort((left, right) => left.name.localeCompare(right.name));
  console.log();
  console.log(bold(`Specialists catalog (${rows.length})`));
  console.log();

  for (const summary of rows) {
    const scope = summary.scope === 'default' ? green('[default]') : summary.scope === 'package' ? blue('[package]') : summary.scope === 'home' ? cyan('[home]') : yellow('[user]');
    const keepAlive = summary.interactive ? yellow('[keep-alive]') : dim('[single-turn]');
    console.log(`${cyan(summary.name)} ${scope} ${permissionBadge(summary.permission_required)} ${keepAlive} ${dim(summary.source)}`);
    console.log(`${dim('  model:')} ${summary.model}`);
    console.log(`${dim('  category:')} ${summary.category}  ${dim('version:')} ${summary.version}`);
    console.log(`${dim('  desc:')} ${summary.description}`);
    console.log();
  }
}

function findSummary(summaries: readonly SpecialistSummary[], name: string): SpecialistSummary | undefined {
  return summaries.find(summary => summary.name === name);
}

async function selectSpecialistFromCatalog(summaries: readonly SpecialistSummary[]): Promise<SpecialistSummary | null> {
  if (!input.isTTY || !output.isTTY) {
    return null;
  }

  console.log(dim('Enter specialist name to view details (blank to cancel):'));
  const rl = readline.createInterface({ input, output });

  try {
    const selectedName = (await rl.question('> ')).trim();
    if (!selectedName) return null;
    return findSummary(summaries, selectedName) ?? null;
  } finally {
    rl.close();
  }
}

/**
 * Raw value behind a printable section. `beads` is a synthetic section gathering
 * the two legacy Beads fields; every other key is a real schema section.
 * Shared by --section and --raw --section so both select the same thing.
 */
function sectionValue(spec: Specialist, section: keyof Specialist['specialist'] | 'beads'): unknown {
  if (section === 'beads') {
    return {
      beads_integration: spec.specialist.beads_integration,
      beads_write_notes: spec.specialist.beads_write_notes,
    };
  }
  return spec.specialist[section];
}

function printBySection(spec: Specialist, section: keyof Specialist['specialist'] | 'beads'): void {
  if (section === 'prompt') {
    printPromptSection(spec.specialist.prompt);
    return;
  }

  const color = section === 'beads' ? yellow : section === 'metadata' ? cyan : green;
  printGenericSection(String(section), color, sectionValue(spec, section));
}

function printFullSpecialist(spec: Specialist): void {
  printBySection(spec, 'metadata');
  printBySection(spec, 'execution');
  printBySection(spec, 'prompt');
  printBySection(spec, 'skills');
  printBySection(spec, 'capabilities');
  printBySection(spec, 'communication');
  printBySection(spec, 'validation');
  printBySection(spec, 'stall_detection');
  printBySection(spec, 'mandatory_rules');
  printBySection(spec, 'beads');
}

type SurfaceModelConfig = Pick<Specialist['specialist']['execution'], 'model'> & {
  surface_models?: Record<string, string>;
};

export function resolveSurfaceModel(execution: SurfaceModelConfig, surface?: string): string | null {
  if (!surface) return execution.model;
  return execution.surface_models?.[surface] ?? execution.model;
}

function withSurfaceModel(spec: Specialist, surface?: string): Specialist {
  const model = resolveSurfaceModel(spec.specialist.execution, surface);
  if (!surface || model === spec.specialist.execution.model) return spec;
  return {
    ...spec,
    specialist: {
      ...spec.specialist,
      execution: { ...spec.specialist.execution, model },
    },
  };
}

/**
 * Load a specialist for INSPECTION. `get()` is the runtime path and deliberately
 * refuses a null execution.model, which every shipped canonical specialist has
 * until an override supplies one — so using it here made `sp view --section`
 * abort instead of showing the config. Fall back to the un-gated effective merge
 * (same layering, same warnings); every other loader error still propagates.
 */
async function loadForInspection(loader: SpecialistLoader, name: string): Promise<Specialist> {
  try {
    return await loader.get(name);
  } catch (error) {
    if (!(error instanceof SpecialistMissingModelError)) throw error;
    const effective = await loader.getEffective(name);
    if (!effective) throw error;
    return effective;
  }
}

async function printRaw(summary: SpecialistSummary, loader: SpecialistLoader, surface?: string, section?: keyof Specialist['specialist'] | 'beads'): Promise<void> {
  // xtmux-1lb.4: emit the MERGED effective spec (package canonical + global
  // user.json + repo overrides), not the file text verbatim. "Raw" now means
  // the machine-readable form of what humans see in `sp view <name>`.
  // Consumers (notably the xt pi --role launcher's parseSpecialistJson) get
  // resolved model/thinking_level/skills.paths instead of null placeholders.
  //
  // Uses loader.getEffective() so specialists with a null canonical model
  // still print — --raw is for inspection, not runtime enforcement (get()
  // stays the runtime path and keeps throwing SpecialistMissingModelError).
  const spec = await loader.getEffective(summary.name);
  if (!spec) {
    console.error(`Specialist not found: ${summary.name}`);
    process.exit(1);
  }
  const resolved = withSurfaceModel(spec, surface);
  // An explicit --section narrows the payload. Without one, --raw stays the full
  // merged spec that launchers (xt pi --role) parse.
  if (!section) {
    console.log(JSON.stringify(resolved, null, 2));
    return;
  }
  console.log(JSON.stringify({ specialist: { [section]: sectionValue(resolved, section) } }, null, 2));
}

export async function run(): Promise<void> {
  let args: ParsedArgs;

  try {
    args = parseArgs(process.argv.slice(3));
  } catch (error) {
    if (error instanceof ArgParseError) {
      console.error(`Error: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }

  const loader = new SpecialistLoader();
  const summaries = await loader.list();

  if (args.json) {
    if (args.all) {
      console.log(JSON.stringify(buildCatalogView(summaries), null, 2));
      return;
    }
    if (!args.name) {
      console.error('Error: --json requires a specialist name or --all');
      process.exit(1);
    }
    const view = await buildResolvedConfigView(loader, args.name);
    if (!view) {
      console.error(`Specialist not found: ${args.name}`);
      process.exit(1);
    }
    console.log(JSON.stringify(view, null, 2));
    return;
  }

  if (args.all) {
    printCatalog(summaries);
    return;
  }

  let selectedSummary: SpecialistSummary | undefined;

  if (args.name) {
    selectedSummary = findSummary(summaries, args.name);
    if (!selectedSummary) {
      console.error(`Specialist not found: ${args.name}`);
      process.exit(1);
    }
  } else {
    printCatalog(summaries);
    const chosen = await selectSpecialistFromCatalog(summaries);
    if (!chosen) {
      if (!input.isTTY || !output.isTTY) {
        console.log(dim('Pass a specialist name to render details (e.g. specialists view <name>).'));
      }
      return;
    }
    selectedSummary = chosen;
  }

  if (args.raw) {
    await printRaw(selectedSummary, loader, args.surface, args.section);
    return;
  }

  const specialist = withSurfaceModel(await loadForInspection(loader, selectedSummary.name), args.surface);
  printHeader(selectedSummary, specialist.specialist.execution.model);

  if (args.section) {
    printBySection(specialist, args.section);
    return;
  }

  printFullSpecialist(specialist);
}
