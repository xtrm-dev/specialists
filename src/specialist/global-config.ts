// src/specialist/global-config.ts
//
// Global user override layer: ~/.config/specialists/user.json
// Single source of truth for path resolution + override template shape.
// Shared by: sp init --global (cli/init.ts), sp edit --global (cli/edit.ts),
// the SpecialistLoader merge (C1 chain), and sp doctor (C3 chain).
//
// Merge precedence at runtime (loader-owned, documented here for context):
//   repo .specialists/user/  >  global user.json  >  package canonical
// A null/empty override field means "inherit from the layer below".

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import * as z from 'zod';
import {
  ExtensionToggleSchema,
  KebabCase,
  ModelByScrutinySchema,
  OVERRIDE_ALLOWED_EXECUTION_FIELDS,
  OVERRIDE_ALLOWED_MANDATORY_RULES_FIELDS,
  OVERRIDE_ALLOWED_NESTED_EXECUTION_PATHS,
  OVERRIDE_ALLOWED_PROMPT_FIELDS,
  OVERRIDE_ALLOWED_STALL_DETECTION_PATHS,
  OVERRIDE_ALLOWED_TOP_FIELDS,
} from './schema.js';

const CONFIG_FILENAME = 'user.json';
const SPECIALISTS_SUBDIR = 'specialists';
export const GLOBAL_USER_CONFIG_DOC = './overrides-guide.md';

export type GlobalConfigSource = 'xdg' | 'config-home' | 'legacy';

export interface GlobalUserConfigPath {
  /** Absolute path to user.json (may not exist yet). */
  path: string;
  /** Whether the resolved path currently exists on disk. */
  exists: boolean;
  /** Which resolution rule produced this path. */
  source: GlobalConfigSource;
}

/**
 * Resolve the global user-config path. Resolution order:
 *   1. $XDG_CONFIG_HOME/specialists/user.json      -> source: 'xdg'
 *   2. $HOME/.config/specialists/user.json         -> source: 'config-home'
 *   3. $HOME/.specialists/user.json (read-only)    -> source: 'legacy'
 *
 * When $XDG_CONFIG_HOME is set it always wins (write target).
 * When unset, config-home is the write target; legacy is a read-only
 * fallback surfaced only when config-home is absent but legacy exists.
 */
/**
 * The Specialist names an operator layer actually holds. The reserved switch key is not a
 * Specialist, so it must never be offered as one: `sp edit --global nope.execution.model` used to
 * list `claude_bridge` under "Available", which reads as an editable definition named that.
 */
export function listGlobalSpecialistNames(config: Record<string, unknown>): string[] {
  return Object.keys(config)
    .filter(key => key !== CLAUDE_BRIDGE_SWITCH_KEY && !key.startsWith('_'))
    .sort();
}

export function getGlobalUserConfigPath(): GlobalUserConfigPath {
  const home = process.env.HOME?.trim() || homedir();

  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfigHome) {
    const xdgPath = join(xdgConfigHome, SPECIALISTS_SUBDIR, CONFIG_FILENAME);
    return { path: xdgPath, exists: existsSync(xdgPath), source: 'xdg' };
  }

  const configHomePath = join(home, '.config', SPECIALISTS_SUBDIR, CONFIG_FILENAME);
  if (existsSync(configHomePath)) {
    return { path: configHomePath, exists: true, source: 'config-home' };
  }

  const legacyPath = join(home, '.specialists', CONFIG_FILENAME);
  if (existsSync(legacyPath)) {
    return { path: legacyPath, exists: true, source: 'legacy' };
  }

  return { path: configHomePath, exists: false, source: 'config-home' };
}

// ── Override schema ────────────────────────────────────────────────────────────
// Mirrors the override-allowed field set from the loader contract.
// null / [] = "inherit from the layer below".

const OverrideExtensionsSchema = z.record(z.string(), ExtensionToggleSchema.nullable());

export const OverrideExecutionSchema = z.object({
  model: z.string().nullable(),
  fallback_model: z.string().nullable(),
  fallback_models: z.array(z.string()).nullable().optional(),
  /**
   * Model per Issue SCRUTINY level (SPECIALISTS-4542). Listed in `OVERRIDE_ALLOWED_EXECUTION_FIELDS`
   * (a model-selection field, like `model` and `fallback_models`), so it is settable here too.
   * Not in the seeded template: a table is opt-in, and a null placeholder in every entry would only
   * add churn to `sp init --global` and `sp doctor`.
   */
  model_by_scrutiny: ModelByScrutinySchema.nullable().optional(),
  timeout_ms: z.number().nullable(),
  stall_timeout_ms: z.number().nullable(),
  interactive: z.boolean().nullable().optional(),
  thinking_level: z
    .enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
    .nullable(),
  max_retries: z.number().int().min(0).nullable(),
  /** Workspace-lease waiver for read-tier observers (mirrors specialist `execution.lease_waiver`). */
  lease_waiver: z.boolean().nullable().optional(),
  /**
   * Opt-in Claude Code route (SPECIALISTS-4405). Listed in
   * `OVERRIDE_ALLOWED_EXECUTION_FIELDS`, so it belongs here too: a field the allowlist advertises
   * must be settable, or the CLI rejects a route the docs say is configurable.
   */
  claude_bridge: z.boolean().nullable().optional(),
  prompt_limit_bytes: z.number().int().positive().nullable().optional(),
  stdout_limit_bytes: z.number().int().positive().nullable().optional(),
  extensions: OverrideExtensionsSchema.optional(),
}).strict();

const OverridePromptSchema = z.object({
  system_prompt_mode: z.enum(['append', 'replace']).nullable(),
}).strict();

const OverrideStallDetectionSchema = z.object({
  waiting_auto_close_ms: z.number().nullable().optional(),
}).strict();

const OverrideSkillsSchema = z.object({
  paths: z.array(z.string()),
}).strict();

/**
 * Global mandatory-rules selection surface. Deliberately narrow:
 *   - `template_sets: string[]`  replaces the specialist-specific sets;
 *   - `template_sets: null`      inherits the set list from the layer below;
 *   - `template_sets: []`        explicitly selects NO specialist-specific sets
 *                                 (index required/default policy still loads).
 * `inline_rules` and `disable_default_globals` are NOT representable here —
 * they stay in BLOCKED_OVERRIDE_FIELDS so global users cannot inject rule
 * text or disable required/default policy through this surface.
 */
const OverrideMandatoryRulesSchema = z.object({
  template_sets: z.array(KebabCase).nullable(),
}).strict();

/**
 * Reserved top-level key in `~/.config/specialists/user.json` for switches that apply to the
 * operator's machine rather than to one Specialist (SPECIALISTS-4405).
 *
 * It is NOT a specialist name: the record schema below filters it out before validation, exactly
 * like the `_` metadata keys, or a single switch would invalidate every override in the file.
 */
export const CLAUDE_BRIDGE_SWITCH_KEY = 'claude_bridge';

/** The provider prefix every selectable bridge model must carry. */
export const CLAUDE_BRIDGE_MODEL_PREFIX = 'claude-bridge/';

/**
 * A Specialist name the allow list may name. Kebab-case is the whole grammar: it admits no
 * wildcard, no glob, no path and no empty string, so consent always names one Specialist
 * (SPECIALISTS-4442). Deliberately not a free-form string with a "*" exception.
 */
const ClaudeBridgeSpecialistNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/, 'must be an explicit kebab-case Specialist name (no wildcard, no glob)');

/** A model the bridge route can serve. A non-bridged string is refused at write time. */
export const ClaudeBridgeModelSchema = z
  .string()
  .refine(value => value.startsWith(CLAUDE_BRIDGE_MODEL_PREFIX) && value.length > CLAUDE_BRIDGE_MODEL_PREFIX.length, {
    message: `must be a ${CLAUDE_BRIDGE_MODEL_PREFIX}... model`,
  });

/**
 * The operator's whole Claude Code route selection (SPECIALISTS-4442, Option A).
 *
 * This block is the ONLY operator-side selector: `enabled` is machine consent, `specialists` is
 * the explicit allow list, and `default_model`/`models` name the bridged models. When
 * `specialists` is present it is authoritative both ways for `execution.claude_bridge` and
 * `execution.model` — the loader applies it after every other layer, so no repository layer can
 * enable the route or redirect a listed Specialist.
 *
 * Absent `specialists` keeps the legacy rule (the merged definition flag decides) so the change
 * is a rollout, not a flag day. `specialists: []` means "no Specialist", never "all".
 */
export const ClaudeBridgeBlockSchema = z
  .object({
    enabled: z.boolean().default(false),
    default_model: ClaudeBridgeModelSchema.optional(),
    specialists: z.array(ClaudeBridgeSpecialistNameSchema).optional(),
    models: z.record(z.string(), ClaudeBridgeModelSchema).optional(),
  })
  .strict()
  .superRefine((block, ctx) => {
    if (!block.specialists) return;
    for (const name of block.specialists) {
      const model = block.models?.[name] ?? block.default_model;
      if (model === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['specialists'],
          message:
            `listed Specialist "${name}" has no bridge model: set models.${name} or default_model ` +
            `(${CLAUDE_BRIDGE_MODEL_PREFIX}...)`,
        });
      }
    }
  });

export type ClaudeBridgeBlock = z.infer<typeof ClaudeBridgeBlockSchema>;

/** @deprecated Use {@link ClaudeBridgeBlockSchema}: the switch is now the whole route selection. */
export const ClaudeBridgeSwitchSchema = ClaudeBridgeBlockSchema;

export interface ClaudeBridgeBlockRead {
  /** The file holds a `claude_bridge` key. */
  present: boolean;
  /** The validated block, or null when absent or invalid. */
  block: ClaudeBridgeBlock | null;
  /** Structured reason the block could not be used; null when absent or valid. */
  error: string | null;
  /**
   * Names the raw block appears to list, even when it fails validation. Lets the route refusal
   * name a Specialist the operator asked for instead of routing it off silently.
   */
  listedNames: string[];
  /** Absolute path of the file that was read. */
  path: string;
}

/**
 * Read + validate the reserved block. Deliberately separate from the sparse-layer read: this one
 * follows `operatorClaudeBridgeEnabled` and NEVER throws, so the loader, the route reader and
 * `sp doctor` all observe the same failure instead of two different ones (SPECIALISTS-4442, Q5.3).
 */
export function readClaudeBridgeBlock(
  location: GlobalUserConfigPath = getGlobalUserConfigPath(),
  readFile: (path: string) => string = path => readFileSync(path, 'utf-8'),
): ClaudeBridgeBlockRead {
  const absent: ClaudeBridgeBlockRead = { present: false, block: null, error: null, listedNames: [], path: location.path };
  if (!location.exists) return absent;

  let raw: unknown;
  try {
    raw = JSON.parse(readFile(location.path));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...absent, error: `cannot read ${location.path}: ${message}` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...absent, error: `${location.path} is not a JSON object` };
  }
  const entry = (raw as Record<string, unknown>)[CLAUDE_BRIDGE_SWITCH_KEY];
  if (entry === undefined) return absent;

  const listedNames = (() => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const listed = (entry as Record<string, unknown>).specialists;
    return Array.isArray(listed) ? listed.filter((name): name is string => typeof name === 'string') : [];
  })();

  const parsed = ClaudeBridgeBlockSchema.safeParse(entry);
  if (!parsed.success) {
    return {
      present: true,
      block: null,
      // Same `claude_bridge.<field>` path shape the validator reports, so doctor and the route
      // reader cannot describe one malformed block two different ways.
      error: parsed.error.issues
        .map(issue => `${[CLAUDE_BRIDGE_SWITCH_KEY, ...issue.path.map(String)].join('.')}: ${issue.message}`)
        .join('; ') || 'invalid claude_bridge block',
      listedNames,
      path: location.path,
    };
  }
  return { present: true, block: parsed.data, error: null, listedNames, path: location.path };
}

export const GlobalSpecialistOverrideSchema = z.object({
  execution: OverrideExecutionSchema,
  prompt: OverridePromptSchema.optional(),
  stall_detection: OverrideStallDetectionSchema.optional(),
  /**
   * Legacy sp CLI only: native activations ignore it (SPECIALISTS-52).
   * OPTIONAL since SPECIALISTS-4400: requiring a legacy-only field in the
   * override layer made every whole-document global write fail on entries
   * that omit it. Still accepted under `.strict()` (existing entries keep
   * validating); an absent key inherits the base default via the loader's
   * skip-if-absent merge. Removal from the base schema follows the
   * convergence ADR once no consumer survives.
   */
  beads_write_notes: z.boolean().nullable().optional(),
  notes_mode: z.enum(['full-trail', 'final-only']).nullable().optional(),
  output_file: z.string().nullable().optional(),
  skills: OverrideSkillsSchema,
  mandatory_rules: OverrideMandatoryRulesSchema.optional(),
}).strict();

export type GlobalSpecialistOverride = z.infer<typeof GlobalSpecialistOverrideSchema>;

/**
 * Schema-derived completeness (SPECIALISTS-4401): the required-leaf manifest
 * and strict-schema unknown keys for an override entry, derived from
 * `GlobalSpecialistOverrideSchema` at runtime so the schema stays the single
 * authority — no second declaration to drift.
 */

/**
 * Zod v4 schema introspection (SPECIALISTS-4559): discriminants live on
 * `.def.type` (`optional`/`nullable`/`default` carry `innerType`, `pipe`
 * carries `out`, `object` carries `shape`). Optional/default subtrees are
 * never required; nullable-but-present counts as required (the key must
 * exist, its value may be null).
 */
interface SchemaDefLike {
  type?: string;
  innerType?: unknown;
  out?: unknown;
  shape?: Record<string, unknown> | (() => Record<string, unknown>);
}

function schemaDef(schema: unknown): SchemaDefLike | undefined {
  return (schema as { def?: SchemaDefLike } | null | undefined)?.def;
}

function unwrapDef(schema: unknown): { def: SchemaDefLike | undefined; optional: boolean } {
  let def = schemaDef(schema);
  let optional = false;
  for (;;) {
    if (!def) return { def, optional };
    if (def.type === 'optional' || def.type === 'default') {
      optional = true;
      def = schemaDef(def.innerType);
    } else if (def.type === 'nullable') {
      def = schemaDef(def.innerType);
    } else if (def.type === 'pipe') {
      def = schemaDef(def.out);
    } else {
      return { def, optional };
    }
  }
}

function schemaShape(schema: unknown): Record<string, unknown> | undefined {
  const { def } = unwrapDef(schema);
  if (def?.type !== 'object') return undefined;
  const shape = def.shape;
  return typeof shape === 'function' ? (shape as () => Record<string, unknown>)() : shape;
}

/** Every required leaf dot-path of `schema` (optional subtrees contribute none). */
export function requiredLeafPaths(schema: z.ZodTypeAny, prefix = ''): string[] {
  const { def, optional } = unwrapDef(schema);
  if (optional) return [];
  const shape = schemaShape(schema);
  if (!shape) return prefix ? [prefix] : [];
  const leaves: string[] = [];
  for (const [key, child] of Object.entries(shape)) {
    leaves.push(...requiredLeafPaths(child as z.ZodTypeAny, prefix ? `${prefix}.${key}` : key));
  }
  return leaves;
}

/**
 * Dot-paths present in `value` but not declared by `schema`, recursing through
 * declared object keys. Record-typed subtrees (e.g. `execution.extensions`)
 * accept free keys and contribute none. Used for strict `unknown` keys on the
 * override layer and informational `passthrough` keys on specialist files.
 */
export function unknownKeyPaths(schema: z.ZodTypeAny, value: unknown, prefix = '', out: string[] = []): string[] {
  const shape = schemaShape(schema);
  if (!shape || typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const childSchema = shape[key];
    if (!childSchema) {
      out.push(path);
    } else {
      unknownKeyPaths(childSchema as unknown as z.ZodTypeAny, child, path, out);
    }
  }
  return out;
}

/** The override layer's full required-leaf manifest, derived from the schema. */
export const GLOBAL_OVERRIDE_REQUIRED_LEAVES: readonly string[] = requiredLeafPaths(GlobalSpecialistOverrideSchema);

export interface OverrideEntryCompleteness {
  valid: boolean;
  missing: string[];
  unknown: string[];
}

/**
 * Completeness of one override entry in one pass (SPECIALISTS-4401): every
 * missing required leaf (not just the first parse error), every strict-schema
 * key the entry does not allow, and whether the entry parses at all.
 */
export function analyzeOverrideEntry(raw: unknown): OverrideEntryCompleteness {
  const missing = GLOBAL_OVERRIDE_REQUIRED_LEAVES.filter((leaf) => {
    let current: unknown = raw;
    for (const part of leaf.split('.')) {
      if (typeof current !== 'object' || current === null || !(part in (current as Record<string, unknown>))) return true;
      current = (current as Record<string, unknown>)[part]; // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop
      if (current === undefined) return true;
    }
    return false;
  });
  return {
    valid: GlobalSpecialistOverrideSchema.safeParse(raw).success,
    missing,
    unknown: unknownKeyPaths(GlobalSpecialistOverrideSchema, raw),
  };
}

export function getGlobalSpecialistOverrideLeafPaths(): readonly string[] {
  return [
    ...OVERRIDE_ALLOWED_EXECUTION_FIELDS.map(field => `execution.${field}`),
    ...OVERRIDE_ALLOWED_NESTED_EXECUTION_PATHS.map(path => `execution.${path}`),
    ...OVERRIDE_ALLOWED_PROMPT_FIELDS.map(field => `prompt.${field}`),
    ...OVERRIDE_ALLOWED_STALL_DETECTION_PATHS.map(path => `stall_detection.${path}`),
    ...OVERRIDE_ALLOWED_MANDATORY_RULES_FIELDS.map(field => `mandatory_rules.${field}`),
    ...OVERRIDE_ALLOWED_TOP_FIELDS,
    'skills.paths',
  ];
}

/** Top-level shape: { "<specialist-name>": GlobalSpecialistOverride }. Underscore keys are metadata sentinels. */
export const GlobalUserConfigSchema = z.preprocess(
  value => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.entries(value).filter(([key]) => !key.startsWith('_') && key !== CLAUDE_BRIDGE_SWITCH_KEY),
    );
  },
  z.record(z.string(), GlobalSpecialistOverrideSchema),
);

export type GlobalUserConfig = Record<string, GlobalSpecialistOverride | string> & { _doc?: string };

export interface GlobalConfigValidationResult {
  valid: boolean;
  errors: Array<{ path: string; message: string }>;
}

/**
 * Build the override template for a single specialist (all fields defaulted to
 * null / [] = inherit). Used by sp init --global to seed each specialist entry.
 */
export function buildSpecialistOverrideTemplate(): GlobalSpecialistOverride {
  return {
    execution: {
      model: null,
      fallback_model: null,
      fallback_models: null,
      timeout_ms: null,
      stall_timeout_ms: null,
      interactive: null,
      thinking_level: null,
      lease_waiver: null,
      max_retries: null,
      prompt_limit_bytes: null,
      stdout_limit_bytes: null,
      extensions: {
        gitnexus: null,
      },
    },
    prompt: {
      system_prompt_mode: null,
    },
    stall_detection: {
      waiting_auto_close_ms: null,
    },
    // beads_write_notes deliberately not seeded (SPECIALISTS-4400): new
    // entries omit the legacy-only key; existing values are preserved by merge.
    notes_mode: null,
    output_file: null,
    skills: { paths: [] },
    mandatory_rules: {
      template_sets: null,
    },
  };
}

/**
 * Build the full global config template keyed by specialist name.
 * @param specialistNames - every specialist currently visible to SpecialistLoader.list()
 */
export function buildGlobalUserConfigTemplate(
  specialistNames: ReadonlyArray<string>,
): GlobalUserConfig {
  const template: GlobalUserConfig = { _doc: GLOBAL_USER_CONFIG_DOC };
  for (const name of specialistNames) {
    template[name] = buildSpecialistOverrideTemplate();
  }
  return template;
}

/**
 * Recursively fill missing keys from `defaults` into `target` without ever
 * overwriting an existing value (including explicit nulls a user may have set).
 * Arrays are treated as leaf values (not recursed).
 */
function fillMissingDefaults(
  target: Record<string, unknown>,
  defaults: Record<string, unknown>,
): Record<string, unknown> {
  for (const [key, defaultValue] of Object.entries(defaults)) {
    if (!(key in target)) {
      target[key] = structuredClone(defaultValue);
      continue;
    }

    const currentValue = target[key];
    if (
      currentValue !== null &&
      typeof currentValue === 'object' &&
      !Array.isArray(currentValue) &&
      defaultValue !== null &&
      typeof defaultValue === 'object' &&
      !Array.isArray(defaultValue)
    ) {
      fillMissingDefaults(
        currentValue as Record<string, unknown>,
        defaultValue as Record<string, unknown>,
      );
    }
  }
  return target;
}

export interface GlobalConfigMergeResult {
  config: GlobalUserConfig;
  added: string[];
  extended: string[];
  /** Entries whose definition cannot be resolved on this machine. Kept, and backfilled. */
  notInstalledHere: string[];
  /** Existing entries that gained missing override fields during the merge (SPECIALISTS-4401). */
  backfilled: string[];
  /**
   * @deprecated Always empty now: an unresolvable entry is backfilled and kept, never treated as
   * removed (SPECIALISTS-4448). Retained so callers compiling against the old shape keep working.
   */
  removed: string[];
}

/**
 * Idempotent merge: extend an existing global config with newly-shipped
 * specialists and fill any missing override fields with defaults.
 * NEVER clobbers a user-filled value. Removed specialists STAY in the file.
 *
 * @param existing - parsed existing config (may be empty)
 * @param template - fresh template built from SpecialistLoader.list()
 */
export function mergeGlobalUserConfig(
  existing: Readonly<Record<string, unknown>>,
  template: GlobalUserConfig,
): GlobalConfigMergeResult {
  const merged: GlobalUserConfig = { _doc: GLOBAL_USER_CONFIG_DOC };
  const added: string[] = [];
  const extended: string[] = [];
  const backfilled: string[] = [];
  const notInstalledHere: string[] = [];
  const removed: string[] = [];

  // 1. Preserve existing specialists, filling missing override fields.
  for (const [name, rawExisting] of Object.entries(existing)) {
    if (name.startsWith('_')) continue;
    // The reserved route block is machine configuration, not a Specialist: keep it verbatim and
    // never report it as "no longer shipped" (SPECIALISTS-4442, D3).
    if (name === CLAUDE_BRIDGE_SWITCH_KEY) {
      merged[name] = rawExisting as unknown as GlobalSpecialistOverride;
      continue;
    }
    // Resolvable on this machine: the loader-derived template. Not resolvable: the schema
    // template. Either way the entry gets the full override shape, because an entry that omits
    // fields is not "an entry with defaults" — the strict writer rejects the whole file for it
    // (SPECIALISTS-4448). A definition being absent here is not evidence the operator wants the
    // entry gone: the file is shared across machines, so the entry is kept full, not dropped.
    const templateOverride = template[name];
    const isResolvable = Boolean(templateOverride && typeof templateOverride === 'object');
    const shape = isResolvable
      ? (templateOverride as unknown as Record<string, unknown>)
      : (buildSpecialistOverrideTemplate() as unknown as Record<string, unknown>);
    // Backfilled is detected pre-merge (SPECIALISTS-4401): fillMissingDefaults
    // mutates nested objects in place and its shallow copy shares them with
    // rawExisting, so a post-merge stringify diff misses nested-only repairs.
    const missingBefore: string[] = [];
    missingTemplatePaths(rawExisting, shape, '', missingBefore);
    const normalized = fillMissingDefaults(
      (rawExisting && typeof rawExisting === 'object' ? { ...rawExisting } : {}) as Record<string, unknown>,
      shape,
    );
    merged[name] = normalized as unknown as GlobalSpecialistOverride;
    extended.push(name);
    if (missingBefore.length > 0) backfilled.push(name);
    if (!isResolvable) {
      // Reported, never removed: the fix a reader needs is "install it here", not "delete it".
      notInstalledHere.push(name);
    }
  }

  // 2. Append newly-shipped specialists not already in the file.
  for (const [name, override] of Object.entries(template)) {
    if (name.startsWith('_')) continue;
    if (!(name in existing)) {
      merged[name] = override as GlobalSpecialistOverride;
      added.push(name);
    }
  }

  return { config: merged, added, extended, notInstalledHere, backfilled, removed };
}

export interface GlobalConfigDriftReport {
  /** Per specialist: dotted template paths absent from the user's entry. */
  missingFields: Record<string, string[]>;
  /** `execution.extensions` keys the runtime ignores by name (retired extensions). */
  retiredExtensions: Array<{ specialist: string; source: string }>;
  /**
   * Extension sources set to anything but `true` that no lower layer enables. Only `true`
   * loads a source and only `gitnexus` honours `false` (resolveExecutionExtensionSelection);
   * a `false` still matters when it turns off a source the canonical spec enables, so that
   * case is not reported.
   */
  inertExtensions: Array<{ specialist: string; source: string; value: unknown }>;
  /** Local-path extension sources enabled with `true` whose path does not exist. */
  missingPathExtensions: Array<{ specialist: string; source: string }>;
}

const RETIRED_EXTENSION_SOURCES = new Set(['serena']);
const BUILTIN_EXTENSION_TOGGLES = new Set(['gitnexus']);

function missingTemplatePaths(target: unknown, template: unknown, prefix: string, out: string[]): void {
  if (template === null || typeof template !== 'object' || Array.isArray(template)) return;
  const current = target !== null && typeof target === 'object' && !Array.isArray(target)
    ? target as Record<string, unknown>
    : undefined;
  for (const [key, value] of Object.entries(template)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (!current || !(key in current)) { out.push(path); continue; }
    missingTemplatePaths(current[key], value, path, out);
  }
}

/**
 * Read-only drift report for an existing global user config (SPECIALISTS-52): the
 * template fields `sp init --global` would add, and extension keys that look like
 * configuration but are ignored or broken. Never mutates `existing`; user-added
 * sources that are enabled and resolvable are not reported.
 */
export function analyzeGlobalUserConfigDrift(
  existing: Readonly<Record<string, unknown>>,
  template: GlobalUserConfig,
  options: {
    pathExists?: (path: string) => boolean;
    /** True when a layer below user.json enables `source` for `specialist`. */
    enabledBelow?: (specialist: string, source: string) => boolean;
  } = {},
): GlobalConfigDriftReport {
  const pathExists = options.pathExists ?? existsSync;
  const enabledBelow = options.enabledBelow ?? (() => false);
  const report: GlobalConfigDriftReport = {
    missingFields: {}, retiredExtensions: [], inertExtensions: [], missingPathExtensions: [],
  };
  for (const [specialist, entry] of Object.entries(existing)) {
    if (specialist.startsWith('_')) continue;
    // The reserved route block is machine configuration, not a Specialist: it carries no override
    // template, so reporting it as "lagging the template" would be noise.
    if (specialist === CLAUDE_BRIDGE_SWITCH_KEY) continue;
    const templateEntry = template[specialist];
    // A name this machine cannot resolve still has an override template — the schema one. Without
    // that fallback a short entry for an uninstalled Specialist is invisible to doctor, which is
    // how the file reached a state where every write failed (SPECIALISTS-4448).
    const shape = templateEntry && typeof templateEntry === 'object'
      ? (templateEntry as unknown as Record<string, unknown>)
      : (buildSpecialistOverrideTemplate() as unknown as Record<string, unknown>);
    const missing: string[] = [];
    missingTemplatePaths(entry, shape, '', missing);
    if (missing.length > 0) report.missingFields[specialist] = missing;
    const extensions = (entry as { execution?: { extensions?: unknown } } | null)?.execution?.extensions;
    if (!extensions || typeof extensions !== 'object') continue;
    for (const [source, value] of Object.entries(extensions as Record<string, unknown>)) {
      if (RETIRED_EXTENSION_SOURCES.has(source)) { report.retiredExtensions.push({ specialist, source }); continue; }
      if (BUILTIN_EXTENSION_TOGGLES.has(source)) continue;
      if (value !== true) {
        if (!enabledBelow(specialist, source)) report.inertExtensions.push({ specialist, source, value });
        continue;
      }
      const isLocal = !/^(npm:|git:|https?:\/\/)/.test(source);
      if (isLocal && !pathExists(source)) report.missingPathExtensions.push({ specialist, source });
    }
  }
  return report;
}

/**
 * Validate a raw JSON string against the global user-config schema.
 * Returns structured errors; never throws on invalid input.
 */
export function validateGlobalUserConfig(
  jsonContent: string,
): GlobalConfigValidationResult {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonContent);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      valid: false,
      errors: [{ path: 'json', message: `JSON parse error: ${message}` }],
    };
  }

  const switchErrors: Array<{ path: string; message: string }> = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && CLAUDE_BRIDGE_SWITCH_KEY in raw) {
    const parsedSwitch = ClaudeBridgeBlockSchema.safeParse((raw as Record<string, unknown>)[CLAUDE_BRIDGE_SWITCH_KEY]);
    if (!parsedSwitch.success) {
      // Same schema the route decision reads, so the validator and the runtime cannot disagree.
      for (const issue of parsedSwitch.error.issues) {
        const subPath = issue.path.map(part => (typeof part === 'number' ? `[${part}]` : part)).join('.');
        switchErrors.push({
          path: subPath ? `${CLAUDE_BRIDGE_SWITCH_KEY}.${subPath}` : CLAUDE_BRIDGE_SWITCH_KEY,
          message: issue.message,
        });
      }
    }
  }

  const result = GlobalUserConfigSchema.safeParse(raw);
  if (result.success && switchErrors.length === 0) {
    return { valid: true, errors: [] };
  }
  if (result.success) return { valid: false, errors: switchErrors };

  const recordErrors = result.error.issues.flatMap(issue => {
    const basePath = issue.path.map(p => (typeof p === 'number' ? `[${p}]` : p)).join('.');
    if (issue.code !== 'unrecognized_keys') {
      return [{ path: basePath, message: issue.message }];
    }
    return issue.keys.map(key => ({
      path: basePath ? `${basePath}.${key}` : key,
      message: issue.message,
    }));
  });
  // The switch error must survive alongside record errors: dropping it would report the file as
  // broken for one reason and hide the other.
  return { valid: false, errors: [...switchErrors, ...recordErrors] };
}

/**
 * Read and parse the global user config. Returns null if the file does not
 * exist. Throws on invalid JSON. Callers validating before use should prefer
 * {@link validateGlobalUserConfig}.
 */
export function readGlobalUserConfig(
  location: GlobalUserConfigPath,
): GlobalUserConfig | null {
  if (!location.exists) return null;
  const content = readFileSync(location.path, 'utf-8');
  return JSON.parse(content) as GlobalUserConfig;
}

export interface ValidatedGlobalUserConfigResult {
  /** Parsed config when the file exists AND passes GlobalUserConfigSchema; null otherwise. */
  config: GlobalUserConfig | null;
  /** Human-readable reason when the file exists but is invalid; null when absent or valid. */
  invalidReason: string | null;
}

/**
 * Read + schema-validate the global user config WITHOUT throwing on malformed
 * content (unitAI-klo6k). Shared fail-safe for introspection CLIs (doctor,
 * list-rules): invalid JSON or schema violations yield
 * `{ config: null, invalidReason }` so the caller can warn and degrade, while
 * valid files yield the parsed config. Keeps the raw parse
 * ({@link readGlobalUserConfig}) untouched for runtime callers that already
 * handle parse failures themselves.
 */
export function readValidatedGlobalUserConfig(
  location: GlobalUserConfigPath,
): ValidatedGlobalUserConfigResult {
  if (!location.exists) return { config: null, invalidReason: null };
  try {
    const content = readFileSync(location.path, 'utf-8');
    const validation = validateGlobalUserConfig(content);
    if (!validation.valid) {
      return {
        config: null,
        invalidReason: `failed validation: ${validation.errors.map(error => `${error.path}: ${error.message}`).join('; ')}`,
      };
    }
    return { config: JSON.parse(content) as GlobalUserConfig, invalidReason: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { config: null, invalidReason: `cannot read: ${message}` };
  }
}

/**
 * Write the global user config, creating parent directories as needed.
 *
 * Atomic-write semantics: serialize JSON, write to a sibling temp file in
 * the same directory, then renameSync over the destination. POSIX rename
 * is atomic within the same filesystem, so a crash between truncate +
 * write can no longer leave user.json empty or half-written.
 *
 * If the rename fails (e.g. cross-filesystem mount, no permission), fall
 * back to a direct writeFileSync so we still update the file rather than
 * leaving the user without a way to persist their override.
 */
export function writeGlobalUserConfig(
  location: GlobalUserConfigPath,
  config: GlobalUserConfig,
): void {
  const dir = dirname(location.path);
  mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify(config, null, 2)}\n`;
  // Sibling tmp file in the same dir so renameSync stays within the same
  // filesystem. Tag PID into the suffix so a crashed prior write can be
  // distinguished from this one if it leaks.
  const tmpPath = `${location.path}.tmp.${process.pid}.${Math.floor(performance.now() * 1000)}`;
  try {
    writeFileSync(tmpPath, payload, 'utf-8');
    renameSync(tmpPath, location.path);
  } catch (renameError) {
    // Clean up the tmp file if it landed but rename failed; never throw
    // from cleanup so the operator sees the original error.
    try { rmSync(tmpPath, { force: true }); } catch { /* noop */ }
    // Last-resort fallback so the user can still persist their config.
    writeFileSync(location.path, payload, 'utf-8');
    // Re-throw the rename error after the fallback succeeds so the
    // operator surface (sp console) sees that atomicity was not
    // achievable in this environment.
    throw renameError;
  }
}

export { SPECIALISTS_SUBDIR, CONFIG_FILENAME };
