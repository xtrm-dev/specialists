// src/specialist/loader.ts
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { runtimeWarn } from '../utils/runtime-diagnostics.js';
import { homedir } from 'node:os';
import { parse as parseYaml } from 'yaml';
import {
  parseSpecialist,
  BLOCKED_OVERRIDE_FIELDS,
  OVERRIDE_ALLOWED_EXECUTION_FIELDS,
  OVERRIDE_ALLOWED_MANDATORY_RULES_FIELDS,
  OVERRIDE_ALLOWED_NESTED_EXECUTION_PATHS,
  OVERRIDE_ALLOWED_PROMPT_FIELDS,
  OVERRIDE_ALLOWED_STALL_DETECTION_PATHS,
  OVERRIDE_ALLOWED_TOP_FIELDS,
  type ScriptEntry,
  type Specialist,
  type BlockedFieldWarning,
} from './schema.js';
import { resolveCanonicalAssetDir } from './canonical-asset-resolver.js';
import {
  CLAUDE_BRIDGE_MODEL_PREFIX,
  getGlobalUserConfigPath,
  readClaudeBridgeBlock,
  readGlobalUserConfig,
  type ClaudeBridgeBlockRead,
  type GlobalUserConfigPath,
} from './global-config.js';
import { loadPresets, resolvePresetReference } from './preset-resolver.js';
import { resolveSkillPath } from './project-pack-skill-resolver.js';

/**
 * Clamps the claude_bridge shadow warning to once per process per distinct
 * shadow (block path, Specialist, field, layer value, block value). The same
 * merged spec is rebuilt by list() and again by get(), and on every repeat
 * listing besides, so an unclamped warning repeats the identical line for the
 * life of the process — in a TUI host process that is pure paint-over noise.
 * The full line still lands in the diagnostics log on the first occurrence;
 * doctor surfaces persistent claude_bridge state through getClaudeBridgeDecision.
 */
const warnedClaudeBridgeShadows = new Set<string>();

export interface StallDetectionConfig {
  running_silence_warn_ms?: number;
  running_silence_error_ms?: number;
  waiting_stale_ms?: number;
  waiting_auto_close_ms?: number | null;
  tool_duration_warn_ms?: number;
}

/**
 * Shared stall-detection defaults (moved verbatim from supervisor.ts, SPECIALISTS-102).
 *
 * The type and the defaults live together so lightweight consumers (e.g. the native
 * activation host) can share the threshold WITHOUT importing the legacy supervisor
 * module — which would drag spawn/readline/sqlite into bundles that never had them.
 * supervisor.ts imports this; it does not re-declare it.
 */
export const STALL_DETECTION_DEFAULTS: Required<StallDetectionConfig> = {
  running_silence_warn_ms: 60_000,
  running_silence_error_ms: 300_000,
  waiting_stale_ms: 3_600_000,
  waiting_auto_close_ms: 0,
  tool_duration_warn_ms: 120_000,
};

export interface SpecialistSummary {
  name: string;
  description: string;
  category: string;
  version: string;
  /** Merged model after layer overrides. Empty string when no layer supplies a model. */
  model: string;
  permission_required: 'READ_ONLY' | 'LOW' | 'MEDIUM' | 'HIGH';
  /** Present only when the spec sets `execution.lease_waiver: true`: this read-tier
   *  specialist is provisioned an isolated per-Issue worktree and holds its lease. */
  lease_waiver?: boolean;
  interactive: boolean;
  thinking_level?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  skills: string[];
  scripts: ScriptEntry[];
  mandatoryRuleTemplateSets: string[];
  scope: 'user' | 'home' | 'default' | 'package';
  /**
   * Scope says where override came from.
   * user = repo authoring layer, home = ~/.specialists/user/ layer,
   * default = repo-managed mirror, package = upstream fallback.
   */
  source: 'user' | 'home' | 'default-mirror' | 'package-fallback' | 'package-live' | 'legacy';
  filePath: string;
  updated?: string;
  filestoWatch?: string[];
  staleThresholdDays?: number;
  stallDetection?: StallDetectionConfig;
}

/** Thrown by SpecialistLoader.get when execution.model is null/empty after all overrides merge. */
export class SpecialistMissingModelError extends Error {
  constructor(public readonly specialistName: string) {
    super(
      `specialist '${specialistName}' has no model configured. ` +
        `Run: sp edit --global ${specialistName}.execution.model <model-id> ` +
        `(or 'sp init --global' to create the global user config file first).`,
    );
    this.name = 'SpecialistMissingModelError';
  }
}

/**
 * Thrown by SpecialistLoader.get when the operator's Claude Code allow list names a Specialist
 * whose resolved model is not `claude-bridge/...` (SPECIALISTS-4442).
 *
 * The run is REFUSED, never run inert: loading the bridge and then billing another provider is the
 * silent billing-surface swap the route exists to prevent. The message names the Specialist, the
 * model and the block so an operator can fix the one entry instead of guessing.
 */
export class ClaudeBridgeRouteModelMismatchError extends Error {
  readonly code = 'claude_bridge_route_model_mismatch';
  constructor(
    public readonly specialistName: string,
    public readonly model: string | null,
    public readonly blockPath: string,
    public readonly blockError: string | null,
  ) {
    super(
      `specialist '${specialistName}' is listed in the claude_bridge block of ${blockPath}, but its ` +
        `resolved model ${model === null ? 'is unset' : `"${model}"`} is not a claude-bridge/... model` +
        `${blockError ? ` (block error: ${blockError})` : ''}. ` +
        'Refusing the run rather than loading the bridge and billing another provider: fix ' +
        'claude_bridge.models / claude_bridge.default_model (or remove the name from ' +
        'claude_bridge.specialists) in ~/.config/specialists/user.json and re-dispatch.',
    );
    this.name = 'ClaudeBridgeRouteModelMismatchError';
  }
}

/**
 * The route decision for one Specialist, after every layer merged (SPECIALISTS-4442).
 *
 * One resolver, one answer: the native host (dispatch and retry), `sp run`, `sp script`, session
 * start, `sp list` and `sp view` all read the merged spec it produced, so no runtime can disagree
 * with another or silently change the model on a retry.
 */
export interface ClaudeBridgeRouteDecision {
  /** `block` = the operator allow list decided; `legacy` = the merged definition flag decides. */
  source: 'block' | 'legacy';
  reason:
    | 'block_absent'
    | 'block_invalid'
    | 'block_disabled'
    | 'legacy_no_list'
    | 'listed'
    | 'unlisted'
    | 'listed_model_mismatch';
  /** The block's allow list names this Specialist. */
  listed: boolean;
  /** Effective route permission for this Specialist. */
  enabled: boolean;
  /** Effective bridge model the block supplies (listed only). */
  model: string | null;
  blockError: string | null;
  blockPath: string;
  /** Lower-layer values the block shadowed, for the provenance warning (and `sp doctor`). */
  shadowed: Array<{
    field: 'execution.claude_bridge' | 'execution.model';
    layerValue: unknown;
    blockValue: unknown;
  }>;
}

/**
 * Apply the operator block to a merged execution record. Pure: the loader is the only caller, and
 * the caller writes the result back (see `buildMergedSpec`), so this can be unit-tested without a
 * filesystem.
 *
 * Precedence, in order:
 *   1. no block, or `enabled !== true`      -> no injection; the legacy rule stands (route off);
 *   2. `specialists` absent                -> legacy rule, definition flag decides;
 *   3. `specialists` present, name listed   -> flag true, model = models[name] ?? default_model;
 *   4. `specialists` present, name unlisted -> flag FALSE even if a repo/home layer set it;
 *   5. listed but no bridged model          -> `listed_model_mismatch` (dispatch refuses).
 */
export function resolveClaudeBridgeRoute(
  name: string,
  execution: { claude_bridge?: unknown; model?: unknown } | undefined,
  read: ClaudeBridgeBlockRead,
): ClaudeBridgeRouteDecision {
  const definitionFlag = execution?.claude_bridge === true;
  const layerModel = typeof execution?.model === 'string' && execution.model !== '' ? execution.model : null;
  const base: ClaudeBridgeRouteDecision = {
    source: 'legacy',
    reason: 'block_absent',
    listed: false,
    enabled: definitionFlag,
    model: null,
    blockError: read.error,
    blockPath: read.path,
    shadowed: [],
  };

  // Fail closed on malformed or invalid block content, exactly like operatorClaudeBridgeEnabled.
  // A name the raw block still appears to list is refused (never routed off silently); every other
  // name simply loses the route.
  if (read.error !== null) {
    const listed = read.listedNames.includes(name);
    return {
      ...base,
      source: 'block',
      reason: listed ? 'listed_model_mismatch' : 'block_invalid',
      listed,
      enabled: false,
      model: layerModel,
    };
  }

  const block = read.block;
  if (block === null) return base;
  if (block.enabled !== true) {
    return { ...base, source: 'block', reason: 'block_disabled', enabled: false };
  }
  if (block.specialists === undefined) {
    // Legacy shape: the merged definition flag decides, the operator switch is the machine gate.
    return { ...base, source: 'legacy', reason: 'legacy_no_list' };
  }

  const listed = block.specialists.includes(name);
  if (!listed) {
    return {
      ...base,
      source: 'block',
      reason: 'unlisted',
      enabled: false,
      shadowed: definitionFlag
        ? [{ field: 'execution.claude_bridge', layerValue: true, blockValue: false }]
        : [],
    };
  }

  const model = block.models?.[name] ?? block.default_model ?? null;
  // Same test as `isBridgedModel` in src/pi/claude-bridge.ts, taken from the schema constant so the
  // specialist layer does not import the runtime layer.
  if (model === null || !model.startsWith(CLAUDE_BRIDGE_MODEL_PREFIX)) {
    return {
      ...base,
      source: 'block',
      reason: 'listed_model_mismatch',
      listed: true,
      enabled: false,
      model,
    };
  }

  const shadowed: ClaudeBridgeRouteDecision['shadowed'] = [];
  if ('claude_bridge' in (execution ?? {}) && execution?.claude_bridge !== true) {
    shadowed.push({ field: 'execution.claude_bridge', layerValue: execution?.claude_bridge, blockValue: true });
  }
  if (layerModel !== null && layerModel !== model) {
    shadowed.push({ field: 'execution.model', layerValue: layerModel, blockValue: model });
  }

  return {
    ...base,
    source: 'block',
    reason: 'listed',
    listed: true,
    enabled: true,
    model,
    shadowed,
  };
}

/** Thrown when config layers resolve two distinct enabled `npm:` specs for the same package. */
export class SpecialistExtensionSourceCollisionError extends Error {
  constructor(specialistName: string, packageName: string) {
    super(
      `specialist '${specialistName}' resolves multiple enabled npm extension sources for package '${packageName}' ` +
      `(distinct specs across config layers). Refusing to forward: keep exactly one spec per package, ` +
      `pinned to an exact reviewed version.`,
    );
    this.name = 'SpecialistExtensionSourceCollisionError';
  }
}

/** Returns STALE, AGED, or OK based on file mtimes vs metadata.updated */
export async function checkStaleness(
  summary: SpecialistSummary,
): Promise<'OK' | 'STALE' | 'AGED'> {
  if (!summary.filestoWatch?.length || !summary.updated) return 'OK';
  const updatedMs = new Date(summary.updated).getTime();
  if (isNaN(updatedMs)) return 'OK';

  for (const file of summary.filestoWatch) {
    const fileStat = await stat(file).catch(() => null);
    if (fileStat && fileStat.mtimeMs > updatedMs) {
      // File changed after last specialist update — check if AGED
      const daysSinceUpdate = (Date.now() - updatedMs) / 86_400_000;
      if (summary.staleThresholdDays && daysSinceUpdate > summary.staleThresholdDays) {
        return 'AGED';
      }
      return 'STALE';
    }
  }
  return 'OK';
}

interface LoaderOptions {
  projectDir?: string;
  /** Override for ~/.specialists/user/ resolution (tests only; defaults to HOME/homedir). */
  homeDir?: string;
}

type ScanDirScope = SpecialistSummary['scope'];
type ScanDirSource = SpecialistSummary['source'];

interface ResolvedSpecPath {
  filePath: string;
  deprecatedYaml: boolean;
}

interface ScanDir {
  path: string;
  scope: ScanDirScope;
  source: ScanDirSource;
}

interface MergeOutcome {
  /** Spec after layer-merge applied. */
  spec: Specialist;
  /** Scope/source of the highest-priority layer that contributed a file for this name. */
  topLayer: { scope: ScanDirScope; source: ScanDirSource; filePath: string; deprecatedYaml: boolean };
  /** Warnings for blocked-field attempts across all override layers. */
  warnings: BlockedFieldWarning[];
}

/** Real path when it resolves, else the lexical path: used only to tell two layers apart. */
function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Resolve the home directory for the ~/.specialists/user/ layer. Null when unavailable. */
function resolveHomeDir(): string | null {
  try {
    const home = process.env.HOME?.trim() || homedir();
    return home ? home : null;
  } catch {
    return null;
  }
}

export class SpecialistLoader {
  private cache = new Map<string, Specialist>();
  private blockedFieldWarnings = new Map<string, BlockedFieldWarning[]>();
  private claudeBridgeDecisions = new Map<string, ClaudeBridgeRouteDecision>();
  private projectDir: string;
  private homeDir: string | null;

  constructor(options: LoaderOptions = {}) {
    this.projectDir = options.projectDir ?? process.cwd();
    this.homeDir = options.homeDir ?? resolveHomeDir();
  }

  /** Home-level authoring layer: ~/.specialists/user/. Null when HOME is unavailable. */
  private getHomeUserDir(): string | null {
    if (!this.homeDir) return null;
    return join(this.homeDir, '.specialists', 'user');
  }

  /**
   * Scan dirs in priority order: highest-priority layer FIRST (repo user → home → package).
   *
   * Layered contract (lowest → highest):
   *   package canonical → ~/.config/specialists/user.json → ~/.specialists/user/<name>
   *     → repo .specialists/user/<name>
   *
   * Like pi skill discovery (user + project locations scanned together), a
   * home-level definition is discovered in every repository. A same-named repo
   * definition wins; the collision warns instead of silently shadowing.
   *
   * The repo `.specialists/default/` mirror was retired by commit 31a6421c
   * ("reconcile: empty .specialists/default/ — live-from-package canonical resolves all")
   * and is no longer walked by the loader. Stale `.specialists/default/` files left
   * behind on disk are detected by `drift-detector` and removed by `sp prune-stale-defaults`,
   * but they no longer feed into the merge. The legacy paths `./specialists`,
   * `.claude/specialists`, and `.agent-forge/specialists` are likewise no longer
   * authoritative — they belonged to the same `scope: 'default'` tier.
   */
  private getScanDirs(): ScanDir[] {
    const homeUserDir = this.getHomeUserDir();
    const dirs: ScanDir[] = [
      // Repo authoring layer (highest priority). Full spec; only allowed fields propagate.
      { path: join(this.projectDir, '.specialists', 'user'), scope: 'user', source: 'user' },
      // Back-compat nested user path — migration bridge only.
      { path: join(this.projectDir, '.specialists', 'user', 'specialists'), scope: 'user', source: 'legacy' },

      // Home authoring layer: ~/.specialists/user/. Full spec; only allowed fields
      // propagate. Sits below the repo layer so the repo definition wins on collision.
      ...(homeUserDir ? [{ path: homeUserDir, scope: 'home' as ScanDirScope, source: 'home' as ScanDirSource }] : []),

      // Package canonical (read-only fallback). The merge base.
      { path: join(this.projectDir, 'config', 'specialists'), scope: 'package', source: 'package-fallback' },
      { path: resolveCanonicalAssetDir('specialists') ?? '', scope: 'package', source: 'package-live' },
    ];
    return dirs.filter(d => d.path && existsSync(d.path));
  }

  private toJson(content: string, isYaml: boolean): string {
    if (!isYaml) return content;
    return JSON.stringify(parseYaml(content));
  }

  private resolveSpecialistPath(dirPath: string, specialistName: string): ResolvedSpecPath | null {
    const jsonPath = join(dirPath, `${specialistName}.specialist.json`);
    if (existsSync(jsonPath)) {
      return { filePath: jsonPath, deprecatedYaml: false };
    }

    const yamlPath = join(dirPath, `${specialistName}.specialist.yaml`);
    if (existsSync(yamlPath)) {
      return { filePath: yamlPath, deprecatedYaml: true };
    }

    return null;
  }

  /**
   * Public layer-file listing for provenance tooling (SPECIALISTS-129): every
   * layer holding a file for `name`, base-first (package → home → repo user),
   * with the scope/source/path the merge itself uses. The global user.json
   * layer is not a file-per-specialist hit and is resolved by callers through
   * global-config directly.
   */
  listLayerFiles(name: string): Array<{ scope: SpecialistSummary['scope']; source: SpecialistSummary['source']; filePath: string; deprecatedYaml: boolean }> {
    return this.findLayerHits(name).map((hit) => ({
      scope: hit.dir.scope,
      source: hit.dir.source,
      filePath: hit.resolved.filePath,
      deprecatedYaml: hit.resolved.deprecatedYaml,
    }));
  }

  /** Find every layer that has a file for `name`, ordered base-first (package → home → repo user). */
  private findLayerHits(name: string): Array<{ dir: ScanDir; resolved: ResolvedSpecPath }> {
    const hits: Array<{ dir: ScanDir; resolved: ResolvedSpecPath }> = [];
    const seenScopes = new Set<ScanDirScope>();
    // Walk top-down (user → package), then reverse so caller has base-first order.
    for (const dir of this.getScanDirs()) {
      const resolved = this.resolveSpecialistPath(dir.path, name);
      if (!resolved) continue;
      // Only one file per scope contributes — the first dir hit per scope.
      if (seenScopes.has(dir.scope)) continue;
      seenScopes.add(dir.scope);
      hits.push({ dir, resolved });
    }
    // Reverse so base (package) is first; caller applies overrides on top.
    return hits.reverse();
  }

  /**
   * Apply override-allowed fields from `override` onto `base`, in place.
   * `source` controls blocked-field severity ('strip' for global, 'warn' for repo layers).
   * Returns warnings (does NOT mutate the warnings store).
   */
  private applyOverrideFields(
    name: string,
    base: Specialist,
    override: Record<string, unknown>,
    source: BlockedFieldWarning['source'],
  ): BlockedFieldWarning[] {
    const warnings: BlockedFieldWarning[] = [];
    const baseSpec = base.specialist as Record<string, unknown>;
    const overrideSpec = (override.specialist ?? override) as Record<string, unknown>;

    // 1. Detect blocked fields in the override (regardless of source).
    for (const dottedPath of BLOCKED_OVERRIDE_FIELDS) {
      const value = readDottedPath(overrideSpec, dottedPath);
      if (value === undefined) continue;
      warnings.push({
        specialist: name,
        field: dottedPath,
        source,
        severity: source === 'global' ? 'strip' : 'warn',
        value,
      });
    }

    // 2. Apply allowed execution fields.
    const overrideExecution = (overrideSpec.execution ?? {}) as Record<string, unknown>;
    const baseExecution = (baseSpec.execution ?? {}) as Record<string, unknown>;
    for (const field of OVERRIDE_ALLOWED_EXECUTION_FIELDS) {
      if (!(field in overrideExecution)) continue;
      const overrideValue = overrideExecution[field];
      // null + global = "inherit base" (skip). null + repo-full-spec = explicit null (skip too).
      if (overrideValue === null || overrideValue === undefined) continue;
      baseExecution[field] = this.resolveOverrideValue(name, `specialist.execution.${field}`, overrideValue);
    }
    mergeExecutionExtensionOverrides({
      specialist: name,
      baseExecution,
      overrideExecution,
      resolveValue: (path, value) => this.resolveOverrideValue(name, `specialist.execution.${path}`, value),
    });
    baseSpec.execution = baseExecution;

    // 3. Apply allowed prompt fields.
    const overridePrompt = (overrideSpec.prompt ?? {}) as Record<string, unknown>;
    const basePrompt = (baseSpec.prompt ?? {}) as Record<string, unknown>;
    for (const field of OVERRIDE_ALLOWED_PROMPT_FIELDS) {
      if (!(field in overridePrompt)) continue;
      const overrideValue = overridePrompt[field];
      if (overrideValue === null || overrideValue === undefined) continue;
      basePrompt[field] = this.resolveOverrideValue(name, `specialist.prompt.${field}`, overrideValue);
    }
    baseSpec.prompt = basePrompt;

    // 4. Apply allowed stall_detection fields.
    const overrideStallDetection = (overrideSpec.stall_detection ?? {}) as Record<string, unknown>;
    const baseStallDetection = (baseSpec.stall_detection ?? {}) as Record<string, unknown>;
    for (const path of OVERRIDE_ALLOWED_STALL_DETECTION_PATHS) {
      const overrideValue = readDottedPath(overrideStallDetection, path);
      if (overrideValue === null || overrideValue === undefined) continue;
      writeDottedPath(baseStallDetection, path, this.resolveOverrideValue(name, `specialist.stall_detection.${path}`, overrideValue));
    }
    if (Object.keys(baseStallDetection).length > 0) {
      baseSpec.stall_detection = baseStallDetection;
    }

    // 5. Apply allowed top-level fields.
    for (const field of OVERRIDE_ALLOWED_TOP_FIELDS) {
      if (!(field in overrideSpec)) continue;
      const overrideValue = overrideSpec[field];
      if (overrideValue === null || overrideValue === undefined) continue;
      baseSpec[field] = this.resolveOverrideValue(name, `specialist.${field}`, overrideValue);
    }

    // 6. skills.paths: append + dedup. Other skills.* fields stay base.
    const overrideSkills = (overrideSpec.skills ?? {}) as Record<string, unknown>;
    const overridePaths = Array.isArray(overrideSkills.paths) ? (overrideSkills.paths as string[]) : null;
    if (overridePaths && overridePaths.length) {
      const baseSkills = (baseSpec.skills ?? {}) as Record<string, unknown>;
      const basePaths = Array.isArray(baseSkills.paths) ? (baseSkills.paths as string[]) : [];
      const seen = new Set<string>();
      const merged: string[] = [];
      for (const p of [...basePaths, ...overridePaths]) {
        if (seen.has(p)) continue;
        seen.add(p);
        merged.push(p);
      }
      baseSkills.paths = merged;
      baseSpec.skills = baseSkills;
    }

    // 7. mandatory_rules.template_sets: replace-or-inherit. Unlike skills.paths
    //    (append+dedup) and execution fields, the array REPLACES the lower-layer
    //    specialist-specific list — that is what makes `[]` a meaningful
    //    "select no specialist-specific sets" signal. `null` / undefined /
    //    missing means inherit (do not touch). `inline_rules` and
    //    `disable_default_globals` stay blocked (detected in step 1), so index
    //    required/default policy and inline rule text can never be reached
    //    through an override layer.
    //    Every merged element is validated kebab-case before it is written
    //    (security, unitAI-klo6k): the global layer is schema-checked at write
    //    time, but repo overlays are raw JSON, so the merge itself must reject
    //    malformed ids (incl. path traversal like `../../...`) instead of
    //    forwarding them to readMandatoryRuleSet. Invalid elements are dropped
    //    with a warning; valid siblings still apply.
    const overrideMandatoryRules = (overrideSpec.mandatory_rules ?? {}) as Record<string, unknown>;
    for (const field of OVERRIDE_ALLOWED_MANDATORY_RULES_FIELDS) {
      if (!(field in overrideMandatoryRules)) continue;
      const overrideValue = overrideMandatoryRules[field];
      // null + global = "inherit base" (skip). undefined/missing = absent.
      if (overrideValue === null || overrideValue === undefined) continue;
      if (!Array.isArray(overrideValue)) continue;
      const baseMandatoryRules = (baseSpec.mandatory_rules ?? {}) as Record<string, unknown>;
      const safeIds: string[] = [];
      for (const rawId of overrideValue) {
        if (typeof rawId === 'string' && /^[a-z][a-z0-9-]*$/.test(rawId)) {
          safeIds.push(rawId);
        } else {
          runtimeWarn('loader', `[specialists] mandatory_rules.template_sets: dropping invalid set id '${String(rawId)}' for '${name}' (must be kebab-case)`);
        }
      }
      baseMandatoryRules[field] = safeIds;
      baseSpec.mandatory_rules = baseMandatoryRules;
    }

    return warnings;
  }

  private resolveOverrideValue(name: string, fieldPath: string, value: unknown, isArrayEntry = false): unknown {
    if (Array.isArray(value)) {
      return value.map(entry => this.resolveOverrideValue(name, fieldPath, entry, true));
    }

    const resolution = resolvePresetReference(value, fieldPath, loadPresets({ baseDir: this.projectDir }), new Set(), { specialist: name, arrayEntry: isArrayEntry });
    if (resolution.presetName) emitPresetResolved(name, fieldPath, resolution.presetName, resolution.value, resolution.depth);
    return resolution.value;
  }

  /**
   * Build the merged spec for `name`. Single linear pass over the layers
   * (lowest → highest):
   *
   *   package canonical → ~/.config/specialists/user.json → ~/.specialists/user/<name>
   *     → repo .specialists/user/<name>
   *
   * findLayerHits returns hits ordered base-first. The home and repo layers are
   * full-spec files; only override-allowed fields propagate onto the base.
   * Does NOT throw on null model; caller (get) enforces the missing-model error.
   */
  private async buildMergedSpec(name: string): Promise<MergeOutcome | null> {
    const hits = this.findLayerHits(name);
    if (hits.length === 0) return null;

    // A same-named repo definition wins over the home definition. Warn naming
    // both paths instead of silently shadowing (pi skill rule).
    //
    // One case is NOT a shadow: several repos reach the home layer through a symlink
    // (`<repo>/.specialists/user -> ~/.specialists/user`), so both layers hold the SAME file.
    // Warning there would be noise about nothing, on every `sp list`. Compare real paths, not
    // the lexical ones the scan dirs were built from.
    const homeHit = hits.find(h => h.dir.scope === 'home');
    const repoHit = hits.find(h => h.dir.scope === 'user');
    if (homeHit && repoHit && realpathOr(repoHit.resolved.filePath) !== realpathOr(homeHit.resolved.filePath)) {
      runtimeWarn('loader', `[specialists] warning: '${name}' resolved from repo '${repoHit.resolved.filePath}' shadows home '${homeHit.resolved.filePath}'`);
    }

    // Layer 1: package canonical (always lowest hit; full spec).
    const baseHit = hits[0];
    const baseContent = await readFile(baseHit.resolved.filePath, 'utf-8');
    const base = await parseSpecialist(this.toJson(baseContent, baseHit.resolved.deprecatedYaml));
    if (baseHit.resolved.deprecatedYaml) {
      runtimeWarn('loader', `[specialists] DEPRECATED: YAML specialist config detected at ${baseHit.resolved.filePath}. Please migrate to .specialist.json`);
    }
    this.resolveCanonicalPresetReferences(name, base);

    const warnings: BlockedFieldWarning[] = [];

    // Layer 2: global ~/.config/specialists/user.json (sparse, override-allowed fields only).
    const globalLocation = getGlobalUserConfigPath();
    const globalConfig = globalLocation.exists ? readGlobalUserConfig(globalLocation) : null;
    const globalOverride = globalConfig?.[name];
    if (globalOverride) {
      warnings.push(
        ...this.applyOverrideFields(
          name,
          base,
          { specialist: globalOverride } as Record<string, unknown>,
          'global',
        ),
      );
    }

    // Layer 3+4: home ~/.specialists/user/<name> then repo .specialists/user/<name>
    // (full spec files; only allowed fields propagate, highest layer wins).
    for (const hit of hits.slice(1)) {
      const content = await readFile(hit.resolved.filePath, 'utf-8');
      let overrideRaw: unknown;
      try {
        overrideRaw = JSON.parse(this.toJson(content, hit.resolved.deprecatedYaml));
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        runtimeWarn('loader', `[specialists] skipping override ${hit.resolved.filePath}: ${msg}`);
        continue;
      }
      if (hit.resolved.deprecatedYaml) {
        runtimeWarn('loader', `[specialists] DEPRECATED: YAML specialist config detected at ${hit.resolved.filePath}. Please migrate to .specialist.json`);
      }
      warnings.push(
        ...this.applyOverrideFields(name, base, overrideRaw as Record<string, unknown>, 'user'),
      );
    }

    // Layer 5 (SPECIALISTS-4442): the operator's Claude Code allow list, applied AFTER every
    // other layer and authoritative both ways for exactly two fields. This is the documented
    // precedence exception: a repository layer may write `execution.claude_bridge` and
    // `execution.model` (both are override-allowed), but consent for a subscription-billed route
    // is not repository content, so the block wins for the two fields it names.
    const executionRecord = (base.specialist.execution ?? {}) as Record<string, unknown>;
    const claudeBridgeDecision = resolveClaudeBridgeRoute(name, executionRecord, readClaudeBridgeBlock());
    this.claudeBridgeDecisions.set(name, claudeBridgeDecision);
    if (claudeBridgeDecision.source === 'block' && claudeBridgeDecision.reason === 'listed') {
      executionRecord.claude_bridge = true;
      executionRecord.model = claudeBridgeDecision.model;
      base.specialist.execution = executionRecord as typeof base.specialist.execution;
    } else if (claudeBridgeDecision.source === 'block') {
      // Unlisted (authoritative both ways) or a malformed block that names this Specialist:
      // either way the route is off here, so a repo/home flag cannot keep it on.
      if (executionRecord.claude_bridge === true || claudeBridgeDecision.reason === 'listed_model_mismatch') {
        executionRecord.claude_bridge = false;
        base.specialist.execution = executionRecord as typeof base.specialist.execution;
      }
    }
    for (const shadow of claudeBridgeDecision.shadowed) {
      const shadowKey = [claudeBridgeDecision.blockPath, name, shadow.field, JSON.stringify(shadow.layerValue), JSON.stringify(shadow.blockValue)].join('\u0000');
      if (warnedClaudeBridgeShadows.has(shadowKey)) continue;
      warnedClaudeBridgeShadows.add(shadowKey);
      runtimeWarn('loader', `[specialists] claude_bridge allow list in ${claudeBridgeDecision.blockPath} overrides '${name}' ${shadow.field}: layer value ${JSON.stringify(shadow.layerValue)} ignored, using ${JSON.stringify(shadow.blockValue)}`);
    }

    // The TOP layer (highest-priority hit) drives the SpecialistSummary scope/source.
    const top = hits[hits.length - 1];
    resolveSkillsPaths(base, baseHit.dir.path, this.projectDir);
    return {
      spec: base,
      topLayer: {
        scope: top.dir.scope,
        source: top.dir.source,
        filePath: top.resolved.filePath,
        deprecatedYaml: top.resolved.deprecatedYaml,
      },
      warnings,
    };
  }

  private resolveCanonicalPresetReferences(name: string, spec: Specialist): void {
    const execution = spec.specialist.execution as Record<string, unknown>;
    for (const field of OVERRIDE_ALLOWED_EXECUTION_FIELDS) {
      if (!(field in execution)) continue;
      const value = execution[field];
      if (value === null || value === undefined) continue;
      execution[field] = this.resolveOverrideValue(name, `specialist.execution.${field}`, value);
    }
    mergeExecutionExtensionOverrides({
      specialist: name,
      baseExecution: execution,
      overrideExecution: execution,
      resolveValue: (path, value) => this.resolveOverrideValue(name, `specialist.execution.${path}`, value),
    });
  }

  async list(category?: string): Promise<SpecialistSummary[]> {
    const results: SpecialistSummary[] = [];
    const seen = new Set<string>();

    for (const dir of this.getScanDirs()) {
      const files = await readdir(dir.path).catch(() => []);
      const specFiles = files
        .filter(f => f.endsWith('.specialist.json') || f.endsWith('.specialist.yaml'))
        .sort();
      for (const file of specFiles) {
        const specialistName = basename(file).replace(/\.specialist\.(json|yaml)$/, '');
        if (seen.has(specialistName)) continue;

        try {
          const merged = await this.buildMergedSpec(specialistName);
          if (!merged) continue;
          const { name, description, category: cat, version, updated } = merged.spec.specialist.metadata;
          if (seen.has(name)) continue;
          if (category && cat !== category) continue;
          seen.add(name);
          // Cache warnings for doctor.
          if (merged.warnings.length) this.blockedFieldWarnings.set(name, merged.warnings);
          results.push({
            name,
            description,
            category: cat,
            version,
            model: merged.spec.specialist.execution.model ?? '',
            permission_required: merged.spec.specialist.execution.permission_required,
            ...(merged.spec.specialist.execution.lease_waiver === true ? { lease_waiver: true as const } : {}),
            interactive: merged.spec.specialist.execution.interactive,
            thinking_level: merged.spec.specialist.execution.thinking_level,
            skills: merged.spec.specialist.skills?.paths ?? [],
            scripts: merged.spec.specialist.skills?.scripts ?? [],
            mandatoryRuleTemplateSets: merged.spec.specialist.mandatory_rules?.template_sets ?? [],
            scope: merged.topLayer.scope,
            source: merged.topLayer.source,
            filePath: merged.topLayer.filePath,
            updated,
            filestoWatch: merged.spec.specialist.validation?.files_to_watch,
            staleThresholdDays: merged.spec.specialist.validation?.stale_threshold_days,
            stallDetection: merged.spec.specialist.stall_detection ?? undefined,
          });
        } catch (e: unknown) {
          const reason = e instanceof Error ? e.message : String(e);
          runtimeWarn('loader', `[specialists] skipping ${file} (${specialistName}): ${reason}`);
        }
      }
    }
    // Deterministic output independent of filesystem enumeration order.
    results.sort((a, b) => a.name.localeCompare(b.name));
    return results;
  }

  async get(name: string, opts?: { modelOverride?: string }): Promise<Specialist> {
    if (this.cache.has(name)) return this.cache.get(name)!;

    const merged = await this.buildMergedSpec(name);
    if (!merged) throw new Error(`Specialist not found: ${name}`);

    // Cache warnings even if no model error — doctor consumes both paths.
    if (merged.warnings.length) this.blockedFieldWarnings.set(name, merged.warnings);

    // SPECIALISTS-4442: a listed Specialist that cannot resolve a bridged model is refused here,
    // where every runtime (host dispatch and retry, sp run, sp script) already loads the merged
    // spec. Never an inert run on another provider.
    const routeDecision = this.claudeBridgeDecisions.get(name);
    if (routeDecision?.reason === 'listed_model_mismatch') {
      throw new ClaudeBridgeRouteModelMismatchError(
        name,
        routeDecision.model,
        routeDecision.blockPath,
        routeDecision.blockError,
      );
    }

    const model = merged.spec.specialist.execution.model;
    if (model === null || model === undefined || model === '') {
      // SPECIALISTS-1867: an explicit --model/modelOverride satisfies the gate
      // (sp run --model on a package specialist whose base model is null).
      // The override-baked spec is NOT cached: a later plain get() must still
      // enforce the missing-model gate.
      const override = opts?.modelOverride?.trim();
      if (!override) {
        throw new SpecialistMissingModelError(name);
      }
      merged.spec.specialist.execution.model = override;
      return merged.spec;
    }

    this.cache.set(name, merged.spec);
    return merged.spec;
  }

  /**
   * Return the merged (effective) spec for `name`: package canonical + global
   * user.json + home ~/.specialists/user/ + repo overrides, in the same precedence as get().
   *
   * Unlike get(), does NOT enforce the "model must be set" gate — this method
   * exists precisely so tooling (sp view --raw, launchers, doctors) can inspect
   * the effective config even when it isn't yet runnable. Callers that need
   * runtime enforcement should still use get().
   *
   * Returns null if no layer holds a file for `name` (unknown name).
   */
  async getEffective(name: string): Promise<Specialist | null> {
    const merged = await this.buildMergedSpec(name);
    if (!merged) return null;
    if (merged.warnings.length) this.blockedFieldWarnings.set(name, merged.warnings);
    return merged.spec;
  }

  /**
   * Blocked-field warnings collected during the most recent list() or get() calls.
   * Returns all warnings when called without a name; filters to one specialist otherwise.
   */
  /**
   * `execution.extensions` of the package canonical layer only, before user.json and repo
   * overrides. Lets doctor tell a global `false` that disables a canonically enabled source
   * from one that toggles nothing (SPECIALISTS-52).
   */
  async getCanonicalExtensions(name: string): Promise<Record<string, boolean>> {
    const [baseHit] = this.findLayerHits(name);
    if (!baseHit) return {};
    const content = await readFile(baseHit.resolved.filePath, 'utf-8');
    const base = await parseSpecialist(this.toJson(content, baseHit.resolved.deprecatedYaml));
    return { ...(base.specialist.execution.extensions ?? {}) };
  }

  getBlockedFieldWarnings(name?: string): BlockedFieldWarning[] {
    if (name) return this.blockedFieldWarnings.get(name) ?? [];
    const all: BlockedFieldWarning[] = [];
    for (const warnings of this.blockedFieldWarnings.values()) all.push(...warnings);
    return all;
  }

  /**
   * The Claude Code route decision recorded for `name` by the most recent merge
   * (SPECIALISTS-4442). Undefined until `list()`, `get()` or `getEffective()` merged it. Doctor
   * reads it instead of re-deriving the precedence from the block.
   */
  getClaudeBridgeDecision(name: string): ClaudeBridgeRouteDecision | undefined {
    return this.claudeBridgeDecisions.get(name);
  }

  /** Resolution of the global user-config path. Returns null only if HOME is unset and XDG_CONFIG_HOME is empty. */
  getGlobalLayerPath(): GlobalUserConfigPath | null {
    try {
      return getGlobalUserConfigPath();
    } catch {
      return null;
    }
  }

  invalidateCache(name?: string): void {
    if (name) {
      this.cache.delete(name);
      this.blockedFieldWarnings.delete(name);
      this.claudeBridgeDecisions.delete(name);
    } else {
      this.cache.clear();
      this.blockedFieldWarnings.clear();
      this.claudeBridgeDecisions.clear();
    }
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────

// Keys that would traverse / mutate Object.prototype. Defense-in-depth even though
// callers currently pass static keys from BLOCKED_OVERRIDE_FIELDS — guard the walk
// in case user-controlled data ever reaches this helper. Also silences Semgrep
// rule javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.
const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Read-only walk used to detect blocked-field assignments in override layers.
// `part` is guarded by PROTOTYPE_POLLUTION_KEYS deny-list and a hasOwnProperty check above each
// indexed read. Current callers pass static keys from BLOCKED_OVERRIDE_FIELDS (constant strings,
// not user-controlled). Semgrep's prototype-pollution-loop rule fires on the AST shape regardless,
// so the indexed read carries an inline `nosemgrep:` waiver on the same line.
function mergeExecutionExtensionOverrides(options: {
  specialist: string;
  baseExecution: Record<string, unknown>;
  overrideExecution: Record<string, unknown>;
  resolveValue: (path: string, value: unknown) => unknown;
}): void {
  for (const path of OVERRIDE_ALLOWED_NESTED_EXECUTION_PATHS) {
    if (path !== 'extensions') continue;
    const overrideValue = readDottedPath(options.overrideExecution, path);
    if (!overrideValue || typeof overrideValue !== 'object' || Array.isArray(overrideValue)) continue;
    const baseValue = readDottedPath(options.baseExecution, path);
    const mergedExtensions = {
      ...(baseValue && typeof baseValue === 'object' && !Array.isArray(baseValue) ? baseValue as Record<string, unknown> : {}),
    };
    for (const [key, value] of Object.entries(overrideValue as Record<string, unknown>)) {
      if (value === null || value === undefined) continue;
      mergedExtensions[key] = options.resolveValue(`${path}.${key}`, value);
    }
    rejectNpmSourceCollisions(options.specialist, mergedExtensions);
    writeDottedPath(options.baseExecution, path, mergedExtensions);
  }
}

// npm package-name grammar (new-package rules): lowercase URL-safe chars, no leading `.`/`_`, max 214.
// Matching names are safe to embed verbatim in error messages: the character class admits no control
// characters, and the length cap bounds the message. Non-matching keys carry no usable identity and
// are skipped rather than rejected here — collision detection needs two provably-identical packages.
const NPM_NAME_RE = /^[a-z0-9][a-z0-9._~-]{0,213}$/;
const NPM_SCOPED_NAME_RE = /^@[a-z0-9][a-z0-9._~-]{0,212}\/[a-z0-9][a-z0-9._~-]{0,213}$/;

/** Extract the npm package identity from an enabled `npm:<name>[@<spec>]` source key, or null. */
export function parseNpmSourceName(key: string): string | null {
  if (!key.startsWith('npm:')) return null;
  const spec = key.slice('npm:'.length);
  let name: string;
  if (spec.startsWith('@')) {
    const slash = spec.indexOf('/');
    if (slash < 0) return null;
    const rest = spec.slice(slash + 1);
    const at = rest.indexOf('@');
    name = at < 0 ? spec : spec.slice(0, slash + 1 + at);
  } else {
    const at = spec.indexOf('@');
    name = at < 0 ? spec : spec.slice(0, at);
  }
  return name.length <= 214 && (name.startsWith('@') ? NPM_SCOPED_NAME_RE.test(name) : NPM_NAME_RE.test(name)) ? name : null;
}

/** Fail closed (unitAI-o1fs4): two distinct enabled specs for one npm package must not both forward to Pi. */
function rejectNpmSourceCollisions(specialist: string, extensions: Record<string, unknown>): void {
  const seen = new Map<string, string>();
  for (const [key, value] of Object.entries(extensions)) {
    if (value !== true) continue;
    const name = parseNpmSourceName(key);
    if (!name) continue;
    const existing = seen.get(name);
    if (existing !== undefined && existing !== key) {
      throw new SpecialistExtensionSourceCollisionError(specialist, name);
    }
    seen.set(name, key);
  }
}

export function readDottedPath(obj: Record<string, unknown>, dotted: string): unknown {
  const parts = dotted.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (PROTOTYPE_POLLUTION_KEYS.has(part)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part]; // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop
  }
  return cur;
}

function writeDottedPath(obj: Record<string, unknown>, dotted: string, value: unknown): void {
  const parts = dotted.split('.');
  const leaf = parts.pop();
  if (!leaf || PROTOTYPE_POLLUTION_KEYS.has(leaf)) return;

  let cur = obj;
  for (const part of parts) {
    if (PROTOTYPE_POLLUTION_KEYS.has(part)) return;
    const next = cur[part];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
      cur[part] = {};
    }
    cur = cur[part] as Record<string, unknown>;
  }
  cur[leaf] = value;
}

function emitPresetResolved(
  specialist: string,
  field: string,
  presetName: string,
  resolvedValue: unknown,
  depth: number,
): void {
  runtimeWarn('loader', JSON.stringify({
    event: 'preset_resolved',
    specialist,
    field,
    preset_name: presetName,
    resolved_value: resolvedValue,
    depth,
  }));
}

function resolveSkillsPaths(spec: Specialist, fileDir: string, consumerRoot: string): void {
  const rawPaths = spec.specialist.skills?.paths;
  if (!rawPaths?.length) return;
  // Shared seam (unitAI-jndsb.11): `~/` -> home, `./` -> manifest dir, bare
  // logical names -> exactly one consumer project-pack <root>/.xtrm/skills/
  // <pack>/<skill>/ dir (or the global-default candidate), all others verbatim.
  const resolved = rawPaths.map(p => resolveSkillPath(p, { consumerRoot, fileDir }));
  (spec.specialist.skills as Record<string, unknown>).paths = resolved;
}
