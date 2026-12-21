/**
 * NativeActivationHost — hosts a real Specialist on an in-process Pi `AgentSession`.
 *
 * This is the shared runtime seam. The Pi extension and the Claude Code MCP server are
 * both frontends over this class; neither invokes the legacy `sp run` CLI, and a future
 * Chain scheduler can call `start()` with a synthetic request because nothing here depends
 * on TUI state.
 *
 * WRITERS ARE ADMITTED, and the lease is wired. This paragraph used to say the opposite and
 * was left behind when the wiring landed — the exact drift this epic kept finding elsewhere,
 * so it is worth being precise about what is and is not true now:
 *   - A `MEDIUM` or `HIGH` tier resolves to `access: 'write'` and MUST acquire the workspace
 *     lease before an AgentSession exists; a denied lease is a refusal, not a warning.
 *   - `admitToolCall` re-checks the lease on every mutating tool call, and `guarded-tools.ts`
 *     wraps pi's four mutating builtins so a refusal comes back as a tool RESULT.
 *   - `releaseIfWriter` releases on SETTLE (`agent_settled`), on COMPLETION and on
 *     DISPOSAL, and converts a throwing release into `lease_uncertain` evidence rather than
 *     a silent success. A writer therefore holds its workspace for the duration of its turn
 *     and no longer. `resume()` RE-ACQUIRES the lease, and that acquisition can be REFUSED:
 *     when another writer already holds the workspace the resume fails with `lease_denied`
 *     naming the holder. A settled writer is resumable, not lease-holding — a caller must not
 *     read "the activation is settled" as "the workspace is still mine".
 *   - A read tier with `execution.lease_waiver: true` is provisioned an isolated per-Issue
 *     worktree and acquires its lease like a writer. The one-writer invariant holds per
 *     workspace: no other activation ever uses that worktree. This is how self-sampling
 *     observers (watchers, durable monitors) run bash without contending with writers —
 *     never by bypassing admission, which the guard carve-out alone may do because bwrap
 *     proves harmlessness per call and raw bash cannot.
 *   The lease guards the LLM TOOL PATH ONLY. `pi.exec` and `AgentSession.executeBash` do not
 *   fire the tool_call handler (`unitAI-rrdnt.6`, unclosed), so a child reaching the
 *   filesystem that way is not fenced. Do not describe writers as "fenced" without that
 *   qualifier.
 *   - No model picker.
 *
 * The interaction protocol and the Fleet DO exist: see `./interaction.ts`, `./ask-tool.ts`
 * and `./registry.ts`.
 *
 * Session lifetime deliberately exceeds turn lifetime: reaching `agent_settled` makes a
 * Specialist *waiting and resumable*, never disposed. Disposal is an explicit act.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { contractToMarkdown } from './contract-markdown.js';
import { existsSync } from 'node:fs';
import {
  ClaudeBridgeRouteModelMismatchError,
  SpecialistLoader,
  parseNpmSourceName,
  STALL_DETECTION_DEFAULTS,
  type StallDetectionConfig,
} from '../specialist/loader.js';
import { buildSystemPrompt } from '../specialist/system-prompt.js';
import { renderTaskPrompt } from '../specialist/task-prompt.js';
import {
  validateBeforeRun,
  classifyFallbackError,
  resolveOutputContractSchema,
  runScript,
  findRequiredPreScriptFailure,
  formatRequiredPreScriptFailure,
  scriptDisplayName,
  formatScriptOutput,
  createReviewerDiffAppendHook,
} from '../specialist/runner.js';
import {
  resolveRuntimeToolContract,
  resolveCuratedExtensionPaths,
  resolveExecutionExtensionSelection,
  deduplicateExtensionSources,
  resolveGlobalNodeModulesDirs,
  resolvePiVersion,
  claudeBridgeUnavailableNote,
  resolveClaudeBridgeExtensionPath,
  BUILTIN_CODEMODE_EXTENSION,
} from '../pi/session.js';
import {
  CLAUDE_BRIDGE_PROVIDER,
  bridgedFallbackSkipEvent,
  claudeBridgeExtensionProviders,
  claudeBridgeOffSwitches,
  claudeBridgeRouteEnabled,
  isBridgedModel,
  normalizeClaudeBridgeOverride,
  operatorClaudeBridgeEnabled,
} from '../pi/claude-bridge.js';
import { getPermissionGuardExtensionPath } from '../pi/permission-guard-extension.js';
import {
  resolveAgentLaunchEnv,
  shimBinDir,
  specialistHolderName,
  warnIdentityEnv,
  type IdentityEnvRun,
} from '../pi/identity-env.js';
import { hasActivationEnv, pythonKernelEnvOverlay } from './activation-bash-env.js';
import {
  loadPythonKernelFactory,
  resolvePiExtensionsPythonKernelPath,
  type LoadedPythonKernel,
} from '../pi/python-kernel-extension.js';
import { bridgeGitBlockOmitted, scopeBridgedChildEnv } from './bridge-child-env.js';
import {
  bridgedDispatcherEnv,
  dispatcherEnvOverlay,
  resolveRequestDispatcher,
  sanitizeDispatcherValue,
} from './dispatcher-identity.js';
import { formatResolvedToolContract, withDiscoveredExtensionTools, type ResolvedToolContract } from '../specialist/resolved-tool-contract.js';

/**
 * Tools that spawn a child process from the HOST environment, which the activation's own
 * identity does not reach (SPECIALISTS-4456 channel, SPECIALISTS-4487 fix). Named here rather
 * than in a comment so a dispatch can say so out loud: a contract that grants one of these
 * lets the activation act as whoever dispatched it, from a tool the identity hook cannot see.
 */
const HOST_ENV_SPAWNING_TOOLS = ['python'] as const;

/** Extension-factory registration name for the inline python-kernel (SPECIALISTS-4487). */
const PYTHON_KERNEL_FACTORY_NAME = 'python-kernel';

/** The granted tools whose child processes the activation's identity cannot reach. */
export function uncoveredHostEnvSpawns(toolsList: readonly string[]): string[] {
  return HOST_ENV_SPAWNING_TOOLS.filter((tool) => toolsList.includes(tool));
}

import { resolveModelChain } from '../specialist/model-chain.js';
import { selectModelByScrutiny, type ScrutinySelection } from '../specialist/model-by-scrutiny.js';
import { extractPurposeExcerpt, extractSections } from './contract-sections.js';
import {
  defaultKindForOutputType,
  INLINE_ISSUE_KINDS,
  INLINE_PARENT_TERMINAL_STATES,
  openWorkItemBoundary,
  selectWorkItemStore,
  type EpicAncestor,
  type ResolvedContextView,
  type SpecialistWorkItemBoundary,
  type WorkItemView,
} from './workitem-store.js';
import { compileStepContract, type StepContract } from './step-contract.js';
import { renderContextRefsSection } from './context-refs-section.js';
import { validateContractText } from './contract-sections.js';
import { InteractionTransport, type InteractionMessage, type PendingAsk } from './interaction.js';
import { createPeerDelivery } from './peer-bridge.js';
import { PeerAdapter, type TransportForensicEvent } from './transport/peer-adapter.js';
import {
  acquire as acquireLease,
  admitToolCall,
  provisionFixRoundWorkspace,
  provisionWriterWorkspace,
  release as releaseLease,
  removeWriterWorkspace,
  workspaceIdentityFor,
  type ProvisionedWorkspace,
} from './workspace-lease.js';
import { createGuardedTools } from './guarded-tools.js';
import { createAskFn, createAskTools, ASK_TOOL, ESCALATE_TOOL, type AskToolContext } from './ask-tool.js';
import { createFixRoundTools, FIX_ROUND_HARD_MAX, FIX_ROUND_TOOL, resolvePrMarkerIssue } from './fix-round.js';
import { startControlServer, type ControlServerHandle } from './control/server.js';
import type { ControlHostMeta } from './control/protocol.js';
import { loadPiSdk, type PiSdk, type PiAgentSessionLike, type PiAgentSessionEvent, type PiModelRuntimeLike, type PiResourceLoaderLike } from './pi-sdk.js';
import { nativeSessionTokenUsage, nativeEventTokenUsage, isNativeUsageEvent, accumulateTokenUsage, captureNativeSessionStats, resultContent } from '../specialist/native-activation-observability.js';
import { SESSION_STATS_TIMEOUT_MS } from '../specialist/session-metrics-contract.js';
import {
  createGateModelRuntime,
  validateModelAvailable,
  type ModelGateOptions,
  type ModelGateResult,
  type PiModelDescriptor,
} from './model-gate.js';
import { FleetRegistry, RESUMABLE_STATES, RETRYABLE_STATES, nextAttemptId, type ActivationRecord } from './registry.js';
import {
  deltaReviewPrompt,
  FAMILY_BUSY_STATES,
  FAMILY_RESUMABLE_STATES,
  matchingFamilyActivations,
  normalizeHeadSha,
  normalizePrRef,
  PR_REVIEWER_SPECIALIST,
  reviewFamilyKey,
  type ReviewDispatchOutcome,
  type ReviewIssueContext,
  type ReviewRequest,
} from './pr-review-family.js';
import { publishSettlement, republishPendingSettlements, type SettlementSubject } from './settlement-publication.js';
import { createFileSettlementStore, type SettlementStore } from './settlement-store.js';
import { join } from 'node:path';
import { createXtHostBudgetGate, hostBudgetOutcome, type HostBudgetGate } from './host-budget.js';
import { countInProcessActivations, createFileLiveAgentsReporter, type LiveAgentsReporter } from './live-agents-report.js';
import { installRuntimeDiagnosticsFileSink, runtimeWarn } from '../utils/runtime-diagnostics.js';
import { NULL_AUTHORITY_WRITER, type AuthorityWriter } from './authority-store.js';
import {
  DispatchRejectedError,
  type ActivationHandle,
  type ActivationId,
  type ActivationRequest,
  type ActivationResult,
  type ActivationSnapshot,
  type ActivationState,
  type ActivationTokenUsage,
  type AttemptId,
  type FixRoundPlacement,
  type LiveActivationStats,
  THINKING_LEVELS,
  type WorkspaceAccess,
  type WorkspaceIdentity,
} from './types.js';

/**
 * How long a stop waits for `abort()` before disposing anyway.
 *
 * `abort()` resolves when the session reaches idle, and any in-flight work that never
 * returns holds it open. The pending ask — a tool call awaiting an answer that may never
 * come — is the case that happened (a stop sat in `stopping` for ~3h). Cancelling the asks
 * removes that cause; this bound is the guarantee that no other one can hold a stop open.
 */
export const STOP_ABORT_TIMEOUT_MS = 10_000;

/** What a stop did on the way to disposal. */
export interface ActivationStopOutcome {
  /** Asks cancelled so the blocked child could be aborted; empty when none were pending. */
  cancelledAskIds: string[];
  /** `abort()` exceeded the stop bound; disposal proceeded without it. */
  abortTimedOut: boolean;
}

const TOKEN_USAGE_KEYS = [
  'input_tokens',
  'output_tokens',
  'cache_creation_tokens',
  'cache_read_tokens',
  'reasoning_tokens',
  'tool_tokens',
  'total_tokens',
] as const;

/**
 * Latest spend counts carried by a session event, if any.
 *
 * Pi session events carry usage nested as event.message (role=assistant) -> message.usage
 * with short keys; that shape is read by nativeSessionTokenUsage() in
 * native-activation-observability.ts, which is the canonical reader — this function reuses
 * it and only maps the result onto ActivationTokenUsage. Keep the two paired: a shape
 * change must land in the canonical reader, never in a second reader here.
 */
function extractTokenUsage(event: PiAgentSessionEvent): ActivationTokenUsage | undefined {
  // The ONE rule for which events carry usage (`message_end`, `compaction_end`), shared with
  // the forensic sink's projection so the two native accumulators cannot disagree (F1).
  const nested = nativeEventTokenUsage(event);
  if (nested) {
    // Provenance and the derived-total label are carried, not stripped: the live snapshot must
    // be able to say whether a number is Pi's report, and the durable timeline row already can.
    // Stripping `usage_source` here was the asymmetry the seconder gate flagged.
    return nested;
  }
  const candidates = [event.token_usage, event.tokenUsage, event.usage];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as Record<string, unknown>;
    const usage: ActivationTokenUsage = {};
    for (const key of TOKEN_USAGE_KEYS) {
      const value = record[key];
      if (typeof value === 'number' && Number.isFinite(value)) usage[key] = value;
    }
    if (Object.keys(usage).length > 0) return usage;
  }
  return undefined;
}

/** Permission tiers that can mutate the workspace. Derived from the resolved grant. */
const WRITE_TIERS = new Set(['MEDIUM', 'HIGH']);

/**
 * Poll cadence for the tool_duration checker (SPECIALISTS-102). A cadence, not a
 * threshold: the threshold stays STALL_DETECTION_DEFAULTS.tool_duration_warn_ms.
 * Mirrors the legacy 10s stall-watchdog tick (supervisor.ts).
 */
const TOOL_DURATION_CHECK_INTERVAL_MS = 10_000;

/**
 * Statuses an `xtrm-background` result uses for work that is still in flight: a started command
 * (`running`) and an armed monitor (`armed`, which wakes the session per matching line).
 */
const LIVE_BACKGROUND_STATUSES = new Set(['running', 'armed', 'started']);

/**
 * Statuses that mean the task or monitor is over. `timed_out` is the extension's own kill at
 * `timeout_ms`, so reaching it also proves the child is gone.
 */
const TERMINAL_BACKGROUND_STATUSES = new Set(['completed', 'failed', 'stopped', 'expired', 'timed_out', 'killed']);

/**
 * Fail-closed ceiling for a task whose liveness cannot be probed (SPECIALISTS-4320).
 * `xtrm-background` reports `task_id` but no pid, so the host cannot ask the OS; it proves the
 * task ended through the extension's own exit notification. If that notification never reaches
 * the session (extension gone, delivery dropped) the record must still expire, or a lease would
 * be held forever on evidence nobody can re-check. Two hours is the extension's maximum task
 * timeout plus its kill grace; past that a task cannot still be running.
 */
const BACKGROUND_TASK_MAX_HOLD_MS = 2 * 60 * 60 * 1000 + 60_000;

/**
 * One background task an activation started, with whatever can prove it is still alive.
 * `pid` comes from the retired text contract; `deadlineMs` is the notification-plus-ceiling
 * model used by `xtrm-background`, which reports an id but never a pid.
 */
interface BackgroundTaskRef {
  /** Identity the extension reported (`task_id`) or `pid:<n>` for the legacy contract. */
  id: string;
  label: string;
  pid?: number;
  deadlineMs?: number;
  /** False once a stop result or an exit notification retires the record. */
  live: boolean;
}

/**
 * Legacy-faithful threshold normalization (Target 2, PR #387 review).
 *
 * Legacy spreads the configured value straight through (`{...DEFAULTS,
 * ...opts.stallDetection}`), so 0 and negatives are honoured as-is (the schema
 * permits 0; `elapsed > 0` still gates the warn). This matches that: every finite
 * number passes through INCLUDING 0 and negatives. Non-finite values
 * (NaN/Infinity/non-number) fall back to undefined so the caller applies the
 * shared default — legacy would never warn on those (comparisons are false),
 * native warns per default instead. Garbage-in divergence, documented here
 * rather than silently clamped.
 */
function normalizeToolDurationWarnMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * One value interpolated into a one-line durable evidence note (SPECIALISTS-4510).
 *
 * Control characters are stripped and the value is bounded, so no caller-supplied value can
 * forge a second line in the note; absent becomes the caller's fallback word, never an empty
 * gap that reads as a known-but-blank value.
 */
function evidenceValue(value: unknown, fallback: string): string {
  return sanitizeDispatcherValue(value) ?? fallback;
}

/**
 * Journal the `decision` entry an explicit model override owes the Issue (SPECIALISTS-4542).
 * Best effort: a journal that cannot be written warns and never fails the dispatch or retry.
 */
async function journalModelOverrideDecision(
  workItems: SpecialistWorkItemBoundary,
  entry: {
    issueRef: string;
    participantId: string | undefined;
    activationId: string;
    specialist: string;
    override: string;
    requestedBy: string | undefined;
    /** The model the override replaced, and where that model came from. */
    replacedModel: { source: string; model: string | undefined };
    on: 'dispatch' | 'retry';
  },
): Promise<void> {
  try {
    await workItems.journal(entry.issueRef, 'decision', {
      ...(entry.participantId ? { participantId: entry.participantId } : {}),
      activationId: entry.activationId,
      summary:
        `model_override (${entry.on}): activation ${entry.activationId} of ${evidenceValue(entry.specialist, 'unknown')} `
        + `runs on ${evidenceValue(entry.override, 'unknown')} by explicit override`
        + `, not ${evidenceValue(entry.replacedModel.model, 'unset')} (${entry.replacedModel.source})`
        + `; requested_by=${evidenceValue(entry.requestedBy, 'unknown')}`,
    });
  } catch (error) {
    runtimeWarn(
      'model-by-scrutiny',
      `could not journal the model_override decision on ${entry.issueRef}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** One in-flight tool call watched for over-threshold duration, per activation. */
interface ToolDurationWatch {
  tool: string;
  toolCallId?: string;
  startMs: number;
  warned: boolean;
  timer: ReturnType<typeof setInterval>;
}

/**
 * Pi's own non-local extension source prefixes. The legacy CLI passes these straight to
 * `-e` and pi's package manager fetches them; the in-process `DefaultResourceLoader` takes
 * filesystem paths only, so they are reported and skipped rather than resolved as a
 * relative path that cannot exist.
 *
 * `npm:` is the one non-local family this path CAN honour, by resolving the already-installed
 * package under the same global node_modules `resolveCuratedExtensionPaths` reads — see
 * `resolveNpmExtensionSource`. Without that, every `npm:` source a specialist enables is
 * silently absent under native dispatch while the legacy CLI still loads it
 * (unitAI-rx1bu: `npm:pi-ast-grep`, enabled for every specialist in the global user config).
 */
const NON_LOCAL_EXTENSION_PREFIXES = ['npm:', 'git:', 'github:', 'http:', 'https:', 'ssh:'];

/**
 * True when an extension source cannot be handed to pi's in-process resource loader as a
 * path, and must instead be resolved by the pi CLI itself.
 *
 * Exported so the native/legacy parity harness can express the one extension divergence that
 * is real as a CHECKED shape (`native == legacy minus non-local sources`) instead of skipping
 * the field entirely — a whole-field skip also hides a divergence in the sources both runtimes
 * CAN load (XTRM-84 section 5).
 *
 * "Non-local" is not the same as "unloadable" here: an `npm:<pkg>` source is resolvable to
 * the installed package directory by `resolveNpmExtensionSource`, and a `git:<spec>` source
 * is resolvable to pi's checkout cache by `resolveGitExtensionSource`, so the native path
 * loads either rather than skipping it. Only the sources with no local form (`http:`,
 * `https:`, `ssh:`, a `git:` spec with no checkout, and an `npm:` package that is not
 * installed) are reported and skipped.
 */
export function isNonLocalExtensionSource(source: string): boolean {
  return NON_LOCAL_EXTENSION_PREFIXES.some((prefix) => source.startsWith(prefix));
}

/**
 * Resolve a declared `npm:<pkg>[@<spec>]` source to the installed package directory.
 *
 * Returns null unless the package is installed with a readable manifest, so a missing
 * package still takes the reported-and-skipped path instead of being handed to the loader
 * as a path that cannot exist. The spec/version is ignored on purpose: the loader wants a
 * directory, and package pinning is the catalog layer's job, not this one's.
 *
 * Injectable so tests can pin the node_modules root instead of inheriting whatever the
 * machine has installed (the same discipline `resolveCuratedExtensionPaths` follows).
 */
export interface ExtensionSourceResolutionEnv {
  globalNodeModulesDirs: () => string[];
  manifestExists: (packagePath: string) => boolean;
  /**
   * pi's agent directory (`sdk.getAgentDir()` in production, fixture-pinned in tests).
   * The `git:` checkout cache lives under `<agentDir>/git/<spec>`; pi itself maintains
   * it, so resolution joins under it and never hardcodes `$HOME` or invents a second cache.
   * Optional so existing callers that only resolve `npm:` keep working; absent means
   * `git:` sources cannot resolve and take the skip path.
   */
  piAgentDir?: () => string | undefined;
}

export const defaultExtensionSourceResolutionEnv: ExtensionSourceResolutionEnv = {
  globalNodeModulesDirs: resolveGlobalNodeModulesDirs,
  manifestExists: (packagePath) => existsSync(join(packagePath, 'package.json')),
  piAgentDir: () => undefined,
};

export function resolveNpmExtensionSource(
  source: string,
  env: ExtensionSourceResolutionEnv = defaultExtensionSourceResolutionEnv,
): string | null {
  const packageName = parseNpmSourceName(source);
  if (!packageName) return null;
  // First root that actually holds the package, not merely the first root that exists.
  return env.globalNodeModulesDirs()
    .map(root => join(root, packageName))
    .find(env.manifestExists) ?? null;
}

/**
 * Resolve a declared `git:<spec>` or `github:<owner>/<repo>` source to pi's checkout cache.
 *
 * The mapping is the spec minus the scheme, joined under the agent directory pi itself
 * maintains: `git:github.com/alonw0/pi-claude-link` → `<agentDir>/git/github.com/alonw0/pi-claude-link`
 * (unitAI-1pqtl.3, same shape as the `npm:` fix in unitAI-rx1bu).
 *
 * Returns null unless the checkout exists with a readable manifest, so an absent or broken
 * checkout takes the reported-and-skipped path rather than a path that cannot load.
 * Read-only and offline: no clone, no fetch, no network, no writes.
 *
 * Injectable via `ExtensionSourceResolutionEnv.piAgentDir` so tests pin a fixture root
 * instead of reading the machine's real cache.
 */
export function resolveGitExtensionSource(
  source: string,
  env: ExtensionSourceResolutionEnv = defaultExtensionSourceResolutionEnv,
): string | null {
  const spec = gitCacheSpecForSource(source);
  if (!spec) return null;
  const agentDir = env.piAgentDir?.();
  if (!agentDir) return null;
  const checkoutPath = join(agentDir, 'git', spec);
  return env.manifestExists(checkoutPath) ? checkoutPath : null;
}

/**
 * Map a declared remote source to its pi checkout-cache spec (`<agentDir>/git/<spec>`),
 * or null when the source has no cache form. `git:<spec>` maps verbatim; the `github:`
 * shorthand (SPECIALISTS-3599) maps `github:<owner>/<repo>[@<ref>]` to
 * `github.com/<owner>/<repo>` — pi's cache layout has no `@<ref>` directory component
 * (the ref is reconciled inside the checkout), so the ref is stripped for the join.
 * Malformed shorthand (not exactly owner/repo) and cache-escaping specs never resolve.
 */
export function gitCacheSpecForSource(source: string): string | null {
  if (source.startsWith('github:')) {
    const rest = source.slice('github:'.length);
    const match = /^([^/\s]+)\/([^/\s@]+)(?:@\S+)?$/.exec(rest);
    if (!match) return null;
    const owner = match[1];
    const repo = match[2];
    if (owner === '..' || repo === '..' || rest.includes('..')) return null;
    return `github.com/${owner}/${repo}`;
  }
  if (!source.startsWith('git:')) return null;
  const spec = source.slice('git:'.length);
  if (!spec) return null;
  // Never let a crafted spec escape the cache root (`git:../evil`, absolute paths).
  if (spec.includes('..') || spec.startsWith('/') || spec.startsWith('\\')) return null;
  return spec;
}

/**
 * Registry labels expected for the remote sources that resolved (unitAI-1pqtl.3, A′).
 *
 * Pure derivation from the declared set: a `git:<spec>` source that resolved (present in
 * declared, absent from skipped) is expected to label its tools with the declared spec
 * verbatim — measured against the real pi SDK (`git:github.com/alonw0/pi-claude-link` →
 * `git:github.com/alonw0/pi-claude-link`). Unresolved specs contribute nothing, and
 * non-`git:` sources never contribute: attribution covers exactly what this activation
 * resolved, so a `git:` label for an undeclared spec stays refused by construction.
 */
export function expectedRemoteExtensionLabels(
  declaredSources: readonly string[],
  skippedSources: readonly string[],
): string[] {
  const skipped = new Set(skippedSources);
  const labels: string[] = [];
  for (const source of declaredSources) {
    if (skipped.has(source)) continue;
    if (source.startsWith('git:')) {
      labels.push(source);
    } else if (source.startsWith('github:')) {
      // Pi labels path-loaded cache tools from the cache path
      // (`git:github.com/<owner>/<repo>`, ref-free); the declared verbatim
      // form is included too. Both derive solely from a declared, resolved
      // `github:` source — attribution stays bound to the declared set
      // (SPECIALISTS-3599).
      const cacheSpec = gitCacheSpecForSource(source);
      if (cacheSpec) labels.push(`git:${cacheSpec}`, source);
    }
  }
  return [...new Set(labels)];
}

/**
 * Message for a declared source the native path cannot load.
 *
 * Names the source AND the remedy, not merely the fact of skipping: the operator enabled
 * the source, so the message must say how to make it load (install it with pi so a local
 * form exists) or that removing the enablement stops the warning.
 */
export function formatSkippedExtensionSourceMessage(source: string): string {
  return (
    `[specialists] native activation: extension source '${source}' has no local checkout; ` +
    'the in-process resource loader cannot load it, so it is not injected. ' +
    'To load it, install it with pi so a local checkout exists, or remove the enablement.\n'
  );
}

/**
 * Split declared `execution.extensions` sources into the ones the in-process resource
 * loader can take and the ones it cannot. Local paths pass through untouched; `npm:`
 * sources are resolved to their installed directory when possible; `git:` sources and
 * the `github:` shorthand are resolved to pi's checkout cache (`<agentDir>/git/<spec>`)
 * when the checkout exists; everything else non-local (`http:`, `https:`, `ssh:`,
 * uninstalled `npm:`, `git:`/`github:` with no checkout) is skipped.
 */
export function resolveDeclaredExtensionSources(
  sources: readonly string[],
  env: ExtensionSourceResolutionEnv = defaultExtensionSourceResolutionEnv,
): { local: string[]; skipped: string[] } {
  const local: string[] = [];
  const skipped: string[] = [];
  for (const source of sources) {
    if (!isNonLocalExtensionSource(source)) {
      local.push(source);
      continue;
    }
    const installed = resolveNpmExtensionSource(source, env);
    if (installed) {
      local.push(installed);
      continue;
    }
    const checkout = resolveGitExtensionSource(source, env);
    if (checkout) local.push(checkout);
    else skipped.push(source);
  }
  return { local, skipped };
}

/**
 * Sources whose provenance the discover-then-pin gate trusts (unitAI-1pqtl.2).
 *
 * The same trust rule the legacy CLI policy extension uses
 * (`config/pi-extensions/extension-tool-policy/index.mjs`): a tool whose registry entry
 * reports one of these sources was registered by extension code the operator enabled, not
 * by pi itself. Provenance ALONE does not prevent the collision — a shadowing name also
 * reports `cli` — so the builtin-collision refusal below is required as well.
 */
export const EXTENSION_CLASS_SOURCES: ReadonlySet<string> = new Set(['cli', 'extension', 'package', 'custom']);

/** Registry sources that mark a tool as pi's own builtin, never pinnable.
 *
 * Version-drift note (R3.4b, no code change): these sets are static. If a future pi labels
 * a first-party tool with a source string outside `{builtin, sdk}` / `{cli, extension,
 * package, custom}`, the gates misread it — a builtin-looking name could pin, or every
 * dynamic activation could refuse on baseline/provenance. If dynamic activations start
 * refusing after a pi upgrade with "baseline registry" or "non-extension provenance"
 * notes, look here first and compare `getAllTools()` source strings against these sets.
 */
export const BUILTIN_TOOL_SOURCES: ReadonlySet<string> = new Set(['builtin', 'sdk']);

/** An `npm:` source that was declared enabled but resolved to nothing. Refused, not skipped. */
export function unresolvableNpmSources(skipped: readonly string[]): string[] {
  return skipped.filter((source) => source.startsWith('npm:'));
}

/** The discover-then-pin verdict for one activation's dynamic sources. */
export interface DynamicExtensionDiscovery {
  /** Names safe to pin: extension-class provenance and no builtin collision. */
  pinned: string[];
  /** Discovered names refused because they collide with a builtin name. */
  refusedCollisions: string[];
  /** Discovered names refused because their provenance is not extension-class. */
  refusedProvenance: string[];
  /** Raw active names the discovery session enumerated (before filtering). */
  discoveredRaw: string[];
  /** Builtin names enumerated from a session with NO dynamic sources. */
  builtinNames: string[];
}

const EMPTY_DISCOVERY: DynamicExtensionDiscovery = {
  pinned: [],
  refusedCollisions: [],
  refusedProvenance: [],
  discoveredRaw: [],
  builtinNames: [],
};

function uniqueOrderedNames(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    ordered.push(value);
  }
  return ordered;
}

function provenanceOf(entry: { sourceInfo?: { source?: string }; source?: string }): string {
  return entry.sourceInfo?.source ?? entry.source ?? '';
}

/**
 * Enumerate pi's builtin tool names DYNAMICALLY, per pi version (unitAI-1pqtl.2).
 *
 * From a fenced session with NO dynamic sources via `getAllTools()` filtered to
 * `sourceInfo.source` in `{builtin, sdk}`. Uses `getAllTools()`, not the active set:
 * the default-active set enumerated only `bash/edit/read/write` while `getAllTools()`
 * also lists platform-gated names such as `powershell`. Never a static list (unitAI-34pyf
 * rejected that pattern for drift).
 *
 * VETO (SPECIALISTS-83): do NOT merge this enumeration into the discovery session below
 * and do NOT relocate it into a session that has the dynamic sources loaded. The baseline
 * must be enumerated with the dynamic sources ABSENT, because in a session with them
 * loaded a shadowed builtin appears ONCE carrying the extension's source (measured:
 * `getToolDefinition('write')` returns the extension's tool, source `cli`), so it fails
 * `BUILTIN_TOOL_SOURCES`, disappears from the baseline set — and a NON-GRANTED builtin
 * such as `write`/`edit`/`bash` for a READ_ONLY child then becomes pinnable. That is a
 * widening through the very path that exists to prevent it, and the unit doubles cannot
 * catch it because they hand-place registry entries. The veto holds REGARDLESS of test
 * results: a change of that shape must not be accepted even if every test passes.
 *
 * A session without `getAllTools` yields an empty set. That is safe ONLY when the
 * discovery registry is also unavailable (both-missing): with no provenance map every
 * discovered name falls to `refusedProvenance` and nothing can be pinned — "no baseline
 * ⇒ nothing attributable ⇒ nothing pinned" is a closed argument, not a hope. Refusing
 * there would break old SDKs for no security gain, so both-missing proceeds with no
 * widening and no refusal. The MIXED case (baseline unavailable while discovery IS
 * available) refuses inside `discoverDynamicExtensionTools` — that is where a colliding
 * name could otherwise be pinned. Do not "harden" this into a blanket refusal.
 */
export async function enumerateBuiltinToolNames(input: {
  sdk: PiSdk;
  cwd: string;
  agentDir: string;
  model: unknown;
}): Promise<string[]> {
  const loader = new input.sdk.DefaultResourceLoader({
    cwd: input.cwd,
    agentDir: input.agentDir,
    noSkills: true,
    additionalSkillPaths: [],
    noExtensions: true,
    additionalExtensionPaths: [],
    noContextFiles: true,
    noPromptTemplates: true,
    noThemes: true,
  });
  await loader.reload();
  const created = await input.sdk.createAgentSession({
    resourceLoader: loader,
    model: input.model,
    cwd: input.cwd,
    systemPrompt: 'builtin-enumeration (never prompted)',
  });
  try {
    const all = created.session.getAllTools?.() ?? [];
    return uniqueOrderedNames(
      all
        .filter((entry) => BUILTIN_TOOL_SOURCES.has(provenanceOf(entry)))
        .map((entry) => entry.name),
    );
  } finally {
    try { created.session.dispose(); } catch { /* disposal failures are recorded by absence */ }
  }
}

/**
 * Discover-then-pin enumeration (unitAI-1pqtl.2).
 *
 * Creates a fenced, never-prompted discovery session containing ONLY the resolved,
 * deduplicated, explicitly-enabled dynamic sources — no skills, no curated extensions, no
 * ambient discovery, no `customTools`; `noTools: 'builtin'`; `tools` OMITTED — enumerates
 * `getActiveToolNames()`, and splits the names into pinnable vs refused:
 * `pin-able = discovered MINUS builtin names`, with positive extension-class provenance
 * required for every pinned name. Both checks are required: a shadowing `write` also
 * reports `cli`, so provenance alone does not prevent the collision.
 *
 * Returns an empty verdict WITHOUT creating any session when there are no dynamic sources,
 * so existing behaviour is byte-identical for that path. Otherwise creates exactly one
 * builtin-enumeration session plus one discovery session, both disposed in `finally`.
 * Never prompted. No caching.
 *
 * Throws on discovery failure (including a silent-empty set: a non-existent extension path
 * yields an EMPTY set with NO error because `loader.reload()` does not throw). The caller
 * converts that into a fail-closed refusal before any model turn.
 */
export async function discoverDynamicExtensionTools(input: {
  sdk: PiSdk;
  cwd: string;
  agentDir: string;
  dynamicExtensions: readonly string[];
  model: unknown;
  /**
   * Reserved names the child will hold regardless of discovery (F1, R3.1): the base
   * contract's granted native tools PLUS its catalog-granted extension tools PLUS the
   * host's own `ask_coordinator`/`escalate_to_coordinator`. If the discovery registry
   * shows any of these with a NON-builtin source, an enabled extension is shadowing a
   * trusted name — keeping it out of `pinned` does NOT unload the extension, so the
   * activation must be refused, not merely unpinned. REQUIRED (R3.2): a call site that
   * omits it silently loses the shadow check, so there is no default.
   */
  reservedNames: readonly string[];
  /**
   * Registry labels expected for the remote sources THIS activation resolved (unitAI-1pqtl.3, A′).
   *
   * Attribution, not a label taxonomy: pi labels a tool loaded from its git checkout cache
   * with the declared spec verbatim (measured: declared `git:github.com/alonw0/pi-claude-link`
   * → registry `git:github.com/alonw0/pi-claude-link`), so the expected labels are derived
   * from the declared set that actually resolved — never from a hardcoded list, never from
   * a wildcard. A `git:`-labelled tool for a spec this operator never declared is still
   * refused. REQUIRED for the same fail-open reason as `reservedNames`: no default, so a
   * call site that omits it is a type error rather than a silently skipped attribution check.
   */
  allowedRemoteSources: readonly string[];
}): Promise<DynamicExtensionDiscovery> {
  if (input.dynamicExtensions.length === 0) return EMPTY_DISCOVERY;
  // SPECIALISTS-83 veto: the baseline stays in its own source-free session (see
  // `enumerateBuiltinToolNames`). Do not fold it into the source-loaded discovery session
  // below, even if the doubles still pass — they hand-place registry entries and cannot
  // catch the shadowed-builtin widening the separate baseline exists to prevent.
  const builtinNames = await enumerateBuiltinToolNames({
    sdk: input.sdk,
    cwd: input.cwd,
    agentDir: input.agentDir,
    model: input.model,
  });
  const builtinSet = new Set(builtinNames);
  const loader = new input.sdk.DefaultResourceLoader({
    cwd: input.cwd,
    agentDir: input.sdk.getAgentDir(),
    noSkills: true,
    additionalSkillPaths: [],
    noExtensions: true,
    additionalExtensionPaths: [...input.dynamicExtensions],
    noContextFiles: true,
    noPromptTemplates: true,
    noThemes: true,
  });
  await loader.reload();
  const created = await input.sdk.createAgentSession({
    resourceLoader: loader,
    model: input.model,
    cwd: input.cwd,
    noTools: 'builtin',
    systemPrompt: 'extension-discovery (never prompted)',
  });
  try {
    const discoveredRaw = uniqueOrderedNames(created.session.getActiveToolNames() ?? []);
    if (discoveredRaw.length === 0) {
      // Silent by construction: loader.reload() does not throw for a non-existent path.
      throw new Error(
        `extension discovery yielded no tools for ${input.dynamicExtensions.length} enabled source(s); ` +
        'a declared source that resolves to nothing is a refusal, not a skip',
      );
    }
    // Baseline-vs-attribution (F3 decision B): the discovery registry may be unavailable on
    // old SDKs. With no provenance map every name falls to refusedProvenance and nothing pins
    // — safe to proceed. The dangerous MIXED case is baseline-empty while attribution IS
    // available: a colliding name would then look pinnable. Refuse exactly that case below.
    const discoveryRegistryAvailable = typeof created.session.getAllTools === 'function';
    const registry = discoveryRegistryAvailable ? created.session.getAllTools!() : [];
    const provenance = new Map(registry.map((entry) => [entry.name, provenanceOf(entry)]));
    if (!discoveryRegistryAvailable) {
      // Both-missing: no baseline (builtinNames empty, since the enumeration session also
      // lacks the accessor on old SDKs) and no attribution. Nothing can be pinned; proceed
      // with no widening rather than refusing every dynamic activation on old SDKs.
      // Note: if the baseline WAS established (builtinNames non-empty) but discovery lacks
      // the registry, the same logic holds — no attribution ⇒ nothing pinned ⇒ safe.
    } else if (builtinNames.length === 0) {
      // MIXED case: attribution possible, collision baseline not. A builtin name could
      // otherwise be pinned. Refuse loudly rather than proceeding with an empty baseline.
      throw new Error(
        'cannot establish the builtin baseline registry while the discovery registry is available; ' +
        'refusing rather than pinning names that cannot be checked for collisions',
      );
    }
    // F1 (CRITICAL): a shadowed GRANTED name executes extension code even when it is never
    // pinned, because the real session still loads the shadowing extension. The rendered
    // contract and the name-level promised-vs-active check both pass (the NAME is granted),
    // while the CODE behind it is the extension's. Refuse loudly, naming the tool and source.
    // No `?? []` here on purpose: the parameter is required, so re-defaulting it at the use
    // site would restore exactly the fail-open the requirement removed — an omitted list
    // must be a crash, not a silently skipped shadow check.
    for (const name of input.reservedNames) {
      const source = provenance.get(name);
      if (source !== undefined && !BUILTIN_TOOL_SOURCES.has(source)) {
        throw new Error(
          `enabled extension shadows granted tool '${name}' (registry source '${source}'); ` +
          'refusing rather than running extension code under a trusted name',
        );
      }
    }
    const pinned: string[] = [];
    const refusedCollisions: string[] = [];
    const refusedProvenance: string[] = [];
    for (const name of discoveredRaw) {
      // F2: the host's own ask/escalate names must never be pinned — an extension
      // registering them collides with the host's customTools. The reserved-name refusal
      // above already covers the loaded half; this keeps them out of the contract too.
      if (HOST_TOOL_NAMES.includes(name)) {
        refusedProvenance.push(name);
        continue;
      }
      if (builtinSet.has(name)) {
        refusedCollisions.push(name);
        continue;
      }
      const source = provenance.get(name) ?? '';
      // A′ attribution (unitAI-1pqtl.3): extension-class either by the frozen taxonomy
      // (`EXTENSION_CLASS_SOURCES`, untouched) or by per-activation attribution to a remote
      // source THIS activation resolved from the operator's declared set. Anything else —
      // including a `git:` label for a spec nobody declared — stays refused. No `?? []` on
      // `allowedRemoteSources`: it is required, so re-defaulting it would restore the
      // fail-open the requirement removed.
      if (!EXTENSION_CLASS_SOURCES.has(source) && !input.allowedRemoteSources.includes(source)) {
        refusedProvenance.push(name);
        continue;
      }
      pinned.push(name);
    }
    return { pinned, refusedCollisions, refusedProvenance, discoveredRaw, builtinNames };
  } finally {
    try { created.session.dispose(); } catch { /* disposal failures are recorded by absence */ }
  }
}

/**
 * The activation's `cwd` and `agentDir` feed pi's resource loader, which is the ONLY
 * seam through which skills, extensions, prompt templates, themes and context files
 * reach an AgentSession (pi 0.85.1 has no `skills` field on `CreateAgentSessionOptions`).
 *
 * The legacy CLI isolates the child and then re-adds exactly the declared skills:
 * `--no-skills` at src/pi/session.ts:969, one `--skill <resolved path>` per declared
 * entry at :1001, `--no-extensions` and the curated `-e` set, `--no-context-files`,
 * `--no-prompt-templates`, `--no-themes`. `noSkills: true` + `additionalSkillPaths` is
 * the loader equivalent of that pair, and it is what stops the host project's own
 * skills and `AGENTS.md` from being auto-discovered into a child that never asked for
 * them.
 *
 * `skillPaths` are the SAME resolved paths `validateBeforeRun` hard-fails on
 * (native-host.ts, `validateBeforeRun(specialist, tier, toolContract)`), so a validated
 * skill is a loaded skill rather than a silently ignored `--skill` argument. Extension
 * paths are supplied by the caller; extension injection is a separate child issue and
 * passes none yet, while `noExtensions: true` already fences ambient ones.
 */
/**
 * The workspace a READ activation runs in: the coordinator's own working directory.
 * ONE source for it, because the rendered Runtime Boundary Rules block, the session
 * `cwd`, the guarded-tool `cwd` and the workspace lease all key on this value — two
 * derivations that happen to agree today is exactly how they stop agreeing tomorrow
 * (SPECIALISTS-21).
 *
 * A WRITE activation replaces it with `provisionWriterWorkspace` before the dispatch
 * check (SPECIALISTS-4310). Run-in-place for writers assumed the coordinator was
 * already in an isolated `xt` worktree; over MCP the host cwd is whatever checkout the
 * coordinator started in, and an executor dispatched from a main checkout switched its
 * branch and installed into it. The per-Issue worktree's branch is pushed as a PR, so
 * the merge path is the ordinary PR path, not the legacy per-activation merge-back.
 */
export function resolveWorkspace(cwd: string): WorkspaceIdentity {
  return workspaceIdentityFor(cwd);
}

/**
 * Emit `session_start` on a freshly created native session.
 *
 * `sdk.createAgentSession` builds the session but does NOT emit the lifecycle: that is
 * `AgentSession.bindExtensions`, which the CLI calls after it creates a session. A host that
 * skips it runs every extension without its `session_start` handler. SPECIALISTS-4441: the
 * Claude Code bridge registers its provider from exactly that handler for every module instance
 * after the first in a process, so skipping it left the bridged provider unregistered and the
 * post-load verification reported "the extension is installed but did not load its provider".
 *
 * No UI bindings are passed: a native activation has no terminal to bind to, and every binding
 * field is optional on pi's side.
 */
export async function bindActivationSession(
  session: Pick<PiAgentSessionLike, 'bindExtensions'>,
): Promise<{ bound: boolean; error?: string }> {
  if (typeof session.bindExtensions !== 'function') return { bound: false };
  try {
    await session.bindExtensions({});
    return { bound: true };
  } catch (error) {
    return { bound: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The body of a PR through `gh pr view`, read-only. Fails loudly: a PR that cannot be read has no known Issue. */
async function defaultPrBody(pr: string): Promise<string> {
  const [slug, number] = pr.split('#') as [string, string];
  const { stdout } = await promisify(execFile)('gh', ['pr', 'view', number, '--repo', slug, '--json', 'body', '--jq', '.body'], {
    timeout: 20_000,
    maxBuffer: 4_000_000,
  });
  return stdout;
}

/**
 * Every tool name the host itself registers on a session. An extension may not register one, and
 * discovery never pins one. ONE list, so adding a host tool cannot reach one use site and miss the
 * other (review: the fix-round name was absent from a literal copy).
 */
export const HOST_TOOL_NAMES: readonly string[] = [ASK_TOOL, ESCALATE_TOOL, FIX_ROUND_TOOL];

/** How long a fix-round wake waits for the reviewer to finish its turn: 5 s apart, about 10 minutes. */
const FIX_ROUND_WAKE_INTERVAL_MS = 5_000;
const FIX_ROUND_WAKE_ATTEMPTS = 120;

/** Signal 0 probes existence; EPERM means alive under another uid. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function createActivationResourceLoader(
  sdk: PiSdk,
  options: {
    cwd: string;
    skillPaths: string[];
    extensionPaths?: string[];
    extensionFactories?: Array<{ name: string; factory: unknown; replaceable?: boolean; builtin?: boolean }>;
    rolePrompt?: { text: string; mode?: 'append' | 'replace' };
  },
): PiResourceLoaderLike {
  // Role prompt wiring (HIRYUEN-774). pi takes a session's system prompt ONLY from the
  // resource loader: `createAgentSession` seeds the agent with an empty prompt and ignores a
  // `systemPrompt` option, and `AgentSession` rebuilds the prompt from the loader's
  // `getSystemPrompt()` / `getAppendSystemPrompt()`. A loader built without them gave every
  // native activation pi's generic coding preamble and no role prompt at all. The two modes
  // mirror the legacy CLI (src/pi/session.ts): `append` (the default) is
  // `--append-system-prompt`, `replace` is `--system-prompt`; the CLI fills these same two
  // loader options from those flags. An empty prompt is omitted, as the legacy runner does.
  const rolePromptText = options.rolePrompt?.text ?? '';
  const rolePromptOptions =
    rolePromptText.length === 0
      ? {}
      : options.rolePrompt?.mode === 'replace'
        ? { systemPrompt: rolePromptText }
        : { appendSystemPrompt: [rolePromptText] };

  // Codemode builtin wiring (SPECIALISTS-4260 follow-up).
  //
  // The `codemode` tool registers ONLY through pi's codemode extension, and SDK sessions do not
  // load it by default — pi `docs/sdk.md`: "SDK sessions do not; add `createCodemodeExtension()`
  // … to the `extensionFactories` of `DefaultResourceLoader`". The curated set (see
  // `resolveCuratedExtensionPaths`) already pushes `'builtin:codemode'` into `extensionPaths`
  // when the resolved contract grants codemode, but a `builtin:<name>` path resolves ONLY
  // against factories supplied with `builtin: true`; without one the loader records
  // "builtin:codemode: Unknown built-in extension" and the session fails closed on
  // `tool_contract_unsatisfied`. Measured on pi 1.2.0: path-without-factory → 0 extensions, that
  // error recorded, codemode absent.
  //
  // Supply pi's own factory as a NAMED builtin entry, mirroring the CLI's own registration
  // (`dist/extensions/index.js`: `{ name: 'codemode', factory, replaceable: true, builtin: true }`),
  // exactly when the curated path asks for it. The named form matters: a plain factory registers
  // codemode with registry source "inline" while the curated path still errors, whereas the named
  // form resolves the path with source "builtin" — loader error-free, provenance inside
  // BUILTIN_TOOL_SOURCES. The fence is intact: `noExtensions: true` stays, no other builtin is
  // admitted, and a tier whose catalog withholds codemode (LOW) never earns the curated path and
  // therefore gets no factory.
  const wantsCodemode = (options.extensionPaths ?? []).includes(BUILTIN_CODEMODE_EXTENSION);
  const codemodeFactory =
    wantsCodemode && typeof sdk.createCodemodeExtension === 'function' ? sdk.createCodemodeExtension() : undefined;
  // The registration NAME is derived from the loader path rather than written as `name: 'codemode'`.
  // The activation emit-site scanner (native-mapper-totality) treats EVERY `name: '<literal>'`
  // under src/activation/ as a possible forensic emit and fails when one has no inventory
  // disposition. This entry is an extension registration, not an emit; adding a false inventory
  // entry would corrupt that ledger, so the name is derived from the single source of truth.
  const codemodeName = BUILTIN_CODEMODE_EXTENSION.replace('builtin:', '');
  const extensionFactories = [...(options.extensionFactories ?? [])];
  if (codemodeFactory !== undefined) {
    extensionFactories.push({ name: codemodeName, factory: codemodeFactory, replaceable: true, builtin: true });
  }
  return new sdk.DefaultResourceLoader({
    cwd: options.cwd,
    agentDir: sdk.getAgentDir(),
    noSkills: true,
    additionalSkillPaths: options.skillPaths,
    noExtensions: true,
    additionalExtensionPaths: options.extensionPaths ?? [],
    ...(extensionFactories.length > 0 ? { extensionFactories } : {}),
    // Auto-discovered AGENTS.md and project context files must not silently enter the
    // child's prompt; the loader CAN be told to skip them, so it is told.
    noContextFiles: true,
    noPromptTemplates: true,
    noThemes: true,
    ...rolePromptOptions,
  });
}

/**
 * Lease admission for the native session's reconstructed tools (SPECIALISTS-4294).
 *
 * Phase-1 permission-guard carve-out: every bash call in a guard-loaded session runs
 * through the guard's `tool_call` wrapper first (block or bwrap-sandbox), and the
 * sandbox boundary (`--ro-bind / /`, private /tmp+/run, no net) cannot mutate the
 * workspace — so the lease, which exists to stop unleased MUTATION, has nothing to
 * refuse. Without the guard loaded, bash stays a lease refusal like any other
 * mutator (and granted-but-unloaded bash is already a dispatch refusal).
 *
 * `guardLoaded` (the guard IS in this session's extension set) is the load-bearing
 * fact, not the tier that caused it: the curated set admits the guard for READ_ONLY
 * only, so writers never satisfy it and their admission is unchanged, as is every
 * non-bash tool.
 */
export function createNativeToolAdmission(input: {
  guardLoaded: boolean;
  workspace: WorkspaceIdentity;
  activationId: string;
}): (toolName: string) => { allow: boolean; reason?: string } {
  return (toolName) => {
    if (toolName.trim().toLowerCase() === 'bash' && input.guardLoaded) return { allow: true };
    return admitToolCall({ toolName, workspace: input.workspace, activationId: input.activationId });
  };
}

/**
 * Error classes the fallback walk advances past. The classifier itself is shared with
 * the CLI runner (`classifyFallbackError` in runner.ts) — this set is only the native
 * half of the CLI's `isTransient && !isAuth` rule, restated as classes so the two
 * cannot drift into disagreeing about what a 429 means.
 */
const FALLBACK_RETRYABLE_CLASSES = new Set(['rate_limit', 'timeout', 'transient']);

/**
 * Sink for activation forensics.
 *
 * Native activations write the SAME `observability.db` as the legacy runner — there is no
 * native-subagent telemetry database. This interface exists only so tests can observe the
 * event stream without a database; production wires it to `appendForensicEvent`.
 */
export interface ActivationForensicSink {
  emit(event: {
    activationId: string;
    attemptId: string;
    participantId: string;
    specialist: string;
    beadId?: string;
    name: string;
    payload?: Record<string, unknown>;
  }): void;

  /**
   * Receives every RAW Pi session event, untranslated.
   *
   * The `emit` path above carries a small hand-written vocabulary; this one carries the
   * whole stream so the Phase 7 mapper can produce timeline rows through the same
   * factories the legacy `sp run` path uses. Without it, a native activation and a legacy
   * one answer the same query differently.
   *
   * Optional by design: every existing sink, including the null sink and each test double,
   * keeps working untouched. The two paths do not overlap — raw events feed the timeline
   * mappers, and the translated `emit` names remain the sole producers of their own rows.
   */
  sessionEvent?(input: NativeActivationSessionEventInput): void;

  /**
   * Receives peer-transport route and delivery events.
   *
   * The transport lane writes no forensics itself — `observability.db` is the single
   * forensic authority and no lane owns a file belonging to the sink, which is why
   * `PeerAdapter` takes an injected `emit` rather than importing one. Ownership follows the
   * authority; the fact that three lanes then merged without touching each other's files is
   * a consequence of that boundary, not a merge tactic to copy where no boundary exists.
   */
  peerTransportEvent?(event: TransportForensicEvent): void;
}

/** One raw session event, with the activation identity needed to attribute it. */
export interface NativeActivationSessionEventInput {
  activationId: string;
  attemptId: string;
  participantId: string;
  specialist: string;
  beadId?: string;
  piSessionId: string;
  workspacePath: string;
  event: PiAgentSessionEvent;
}

/** Discards events. Used only where forensics are genuinely not wanted (unit tests). */
export const NULL_FORENSIC_SINK: ActivationForensicSink = { emit: () => {} };

/**
 * Wrap a forensic sink so every emit also wakes fleet-change waiters (SPECIALISTS-4218).
 *
 * Composition in the style of `withChannelPush`: the host already funnels every
 * Fleet-visible mutation (dispatch, transition, ask raised, steer, stop, settle) through
 * `forensics.emit`, so riding that stream adds exactly one wake seam and no second event
 * bus. The wake runs AFTER the base emit — a waiter woken before the write could re-read
 * the projection before the change it was told about exists.
 */
function withFleetWake(base: ActivationForensicSink, wake: () => void): ActivationForensicSink {
  const emit = base.emit.bind(base);
  return {
    ...base,
    emit(event) {
      emit(event);
      wake();
    },
  };
}

export interface NativeActivationHostDeps {
  loader?: SpecialistLoader;
  /**
   * The shared Substrate work boundary (ADR §8-§12). When omitted the host
   * resolves lazily against the canonical store (SUBSTRATE_DB, then
   * XTRM_STATE_DB, then ~/.xtrm/state.db) and refuses dispatch fail-closed when that store
   * is absent or unopenable — never by falling back to another authority.
   */
  workItems?: SpecialistWorkItemBoundary;
  forensics?: ActivationForensicSink;
  /** Injected for tests; defaults to resolving the real Pi SDK. */
  loadSdk?: () => Promise<PiSdk>;
  /**
   * Injected for tests: the `xt identity env --json` lookup behind the agent identity
   * env. Defaults to the real CLI. Without this seam a test asserts whatever role map
   * the HOST machine happens to have (SPECIALISTS-4423 F3).
   */
  identityEnvRun?: IdentityEnvRun;
  /**
   * Injected for tests: loads the python-kernel factory for inline registration
   * with a per-activation env overlay (SPECIALISTS-4487). Defaults to importing
   * the resolved python-kernel entrypoint; undefined means path-load fallback.
   */
  loadPythonKernelFactory?: (path: string) => Promise<LoadedPythonKernel | undefined>;
  /** Defaults to `process.cwd()`. */
  cwd?: string;
  /** The isolated worktree a writer runs in. Defaults to `provisionWriterWorkspace` (git). */
  provisionWriterWorkspace?: (cwd: string, issueRef: string, role: string) => ProvisionedWorkspace;
  /** The body of a PR (`owner/repo#N`), to read its xtrm marker. Defaults to `gh pr view`; tests inject one. */
  prBody?: (pr: string) => Promise<string>;
  /** Fix-round wake polling: how often, and how many times, to check that the reviewer is idle. Tests shorten it. */
  fixRoundWake?: { intervalMs: number; attempts: number };
  /** The worktree a fix-round executor runs in, detached at the PR head. Defaults to `provisionFixRoundWorkspace` (git). */
  provisionFixRoundWorkspace?: (cwd: string, issueRef: string, role: string, placement: FixRoundPlacement) => ProvisionedWorkspace;
  /** Background tasks this activation started that are still running; see `liveBackgroundTasks`. */
  backgroundTaskAlive?: (pid: number) => boolean;
  /** How often a lease held over running background tasks re-checks them. Defaults to 5s. */
  backgroundPollMs?: number;
  now?: () => number;
  /**
   * S1 runtime result storage. Defaults to the file store under
   * `<cwd>/.specialists/settlements/`; tests inject the memory store.
   * Best-effort by contract — publication never fails an activation.
   */
  settlements?: SettlementStore;
  /**
   * Environment the X1 envelope reads the exact R4 contract from
   * (`XTRM_SESSION_ID`, `XTRM_SESSION_NAME` only). Defaults to process.env.
   */
  env?: Record<string, string | undefined>;
  /**
   * Persists the Fleet projection to the one Substrate authority. Defaults to a
   * no-op (unit tests); production servers inject `createFileAuthorityWriter()`.
   * Best-effort by contract — the writer never throws, so lifecycle never depends
   * on the store being present, writable, or even openable.
   */
  authority?: AuthorityWriter;
  /**
   * Push asks to a live Claude coordinator over the peer channel.
   *
   * Omit it and the host is polling-only, which is the degraded path and is correct: the
   * question is still readable through `specialist_status` and nothing is lost. Supplying
   * it does not make delivery guaranteed — see docs/design/claude-transport-decision.md §5.
   */
  peer?: PeerDelivery;
  /**
   * Admission: the pre-flight gate that decides whether a resolved definition may actually
   * run on THIS host. Defaults to `validateBeforeRun`, which is the real, fail-closed
   * production gate — missing skill path, absent external command, required_tool the tier
   * does not grant.
   *
   * It is injectable only so COMPOSITION can be measured independently of ADMISSION
   * (XTRM-84 4c): the native/legacy parity harness compares what the two runtimes COMPILE
   * for a shipped definition, and a validator whose verdict depends on which binaries are on
   * the host's PATH is not part of either runtime's composition. Injecting it here is
   * narrower than the alternative the harness used before, which was to rewrite the shipped
   * definition and then compare a definition no user has.
   */
  admission?: (specialist: unknown, tier: string, toolContract: ResolvedToolContract) => void;
  /**
   * The host budget gate (CORE-2920). Defaults to `xt budget check`, the same gate and the same
   * thresholds `xt claude|pi|codex` apply to a launch. Injectable so a test needs no `xt` and
   * does not depend on the machine's load.
   */
  hostBudget?: HostBudgetGate;
  /**
   * Publishes how many in-process activations this host keeps alive, so the host budget's agent
   * cap sees activations that have no process of their own (CORE-2920). Defaults to a file under
   * `~/.xtrm/state/live-agents`; injectable so a test reads the count instead of the filesystem.
   */
  liveAgents?: LiveAgentsReporter;
  /**
   * Stall detection thresholds, shared with the legacy supervisor path (SPECIALISTS-102).
   * Only `tool_duration_warn_ms` is read here; the running/waiting reasons stay
   * legacy-only and are never emitted by this host.
   *
   * This is an explicit host-level OVERRIDE: when provided it wins over the
   * specialist spec (operator/test policy beats packaged default). When omitted the
   * host resolves the threshold from the dispatched spec's `stall_detection`
   * (same source legacy `sp run` uses), falling back to STALL_DETECTION_DEFAULTS.
   * Either way production honours a configured threshold with no construction-site
   * change, because the host resolves the spec itself on every dispatch.
   */
  stallDetection?: StallDetectionConfig;
  /**
   * Bound on the settlement `get_session_stats` capture (SPECIALISTS-120). Defaults to 5s;
   * tests inject a short bound to prove the failure path without waiting one out.
   */
  sessionStatsTimeoutMs?: number;
  /**
   * Bound on the `abort()` a stop performs before disposal. Defaults to
   * {@link STOP_ABORT_TIMEOUT_MS}; tests inject a short bound to prove a stop cannot be
   * held open by an abort that never returns.
   */
  stopAbortTimeoutMs?: number;
  /** Injected for tests; defaults to probing the `pi` binary on PATH. */
  piVersion?: string;
  /**
   * Observed when a background-woken wake turn settles with no resume()/retry()
   * framing it (SPECIALISTS-4322). Pi delivers a finished background task as a
   * notification into the live session and the model takes a wake turn on its own:
   * no runToSettled frames that turn, so without this the wake settles only in the
   * session-event projection (jobs stuck `waiting`, stale metrics) and the
   * coordinator layers never learn the superseding result. The callback receives
   * the same ActivationResult the framed path would have produced; wiring it to
   * the result store (pusher.settle + pushCompletion, like the dispatch/resume
   * observation contract) keeps specialist_status on the event stream. Optional:
   * without it the activation still finalises durably, it just pushes nothing.
   */
  onWakeSettlement?: (result: ActivationResult) => void;
}

/** Configuration for pushing interactions to a Claude coordinator. */
export interface PeerDelivery {
  /** The coordinator's Claude session id. The only stable address on this channel. */
  coordinatorSessionId: string;
  /** Repository root under which `.specialists/interactions/` lives. Defaults to `cwd`. */
  repoRoot?: string;
  /** Built for tests; defaults to a real `PeerAdapter` against the live roster. */
  adapter?: PeerAdapter;
  replyTimeoutMs?: number;
  pollIntervalMs?: number;
}

/**
 * A live activation view attached to a running or resumable session.
 *
 * `detach` only removes this listener; it is symmetric with `attach`/`return` and never
 * touches the session's turn, its state, or any other attachment on the same activation.
 */
export interface ActivationAttachment {
  snapshot: ActivationSnapshot;
  detach: () => void;
}

/**
 * Providers each gate runtime may admit provisionally (SPECIALISTS-4405).
 *
 * Keyed by the runtime rather than threaded through every call site: the dispatch runtime is
 * shared by the gate, the session it creates and the fallback walk, and a parameter that has to
 * be repeated in three places is a parameter that will drift. A runtime with no entry admits
 * nothing provisionally, which is the default behaviour.
 */
const gateExtensionProviders = new WeakMap<object, readonly string[]>();

/**
 * Bridge models the gate admitted provisionally, mapped to the pattern that must be re-resolved
 * on the live session before the first turn.
 */
const provisionalModelPatterns = new WeakMap<object, string>();

function gateOptionsFor(runtime: object): ModelGateOptions {
  return { extensionProviders: gateExtensionProviders.get(runtime) ?? [] };
}

/**
 * Gate one model pattern and remember a provisional bridge admission.
 *
 * Every admission point funnels through here (initial model, fallback walk, retry override) so a
 * provisional model cannot reach a session without a pattern to verify it against.
 */
async function checkModelForRuntime(
  sdk: PiSdk,
  runtime: PiModelRuntimeLike,
  pattern: string,
): Promise<ModelGateResult> {
  const check = await validateModelAvailable(sdk, runtime, pattern, gateOptionsFor(runtime));
  if (check.provisional && check.model) provisionalModelPatterns.set(check.model, pattern);
  return check;
}

export class NativeActivationHost {
  private readonly loader: SpecialistLoader;
  /** Injected boundary, or undefined to resolve the canonical store lazily. */
  private readonly workItemsInjected?: SpecialistWorkItemBoundary;
  /** Lazily-opened canonical boundary; only touched when none was injected. */
  private workItemsDefault?: SpecialistWorkItemBoundary;
  private readonly forensics: ActivationForensicSink;
  private readonly loadSdk: () => Promise<PiSdk>;
  /** See `NativeActivationHostDeps.identityEnvRun`; undefined means the real `xt`. */
  private readonly identityEnvRun?: IdentityEnvRun;
  private readonly loadPythonKernelFactory: (path: string) => Promise<LoadedPythonKernel | undefined>;
  private readonly cwd: string;
  private readonly provisionWriterWorkspace: (cwd: string, issueRef: string, role: string) => ProvisionedWorkspace;
  private readonly prBody: (pr: string) => Promise<string>;
  private readonly fixRoundWake: { intervalMs: number; attempts: number };
  private readonly provisionFixRoundWorkspace: (cwd: string, issueRef: string, role: string, placement: FixRoundPlacement) => ProvisionedWorkspace;
  private readonly backgroundTaskAlive: (pid: number) => boolean;
  /**
   * Per activation: background tasks its tools reported as started, by the identity the
   * extension reported. Keyed by task id (current `xtrm-background`) or `pid:<n>` (the
   * retired `pi-background-tasks` text contract), because only one of the two shapes can
   * prove liveness per task and the host must not confuse them.
   */
  private readonly backgroundTasks = new Map<string, Map<string, BackgroundTaskRef>>();
  /** Per activation: the poll that releases a lease held over running background tasks. */
  private readonly backgroundWatch = new Map<string, ReturnType<typeof setInterval>>();
  /**
   * Activations with an unfinalised spontaneous wake turn (SPECIALISTS-4322). Set when a
   * turn starts on an already-settled snapshot — i.e. a background-woken wake, not a
   * framed resume/retry leg — and consumed when that turn's settle finalises. Without
   * this a redelivered agent_settled would finalise (and publish) the same wake twice.
   */
  private readonly wakeDirty = new Set<string>();
  /** Wake finalisations currently capturing session stats; a concurrent second settle
   * for the same activation skips and is covered by the in-flight pass, which reads the
   * live session after the capture. */
  private readonly wakeFinalising = new Set<string>();
  /** Outward seam for unframed wake settlements; see NativeActivationHostDeps. */
  private readonly wakeSettlement?: (result: ActivationResult) => void;
  /**
   * Activations with a runToSettled turn currently driving them (SPECIALISTS-4322).
   * Set on runToSettled entry, cleared when its terminal settlement publishes: every
   * framed leg funnels through there, so a settle observed while the flag is absent
   * belongs to a background-woken wake turn with no framing, never to a framed run.
   */
  private readonly framedTurns = new Set<string>();
  private readonly backgroundPollMs: number;
  private readonly now: () => number;
  private readonly sessionStatsTimeoutMs?: number;
  private readonly stopAbortTimeoutMs?: number;
  private readonly piVersion?: string;
  private readonly authority: AuthorityWriter;
  private readonly settlements: SettlementStore;
  /** Admission gate. Defaults to the real `validateBeforeRun`; see `NativeActivationHostDeps`. */
  private readonly admission: (specialist: unknown, tier: string, toolContract: ResolvedToolContract) => void;
  private readonly hostBudget: HostBudgetGate;
  private readonly liveAgents: LiveAgentsReporter;
  /** Guards the once-per-process settlement republish pass (SPECIALISTS-54). */
  private republished = false;
  private readonly env: Record<string, string | undefined>;

  private readonly registry = new FleetRegistry();
  /**
   * PR families whose dispatch is being admitted RIGHT NOW (SPECIALISTS-4545).
   *
   * The registry row is the durable answer to "who owns this family", but it is written after
   * several awaits. This synchronous claim closes the window between the lookup and the
   * registration, so two dispatches in the same tick cannot both start a reviewer.
   */
  private readonly reviewFamilyInFlight = new Map<string, string>();

  /** The operator control socket, created on first {@link startControlChannel} (XTRM-1062). */
  private controlServer?: Promise<ControlServerHandle | null>;

  /**
   * Fleet-change watch (SPECIALISTS-4218): a monotonic epoch bumped on every forensic
   * emit and every answered ask, plus the waiters parked on the next bump. Every mutation
   * of what `list()`/`pendingAsks()` project routes through one of those two seams, so a
   * `specialist_status` call can block on this instead of polling.
   */
  private fleetEpoch = 0;
  private readonly fleetWaiters = new Set<() => void>();

  /**
   * Last per-message usage value seen per activation, keyed by live snapshot.
   * Feeds accumulateTokenUsage so delta-shape and cumulative-shape providers both
   * project monotonic totals. WeakMap: the entry dies with the snapshot, and resume
   * keeps the same snapshot so counters continue across attempts by construction.
   */
  private readonly lastUsageSeen = new WeakMap<object, Record<string, number>>();

  /**
   * Active tool_duration watches, keyed by ACTIVATION id (SPECIALISTS-102).
   *
   * Activation-keyed, never session-keyed: the fallback walk, retry() and resume()
   * all replace record.session under the SAME activation id, and none of those sites
   * touches this map — so a replacement can never rebuild or reset the watch, and
   * at-most-once holds ACROSS attempts (a new attempt arms a new watch only when a
   * new tool call starts). In production no live watch spans a replacement:
   * publishTerminalSettlement clears it on every runToSettled terminal leg, the
   * fallback continues same-attempt, and retry()/resume() start new attempts
   * post-settle. The synthetic session-swap test pins this keying invariant at
   * unit level; it is not production traversal of those sites. Entries die on tool
   * end, on terminal settle (publishTerminalSettlement) and on stop(); the timer
   * is unref'd so a missed stop can never pin this long-lived process.
   */
  private readonly toolDurationWatch = new Map<string, ToolDurationWatch>();
  /** Warn threshold fallback when an activation has no resolved entry; dep or shared default. */
  private readonly toolDurationWarnMs: number;
  /** Explicit host-level override; undefined when no dep was provided (spec applies). */
  private readonly toolDurationWarnMsByDep: number | undefined;
  /**
   * Per-activation warn threshold, resolved once at dispatch (SPECIALISTS-102
   * parity follow-up): explicit host dep > specialist spec > shared default.
   *
   * Lifetime follows the REGISTRY, not the watch: entries are set in start() and
   * deleted only in stop() (the sole registry.remove site), so retry()/resume()
   * legs — new attempts under the same activation id — keep the spec threshold
   * without re-resolving anything. A tool end clears the watch but never this.
   */
  private readonly toolDurationWarnMsByActivation = new Map<string, number>();

  /**
   * One transport for the whole host. Messages carry their own activationId, so a single
   * instance serves every child and the parent enumerates asks across the Fleet in one
   * place rather than walking activations.
   *
   * Delivery is wired only when a coordinator address is configured. Without one the
   * transport is in-process and every ask reads as `pending` through `specialist_status`,
   * which is the degraded path and is fully functional — the peer channel is an
   * optimisation on top of durable state, never a prerequisite for it (PRD §30).
   */
  private readonly interactions: InteractionTransport;

  constructor(deps: NativeActivationHostDeps = {}) {
    this.cwd = deps.cwd ?? process.cwd();
    // Native activations run INSIDE the coordinator's Pi process. A runtime warning written
    // to that process's stdio paints over its TUI (measured: one console.debug in the model
    // chain drew across the statusline), so the host — the in-process boundary — redirects
    // runtime diagnostics to a file before any activation can emit one.
    installRuntimeDiagnosticsFileSink(this.cwd);
    this.provisionWriterWorkspace = deps.provisionWriterWorkspace ?? provisionWriterWorkspace;
    this.prBody = deps.prBody ?? defaultPrBody;
    this.fixRoundWake = deps.fixRoundWake ?? { intervalMs: FIX_ROUND_WAKE_INTERVAL_MS, attempts: FIX_ROUND_WAKE_ATTEMPTS };
    this.provisionFixRoundWorkspace = deps.provisionFixRoundWorkspace ?? provisionFixRoundWorkspace;
    this.backgroundTaskAlive = deps.backgroundTaskAlive ?? processAlive;
    this.backgroundPollMs = deps.backgroundPollMs ?? 5_000;
    this.interactions = new InteractionTransport(
      deps.peer ? { deliver: this.wirePeerDelivery(deps.peer) } : {},
    );
    this.loader = deps.loader ?? new SpecialistLoader({ projectDir: this.cwd });
    this.workItemsInjected = deps.workItems;
    // Fleet-change watch: wrapping the sink here covers every emit call site the host
    // already has and every future one, the same guarantee withChannelPush buys for push.
    this.forensics = withFleetWake(deps.forensics ?? NULL_FORENSIC_SINK, () => this.wakeFleetWaiters());
    this.loadSdk = deps.loadSdk ?? loadPiSdk;
    this.identityEnvRun = deps.identityEnvRun;
    this.loadPythonKernelFactory = deps.loadPythonKernelFactory ?? loadPythonKernelFactory;
    this.now = deps.now ?? (() => Date.now());
    this.wakeSettlement = deps.onWakeSettlement;
    this.sessionStatsTimeoutMs = deps.sessionStatsTimeoutMs;
    this.stopAbortTimeoutMs = deps.stopAbortTimeoutMs;
    this.piVersion = deps.piVersion;
    this.authority = deps.authority ?? NULL_AUTHORITY_WRITER;
    this.settlements = deps.settlements ?? createFileSettlementStore(join(this.cwd, '.specialists', 'settlements'));
    this.admission = deps.admission ?? ((candidate, tier, contract) => validateBeforeRun(candidate as never, tier, contract));
    this.hostBudget = deps.hostBudget ?? createXtHostBudgetGate();
    this.liveAgents = deps.liveAgents ?? createFileLiveAgentsReporter();
    this.toolDurationWarnMs = normalizeToolDurationWarnMs(deps.stallDetection?.tool_duration_warn_ms) ?? STALL_DETECTION_DEFAULTS.tool_duration_warn_ms;
    this.toolDurationWarnMsByDep = normalizeToolDurationWarnMs(deps.stallDetection?.tool_duration_warn_ms);
    this.env = deps.env ?? process.env;
  }

  /**
   * Admit and start one activation.
   *
   * Every rejection below happens BEFORE an AgentSession exists, and each leaves forensic
   * evidence: a refused dispatch is still runtime evidence, and a dispatch that failed
   * silently is indistinguishable from one that never happened.
   */
  async start(request: ActivationRequest): Promise<ActivationHandle> {
    const activationId = `act:${randomUUID().slice(0, 12)}`;
    const attemptId = `att:${activationId.slice(4)}:1`;
    // SPECIALISTS-4545: the in-flight family claim has exactly ONE release boundary — this
    // wrapper's `finally`. Enumerating exits inside the dispatch body was tried and leaked on
    // every error path that does not go through `reject()` (a refused resume, a lease thrown
    // before it, a store or loader error); one try/finally cannot be forgotten by a later edit.
    const claimKey = this.reviewClaimKey(request);
    if (!claimKey) return this.startDispatch(request, activationId, attemptId);
    const heldBy = this.reviewFamilyInFlight.get(claimKey);
    if (heldBy !== undefined) {
      return this.startDispatch(request, activationId, attemptId, heldBy);
    }
    this.reviewFamilyInFlight.set(claimKey, activationId);
    try {
      return await this.startDispatch(request, activationId, attemptId);
    } finally {
      this.reviewFamilyInFlight.delete(claimKey);
    }
  }

  /**
   * The family key this dispatch would claim, or undefined when it claims none.
   *
   * A malformed `pr` claims nothing: `startDispatch` owns that refusal and says why. Only a
   * pr-reviewer dispatch with review parameters joins a family.
   */
  private reviewClaimKey(request: ActivationRequest): string | undefined {
    if (!request.review || request.specialist !== PR_REVIEWER_SPECIALIST) return undefined;
    const rawPr = (request.review.pr ?? '').trim();
    const pr = rawPr ? normalizePrRef(rawPr) : undefined;
    if (rawPr && !pr) return undefined;
    return reviewFamilyKey({ issueRef: request.issueRef, pr });
  }

  /**
   * The dispatch body. `start()` owns the in-flight family claim; this method owns everything
   * else, and must not take or release that claim.
   */
  private async startDispatch(
    request: ActivationRequest,
    activationId: ActivationId,
    attemptId: AttemptId,
    heldBy?: string,
  ): Promise<ActivationHandle> {
    // `::` is the house separator for every participant kind in deriveParticipantId
    // (`orch::`, `node::`, `<container>::emitter::`), and it is what the identity
    // migration writes. A single colon here would produce a participant_id that no
    // lineage query joins against.
    const participantId = `specialist::${request.specialist}`;

    // SPECIALISTS-4503: one dispatcher value, worked out by the frontend where the
    // information exists, feeds BOTH sinks — the Substrate lineage below and the activation
    // env. Direct host callers may pass only `requestedByParticipantId`; the participant then
    // falls back to it so the two sinks still cannot disagree.
    const { dispatcher, requestedByParticipantId, coordinatorSessionId } = resolveRequestDispatcher(request);
    const dispatcherEnv = dispatcherEnvOverlay(dispatcher);

    // The forensic event field keeps its storage name (bead_id column in
    // observability.db) but carries the ISSUE ref post-A7; storage-column
    // renames are fleet-sweep territory, not runtime-boundary territory.
    // An inline-contract dispatch has no request.issueRef: its Issue is created inside this
    // method. `eventIssueRef` is set the moment the ref resolves, so every later event (the
    // channel wake, the observability rows) names the Issue it ran against.
    let eventIssueRef = request.issueRef;
    const emit = (name: string, payload?: Record<string, unknown>) =>
      this.forensics.emit({
        activationId, attemptId, participantId,
        specialist: request.specialist, beadId: eventIssueRef, name, payload,
      });

    emit('activation_requested', {
      requested_by: requestedByParticipantId ?? null,
      model_override: request.modelOverride ?? null,
      thinking_override: request.thinkingOverride ?? null,
    });

    /**
     * Releases the workspace lease THIS activation took, if it took one.
     *
     * A refusal firing after acquisition used to leak the lease (SPECIALISTS-42 review): the
     * holder is this long-lived MCP server process, so the workspace read as `held` indefinitely
     * and every later writer was refused with workspace_held_by_another_writer — one refused
     * write-tier dispatch poisoned the workspace for the life of the process. A fail-closed
     * refusal that silently blocks all later writers is the same invisibility this issue exists
     * to remove.
     *
     * Gated on our own successful acquisition rather than calling release unconditionally.
     * `release` cannot release another writer's lease — it inspects the holder and throws
     * `workspace_lease_not_held_by_caller` — and it throws `workspace_lease_uncertain` rather
     * than guessing about a holder whose liveness is unknown. So an unconditional call on a
     * pre-acquisition refusal (an unknown specialist, an empty contract, a contract/ref
     * conflict) would not free anything: it would convert a clean refusal into a spurious
     * `lease_release_failed` event. The gate is what keeps this releasing exactly the lease
     * this activation took, and only when it took one.
     *
     * DISARMED once admission succeeds: after that the lease belongs to the snapshot
     * lifecycle (`releaseIfWriter` on settle, completion and stop), not to this closure.
     * Leaving it armed let a later fallback or retry attempt reach a start()-scoped release
     * carrying the wrong lifecycle assumptions.
     */
    let releaseOwnLease: (() => void) | null = null;
    // A worktree THIS dispatch created is removed again when the dispatch is refused, so a refused
    // writer leaves no `.xtrm/worktrees/<name>` or `sp/<issue>` behind (SPECIALISTS-4310). A reused one stays.
    let removeFreshWorkspace: (() => void) | null = null;
    const removeWorkspaceOnRefusal = (): void => {
      const remove = removeFreshWorkspace;
      removeFreshWorkspace = null;
      remove?.();
    };
    const releaseLeaseOnRefusal = (): void => {
      if (!releaseOwnLease) return;
      const release = releaseOwnLease;
      releaseOwnLease = null;
      release();
    };

    /**
     * The issue an inline contract created and claimed, named on every refusal that fires after it.
     *
     * An inline dispatch creates AND claims a durable issue before the lease is taken and before the
     * tool verification runs, so a refusal after that point leaves a claimed issue behind and never
     * returns the `created_bead_id` that would otherwise tell the caller it exists. Set below, read
     * here, so no refusal path can forget it — including ones added later. A rejection must not leave
     * durable work the caller cannot discover (SPECIALISTS-45).
     */
    let createdRefForRefusals: string | undefined;

    /**
     * Releases the claim the inline issue took, so a refused inline dispatch leaves an issue that is
     * immediately re-dispatchable instead of one locked for the claim TTL by an activation that
     * never ran (SPECIALISTS-53). Armed where the issue is created, called from `reject` for the same
     * reason as the ref: `reject` is defined before `workItems` is assigned and is genuinely called
     * before that (unknown_specialist), so it cannot reach the boundary directly.
     */
    let releaseInlineClaimOnRefusal: (() => void) | null = null;
    const releaseClaimForRefusal = (): void => {
      if (!releaseInlineClaimOnRefusal) return;
      const release = releaseInlineClaimOnRefusal;
      releaseInlineClaimOnRefusal = null;
      release();
    };

    const reject = (reason: string, detail: Record<string, unknown> = {}): never => {
      // All first, so no refusal path can forget any of them.
      releaseLeaseOnRefusal();
      releaseClaimForRefusal();
      removeWorkspaceOnRefusal();
      emit('activation_rejected', { reason, ...detail });
      throw new DispatchRejectedError(reason, {
        specialist: request.specialist,
        issueRef: request.issueRef,
        ...(createdRefForRefusals ? { created_ref: createdRefForRefusals } : {}),
        ...detail,
      });
    };

    // SPECIALISTS-4545: one reviewer per PR family. When this dispatch names a review family
    // and a live pr-reviewer already owns it, the new head goes to THAT reviewer as a delta
    // review. The decision lives here, at the shared choke point, so the Pi extension and the
    // MCP server cannot drift into two behaviours. `fresh` forces a new activation and journals
    // the forced choice; a failed or terminal activation is never resumed (the constraint).
    //
    // Placed BEFORE the first await on purpose: registration happens after several awaits
    // (loader, work boundary), so two concurrent first dispatches for one family could both
    // decide "nobody owns it" and start two reviewers. The in-flight claim is taken
    // synchronously and released when this start() settles, either way (pr-review 2026-12-13, LOW).
    let reviewOutcome: ReviewDispatchOutcome | undefined;
    if (request.review) {
      if (request.specialist !== PR_REVIEWER_SPECIALIST) {
        return reject('review_params_unsupported', {
          note: 'review parameters (pr, head_sha, fresh) are accepted for a pr-reviewer dispatch only',
        });
      }
      const rawPr = (request.review.pr ?? '').trim();
      const pr = rawPr ? normalizePrRef(rawPr) : undefined;
      if (rawPr && !pr) {
        return reject('invalid_pr_ref', {
          note: 'the review PR locator is not a usable owner/repo#N or GitHub PR URL',
        });
      }
      const rawHead = (request.review.head ?? '').trim();
      const head = rawHead ? normalizeHeadSha(rawHead) : undefined;
      if (rawHead && !head) {
        return reject('invalid_head_sha', {
          note: 'the review head is not a commit SHA (7-40 hex characters)',
        });
      }
      const reviewFamily = reviewFamilyKey({ issueRef: request.issueRef, pr });
      if (!reviewFamily) {
        return reject('review_family_required', {
          note: 'review parameters need an issueRef or a pr to name the review family',
        });
      }
      if (heldBy !== undefined) {
        return reject('reviewer_family_busy', {
          activationId: heldBy,
          note: `dispatch ${heldBy} for PR family '${reviewFamily}' is being admitted `
            + 'right now, so starting a second reviewer would duplicate the family. Wait for it to '
            + 'return.',
        });
      }
      const decision = await this.decideReviewFamily({
        request,
        review: {
          ...(pr ? { pr } : {}),
          ...(head ? { head } : {}),
          ...(request.review.fresh === true ? { fresh: true } : {}),
        },
        familyKey: reviewFamily,
        activationId,
        attemptId,
        participantId,
        specialist: request.specialist,
        emit,
        reject,
      });
      if (decision.resumed) return decision.resumed;
      reviewOutcome = decision.outcome;
    }

    // SPECIALISTS-54: drain the pending-publication backlog before the first dispatch this
    // process serves. Not awaited into the refusal path — a backlog must never refuse a
    // dispatch — but awaited here so the pass has finished before any new settlement is
    // written, which keeps the reconciliation reads and the writes from interleaving.
    await this.republishOncePerProcess();

    const specialist = await this.loader.get(request.specialist, { modelOverride: request.modelOverride }).catch((error: unknown) => {
      // SPECIALISTS-4442: a Specialist the operator allow list names but cannot give a bridged
      // model is refused with its own code, never reported as an unknown name and never admitted.
      if (error instanceof ClaudeBridgeRouteModelMismatchError) {
        // Literal, not error.code: the refusal-reason set is asserted against the literal codes in
        // this file (dispatch-refusal-fix.test.ts). The dispatch test pins the two together.
        return reject('claude_bridge_route_model_mismatch', {
          requestedModel: error.model ?? undefined,
          note: error.message,
        });
      }
      return reject('unknown_specialist', {
        note: error instanceof Error ? error.message : String(error),
      });
    });
    if (!specialist) return reject('unknown_specialist');

    // CORE-2920: the host budget (I4). A new activation is a launch: refused here, before any
    // Issue is created or claimed, any workspace provisioned or any session built, with the
    // readings and limits in the note. A resume of an existing reviewer (above) starts nothing
    // and is not gated. A gate that could not run is never a silent pass: it is a runtime
    // warning, a forensic event and a `hostBudget` field on the returned handle.
    const budget = await this.hostBudget({
      subject: `specialist_dispatch ${request.specialist}`,
      issueRef: request.issueRef,
      ...(request.hostBudgetOverride ? { override: request.hostBudgetOverride } : {}),
      env: this.env,
      cwd: this.cwd,
    });
    if (budget.action === 'refuse') {
      return reject('host_budget_exceeded', { note: budget.message });
    }
    const hostBudgetResult = hostBudgetOutcome(budget);
    if (hostBudgetResult?.status === 'unchecked') {
      runtimeWarn('host-budget', `${request.specialist} dispatched UNCHECKED: ${hostBudgetResult.detail}`);
      emit('host_budget_unchecked', { reason: hostBudgetResult.detail });
    } else if (hostBudgetResult?.status === 'overridden') {
      // `xt budget check` writes the audit log and the Journal; this line is the host's own durable
      // record, and the only one when xt never ran (a timeout the dispatcher overrode).
      runtimeWarn('host-budget', `${request.specialist} dispatched OVERRIDDEN ("${request.hostBudgetOverride ?? ''}"): ${hostBudgetResult.detail}`);
      emit('host_budget_overridden', { note: hostBudgetResult.detail });
    }

    // SPECIALISTS-4502: ONE holder for every Substrate-side identity of this activation. The
    // shells have always carried the activation-scoped holder (CORE-2722), while the claim,
    // the dispatch check and the bind carried the role-level `specialist::<name>` instead — so
    // core's gh-pr-link saw an env holder that did not match the claim holder and skipped
    // --participant, and the PR link could not be made. Computed ONCE, from the loaded
    // specialist: the three Substrate sites must be the same string or the bind refuses with
    // issue_binding_failed, and two name sources (metadata.name vs the lookup name) would
    // silently diverge. `participantId` stays the role-level id for lineage, ask and settlement.
    const activationHolder = specialistHolderName(specialist.specialist.metadata.name, activationId);

    const execution = specialist.specialist.execution;
    const tier = execution.permission_required ?? 'READ_ONLY';
    // Lease waiver (specialist `execution.lease_waiver`): a read-tier observer that must run
    // bash (docker, mcpq, gh) holds a lease on an ISOLATED per-Issue worktree instead of
    // bypassing admission. The one-writer invariant holds per workspace: no other activation
    // ever uses that worktree. Deliberately not an admission carve-out (unlike the guard):
    // bwrap proves harmlessness per call, raw bash cannot, so the waiver provisions
    // isolation and the lease follows it.
    const leaseWaiver = execution.lease_waiver === true;

    // SPECIALISTS-102 parity follow-up: honour the specialist's configured threshold
    // exactly like legacy `sp run` (launch.ts:96 passes spec stall_detection to the
    // Supervisor). Precedence: explicit host dep (operator/test override) > spec >
    // shared default. The production construction sites need no change: the host
    // resolves the spec itself on every dispatch, so a configured threshold reaches
    // native the same way it reaches legacy.
    const specToolDurationWarnMs = specialist.specialist.stall_detection?.tool_duration_warn_ms;
    this.toolDurationWarnMsByActivation.set(
      activationId,
      this.toolDurationWarnMsByDep
        ?? normalizeToolDurationWarnMs(specToolDurationWarnMs)
        ?? STALL_DETECTION_DEFAULTS.tool_duration_warn_ms,
    );

    // Readers and writers are both admitted. A write tier does not gate admission here; it
    // selects the LEASE path below, and the lease is what makes a single writer safe. The
    // refusal this comment used to describe was removed when the lease was wired
    // (unitAI-rrdnt.21/.36) — a comment claiming writers are refused, above code that admits
    // them, is worse than no comment.
    const access: WorkspaceAccess = WRITE_TIERS.has(tier) ? 'write' : 'read';

    // The workspace is resolved BEFORE the work gate: the dispatch gate binds
    // workspace into its verdict, and it is available without the model or tool
    // contracts that follow.
    let workspace: WorkspaceIdentity = resolveWorkspace(this.cwd);

    // Shared Substrate work boundary (§8-§12). No Beads client, no bd
    // subprocess, no second readiness derivation: the gate lives in the
    // substrate dispatch service and this host only renders its refusals.
    let workItems: SpecialistWorkItemBoundary;
    try {
      workItems = await this.resolveWorkItems();
    } catch (error) {
      return reject('work_item_store_unavailable', {
        note: error instanceof Error ? error.message : String(error),
      });
    }

    // Inline-contract dispatch (§10): the host owns creation — validate →
    // create → attest → claim through the boundary, then dispatch against the
    // created issue. Adapters pre-check with validateContractText for the
    // refusal shape; inlineCreate re-validates authoritatively, so a refusal
    // here still leaves the board unchanged. Creation runs BEFORE any session
    // exists and claims WITH this activation's id, satisfying the strict
    // claim-activation equality the bind path enforces.
    const inlineContract = (request.contract ?? '').trim();
    const parentRef = (request.parentRef ?? '').trim();
    const kindParam = (request.kind ?? '').trim();
    // parent_ref and kind only parent/flavour an issue created from an inline
    // contract — alongside an existing issue they are conflicting, without a
    // contract there is nothing to parent or flavour.
    if (request.issueRef && parentRef) {
      return reject('parent_ref_and_ref', {
        note: 'parent_ref and issueRef were both provided — parent_ref only parents an issue created from an inline contract; provide exactly one of issueRef, contract',
      });
    }
    if (request.issueRef && kindParam) {
      return reject('kind_and_ref', {
        note: 'kind and issueRef were both provided — kind only flavours an issue created from an inline contract',
      });
    }
    if (parentRef && !inlineContract) {
      return reject('parent_ref_without_contract', {
        note: 'parent_ref was provided without contract — it only parents the issue created from an inline contract',
      });
    }
    if (kindParam && !inlineContract) {
      return reject('kind_without_contract', {
        note: 'kind was provided without contract — it only flavours the issue created from an inline contract',
      });
    }
    let autoCreatedRef: string | undefined;
    if (inlineContract) {
      if (request.issueRef) {
        return reject('contract_and_ref', {
          note: 'contract and issueRef were both provided — provide exactly one',
        });
      }
      // Adapters exclude epic structurally (zod enum); this authoritative guard
      // holds for programmatic callers that bypass them.
      if (kindParam && !(INLINE_ISSUE_KINDS as readonly string[]).includes(kindParam)) {
        return reject('unknown_kind', {
          note: `kind '${kindParam}' is not creatable — an ad hoc dispatch creates one of ${INLINE_ISSUE_KINDS.join(', ')}, never epic`,
        });
      }
      // Parent existence + openness BEFORE anything is created: a refused parent
      // leaves the board unchanged. Readiness is NEVER consulted — openness is
      // lifecycle only (`deferred` is accepted), dispatchability is not the test.
      let parentId: string | undefined;
      if (parentRef) {
        let parentView: WorkItemView;
        try {
          parentView = await workItems.view(parentRef);
        } catch (error) {
          return reject('parent_unresolvable', {
            note: `parent_ref '${parentRef}' resolves to no Substrate issue: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
        if (INLINE_PARENT_TERMINAL_STATES.has(parentView.lifecycleState)) {
          return reject('parent_terminal', {
            note: `parent_ref '${parentRef}' is lifecycle '${parentView.lifecycleState}' — a child cannot be parented under a done/cancelled/archived issue`,
          });
        }
        // Machine id: the producer's existence check keys on it, not on the locator.
        parentId = parentView.issueId;
      }
      // A blank explicit title is absence, not a title: Substrate rejects it, and
      // the default (which always names the specialist) is the honest fallback.
      const explicitTitle = (request.title ?? '').trim() || undefined;
      const titleSource = explicitTitle ? 'explicit' : 'default';
      const title = explicitTitle ?? defaultInlineTitle(request.specialist, inlineContract);
      const kind = kindParam || defaultKindForOutputType(execution.output_type);
      try {
        const created = await workItems.inlineCreate(inlineContract, {
          title,
          kind,
          ...(parentId ? { parentId } : {}),
          holder: activationHolder,
          activationId,
        });
        autoCreatedRef = created.ref;
        createdRefForRefusals = created.ref;
        releaseInlineClaimOnRefusal = () => {
          try {
            // The activation id is passed so the boundary releases only a claim THIS activation
            // took, rather than whatever is live (SPECIALISTS-53 review).
            workItems.releaseInlineClaim?.(created.ref, { activationId });
          } catch {
            // Cleanup must not change the outcome: the refusal is still a refusal.
          }
        };
        // Creation evidence (XT-108): surface, specialist, requester, parent, kind
        // and title-source, written at creation so the auto-created issue records that
        // it came from an ad hoc dispatch. Degrades like the rest of the boundary —
        // a surface inert without Substrate never fails the dispatch.
        //
        // Every interpolated value is flattened through the one dispatcher sanitizer first:
        // the note is a LINE-ORIENTED durable record, so a newline in any caller-supplied
        // value would forge extra lines in it (SPECIALISTS-4510).
        try {
          await workItems.journal(created.ref, 'note', {
            participantId,
            activationId,
            summary:
              'ad-hoc dispatch evidence: '
              + `surface=${evidenceValue(request.surface, 'unknown')} `
              + `specialist=${evidenceValue(request.specialist, 'unknown')} `
              + `requested_by=${evidenceValue(requestedByParticipantId, 'unknown')} `
              + `parent_ref=${evidenceValue(parentRef, 'none')} `
              + `issue_kind=${evidenceValue(kind, 'unknown')} title=${titleSource}`,
          });
        } catch {
          // Evidence is best-effort; the dispatch stands without it.
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.startsWith('inline contract is not a usable task contract')) {
          const rechecked = validateContractText(inlineContract);
          return reject('issue_not_dispatchable', {
            note: message,
            ...(!rechecked.ok ? { missing: rechecked.missing } : {}),
          });
        }
        // Creation infra failure (issue may exist without a claim): surface,
        // never claim the board is unchanged.
        throw error;
      }
    }
    const issueRef = autoCreatedRef ?? request.issueRef ?? '';
    if (issueRef) eventIssueRef = issueRef;
    if (!issueRef) {
      return reject('no_work_ref', {
        note: 'neither issueRef nor contract was provided — dispatch requires an existing issue or an inline contract',
      });
    }

    let view: WorkItemView;
    try {
      view = await workItems.view(issueRef);
    } catch (error) {
      return reject('issue_unresolvable', {
        note: error instanceof Error ? error.message : String(error),
      });
    }

    // A writer never mutates the dispatcher's checkout (SPECIALISTS-4310). A waived reader
    // gets the same isolation for the opposite reason: not to protect the checkout from its
    // writes, but to give its bash a workspace whose lease it may hold. Resolved before the
    // dispatch check so the gate, the bind, the lease and the session all see one workspace.
    if (request.fixRound && access !== 'write') {
      return reject('fix_round_requires_writer', {
        note: `a fix round places a writer on the PR branch, and ${request.specialist} resolves to a ${tier} tier`,
      });
    }
    if (access === 'write' || leaseWaiver) {
      try {
        const { created, ...provisioned } = request.fixRound && access === 'write'
          ? this.provisionFixRoundWorkspace(this.cwd, issueRef, request.specialist, request.fixRound)
          : this.provisionWriterWorkspace(this.cwd, issueRef, request.specialist);
        workspace = provisioned;
        if (created) removeFreshWorkspace = () => removeWriterWorkspace(this.cwd, provisioned);
      } catch (error) {
        if (error instanceof DispatchRejectedError) return reject(error.reason, { workspace: this.cwd, note: error.detail.note });
        throw error;
      }
    }

    // `--issue` is the prompt. An Issue that is not dispatchable (draft,
    // unattested, blocked, deferred, terminal) is refused here, before a model
    // turn is spent guessing at the scope it does not carry. Scope-expanding
    // requests refuse the same way (§39.1: requestedScope may only narrow).
    let dispatchCheck: Awaited<ReturnType<SpecialistWorkItemBoundary['check']>>;
    try {
      dispatchCheck = await workItems.check({
        ref: issueRef,
        specialist: request.specialist,
        holder: activationHolder,
        // The landed producer gate fences claimed dispatch on holder +
        // activation at CHECK time (anti-steal); the read-only check must
        // carry the same identity the bind will pin, or live-held issues
        // refuse here. Unclaimed issues ignore it.
        activationId,
        workspace: workspace.worktreePath,
      });
      // The first view is only for resolution/error reporting. Re-read the
      // admitted revision after the gate so prompt and StepContract cannot use
      // a pre-gate "latest" if an edit raced the read-only check.
      view = await workItems.view(issueRef);
      if (view.revision !== dispatchCheck.revision || view.contractHash !== dispatchCheck.contractHash) {
        return reject('issue_revision_diverged', {
          note: 'issue changed between resolution and the read-only dispatch check; retry against the new revision',
        });
      }
    } catch (error) {
      const note = error instanceof Error ? error.message : String(error);
      const missing = note.match(/missing(?: required sections)?:\s*([^;]+)/i)?.[1]
        ?.split(',').map((entry) => entry.trim()).filter(Boolean);
      return reject('issue_not_dispatchable', {
        note,
        ...(missing?.length ? { missing } : {}),
      });
    }

    // The definition's declared extension selection, resolved ONCE so the tool contract, the
    // resource loader and any future consumer cannot disagree. Before SPECIALISTS-57 the tool
    // contract was resolved without it and the loader resolved it separately twice below.
    const extensionSelection = resolveExecutionExtensionSelection(specialist.specialist.execution?.extensions);

    const toolContract = resolveRuntimeToolContract({
      level: tier,
      specialistName: request.specialist,
      specialistPermissions: specialist.specialist.permissions,
      // SPECIALISTS-57: the definition's OWN extension selection must reach the tool-contract
      // resolution, exactly as the legacy runner passes it (src/specialist/runner.ts:1098-1107).
      // Omitting it made the native path honour `execution.extensions: { gitnexus: false }` in
      // the resource loader (below) but NOT in the contract: with a healthy gitnexus the
      // catalog's hard deny then removed grep/find/ls from a specialist that had explicitly
      // turned gitnexus off to keep them, and `validateBeforeRun` refused the dispatch. On a
      // runner without gitnexus the deny is inactive and the same specialist dispatched fine,
      // so the defect was visible only on machines that had the extension installed.
      excludeExtensions: extensionSelection.excludeExtensions,
      extensionSources: extensionSelection.extensionSources,
      cwd: this.cwd,
    });
    if (!toolContract || toolContract.toolsList.length === 0) {
      return reject('empty_tool_contract', { tier });
    }

    // Admission (`validateBeforeRun`, including `required_tools`) runs AFTER the effective
    // contract is finalized and the prompt is rendered (unitAI-1pqtl.2 ordering:
    // discovery -> effective contract -> prompt render -> admission -> session creation),
    // so a discovered extension tool satisfies `required_tools` instead of refusing as
    // "missing from resolved runtime contract". See the call site after `renderTaskPrompt`.

    // Pre-phase scripts run locally BEFORE an AgentSession exists, matching the legacy
    // runner (src/specialist/runner.ts:1120+): a required script's nonzero exit refuses
    // the dispatch here, so no model turn is spent and no session is created, and the
    // captured stdout of every `inject_output` script reaches the prompt as
    // `$pre_script_output`. validateBeforeRun above already proved each script exists and is
    // executable, so a missing script refuses before this point rather than as a spawn error.
    const preScripts = specialist.specialist.skills?.scripts?.filter((s) => s.phase === 'pre') ?? [];
    const preScriptResults = preScripts.map((script) =>
      runScript(script.run ?? (script as unknown as { path?: string }).path, this.cwd, scriptDisplayName(script)));
    const requiredPreFailure = findRequiredPreScriptFailure(preScripts, preScriptResults);
    if (requiredPreFailure) {
      return reject('required_pre_script_failed', {
        note: formatRequiredPreScriptFailure(requiredPreFailure),
      });
    }
    const preScriptOutput = formatScriptOutput(
      preScriptResults.filter((_, index) => preScripts[index].inject_output),
    );

    const sdk = await this.loadSdk();
    // Fail closed rather than fall back to pi's auto-discovering DefaultResourceLoader:
    // a session that discovers its own skills is the exact defect this closes. The real
    // SDK always exports both (loadPiSdk validates them); only a stale or hand-rolled
    // SDK injection can land here.
    if (typeof sdk.DefaultResourceLoader !== 'function' || typeof sdk.getAgentDir !== 'function') {
      return reject('pi_sdk_resource_loader_unavailable', {
        note: 'this pi SDK cannot declare which skills a session loads, so the declared-skills contract cannot be honoured',
      });
    }

    // The full configured chain is the candidate list (unitAI-3emr7 reverses the
    // unitAI-rrdnt.35 never-fallback ruling, which settled every 429 as failed and wasted
    // the run). An explicit override replaces the chain — a chain of one — which mirrors
    // the CLI `backendOverride` path: a manual switch runs on exactly what was asked for,
    // never on a silent substitute. The walk itself happens below and in runWithFallback:
    // a retryable provider error (rate_limit/timeout/transient per the classifier shared
    // with the CLI runner) advances to the next model and the winner is recorded on the
    // snapshot, so attribution answers "what actually ran" rather than "what was first".
    // SPECIALISTS-4542: an Issue-backed dispatch of a Specialist that declares
    // `execution.model_by_scrutiny` takes the model for the PINNED revision's SCRUTINY. The
    // spec's own `model` stays the "configured" model, so `configured_model` vs `requested_model`
    // on the activation record shows the table acted. An explicit override wins and skips the table.
    // The table pick is derived once. An override skips it for model selection but still needs it to
    // say, in the decision entry, which model the override replaced.
    const tablePick = selectModelByScrutiny(execution.model_by_scrutiny, true, view.contract);
    const scrutinySelection: ScrutinySelection = request.modelOverride ? { kind: 'none' } : tablePick;
    const configuredChain = resolveModelChain(execution);
    const fullChain = scrutinySelection.kind === 'selected'
      ? resolveModelChain({ ...execution, model: scrutinySelection.model })
      : configuredChain;
    const configuredModel = configuredChain[0];
    // SPECIALISTS-4405 + SPECIALISTS-4600: the route decision is hoisted above the chain so an
    // explicit override can be normalized before the gate sees it. A bare `claude-opus-5-5`
    // override on a route-enabled Specialist otherwise resolves to the direct anthropic
    // provider and dies on its stale OAuth refresh (invalid_grant) at turn 1.
    const claudeBridge = claudeBridgeRouteEnabled(execution);
    const effectiveModelOverride = normalizeClaudeBridgeOverride(request.modelOverride, claudeBridge);
    const modelChain = effectiveModelOverride ? [effectiveModelOverride] : fullChain;
    const requestedModel = effectiveModelOverride ?? fullChain[0];
    if (request.thinkingOverride !== undefined && !(THINKING_LEVELS as readonly string[]).includes(request.thinkingOverride)) {
      return reject('invalid_thinking_override', {
        thinkingOverride: request.thinkingOverride,
        note: `supported thinking levels: ${THINKING_LEVELS.join(', ')}`,
      });
    }
    const thinkingLevel = request.thinkingOverride ?? execution.thinking_level;
    if (!requestedModel) return reject('no_model_configured');

    // An explicit override that is unavailable must fail here rather than silently
    // running on something else. Both halves of the gate are required — see model-gate.ts.
    // Without an override the walk starts here: the first HONOURABLE model wins the
    // dispatch-time session, and an unavailable primary with a configured fallback is
    // skipped with forensics rather than spending a turn failing. Post-dispatch provider
    // failures continue the same walk inside runWithFallback.
    const modelRuntime = await createGateModelRuntime(sdk);
    // SPECIALISTS-4405: the Claude Code route is opt-in per definition, and it is a hard
    // requirement of the opt-in — a Specialist that asked for the bridge and silently ran on a
    // built-in provider would report a run nobody can attribute. Checked BEFORE the gate so the
    // refusal names the missing install rather than reporting the model as unavailable.
    // BOTH halves: the definition selects the route, the operator enables it on this machine.
    // A repository can write the definition layer but cannot write the global user config, which
    // is why the flag alone must never load the bridge (SPECIALISTS-4405 review finding 1).
    // (`claudeBridge` itself is computed above, beside the override normalization it feeds.)
    const claudeBridgePath = claudeBridge ? resolveClaudeBridgeExtensionPath() : undefined;
    if (claudeBridge && !claudeBridgePath) {
      return reject('claude_bridge_unavailable', {
        note: claudeBridgeUnavailableNote(),
      });
    }
    // The gate cannot resolve a provider that only exists once the session binds its extensions,
    // so it is told which providers to admit provisionally (and the host verifies them below).
    gateExtensionProviders.set(modelRuntime, claudeBridgeExtensionProviders(claudeBridge));
    let modelIndex = 0;
    let modelCheck = await checkModelForRuntime(sdk, modelRuntime, modelChain[0] ?? '');
    // A bridged primary with the route off is refused, never walked: substituting the next model
    // would report a successful run on a provider the definition did not ask for.
    if (!modelCheck.ok && !claudeBridge && modelChain[0]?.startsWith(`${CLAUDE_BRIDGE_PROVIDER}/`)) {
      return reject('model_unavailable', {
        requestedModel: modelChain[0],
        note: `${modelCheck.reason ?? 'No models match'} (the Claude Code route is off: ${claudeBridgeOffSwitches(execution, operatorClaudeBridgeEnabled, request.specialist).join(' and ')} is not enabled; not falling back to another provider)`,
      });
    }
    while ((!modelCheck.ok || !modelCheck.model) && modelIndex < modelChain.length - 1) {
      const skipped = modelChain[modelIndex];
      emit('model_fallback', {
        from_model: skipped ?? null,
        to_model: modelChain[modelIndex + 1],
        error_class: 'unavailable',
        terminal: false,
        note: modelCheck.reason ?? null,
      });
      modelIndex += 1;
      modelCheck = await checkModelForRuntime(sdk, modelRuntime, modelChain[modelIndex] ?? '');
    }
    if (!modelCheck.ok || !modelCheck.model) {
      return reject('model_unavailable', {
        requestedModel: modelChain[modelIndex] ?? requestedModel,
        note: modelCheck.reason,
      });
    }
    const resolvedModel = modelCheck.resolvedModel ?? modelChain[modelIndex] ?? requestedModel;

    // Discover-then-pin (unitAI-1pqtl.2): the definition's declared extension sources,
    // resolved ONCE so the tool contract, discovery, the resource loader and any future
    // consumer cannot disagree. The curated set is what the legacy CLI re-enables after
    // `--no-extensions` (shared helper so the two runtimes cannot drift), plus the
    // definition's own declared sources with the same-identity de-dup rule (unitAI-il2io).
    // Resolved here — before discovery, the effective contract, the prompt and admission —
    // so every later consumer reuses these values instead of re-resolving.
    const curatedExtensions = resolveCuratedExtensionPaths({
      permissionLevel: tier,
      resolvedToolContract: toolContract,
      claudeBridge,
    });
    const declaredExtensions = extensionSelection.extensionSources;
    const { local: declaredLocalExtensions, skipped: skippedDeclaredSources } =
      resolveDeclaredExtensionSources(declaredExtensions, {
        ...defaultExtensionSourceResolutionEnv,
        // The same agent-directory resolution the runtime already uses for the loader
        // (`sdk.getAgentDir()` below): the `git:` cache root is derived from it, never
        // hardcoded from `$HOME`, and no second cache or download path is invented.
        piAgentDir: () => sdk.getAgentDir(),
      });
    // Skipped sources (`git:` with no checkout, `http:`/`https:`/`ssh:`, uninstalled `npm:`)
    // stay reported-and-skipped here (unitAI-1pqtl.3 option A). A stricter refusal for
    // unresolvable enabled sources was REJECTED — `git:github.com/alonw0/pi-claude-link` is
    // enabled fleet-wide, so refusing would block every activation under the default config.
    // This bead refuses the SILENT failure instead: a RESOLVED source whose discovery
    // yields an empty set (a non-existent path loads with NO error) is a refusal, not a
    // skip, detected positively inside `discoverDynamicExtensionTools`.
    for (const source of skippedDeclaredSources) {
      runtimeWarn('extension-discovery', formatSkippedExtensionSourceMessage(source).trim());
    }
    const { kept: dynamicExtensions, dropped: droppedExtensions } = deduplicateExtensionSources(
      curatedExtensions.dedupeAgainstDynamic,
      declaredLocalExtensions,
    );
    for (const { dropped, keptAs } of droppedExtensions) {
      runtimeWarn('python-kernel', `DEDUP: skipping duplicate extension source '${dropped}' (same as '${keptAs}'; kept '${keptAs}').`);
    }

    // Discovery runs exactly once per activation, before the effective contract, the prompt,
    // admission and any real session — so a child can never hold more than the contract it
    // was shown, and every real/retry/fallback session pins the identical finalized allowlist.
    //
    // SPECIALISTS-83: the double session_start is bounded and observable. A dynamic
    // activation creates exactly two extra fenced sessions (the builtin baseline above plus
    // the discovery session below), so each enabled extension runs its load-time work twice
    // per activation. The `extension_discovery_sessions` forensic signal states that bound
    // and why, so an operator or forensic reader can see the cost; a no-dynamic-source
    // activation creates zero extra sessions and emits no signal.
    const emitDiscoverySessionsSignal = (): void => {
      emit('extension_discovery_sessions', {
        fenced_sessions: 2,
        baseline_session: 'builtin-enumeration (never prompted)',
        discovery_session: 'extension-discovery (never prompted)',
        dynamic_sources: dynamicExtensions.join(','),
        note: 'builtin baseline enumerated with no dynamic sources so a shadowed builtin stays distinguishable from an extension tool; discovery enumerates the declared sources; each enabled extension runs load-time work twice per activation',
      });
    };
    let discovery: DynamicExtensionDiscovery;
    try {
      discovery = await discoverDynamicExtensionTools({
        sdk,
        cwd: workspace.worktreePath,
        agentDir: sdk.getAgentDir(),
        dynamicExtensions,
        model: modelCheck.model,
        // F1 + R3.1: every name the child can hold regardless of pinning — granted natives
        // ∪ base extensionTools (catalog-granted, e.g. gitnexus_query) ∪ ask/escalate. A
        // non-builtin registry entry for any of these means an enabled extension shadows a
        // trusted name; the `already`-filter in the materializer handles the PIN, not the
        // LOAD, so this must refuse. deniedNativeTools stays excluded (not held) and pinned
        // names need no protection (extension-attributed by construction).
        reservedNames: [...toolContract.nativeTools, ...toolContract.extensionTools, ...HOST_TOOL_NAMES],
        // A′ attribution (unitAI-1pqtl.3): the registry labels expected for the remote
        // sources THIS activation resolved, derived from the declared set (never a
        // hardcoded list, never a wildcard). REQUIRED with no default, like reservedNames.
        allowedRemoteSources: expectedRemoteExtensionLabels(declaredExtensions, skippedDeclaredSources),
      });
      if (dynamicExtensions.length > 0) emitDiscoverySessionsSignal();
    } catch (error) {
      if (dynamicExtensions.length > 0) emitDiscoverySessionsSignal();
      const note = error instanceof Error ? error.message : String(error);
      // Loud, specific reason for the shadow case (F1): names the tool and the source.
      // All other discovery failures stay under the generic fail-closed reason.
      if (note.includes('shadows granted tool')) {
        return reject('extension_tool_shadowed', { note });
      }
      return reject('extension_discovery_failed', { note });
    }
    const effectiveToolContract = withDiscoveredExtensionTools(toolContract, {
      pinned: discovery.pinned,
      refusedCollisions: discovery.refusedCollisions,
      refusedProvenance: discovery.refusedProvenance,
    });
    if (discovery.refusedCollisions.length > 0 || discovery.refusedProvenance.length > 0) {
      emit('extension_tools_refused', {
        refused_collisions: discovery.refusedCollisions.join(',') || null,
        refused_provenance: discovery.refusedProvenance.join(',') || null,
        pinned: discovery.pinned.join(',') || null,
      });
    }
    if (discovery.pinned.length > 0) {
      emit('extension_tools_discovered', {
        pinned: discovery.pinned.join(','),
        sources: dynamicExtensions.join(','),
      });
    }

    // PRD Phase 10 / §52. A writer takes the lease BEFORE a session exists, so contention
    // is refused without spending a model turn, and so a refused writer never reaches the
    // point where it could mutate anything. A reader takes nothing: it is not entitled to
    // the lease, and `admitToolCall` refuses it every mutating call for that reason.
    // A WAIVED reader takes the lease on its isolated worktree (provisioned above): the only
    // lease a read tier may ever hold, and only there.
    //
    // `acquire` throws DispatchRejectedError on contention and on an uncertain lease, and
    // both are correct refusals rather than errors — an uncertain workspace is never
    // stolen, because a holder whose liveness is unknown may still be mutating it and only
    // reconciliation decides what happened (`workspace-reconcile.ts`).
    if (access === 'write' || leaseWaiver) {
      try {
        acquireLease({
          workspace,
          activationId,
          attemptId,
          specialist: request.specialist,
          ...(leaseWaiver ? { leaseWaiver: true } : {}),
        });
      } catch (error) {
        if (error instanceof DispatchRejectedError) {
          emit('lease_denied', {
            workspace: workspace.worktreePath,
            reason: error.reason,
            note: error.detail.holder,
          });
        }
        emit('activation_rejected', { reason: 'workspace_lease_unavailable' });
        // Rebuilt rather than rethrown so the created ref is named without losing the acquire's own
        // reason and holder detail: a caller needs to know WHO holds the workspace, and that the
        // inline contract already left a claimed issue behind (SPECIALISTS-45).
        // The inline claim is released on this path too: this refusal throws a rebuilt error rather
        // than going through reject(), so routing the release only through reject would leave the
        // claim held on exactly the path where the workspace was the problem (SPECIALISTS-53).
        releaseClaimForRefusal();
        removeWorkspaceOnRefusal();
        if (error instanceof DispatchRejectedError && createdRefForRefusals) {
          throw new DispatchRejectedError(error.reason, {
            ...error.detail,
            created_ref: createdRefForRefusals,
          });
        }
        throw error;
      }
      emit('lease_acquired', { workspace: workspace.worktreePath, lease_waiver: leaseWaiver });
      releaseOwnLease = () => {
        try {
          releaseLease(workspace, activationId);
          emit('lease_released', { workspace: workspace.worktreePath, reason: 'activation_refused' });
        } catch (error) {
          // A refusal is still a refusal: cleanup failing must not turn it into a different
          // outcome, exactly as teardown is never failed by a release that could not run.
          emit('lease_release_failed', {
            workspace: workspace.worktreePath,
            note: error instanceof Error ? error.message : String(error),
          });
        }
      };
    }

    // PRD §15: bound this activation to its role. Derived and in-memory — compiling a
    // StepContract creates no issue, chain, or graph (Phase 4, invariant 4).
    // Compiled from the RESOLVED issue revision: the contract the worker sees
    // is the contract the gate admitted, not a later "latest" (§9).
    const stepContract = compileStepContract({
      work: { ref: view.ref, title: view.title, contract: view.contract },
      revision: dispatchCheck.revision,
      specialist: specialist.specialist.metadata.name,
      responseFormat: execution.response_format,
      now: this.now,
    });

    emit('step_contract_compiled', {
      root_work_ref: stepContract.rootWorkRef,
      inputs: stepContract.inputs.length,
      outputs: stepContract.outputs.length,
      non_goals: stepContract.nonGoals.length,
      constraints: stepContract.constraints?.length ?? 0,
      validation: stepContract.validation?.length ?? 0,
      source_issue_revision: stepContract.provenance.sourceIssueRevision ?? null,
    });

    // `activation_admitted` telemetry moved after prompt render + admission (unitAI-1pqtl.2):
    // it must carry the FINALIZED effective allowlist, and admission must see the prompt it
    // admits. See the emit after `systemPrompt` below.

    // §11: lineage comes from Substrate parent_child edges, not a Beads
    // dependency walk, and obeys the same inheritance rules as the store.
    const epicAncestors = await workItems.epicAncestors(issueRef, request.epicContextDepth ?? 0);

    // Dependency context for completed blockers, from the SAME Substrate edge graph and the
    // SAME boundary that supplies epicAncestors — never a second traversal. Without this a
    // child never sees the contracts that unblocked it (SPECIALISTS-22).
    const completedBlockers = await workItems.completedBlockers(issueRef, 1);

    // The Issue's resolved contextRefs (own + inherited), Substrate's revisioned channel for
    // stage context. Rendered as evidence under the contract; the hash is checked against the
    // ExecutionBinding below so the prompt shows exactly the context the binding records.
    let resolvedContext: ResolvedContextView | null = null;
    try {
      resolvedContext = (await workItems.resolvedContext?.(issueRef)) ?? null;
    } catch (error) {
      return reject('context_unresolvable', {
        note: error instanceof Error ? error.message : String(error),
      });
    }

    const isReviewer = specialist.specialist.metadata.name === 'reviewer';

    const rendered = renderTaskPrompt({
      specialist: specialist.specialist,
      // Both the cwd the prompt reports and the boundary it names come from
      // `workspace`; the session below is created with the same value. No two
      // derivations to drift.
      cwd: workspace.worktreePath,
      worktreeBoundary: workspace.worktreePath,
      beadId: view.ref,
      bead: workItemAsRecord(view),
      epicAncestors: epicAncestors.map(workAncestorAsRecord),
      completedBlockers: completedBlockers.map(workAncestorAsRecord),
      contextRefsSection: renderContextRefsSection(resolvedContext),
      preScriptOutput,
      // $resolved_tool_contract: 7 shipped specialists interpolate it, and explorer's template
      // instructs the model to "Read resolved tool contract first". The renderer treats an
      // unsupplied optional placeholder as an intentional EMPTY, so omitting it here did not
      // fail loudly — it silently handed those specialists a contract block that pointed at
      // nothing. Filled from the FINALIZED effective contract (base + discovered), so the
      // prompt and the enforced gate cannot disagree: a child never holds more than the
      // contract it was shown (unitAI-1pqtl.2).
      variables: {
        resolved_tool_contract: formatResolvedToolContract(effectiveToolContract, 'discover-then-pin'),
      },
      // Reviewer diff context is EXECUTION-ONLY, so it enters through the hook rather than
      // the pure renderer — and it must land before the prompt hash, exactly as it does on
      // the legacy path. Without it the reviewer role loses its diff entirely.
      ...(isReviewer
        ? {
            appendExecutionContext: createReviewerDiffAppendHook((message) => runtimeWarn('reviewer-diff', message)),
          }
        : {}),
    });

    // Mandatory-rules resolution failure: FAIL CLOSED, deliberately.
    //
    // The two legacy consumers disagree — `sp run` warns and continues, the read-only
    // renderer treats it as fatal "precisely so a coordinator can never launch silently
    // missing its rules". Native dispatch IS a coordinator launch, which is the case the
    // renderer's fatal policy exists to protect, so a specialist that cannot be given its
    // mandatory rules is refused here rather than launched without them. Silent omission
    // is the one option neither legacy consumer chose.
    if (rendered.mandatoryRulesError) {
      return reject('mandatory_rules_unavailable', {
        note: `mandatory rules could not be resolved, and a native activation is never launched without them: ${rendered.mandatoryRulesError}`,
      });
    }

    // The same injection metadata the legacy path emits, so the Fleet can answer "which
    // rules did this activation actually run under".
    if (rendered.mandatoryRules && rendered.mandatoryRulesBlock?.trim()) {
      const rules = rendered.mandatoryRules;
      emit('mandatory_rules_injection', {
        source: 'mandatory_rules_injection',
        sets_loaded: rules.setsLoaded,
        rules_count: rules.ruleCount,
        inline_rules_count: rules.inlineRulesCount,
        globals_disabled: rules.globalsDisabled,
        token_estimate: rules.injectedTokens,
        budget_limit: rules.budgetLimit,
        candidate_tokens: rules.candidateTokens,
        injected_tokens: rules.injectedTokens,
        injected_section_ids: rules.injectedSectionIds,
        evicted_section_ids: rules.evictedSectionIds,
        payload_digest: rules.payloadDigest,
        outcome: rules.outcome,
      });
    }

    // Resolved ONCE from the definition, exactly as the legacy call site does
    // (src/specialist/runner.ts: `resolveOutputContractSchema(responseFormat, outputType,
    // prompt.output_schema)`). The native path used to hardcode `undefined`, so every
    // specialist declaring `prompt.output_schema` was asked for structured output by its
    // prompt and never told the schema (SPECIALISTS-5).
    const responseFormat = execution.response_format ?? 'text';
    const outputType = execution.output_type ?? 'custom';
    const outputContractSchema = resolveOutputContractSchema(
      responseFormat,
      outputType,
      specialist.specialist.prompt.output_schema,
    );

    const systemPrompt = buildSystemPrompt({
      systemPromptTemplate: specialist.specialist.prompt.system ?? '',
      templateVariables: rendered.beadTemplateVariables ?? {},
      bare: execution.bare ?? false,
      runCwd: workspace.worktreePath,
      specialistName: specialist.specialist.metadata.name,
      inputIssueRef: view.ref,
      responseFormat,
      outputType,
      outputContractSchema,
      beadContextText: rendered.beadContextText ?? '',
      // The work-item port became async (SPECIALISTS-4398), and this hook feeds a
      // synchronous prompt builder that uses the title only for a best-effort
      // GitNexus symbol pre-query. Returning null keeps the prompt build synchronous
      // and costs a hint, never correctness; the bd-memory text it once carried is
      // retired anyway. Widening the prompt builder to async is a separate change.
      readBeadForMemory: () => null,
    });

    // Admission AFTER prompt rendering (unitAI-1pqtl.2 ordering): the effective contract is
    // finalized before the prompt, and the prompt is rendered before admission, so
    // `required_tools` validation sees discovered extension names instead of refusing them
    // as "missing from resolved runtime contract". Fail-closed before any model turn and
    // before any real session exists; the lease taken above is released via `reject()`.
    //
    // The validator stays injectable so COMPOSITION and ADMISSION can be exercised
    // separately (XTRM-84 4c). The default is the real `validateBeforeRun`.
    try {
      this.admission(specialist, tier, effectiveToolContract);
    } catch (error) {
      return reject('preflight_failed', {
        note: error instanceof Error ? error.message : String(error),
      });
    }

    emit('activation_admitted', {
      tier, access, lease_waiver: leaseWaiver,
      configured_model: configuredModel ?? null,
      requested_model: requestedModel,
      resolved_model: resolvedModel,
      model_override: Boolean(request.modelOverride),
      // SPECIALISTS-4542: how model_by_scrutiny acted on this dispatch, so "which level picked
      // this model" is answerable from the admission event without a new event name.
      model_by_scrutiny: scrutinySelection.kind === 'selected' ? scrutinySelection.level : null,
      model_by_scrutiny_fallback: scrutinySelection.kind === 'fallback' ? scrutinySelection.reason : null,
      thinking_level: thinkingLevel ?? null,
      thinking_override: request.thinkingOverride !== undefined,
      workspace: workspace.worktreePath,
      tools: effectiveToolContract.toolsList.join(','),
      custom_tools: [ASK_TOOL, ESCALATE_TOOL, ...(specialist.specialist.execution?.fix_round ? [FIX_ROUND_TOOL] : [])].join(','),
    });
    emit('activation_starting', { pi_session_id: null });

    // The ask/escalate tools are CUSTOM tools, admitted alongside the resolved allowlist
    // rather than added to it. A read-only Specialist gains the ability to ask without
    // gaining any mutation capability — asking is not a workspace operation.
    const askContext: AskToolContext = {
      transport: this.interactions,
      activationId,
      currentAttemptId: () => this.registry.get(activationId)?.snapshot.attemptId ?? attemptId,
      self: participantId,
      parent: requestedByParticipantId ?? 'unknown',
      onAsk: (kind, body) => {
        const record = this.registry.get(activationId);
        if (record) record.snapshot.state = kind === 'escalation' ? 'escalated' : 'needs_reply';
        if (record) this.save(record.snapshot);
        emit(kind === 'escalation' ? 'escalation_raised' : 'clarification_requested', { body });
      },
      onAnswered: (kind) => {
        const record = this.registry.get(activationId);
        // A stop cancels pending asks to unblock the child's tool call. That resolution is
        // a cancellation, not an answer, and disposal already owns the state — saying
        // 'answered' here would record a resolution that never happened.
        if (record?.snapshot.state === 'stopping') return;
        if (record) record.snapshot.state = 'running';
        if (record) this.save(record.snapshot);
        emit(kind === 'escalation' ? 'escalation_resolved' : 'clarification_answered');
      },
    };
    const askTools = createAskTools(sdk, askContext);


    // Fix-round routing (SPECIALISTS-4544). Only a definition that declares `execution.fix_round`
    // gets the tool, and the tool can start only that definition's named executor with a contract
    // the tool renders. Findings go to the Issue's Journal, not to the coordinator's inbox.
    const fixRoundConfig = specialist.specialist.execution?.fix_round;
    const fixRoundTools = fixRoundConfig
      ? createFixRoundTools(sdk, {
          executor: fixRoundConfig.executor,
          maxRounds: Math.min(fixRoundConfig.max_rounds ?? FIX_ROUND_HARD_MAX, FIX_ROUND_HARD_MAX),
          self: participantId,
          activationId,
          // The PR's Issue is derived from the PR, never taken from the caller (review rounds 4 and 5):
          // the `issue=` of its xtrm marker, read the way merge-guard reads it, and nothing else. There
          // is NO fallback to this reviewer's family: that is the reviewer's own task Issue, and a
          // replaced reviewer would count on its own Journal. A PR without a usable marker is refused.
          resolvePrIssue: async (pr) => {
            const marker = resolvePrMarkerIssue(await this.prBody(pr));
            if (marker.kind === 'issue') return marker.ref;
            if (marker.kind === 'ambiguous') {
              throw new Error(`the PR body carries xtrm markers naming different Issues (${marker.refs.join(', ')}); leave exactly one`);
            }
            if (marker.kind === 'unsafe') throw new Error(`the PR marker names '${marker.ref}', which is not a Substrate ref`);
            return undefined;
          },
          sameIssue: async (left, right) => {
            const [a, b] = await Promise.all([workItems.view(left), workItems.view(right)]);
            return a.issueId === b.issueId;
          },
          listFindings: async (ref) => {
            if (!workItems.listEntrySummaries) throw new Error('this work boundary cannot list Journal entries');
            // No limit: a forward LIMIT would drop the NEWEST rounds on a long Journal and under-read the count.
            return workItems.listEntrySummaries(ref, 'finding');
          },
          appendFinding: async (ref, summary) => {
            if (!workItems.appendSummaryEntry) throw new Error('this work boundary cannot append a Journal entry with a sequence');
            return workItems.appendSummaryEntry(ref, 'finding', summary, { participantId, activationId });
          },
          dispatchExecutor: async (input) => {
            // The executor answers to the REVIEWER, not to the lead (SPECIALISTS-4544 VALIDATION 1:
            // no message to the lead). Its dispatcher is this activation, with no coordinator
            // session, so its settlement publishes to the Journal and wakes nobody else. The
            // reviewer is resumed for the delta review below instead.
            const handle = await this.start({
              specialist: input.executor,
              contract: input.contract,
              title: input.title,
              kind: 'task',
              // Parented under the PR's Issue, so the fix is reachable from the Issue the coordinator
              // reads. A terminal PR Issue refuses here (`parent_terminal`) and the round is withdrawn:
              // a closed Issue takes no fix round.
              parentRef: input.issueRef,
              fixRound: { prIssueRef: input.issueRef, branch: input.branch, head: input.head, files: input.files },
              requestedByParticipantId: participantId,
              surface: 'fix-round',
            });
            this.wakeReviewerAfterFixRound({
              reviewerActivationId: activationId,
              executorActivationId: handle.activationId,
              executorResult: handle.result,
              prIssueRef: input.issueRef,
              pr: input.pr,
              head: input.head,
            });
            return { activationId: handle.activationId, issueRef: handle.issueRef };
          },
          escalate: createAskFn(askContext).bind(null, 'escalation'),
          emit: (name, payload) => emit(name, payload),
        })
      : [];

    // CORE-2525/2528 identity, SPECIALISTS-4456 channel: the activation's identity is
    // built here and handed to the activation's OWN shells through the bash tool's
    // `spawnHook` (see `createGuardedTools`). It is deliberately NOT written to
    // `process.env` any more.
    //
    // A native activation runs in the HOST process, and the host may be another agent: a
    // Pi worker dispatching a read-tier activation used to inherit that activation's
    // `XTRM_ROLE` and tier, so its own `git push` refused with "the reviewer role does not
    // push; no credential is offered" (SPECIALISTS-4456). One process env cannot carry two
    // identities, and the dispatcher's identity is the one that must not move.
    //
    // CORE-2524.4 still holds, and is now scoped to the child: each shell's PATH is composed
    // with the gh shim directory first (inside the spawn hook, from the PATH pi resolved for
    // that spawn, so pi's own managed bin directory survives), so the activation's `gh` is
    // the shim and not the real binary. The host's own PATH is untouched, which is the point
    // — the dispatcher's `gh` must resolve to the dispatcher's identity.
    const activationLaunchEnv = resolveAgentLaunchEnv({
      holder: activationHolder,
      roleName: specialist.specialist.metadata.name,
      cwd: workspace.worktreePath,
      // The lookup runs in the host env, so `xt` resolves the role; only the ANSWER is
      // scoped to the child.
      env: process.env,
      run: this.identityEnvRun,
    });
    // PATH cannot be precomputed here: the hook must compose it from the PATH pi gives the
    // spawn, or it would drop pi's managed bin directory (fd, rg). The launcher's PATH is
    // therefore stripped and only the shim directory is passed on.
    const { PATH: _launchPath, ...activationEnv } = activationLaunchEnv;
    // SPECIALISTS-4503: the ONE dispatcher value of this dispatch, resolved at the top of
    // start(). Its known keys ride the activation env; every key it cannot supply is DELETED,
    // never inherited, because the host env's `XTRM_DISPATCHER_*` is the host's own
    // dispatcher — the grandparent.
    Object.assign(activationEnv, dispatcherEnv.env);
    const activationShimDir = shimBinDir(process.env);
    // SPECIALISTS-4487: when the contract grants python and this activation
    // carries an identity, the kernel must NOT spawn from the host env. Load
    // its factory inline with this activation's env overlay (below, at the
    // resource loader) instead of the path-loaded copy; any load failure
    // keeps the path load and the warning that follows.
    const pythonKernelPath = resolvePiExtensionsPythonKernelPath();
    const loadedPythonKernel =
      effectiveToolContract.toolsList.includes('python') &&
      pythonKernelPath !== null &&
      hasActivationEnv(activationEnv, activationShimDir, dispatcherEnv.unset)
        ? await this.loadPythonKernelFactory(pythonKernelPath)
        : undefined;
    // Capability gate: an install predating envOverlay ignores the option, so
    // applying it there would only silence the warning while the leak stays.
    // Only a build exporting PYTHON_KERNEL_ENV_OVERLAY_SUPPORT replaces the
    // path load; anything else keeps the path load and the warning below.
    const pythonKernelFactory = loadedPythonKernel?.supportsEnvOverlay ? loadedPythonKernel.factory : undefined;
    // Visibility for the one limit the hook cannot cover: a tool whose child inherits the
    // host env runs as the dispatcher, not as this activation (SPECIALISTS-4487).
    const uncoveredSpawns = uncoveredHostEnvSpawns(effectiveToolContract.toolsList);
    if (uncoveredSpawns.length > 0 && pythonKernelFactory === undefined && hasActivationEnv(activationEnv, activationShimDir, dispatcherEnv.unset)) {
      warnIdentityEnv(
        `activation ${activationId} grants ${uncoveredSpawns.join(', ')}, whose child processes ` +
        `inherit the dispatching session's identity rather than the activation's ` +
        `(SPECIALISTS-4487); its bash and powershell calls carry the activation's`,
      );
    }
    // SPECIALISTS-4498: on the Claude Code route the model is a child pi-claude-bridge spawns from
    // the HOST env plus the request's provider env, so the identity rides that provider env on
    // this dispatch's own runtime — never `process.env`.
    // A bridge provider env turns an empty value into a DELETE, so the dispatcher keys the
    // activation cannot supply clear the host's inherited value on this channel too.
    if (claudeBridge && !scopeBridgedChildEnv(modelRuntime, { ...activationEnv, ...bridgedDispatcherEnv(dispatcherEnv) }) && Object.keys(activationEnv).length > 0) {
      warnIdentityEnv(
        `activation ${activationId}: the model runtime cannot carry a provider env, so its Claude Code ` +
        `child inherits the dispatching session's identity rather than the activation's (SPECIALISTS-4498)`,
      );
    }
    // The git credential-helper reset cannot ride the provider env (the bridge turns an empty value
    // into a delete), so the child keeps the dispatching session's git configuration.
    if (claudeBridge && bridgeGitBlockOmitted(activationEnv)) {
      warnIdentityEnv(
        `activation ${activationId}: its git credential-helper reset cannot ride the Claude Code route's ` +
        `provider env, so its Claude Code child's git uses the dispatching session's git configuration (SPECIALISTS-4498)`,
      );
    }
    // The tier channel stays on the CLI-spawn path only. In process the guard is loaded
    // for READ_ONLY sessions and sandboxes every bash call unconditionally, which is what
    // authorizes them; its `tierRefusal` would refuse a NON-read-only tier, and a
    // non-read-only tier never loads the guard. Writing the tier to `process.env` therefore
    // protected nothing and downgraded the dispatcher (SPECIALISTS-4456).
    // PRD §52: the mutating builtins are RECONSTRUCTED and wrapped here, so the only
    // mutating tool the child can reach is one that consults the lease on every call. A
    // guard each frontend has to remember to call is optional enforcement; this one cannot
    // be skipped, because the frontend is not involved (unitAI-rrdnt.36.2).
    const guardedTools = createGuardedTools(sdk, {
      toolNames: effectiveToolContract.toolsList,
      cwd: workspace.worktreePath,
      env: activationEnv,
      unset: dispatcherEnv.unset,
      shimDir: activationShimDir,
      // Lease admission with the phase-1 guard carve-out: sandboxed bash in a
      // guard-loaded session is not a mutation, so the lease does not refuse it.
      admit: createNativeToolAdmission({
        guardLoaded: curatedExtensions.all.includes(getPermissionGuardExtensionPath() ?? ''),
        workspace,
        activationId,
      }),
    });

    if (guardedTools.unguardable.length > 0) {
      // A mutating tool we cannot reconstruct cannot be fenced. Passing it through would
      // make the lease decorative for exactly the calls it exists to stop, so the dispatch
      // is refused and the names are named.
      emit('lease_denied', {
        workspace: workspace.worktreePath,
        note: `cannot guard mutating tools: ${guardedTools.unguardable.join(', ')}`,
      });
      return reject('unguardable_mutating_tools', {
        note: `these tools mutate and cannot be fenced by the workspace lease on this runtime: ${guardedTools.unguardable.join(', ')}`,
      });
    }

    // Built ONCE, before any attempt: every session created below — the first, a
    // fallback model, a retry — must see the same declared resources and the identical
    // finalized allowlist. `reload()` is explicit because createAgentSession only reloads
    // a loader it constructed itself. Extension paths reuse the discovery-time resolution
    // above (`curatedExtensions` + `dynamicExtensions`), never re-resolved, so discovery,
    // the real loader and the effective contract cannot disagree.
    // Known accepted gap (R3.4a, no behaviour change): the real loader loads curated
    // extensions too, while discovery loads only dynamic sources — so a CURATED extension
    // shadowing a granted native is undetected by the reserved-name check. Accepted because
    // curated paths are host-resolved and in-repo, not operator-supplied: the trust boundary
    // the shadow refusal protects is the operator-enabled dynamic set. Do not add a scan.
    // Phase-1 permission guard (SPECIALISTS-4285): sandboxed bash for
    // READ_ONLY unless SPECIALISTS_PERMISSION_GUARD=0. The guard -e rides the
    // curated set above; READ_ONLY bash granted but not loaded is a dispatch
    // refusal, never an unsandboxed session — a surface that cannot load the
    // guard must not grant READ_ONLY bash. (LOW/MEDIUM/HIGH grant bash via
    // catalog; phase 2 confines those.)
    if (
      tier === 'READ_ONLY' &&
      toolContract.nativeTools.includes('bash') &&
      !curatedExtensions.all.includes(getPermissionGuardExtensionPath() ?? '')
    ) {
      return reject('permission_guard_unavailable', {
        note:
          'the resolved contract grants READ_ONLY bash but the permission guard is not in the ' +
          'loaded extension set; refusing rather than running unsandboxed',
      });
    }
    try {
    const extensionPaths = [...curatedExtensions.all, ...dynamicExtensions];
    const resourceLoader = createActivationResourceLoader(sdk, {
      cwd: workspace.worktreePath,
      skillPaths: specialist.specialist.skills?.paths ?? [],
      // Inline python-kernel factory (SPECIALISTS-4487) replaces the path load
      // for this activation, so the tool registers once — with the overlay.
      extensionPaths: pythonKernelFactory !== undefined
        ? extensionPaths.filter((path) => path !== pythonKernelPath)
        : extensionPaths,
      ...(pythonKernelFactory !== undefined
        ? {
            extensionFactories: [{
              name: PYTHON_KERNEL_FACTORY_NAME,
              factory: (pi: unknown) => pythonKernelFactory(pi, {
                envOverlay: pythonKernelEnvOverlay(activationEnv, {
                  shimDir: activationShimDir,
                  unset: dispatcherEnv.unset,
                  inheritedPath: process.env.PATH,
                }),
              }),
              replaceable: true,
              builtin: true,
            }],
          }
        : {}),
      rolePrompt: { text: systemPrompt.text, mode: specialist.specialist.prompt.system_prompt_mode },
    });
    await resourceLoader.reload();
    // HIRYUEN-774: the loader is pi's only system-prompt channel, so it must carry the role
    // prompt after reload. Fail closed when it does not, or cannot say: a loader without the
    // getters cannot feed pi's prompt either. The per-session check below adds pi's view.
    const loaderPrompts = [resourceLoader.getSystemPrompt?.() ?? '', ...(resourceLoader.getAppendSystemPrompt?.() ?? [])];
    if (systemPrompt.text.length > 0 && !loaderPrompts.some((text) => text.includes(systemPrompt.text))) {
      return reject('system_prompt_not_applied', {
        ...(autoCreatedRef ? { created_ref: autoCreatedRef } : {}),
        note: 'the resource loader does not carry the built role prompt; a native activation never runs without its role prompt',
      });
    }

    // Session options are built once so every later attempt on a new model — the fallback
    // walk below, a retry with an override — creates its session identically to the first.
    // The ask/escalate tools are shared across attempts on purpose: they key off the live
    // attempt id, not the session, so a fallback keeps the same pending-ask correlation.
    const baseSessionOptions = {
      customTools: [...askTools, ...fixRoundTools, ...guardedTools.tools],
      cwd: workspace.worktreePath,
      // SPECIALISTS-4405: with the Claude Code route on, the session gets the SAME ModelRuntime
      // the gate used, so the bridge's provider registration lands on a runtime this host holds
      // and can verify against. Flag off: omitted entirely, which is exactly today's behaviour.
      ...(claudeBridge ? { modelRuntime } : {}),
      resourceLoader,
      // The pi SDK takes a Model object here. Passing the provider-qualified string
      // instead is accepted silently and then fails mid-turn with an unresolved provider.
      model: modelCheck.model,
      ...(thinkingLevel ? { thinkingLevel } : {}),
      // Fail-closed: only the resolved contract's tools, never pi's defaults. `noTools`
      // must be "builtin" rather than `tools: []`, which would also empty customTools.
      noTools: 'builtin',
      // `tools` is a HARD FILTER on pi 0.85.1 and it applies to `customTools` too: a
      // session given customTools: [ask_coordinator] and tools: ['read'] reports exactly
      // ['read'], dropping the custom tool silently — no error, no diagnostic. So the ask
      // tools have to be named here as well as passed above, or no Specialist can ever
      // reach its coordinator (unitAI-rrdnt.43). Measured on a live session by enumerating
      // getAllTools(), not inferred.
      //
      // Omitting `tools` entirely is NOT the alternative: that admits every builtin,
      // measured at 50+ including bash, edit, write and powershell. Fail-open is worse than
      // the bug. Naming the two ask tools keeps admission fail-closed and widens nothing —
      // asking is not a workspace operation and neither tool can mutate anything.
      // Pinned to the FINALIZED effective allowlist (base + discovered): every real, retry
      // and fallback session is built from these same options, so no attempt can exceed the
      // contract the child was shown. The hard filter stays: `tools` is never omitted on a
      // prompted session.
      tools: [...effectiveToolContract.toolsList, ASK_TOOL, ESCALATE_TOOL, ...(fixRoundConfig ? [FIX_ROUND_TOOL] : [])],
      // No `systemPrompt` here: pi ignores that option. The role prompt rides the resource
      // loader above (HIRYUEN-774) and is verified on every created session below.
    };

    // SPECIALISTS-42 (c): post-load verification on the NATIVE path.
    //
    // This runtime does not load the tool-policy gate at all — it relies on pi's `tools`
    // hard filter, which drops anything it does not name and cannot supply anything it does.
    // So a tool the contract promised but the runtime does not expose is simply absent, and
    // before this nothing noticed. The contract is the promise; the live session's active set
    // is the fact; a Specialist is never launched with a smaller surface than it was told it
    // had. Verified here rather than in the gate because the gate is not on this path.
    const PROMISED_TOOLS = [...effectiveToolContract.toolsList];
    const missingPromisedTools = (candidate: PiAgentSessionLike): string[] => {
      const active = new Set(candidate.getActiveToolNames());
      return PROMISED_TOOLS.filter((tool) => !active.has(tool));
    };
    const createVerifiedSession = async (
      model: { id?: string; provider?: string },
      options: { viaFallback?: boolean } = {},
    ): Promise<PiAgentSessionLike> => {
      const created = await sdk.createAgentSession({ ...baseSessionOptions, model });
      // SPECIALISTS-4441: emit the lifecycle the extensions expect BEFORE verifying anything.
      // `createAgentSession` does not do it; without this no extension sees session_start, and a
      // provider registered from that handler never reaches the runtime this session uses.
      const sessionBinding = await bindActivationSession(created.session);
      if (claudeBridge) {
        // A provider registered from session_start is not in the model snapshot yet: the SDK
        // refreshes once after applying LOAD-time registrations, which does not cover this one.
        // A failed refresh leaves the registration in place, and the verification below reports
        // the truth rather than turning a refresh problem into a different refusal.
        try {
          await modelRuntime.refresh?.({ allowNetwork: false });
        } catch {
          // deliberately non-fatal
        }
      }
      const missing = missingPromisedTools(created.session);
      if (missing.length > 0) {
        // Fail closed BEFORE the binding and before any model turn: a session missing a
        // promised tool cannot do the work its contract describes, and continuing would
        // report success for a run that silently had less capability than it declared.
        created.session.dispose();
        const detail = {
          missing,
          // An inline contract is created AND claimed before this point, so a refusal here
          // leaves a durable issue behind. Name it: an orphan nobody is told about is the
          // failure mode the inline dispatch path already warns about in its result.
          ...(autoCreatedRef ? { created_ref: autoCreatedRef } : {}),
          note:
            `the session did not expose ${missing.join(', ')}; the resolved contract promised them, ` +
            'and a native activation is never launched with a smaller tool surface than its contract declares',
        };
        if (options.viaFallback) {
          // This activation was already admitted and its handle returned to the caller, so
          // emitting `activation_rejected` would report an admitted activation as rejected to
          // anything reading the event stream. Distinct event instead.
          //
          // The lease is deliberately NOT released here. Admission disarmed the start()-scoped
          // release, and the lease belongs to the snapshot lifecycle: the previous attempt
          // settled, and settling releases through releaseIfWriter. Releasing again from here
          // would make two owners of one release, and if another writer acquired in the gap the
          // snapshot-lifecycle release would throw workspace_lease_not_held_by_caller and
          // surface as a false `lease_uncertain` alarm on a workspace that is actually fine.
          emit('tool_contract_unsatisfied_on_fallback', { missing, model: model.id ?? null });
          throw new DispatchRejectedError('tool_contract_unsatisfied', {
            specialist: request.specialist,
            issueRef: request.issueRef,
            ...detail,
          });
        }
        return reject('tool_contract_unsatisfied', detail);
      }
      // SPECIALISTS-4405: a provisional admission is a promise, not a fact. The session has now
      // bound its extensions, so the provider this host admitted on the gate's behalf must be
      // registered and the pattern must resolve for real. Verified here, beside the tool check
      // and for the same reason: a session that quietly runs on something other than what it
      // declared produces a result nobody can attribute. Refusing disposes it first.
      const provisionalPattern = provisionalModelPatterns.get(model);
      if (provisionalPattern) {
        let resolvedModel: PiModelDescriptor | undefined;
        try {
          const scope = await sdk.resolveModelScopeWithDiagnostics([provisionalPattern], modelRuntime);
          resolvedModel = scope.scopedModels?.[0]?.model as PiModelDescriptor | undefined;
        } catch {
          resolvedModel = undefined;
        }
        if (!resolvedModel) {
          created.session.dispose();
          const registered = typeof modelRuntime.getProvider === 'function'
            ? modelRuntime.getProvider(CLAUDE_BRIDGE_PROVIDER)?.id ?? null
            : null;
          const detail = {
            requestedModel: provisionalPattern,
            note:
              `the "${CLAUDE_BRIDGE_PROVIDER}" provider did not register on the session runtime, so ` +
              `"${provisionalPattern}" does not exist; the extension is installed but did not load its provider` +
              ` (extension ${claudeBridgePath ?? '<unresolved>'}: ` +
              `${sessionBinding.bound ? 'session_start emitted' : 'session_start not emitted'}` +
              `${sessionBinding.error ? `, bind failed: ${sessionBinding.error}` : ''}` +
              `; provider "${CLAUDE_BRIDGE_PROVIDER}" is ${registered ? 'registered' : 'absent'} on the runtime)`,
          };
          if (options.viaFallback) {
            throw new DispatchRejectedError('model_unavailable', {
              specialist: request.specialist,
              issueRef: request.issueRef,
              ...detail,
            });
          }
          return reject('model_unavailable', detail);
        }
        // Install the REAL model: the gate's placeholder carried the provider id but not the
        // bridge's own context window, token limits or cost, and this session now runs on it.
        //
        // Fail closed when the SDK cannot do it at all: an optional-call no-op would leave the
        // session on the placeholder descriptor and report a run on a model with invented limits.
        const installModel = created.session.setModel;
        if (typeof installModel !== 'function') {
          created.session.dispose();
          const detail = {
            requestedModel: provisionalPattern,
            note:
              `this pi SDK session has no setModel, so "${provisionalPattern}" cannot be installed; ` +
              'a provisionally admitted model is never run on the gate placeholder',
          };
          if (options.viaFallback) {
            throw new DispatchRejectedError('model_unavailable', {
              specialist: request.specialist,
              issueRef: request.issueRef,
              ...detail,
            });
          }
          return reject('model_unavailable', detail);
        }
        try {
          await installModel.call(created.session, resolvedModel);
        } catch (error) {
          created.session.dispose();
          const detail = {
            requestedModel: provisionalPattern,
            note: `resolved "${provisionalPattern}" but could not install it on the session: ${
              error instanceof Error ? error.message : String(error)
            }`,
          };
          if (options.viaFallback) {
            throw new DispatchRejectedError('model_unavailable', {
              specialist: request.specialist,
              issueRef: request.issueRef,
              ...detail,
            });
          }
          return reject('model_unavailable', detail);
        }
        // pi 1.4.0's setModel recomputes the thinking level from the operator's per-model or
        // global default (`_getThinkingLevelForModelSwitch`) instead of keeping the level this
        // host passed at creation. Re-apply the specialist's level, or a bridged run silently
        // runs at the operator's default thinking depth.
        if (thinkingLevel) {
          const applyThinking = created.session.setThinkingLevel;
          if (typeof applyThinking !== 'function') {
            // Visible rather than silent: the model is installed and the run continues, but at the
            // SDK's default thinking depth. A missing setModel is refused; a missing thinking
            // re-apply is cosmetic, so it is reported instead of failing the dispatch.
            emit('thinking_level_unavailable', {
              requested_level: thinkingLevel,
              note: 'this pi SDK session has no setThinkingLevel; the run continues at the default thinking level',
            });
          } else {
            try {
              applyThinking.call(created.session, thinkingLevel as Parameters<NonNullable<PiAgentSessionLike['setThinkingLevel']>>[0]);
            } catch (error) {
              created.session.dispose();
              const detail = {
                requestedModel: provisionalPattern,
                note: `installed "${provisionalPattern}" but could not re-apply thinking level "${thinkingLevel}": ${
                  error instanceof Error ? error.message : String(error)
                }`,
              };
              if (options.viaFallback) {
                throw new DispatchRejectedError('model_unavailable', {
                  specialist: request.specialist,
                  issueRef: request.issueRef,
                  ...detail,
                });
              }
              return reject('model_unavailable', detail);
            }
          }
        }
      }
      // HIRYUEN-774: the role prompt must be in the session's system prompt. A session that
      // dropped it runs with none of the role's rules and still settles with a normal-looking
      // result, which is how this went unnoticed. Checked once, at creation, against pi's live
      // `session.systemPrompt` (pi 1.4.0 has it; the loader check above already failed closed
      // for a loader that cannot carry the prompt); a reused session keeps the same loader. Not
      // covered: an extension that rewrites the prompt per turn via before_agent_start, which is
      // that extension's deliberate choice.
      const livePrompt = created.session.systemPrompt;
      if (systemPrompt.text.length > 0 && typeof livePrompt === 'string' && !livePrompt.includes(systemPrompt.text)) {
        created.session.dispose();
        const detail = {
          ...(autoCreatedRef ? { created_ref: autoCreatedRef } : {}),
          note: 'the session system prompt does not contain the built role prompt; a native activation never runs without its role prompt',
        };
        if (options.viaFallback) {
          throw new DispatchRejectedError('system_prompt_not_applied', {
            specialist: request.specialist,
            issueRef: request.issueRef,
            ...detail,
          });
        }
        return reject('system_prompt_not_applied', detail);
      }
      return created.session;
    };

    const session = await createVerifiedSession(modelCheck.model);

    // §49 dispatch step: the mutation lands at activation start, once the
    // physical session exists, so the ExecutionBinding can pin the real
    // session id alongside issue/revision/hash/claim/participant/activation/
    // attempt/workspace (§9). A concurrent contract edit between the
    // read-only check above and this binding refuses here — the divergence
    // check is inside the substrate dispatch gate, never re-derived.
    let binding: Awaited<ReturnType<SpecialistWorkItemBoundary['bind']>>;
    try {
      binding = await workItems.bind({
        ref: issueRef,
        specialist: request.specialist,
        holder: activationHolder,
        activationId,
        attemptId,
        sessionId: session.sessionId,
        workspace: workspace.worktreePath,
        // SPECIALISTS-4506: the SAME dispatcher value the env and lineage carry reaches the
        // ExecutionBinding, from this one resolution — never a second lookup. Absent when
        // unknown, and the boundary drops a value sb would refuse rather than refusing the
        // dispatch.
        ...(requestedByParticipantId ? { dispatcherParticipantId: requestedByParticipantId } : {}),
        ...(coordinatorSessionId ? { dispatcherSessionId: coordinatorSessionId } : {}),
      });
    } catch (error) {
      try { session.dispose(); } catch { /* best effort before refusing */ }
      return reject('issue_binding_failed', {
        note: error instanceof Error ? error.message : String(error),
      });
    }

    // The prompt was rendered from the context read above; the binding pins Substrate's live
    // context hash. A contextRefs edit (own, or on a parent) in between would launch a model on
    // context the binding does not record, so refuse rather than run on a stale snapshot.
    // Fail closed whenever context was read: a missing or non-string bound hash cannot prove
    // the match. The production boundary always reads context (it refuses a Substrate without
    // getResolvedContext); only a structural test double without the method skips this.
    const boundContextHash = (binding as { resolvedContextHash?: unknown }).resolvedContextHash;
    if (resolvedContext && (typeof boundContextHash !== 'string' || boundContextHash !== resolvedContext.hash)) {
      try { session.dispose(); } catch { /* best effort before refusing */ }
      return reject('context_changed', {
        note: 'contextRefs changed between prompt render and binding; re-dispatch to render the current context',
        rendered_context_hash: resolvedContext.hash,
        bound_context_hash: boundContextHash,
      });
    }

    // Admission is complete: the session exists on the model that will run and the binding pins it.
    // An explicit override is a decision a later reader must be able to find on the Issue; the table
    // pick is derivable from the pinned SCRUTINY, an override is not. It is written here, after the
    // LAST refusal in this method (thinking override, model gate, tool contract, pre-scripts, bridge
    // route, lease, system prompt, binding, context hash). Anything earlier records a decision for an
    // activation that never ran, and each corrected redispatch would stack another entry.
    if (request.modelOverride) {
      await journalModelOverrideDecision(workItems, {
        issueRef,
        participantId,
        activationId,
        specialist: request.specialist,
        override: effectiveModelOverride ?? request.modelOverride,
        requestedBy: requestedByParticipantId,
        replacedModel: tablePick.kind === 'selected'
          ? { source: `${tablePick.level} model_by_scrutiny pick`, model: tablePick.model }
          : { source: 'specialist model', model: configuredModel },
        on: 'dispatch',
      });
    }

    // Same verification on every later attempt: a fallback model or a retry must not be the
    // one place that runs with an unverified tool surface.
    const createSessionForModel = (model: { id?: string; provider?: string }) =>
      createVerifiedSession(model, { viaFallback: true });

    const purpose = purposeExcerptFromContract(view.contract);
    const startedAt = this.now();
    // SPECIALISTS-42: a reduced tool surface is surfaced at admission, the same way the
    // build-staleness line is. Deduplicated because the same reason reaches warnings and
    // downgradeReasons through different paths, and a repeated line reads as two problems.
    const toolContractNotes = [...new Set([...effectiveToolContract.warnings, ...effectiveToolContract.downgradeReasons])];
    const configNotes = legacyOnlyConfigNotes(specialist.specialist);

    const snapshot: ActivationSnapshot = {
      activationId, participantId, attemptId,
      specialist: request.specialist,
      issueId: view.issueId,
      issueRef: view.ref,
      issueRevision: binding.issueRevision,
      contractHash: binding.contractHash,
      executionBindingId: binding.id,
      state: 'starting',
      access, workspace,
      // Absent unless true: the projection's key set is a pinned contract, and an
      // always-present `false` would change every snapshot's shape to say nothing.
      ...(leaseWaiver ? { leaseWaiver: true as const } : {}),
      piSessionId: session.sessionId,
      configuredModel,
      // What the CALLER asked for, recorded even when it equals what resolved. Without the
      // equal case the useful query — "which activations ran on something other than what
      // was asked for" — is unanswerable, and `configuredModel` does not substitute: that
      // is what the Specialist configures, which becomes a different question the moment an
      // override exists (unitAI-rrdnt.35).
      requestedModel,
      resolvedModel,
      modelOverride: Boolean(request.modelOverride),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      thinkingOverride: request.thinkingOverride !== undefined,
      // Initialized to 0 rather than left absent: at this point the child has provably
      // completed no turn, so zero is a measurement and not a zero-fill.
      turnCount: 0,
      // Captured once at dispatch from the validated contract; the tick stays an in-memory read.
      ...(purpose ? { purpose } : {}),
      // PR-review family (SPECIALISTS-4545): recorded on the activation that OWNS the family, so
      // the next dispatch for the same PR can find it and resume it instead of starting cold.
      ...(reviewOutcome
        ? {
          reviewFamilyKey: reviewOutcome.familyKey,
          ...(reviewOutcome.pr ? { reviewPr: reviewOutcome.pr } : {}),
          ...(reviewOutcome.head ? { reviewHead: reviewOutcome.head } : {}),
        }
        : {}),
      startedAt,
      lastActivityAt: startedAt,
      ...(toolContractNotes.length > 0 ? { toolContractNotes } : {}),
      ...(configNotes.length > 0 ? { configNotes } : {}),
    };

    emit('activation_started', { pi_session_id: session.sessionId });

    const unsubscribe = session.subscribe((event) => this.onSessionEvent(snapshot, event, emit));

    // The result promise owns the fallback walk: the first attempt runs, and a failure
    // whose class is retryable advances to the next chain model on a FRESH session under
    // the SAME activation and attempt — dispatch already returned by then, so the walk
    // must not block it. The registry record is mutated in place (session, snapshot,
    // unsubscribe) so status/readers observe the winner, not the casualty.
    const record: ActivationRecord = {
      snapshot, session, unsubscribe,
      result: undefined as unknown as Promise<ActivationResult>,
      stepContract, initialPrompt: rendered.initial_prompt, createSession: createSessionForModel,
      // S1 coordinator lineage: the dispatcher pair every attempt publishes
      // under its own attempt id. Carried on the record so retry/resume legs
      // publish coherently without re-resolving anything.
      lineage: {
        ...(requestedByParticipantId ? { coordinatorParticipantId: requestedByParticipantId } : {}),
        ...(coordinatorSessionId ? { coordinatorSessionId } : {}),
      },
      workItems,
      ...(typeof (binding as { baseCommit?: unknown }).baseCommit === 'string' && ((binding as { baseCommit?: string }).baseCommit as string).trim() !== ''
        ? { bindingBaseCommit: (binding as { baseCommit?: string }).baseCommit as string }
        : {}),
    };
    const result = this.runWithFallback(record, {
      modelChain, modelIndex, sdk, modelRuntime,
      initialPrompt: rendered.initial_prompt, emit,
    });
    record.result = result;

    this.registry.register(record);
    this.save(snapshot);
    this.publishLiveAgents();

    // Admission is complete: the lease now belongs to the snapshot lifecycle, so the
    // start()-scoped release must not fire again. Anything post-admission routes through
    // releaseIfWriter, which knows the activation and turns an uncertain release into evidence
    // instead of freeing a workspace that may still be under mutation.
    releaseOwnLease = null;

    return {
      activationId, participantId, attemptId,
      specialist: request.specialist,
      issueId: view.issueId,
      issueRef: view.ref,
      access, workspace, resolvedModel,
      stepContract,
      result,
      ...(reviewOutcome ? { review: reviewOutcome } : {}),
      ...(hostBudgetResult ? { hostBudget: hostBudgetResult } : {}),
    };
    } catch (error) {
      // No cleanup of its own: every early end is already handled by `reject()` above, and a
      // throw here has nothing left to unwind. Kept as an explicit re-throw so the boundary
      // is visible rather than implied by the absence of a catch.
      throw error;
    }
  }

  /**
   * Resume the reviewer when the fix-round executor it dispatched settles (SPECIALISTS-4544).
   *
   * The reviewer ends its turn after `dispatch_fix_round`, so nothing woke it when the new head
   * landed and the lead had to relay it: the hop the fix round exists to remove. This is the
   * delivery path. It waits (bounded) for the reviewer to be resumable, then resumes it with the
   * same delta-review prompt a coordinator dispatch would have produced, naming the head it last
   * reviewed. An executor that failed still wakes the reviewer, with the failure in the prompt,
   * because a fix that never landed must reach someone who can escalate it. Every outcome is a
   * forensic event; a wake that cannot be delivered is written to the PR Issue's Journal.
   */
  private wakeReviewerAfterFixRound(args: {
    reviewerActivationId: string;
    executorActivationId: string;
    executorResult: Promise<ActivationResult>;
    prIssueRef: string;
    pr: string;
    head: string;
  }): void {
    // Captured NOW. A stopped reviewer is removed from the registry, and the undelivered wake has
    // to be reported exactly then, so nothing below may depend on the record still being there.
    const known = this.registry.get(args.reviewerActivationId)?.snapshot;
    const identity = {
      activationId: args.reviewerActivationId,
      attemptId: known?.attemptId ?? 'unknown',
      participantId: known?.participantId ?? 'unknown',
      specialist: known?.specialist ?? PR_REVIEWER_SPECIALIST,
      beadId: known?.issueRef ?? args.prIssueRef,
    };
    const emitFor = (name: string, payload: Record<string, unknown>): void => {
      this.forensics.emit({
        ...identity,
        attemptId: this.registry.get(args.reviewerActivationId)?.snapshot.attemptId ?? identity.attemptId,
        name,
        payload,
      });
    };
    const intervalMs = this.fixRoundWake.intervalMs;
    const attempts = this.fixRoundWake.attempts;
    void (async () => {
      let outcome: string;
      try {
        const result = await args.executorResult;
        outcome = result.status === 'completed'
          ? `executor ${args.executorActivationId} settled (${result.status}).`
          : `executor ${args.executorActivationId} ended with status '${String(result.status)}': its fix may not have landed.`;
      } catch (error) {
        outcome = `executor ${args.executorActivationId} failed: ${error instanceof Error ? error.message : String(error)}. Its fix did not land.`;
      }
      let why = `the reviewer was still busy after ${attempts} checks`;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const record = this.registry.get(args.reviewerActivationId);
        // Gone or dead: waiting cannot help. A stopped reviewer is the realistic case (the
        // coordinator stops reviewers between rounds), and it used to end the wake in silence.
        if (!record) { why = 'the reviewer is no longer registered (stopped or removed)'; break; }
        const state = record.snapshot.state;
        if (state === 'stopping' || state === 'stopped' || state === 'failed') { why = `the reviewer is ${state}`; break; }
        if (FAMILY_RESUMABLE_STATES.has(state)) {
          const prompt = [
            deltaReviewPrompt({
              familyKey: record.snapshot.reviewFamilyKey ?? reviewFamilyKey({ issueRef: args.prIssueRef, pr: args.pr }) ?? `issue:${args.prIssueRef}`,
              pr: args.pr,
              previousHead: args.head,
            }),
            '',
            `Fix round: ${outcome} Read the new head from the PR (\`gh pr view <pr> --json headRefOid\`), `
              + `audit it against YOUR finding list on Issue ${args.prIssueRef} only, and never approve what you did not delta-review at that head. `
              + 'If the head did not move, the fix did not land: say so and escalate.',
          ].join('\n');
          try {
            await this.resume(args.reviewerActivationId, prompt, {
              review: { familyKey: record.snapshot.reviewFamilyKey ?? `issue:${args.prIssueRef}`, pr: args.pr, previousHead: args.head },
            });
            emitFor('fix_round_reviewer_woken', { executor_activation: args.executorActivationId, pr: args.pr });
            return;
          } catch (error) {
            const reason = error instanceof DispatchRejectedError ? error.reason : 'unexpected_error';
            emitFor('fix_round_wake_failed', { reason });
            why = `the resume was refused (${reason})`;
            break;
          }
        }
        // Busy (running, needs_reply, escalated...): resuming now would cut into its turn or its ask.
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      // Not delivered. Say so where the coordinator reads rounds, whatever became of the reviewer.
      emitFor('fix_round_wake_undelivered', { executor_activation: args.executorActivationId, pr: args.pr, why });
      try {
        const boundary = await this.resolveWorkItems();
        await boundary.journal(args.prIssueRef, 'note', {
          summary: `fix-round wake undelivered for ${args.pr}: ${outcome} The reviewer ${args.reviewerActivationId} was not resumed (${why}), `
            + 'so nobody is delta-reviewing the new head. Coordinator: resume or replace the reviewer.',
        });
      } catch {
        // Forensics above is the only record left.
      }
    })();
  }

  /**
   * Decide whether this review dispatch starts a reviewer or hands its head to the live one.
   *
   * Reached only for a `pr-reviewer` dispatch that carries review parameters. The doctrine rule,
   * made mechanical: a settled or waiting reviewer that owns the family takes the new head as a
   * delta review; a busy reviewer refuses rather than becoming a second one; a FAILED activation
   * is never resumed (a new reviewer starts); `fresh` replaces the live reviewer and journals the
   * forced choice on the Issue.
   */
  private async decideReviewFamily(args: {
    request: ActivationRequest;
    review: ReviewRequest;
    familyKey: string;
    activationId: string;
    attemptId: string;
    participantId: string;
    specialist: string;
    emit: (name: string, payload?: Record<string, unknown>) => void;
    reject: (reason: string, detail?: Record<string, unknown>) => never;
  }): Promise<{ resumed?: ActivationHandle; outcome: ReviewDispatchOutcome }> {
    const { review, familyKey, emit, reject } = args;
    const familyRows = this.registry.list().filter((row) =>
      row.specialist === PR_REVIEWER_SPECIALIST && row.reviewFamilyKey === familyKey);
    const distinctPrs = new Set(familyRows.map((row) => row.reviewPr).filter((value): value is string => Boolean(value)));
    if (!review.pr && distinctPrs.size > 1) {
      // The caller named the Issue but not which PR: with two families under it, the newest row
      // would be picked for reasons the caller never stated (pr-review 2026-12-13, LOW).
      return reject('review_pr_required', {
        familyKey,
        note: `PR family '${familyKey}' holds ${distinctPrs.size} PRs (${[...distinctPrs].sort().join(', ')}), `
          + 'so a dispatch that names no pr cannot say which one it means.',
      });
    }

    // Newest first, and the NEWEST match decides. An older row must not speak for a family that
    // now has a newer reviewer: after `fresh` replaced a running reviewer, the superseded one is
    // still live, and refusing on its behalf would block the reviewer that actually holds the
    // findings (pr-review 2026-12-13, MEDIUM).
    const matches = matchingFamilyActivations(this.registry.list(), familyKey, review.pr);
    const newest = matches[0];
    const prFields = {
      ...(review.pr ? { pr: review.pr } : {}),
      ...(review.head ? { head: review.head } : {}),
    };
    const started = (): ReviewDispatchOutcome => ({ mode: 'started', familyKey, ...prFields });

    if (review.fresh === true) {
      // `fresh` over a live family is a decision, not an implementation detail: name the reviewer
      // it replaces on the Issue, so the next reader can see the family was re-seated on purpose.
      const replaced = newest
        && (FAMILY_RESUMABLE_STATES.has(newest.state) || FAMILY_BUSY_STATES.has(newest.state))
        ? newest
        : undefined;
      if (!replaced) return { outcome: started() };
      const outcome: ReviewDispatchOutcome = {
        mode: 'fresh',
        familyKey,
        ...prFields,
        ...(replaced.reviewHead ? { previousHead: replaced.reviewHead } : {}),
        previousActivationId: replaced.activationId,
        previousState: replaced.state,
      };
      emit('review_family_fresh', {
        family_key: familyKey,
        pr: review.pr ?? null,
        head: review.head ?? null,
        previous_activation_id: replaced.activationId,
        previous_state: replaced.state,
        previous_head: replaced.reviewHead ?? null,
      });
      await this.journalFreshReviewer({
        request: args.request,
        familyKey,
        activationId: args.activationId,
        attemptId: args.attemptId,
        participantId: args.participantId,
        specialist: args.specialist,
        replaced,
        head: review.head,
      });
      return { outcome };
    }

    if (newest && FAMILY_BUSY_STATES.has(newest.state)) {
      // A second reviewer for one family is exactly what the rule exists to prevent. The refusal
      // is structured and names the live activation, so the coordinator can act on it.
      return reject('reviewer_family_busy', {
        activationId: newest.activationId,
        note: `pr-reviewer ${newest.activationId} already owns PR family '${familyKey}' in state `
          + `'${newest.state}', so a second reviewer would duplicate the family. `
          + (newest.state === 'needs_reply' || newest.state === 'escalated'
            ? 'Answer its outstanding ask with specialist_reply, then dispatch the new head.'
            : 'Steer it with specialist_steer, wait for it to settle, or pass fresh:true to replace it.'),
      });
    }

    // No finished reviewer holds the family: a failed or disposed one is deliberately not
    // resumed, so this dispatch starts a new activation with the family recorded on it.
    if (!newest || !FAMILY_RESUMABLE_STATES.has(newest.state)) return { outcome: started() };
    const record = this.registry.get(newest.activationId);
    if (!record) return { outcome: started() }; // disposed between projection and lookup

    const previousHead = record.snapshot.reviewHead;
    if (review.head && previousHead === review.head) {
      // A resume would spend a turn on `git diff A..A`. Refuse and name the head; `fresh` is the
      // explicit way to ask for a review of a head the runtime already recorded.
      return reject('review_head_unchanged', {
        activationId: newest.activationId,
        head: review.head,
        note: `pr-reviewer ${newest.activationId} already holds head ${review.head} for PR family `
          + `'${familyKey}', so nothing was dispatched. Pass fresh:true if that review is missing.`,
      });
    }

    const pr = review.pr ?? record.snapshot.reviewPr;
    const issue = await this.reviewIssueContext(args.request, record.snapshot);
    const delta = {
      familyKey,
      ...(pr ? { pr } : {}),
      ...(review.head ? { head: review.head } : {}),
      ...(previousHead ? { previousHead } : {}),
      ...(issue ? { issue } : {}),
    };
    const outcome: ReviewDispatchOutcome = {
      mode: 'resumed',
      familyKey,
      ...(pr ? { pr } : {}),
      ...(review.head ? { head: review.head } : {}),
      ...(previousHead ? { previousHead } : {}),
      previousActivationId: record.snapshot.activationId,
      previousState: newest.state,
    };
    let handle: ActivationHandle;
    try {
      handle = await this.resume(record.snapshot.activationId, deltaReviewPrompt(delta), { review: delta });
    } catch (error) {
      this.forensics.emit({
        activationId: record.snapshot.activationId,
        attemptId: record.snapshot.attemptId,
        participantId: record.snapshot.participantId,
        specialist: record.snapshot.specialist,
        beadId: record.snapshot.issueRef,
        name: 'reviewer_family_resume_failed',
        payload: {
          family_key: familyKey,
          head: review.head ?? null,
          previous_head: previousHead ?? null,
          reason: error instanceof DispatchRejectedError ? error.reason : 'unexpected_error',
        },
      });
      throw error;
    }
    // Advance the recorded head only after the resume was admitted: a refused resume must not
    // move the family to a head nobody reviewed.
    if (review.head) record.snapshot.reviewHead = review.head;
    if (pr && !record.snapshot.reviewPr) record.snapshot.reviewPr = pr;
    this.save(record.snapshot);
    this.forensics.emit({
      activationId: record.snapshot.activationId,
      attemptId: handle.attemptId,
      participantId: record.snapshot.participantId,
      specialist: record.snapshot.specialist,
      beadId: record.snapshot.issueRef,
      name: 'reviewer_family_resumed',
      payload: {
        family_key: familyKey,
        pr: pr ?? null,
        head: review.head ?? null,
        previous_head: previousHead ?? null,
      },
    });
    if (issue?.ref && issue.pinnedRef && issue.ref !== issue.pinnedRef) {
      // The resume kept the reviewer's own contract: record that the OTHER Issue's context was
      // handed to it as context only, so the second Issue's provenance is not a blank (MEDIUM).
      await this.journalReviewNote({
        issueRef: issue.ref,
        kind: 'note',
        participantId: args.participantId,
        activationId: record.snapshot.activationId,
        attemptId: handle.attemptId,
        specialist: record.snapshot.specialist,
        summary: `PR family ${familyKey}${pr ? ` (${pr})` : ''} at head ${review.head ?? 'unnamed'} `
          + `was served by pr-reviewer ${record.snapshot.activationId}, which is bound to `
          + `${issue.pinnedRef}${record.snapshot.issueRevision !== undefined ? ` (revision ${record.snapshot.issueRevision})` : ''}. `
          + 'This Issue was not bound to that activation: the reviewer was told to use it as '
          + 'context only and to escalate any conflict between the two contracts.',
      });
    }
    return { resumed: { ...handle, review: outcome }, outcome };
  }

  /**
   * What the resumed reviewer needs to know about the Issue this dispatch names.
   *
   * A resume keeps the reviewer's own pinned contract, so a dispatch that names a DIFFERENT
   * Issue (the repo+PR fallback) or a NEWER revision of the same one must say so in the prompt
   * rather than let the child believe its contract was re-pinned (pr-review 2026-12-13, MEDIUM).
   * Best-effort: an unreadable revision yields no revision line, never a refused dispatch.
   */
  private async reviewIssueContext(
    request: ActivationRequest,
    snapshot: ActivationSnapshot,
  ): Promise<ReviewIssueContext | undefined> {
    const pinnedRef = snapshot.issueRef;
    const pinnedRevision = snapshot.issueRevision;
    const ref = (request.issueRef ?? '').trim();
    const base: ReviewIssueContext = {
      ...(ref ? { ref } : {}),
      ...(pinnedRef ? { pinnedRef } : {}),
      ...(pinnedRevision !== undefined ? { pinnedRevision } : {}),
    };
    if (!ref) return Object.keys(base).length > 0 ? base : undefined;
    try {
      const view = await this.resolveWorkItems().then((boundary) => boundary.view(ref));
      return view?.revision !== undefined ? { ...base, revision: view.revision } : base;
    } catch {
      return base;
    }
  }

  /**
   * One best-effort durable note on an Issue.
   *
   * Evidence never refuses a dispatch, so a failure here does not fail the dispatch — but it is
   * NOT silent: a family decision that reached the caller without its durable record leaves a
   * forensic event as the surviving trace (pr-review 2026-12-13, LOW).
   */
  private async journalReviewNote(args: {
    issueRef: string;
    kind: 'note' | 'decision';
    participantId: string;
    activationId: string;
    attemptId: string;
    specialist: string;
    summary: string;
  }): Promise<void> {
    if (!args.issueRef.trim()) return;
    try {
      const boundary = await this.resolveWorkItems();
      // Line-oriented durable record: flatten every value so a caller-supplied newline cannot
      // forge an extra line (the same rule the creation note follows).
      await boundary.journal(args.issueRef.trim(), args.kind, {
        participantId: args.participantId,
        activationId: args.activationId,
        summary: args.summary.replace(/[\u0000-\u001f\u007f]+/g, ' '),
      });
    } catch (error) {
      this.forensics.emit({
        activationId: args.activationId,
        attemptId: args.attemptId,
        participantId: args.participantId,
        specialist: args.specialist,
        beadId: args.issueRef,
        name: 'review_family_note_failed',
        payload: {
          kind: args.kind,
          issue_ref: args.issueRef,
          reason: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  /**
   * Record a forced reviewer replacement on the Issue.
   *
   * Best-effort by the same contract as the ad-hoc creation note: evidence must never refuse a
   * dispatch. A PR-only family has no Issue to write to; its forensic `review_family_fresh` event
   * is the durable record in that case.
   */
  private async journalFreshReviewer(args: {
    request: ActivationRequest;
    familyKey: string;
    activationId: string;
    attemptId: string;
    participantId: string;
    specialist: string;
    replaced: ActivationSnapshot;
    head?: string;
  }): Promise<void> {
    const issueRef = (args.request.issueRef ?? '').trim();
    if (!issueRef) return;
    await this.journalReviewNote({
      issueRef,
      kind: 'decision',
      participantId: args.participantId,
      activationId: args.activationId,
      attemptId: args.attemptId,
      specialist: args.specialist,
      summary: `fresh pr-reviewer for PR family ${args.familyKey}: forced a new reviewer over `
        + `${args.replaced.activationId} (state ${args.replaced.state}`
        + `${args.replaced.reviewHead ? `, head ${args.replaced.reviewHead}` : ''}); `
        + `new activation ${args.activationId} reviews head ${args.head ?? 'unnamed'}.`,
    });
  }

  /**
   * The shared work boundary for this host.
   *
   * Injected wins. Otherwise the canonical store opens lazily on first
   * dispatch: absent or unopenable refuses fail-closed (§10) — the runtime
   * never falls back to a second work authority. Opening runs the substrate
   * migrations, which are append-only and idempotent, so the first dispatch on
   * a machine whose store exists but predates a migration heals it.
   */
  private async resolveWorkItems(): Promise<SpecialistWorkItemBoundary> {
    if (this.workItemsInjected) return this.workItemsInjected;
    if (this.workItemsDefault) return this.workItemsDefault;
    // The store is chosen before any file is opened (SPECIALISTS-4398): a configured
    // remote must not be pre-empted by a local-file existence check, which is how the
    // host used to answer "run sb init" about a store the operator never chose.
    const selection = await selectWorkItemStore();
    if (selection.kind === 'local' && !existsSync(selection.dbPath)) {
      throw new Error(
        `no Substrate work store at ${selection.dbPath} (set SUBSTRATE_DB (or the legacy XTRM_STATE_DB) or initialize it via xt init / sb)`,
      );
    }
    // Runtime dynamic import from XTRM_SUBSTRATE_DIR; absent package refuses
    // fail-closed with work_item_store_unavailable — never a second authority.
    // Only the local path names a file; the remote path is reached by the opener itself.
    this.workItemsDefault = await openWorkItemBoundary(
      selection.kind === 'local' ? { dbPath: selection.dbPath } : {},
    );
    return this.workItemsDefault;
  }

  /**
   * Republish settlements whose publication degraded, ONCE per host process (SPECIALISTS-54).
   *
   * The trigger is deliberately the first dispatch rather than host construction: a host is
   * constructed in every test and by every read-only tool call, and a settlement backlog must
   * not be retried by processes that never publish anything. The first dispatch is the smallest
   * trigger that covers the post-cutover backlog, which is the case the issue is about — the
   * records written while the runtime pointed at a pre-result Substrate build.
   *
   * Best-effort by the same contract as publication itself: a backlog that cannot be drained
   * must never refuse the dispatch that triggered the drain.
   */
  private async republishOncePerProcess(): Promise<void> {
    if (this.republished) return;
    this.republished = true;
    try {
      const boundary = await this.resolveWorkItems();
      const pending = this.settlements.listPendingPublication?.() ?? [];
      if (pending.length === 0) return;
      const outcomes = await republishPendingSettlements({
        boundary,
        store: this.settlements,
        participantId: 'specialist::settlement-republisher',
        repositoryRoot: this.cwd,
        env: this.env,
        emit: (name, payload) => this.forensics.emit({
          activationId: 'act:settlement-republisher',
          attemptId: 'att:settlement-republisher:1',
          participantId: 'specialist::settlement-republisher',
          specialist: 'settlement-republisher',
          name,
          payload,
        }),
      });
      const unresolved = outcomes.filter((outcome: { outcome: string }) => outcome.outcome !== 'published');
      if (unresolved.length > 0) {
        // Named, not counted: an operator has to be able to find the records.
        runtimeWarn('settlement-republish', `[specialists] ${unresolved.length} settlement(s) still unpublished after republish: ` + `${unresolved.map((o: { activationId: string; attemptId: string; outcome: string }) => `${o.activationId}/${o.attemptId}=${o.outcome}`).join(', ')}`);
      }
    } catch (error) {
      runtimeWarn('settlement-republish', `[specialists] settlement republish pass failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Translate Pi session events into Specialists forensic events.
   *
   * `agent_end` is a per-turn boundary carrying `willRetry`; `agent_settled` is the
   * governed quiescence boundary. Conflating them is why a naive host disposes a child
   * that was merely pausing.
   */
  private onSessionEvent(
    snapshot: ActivationSnapshot,
    event: PiAgentSessionEvent,
    emit: (name: string, payload?: Record<string, unknown>) => void,
  ): void {
    snapshot.lastActivityAt = this.now();
    // Session spend merges one message's provider counts into the running total
    // (unitAI-beqby.15): per-message deltas add whole, cumulative-per-message
    // counters add only their growth, so neither shape flaps the row down nor
    // explodes it. Exactly ONE rule decides which events carry usage
    // (`isNativeUsageEvent` + `nativeEventTokenUsage`, shared with the forensic sink's
    // projection), and it covers `compaction_end` as well as `message_end`: the
    // summarization call is billed by Pi and counted in its session totals, and it never
    // appears as an assistant message, so a rule that read only `message_end` made every
    // compacted activation disagree with Pi's own snapshot (SPECIALISTS-120 F1).
    const usage = isNativeUsageEvent(event) ? extractTokenUsage(event) : undefined;
    if (usage) {
      const seen = this.lastUsageSeen.get(snapshot) ?? {};
      snapshot.tokenUsage = accumulateTokenUsage(snapshot.tokenUsage, usage, seen);
      this.lastUsageSeen.set(snapshot, seen);
    }

    // Offer the RAW event before any translation. Deliberately not wrapped in try/catch:
    // the sink swallows its own errors, and a forensic concern must never alter activation
    // behaviour — nor be silently hidden by a catch here.
    this.forensics.sessionEvent?.({
      activationId: snapshot.activationId,
      attemptId: snapshot.attemptId,
      participantId: snapshot.participantId,
      specialist: snapshot.specialist,
      beadId: snapshot.issueRef,
      piSessionId: snapshot.piSessionId ?? '',
      workspacePath: snapshot.workspace.worktreePath,
      event,
    });

    switch (event.type) {
      case 'turn_start':
        // A turn starting on an already-settled snapshot is a background-woken wake,
        // not a framed leg: mark it so the settle below finalises instead of parking.
        this.noteWakeTurnStart(snapshot);
        break;
      case 'agent_start':
        this.noteWakeTurnStart(snapshot);
        // Every leg — first turn, fallback, retry, wake, resume — shares the shell tools built
        // once per dispatch, so the activation's identity needs no per-leg handling here.
        snapshot.state = 'running';
        this.save(snapshot);
        emit('turn_started');
        break;
      case 'agent_end':
        emit('turn_completed', { will_retry: Boolean(event.willRetry) });
        break;
      case 'turn_end':
        // The canonical per-turn boundary: one finished assistant message and its tool
        // results. Counted here and nowhere else — `agent_start`/`agent_end` bracket a whole
        // run (a run with tool calls contains several turns), and the message/streaming
        // events would count one turn many times. Cumulative across attempts by mutation:
        // resume and retry reuse this snapshot, which is what the Fleet reads.
        snapshot.turnCount = (snapshot.turnCount ?? 0) + 1;
        break;
      case 'agent_settled':
        // Quiescence alone does not say whether the turn succeeded — `runToSettled`
        // inspects stopReason for that, right after this same `waitForIdle()` resolves,
        // and is the sole place that emits the terminal `activation_settled`/
        // `activation_failed` pair (unitAI-8s7xx: emitting it here unconditionally made
        // an aborted turn push BOTH `completed` and `failed`). The lease release and
        // state bookkeeping below are unconditional on every settle, aborted or not.
        // A settle with no framed turn driving it is a background-woken wake turn
        // (SPECIALISTS-4322): every framed leg sets framedTurns on runToSettled entry
        // and clears it when its terminal settlement publishes, so a settle observed
        // with the flag absent has no runToSettled to emit its terminal record.
        // Finalise it here or the job parks in `waiting` with a stale metrics row
        // and the activation is never finalised. The dirty flag proves a wake turn
        // actually started (a redelivered settle with no new turn finalises nothing).
        const unframedWake = !this.framedTurns.has(snapshot.activationId)
          && this.wakeDirty.has(snapshot.activationId);
        snapshot.state = 'settled';
        this.save(snapshot);
        this.releaseIfWriter(snapshot, 'settled');
        // agent_settled is a TURN boundary, not the activation's end: a fallback leg, a retry
        // or a background wake starts another leg from here.
        if (unframedWake) {
          this.wakeDirty.delete(snapshot.activationId);
          const record = this.registry.get(snapshot.activationId);
          if (record && !this.wakeFinalising.has(snapshot.activationId)) {
            this.wakeFinalising.add(snapshot.activationId);
            void this.finalizeWakeTurn(snapshot, record, emit).finally(() => {
              this.wakeFinalising.delete(snapshot.activationId);
            });
          }
        }
        break;
      case 'auto_retry_start':
        emit('retry_started', { attempt: event.attempt, max_attempts: event.maxAttempts });
        break;
      case 'auto_retry_end':
        emit('retry_completed', { success: event.success, attempt: event.attempt });
        break;
      case 'compaction_start':
        emit('compaction_started', { reason: event.reason });
        break;
      case 'compaction_end':
        emit('compaction_completed', { reason: event.reason, aborted: event.aborted });
        break;
      case 'tool_execution_start':
        // SPECIALISTS-102: feed the tool_duration checker. No forensic emit here —
        // the checker emits at most once per call, only when it runs over threshold.
        this.noteToolStart(snapshot, event);
        break;
      case 'tool_execution_end':
        this.noteToolEnd(snapshot.activationId, event);
        this.noteBackgroundTask(snapshot.activationId, event);
        break;
      case 'message_start':
      case 'message_end':
        // A background task's exit notification arrives as a session message carrying the
        // task id in its details; that is the evidence the task is over (SPECIALISTS-4320).
        this.noteBackgroundEnd(snapshot.activationId, event);
        break;
      default:
        break;
    }
  }

  /**
   * Capture and record Pi's terminal session totals (SPECIALISTS-120 criterion 3).
   *
   * Emitted BEFORE the terminal activation event, so `activation_completed`'s run_complete row
   * carries both the snapshot and its reconciliation. A failure is emitted as its own event:
   * a run whose snapshot is missing must say so, because a silently absent snapshot is
   * indistinguishable from a run that legitimately had no tokens.
   */
  private async captureSessionStats(
    session: PiAgentSessionLike,
    emit: (name: string, payload?: Record<string, unknown>) => void,
  ): Promise<void> {
    const timeoutMs = this.sessionStatsTimeoutMs ?? SESSION_STATS_TIMEOUT_MS;
    const piVersion = this.piVersion ?? resolvePiVersion();
    const { stats, error } = await captureNativeSessionStats(session, timeoutMs);
    if (stats) {
      emit('session_stats_captured', {
        session_stats: stats,
        ...(piVersion ? { pi_version: piVersion } : {}),
      });
      return;
    }
    emit('session_stats_failed', {
      error: error ?? 'session stats unavailable',
      timeout_ms: timeoutMs,
      ...(piVersion ? { pi_version: piVersion } : {}),
    });
  }

  /**
   * Record the start of one tool call for the tool_duration checker (SPECIALISTS-102).
   *
   * A repeat start for the SAME in-flight call (streaming duplicate) keeps its original
   * start time and warned flag; a genuinely new call replaces the dead one. The poll
   * timer is per activation and is created lazily, so tool-less activations never tick.
   */
  private noteToolStart(snapshot: ActivationSnapshot, event: PiAgentSessionEvent): void {
    // A tool executes only inside a live turn. Stray starts arriving after settle
    // (replay skew, late delivery) must not arm a watch nobody will end.
    if (snapshot.state !== 'starting' && snapshot.state !== 'running') return;
    const tool = typeof event.toolName === 'string' && event.toolName.length > 0 ? event.toolName : 'unknown';
    const toolCallId = typeof event.toolCallId === 'string' && event.toolCallId.length > 0 ? event.toolCallId : undefined;
    const existing = this.toolDurationWatch.get(snapshot.activationId);
    if (existing && toolCallId !== undefined && existing.toolCallId === toolCallId) return;
    if (existing) clearInterval(existing.timer);
    const timer = setInterval(() => this.checkToolDuration(snapshot.activationId), TOOL_DURATION_CHECK_INTERVAL_MS);
    timer.unref();
    this.toolDurationWatch.set(snapshot.activationId, { tool, toolCallId, startMs: this.now(), warned: false, timer });
  }

  /**
   * Record a background task a tool reported as started, and forget one it reported as ended
   * (SPECIALISTS-4310, SPECIALISTS-4320). A tool that starts work in the background lets the
   * turn end while the task runs; the host must not read that idle turn as a finished
   * activation, because the task still uses the workspace and the wake it produces belongs to
   * this activation.
   *
   * Two result shapes exist and both are accepted, because the fleet still has sessions on the
   * retired one:
   * - `xtrm-background` (`BashBackground`/`Monitor`) reports the identity in tool-result
   *   `details` (`task_id` with status `running` or `armed`) and never prints a pid;
   * - `pi-background-tasks` (`bg_run`) prints `Status: running` and `PID: <n>` in the text.
   * Reading only the text is what broke long watches: the details-only shape recorded nothing,
   * so the settle carve-out never applied and a waking activation found its lease gone.
   */
  private noteBackgroundTask(activationId: string, event: PiAgentSessionEvent): void {
    const details = resultDetails(event.result);
    const taskId = typeof details?.task_id === 'string' && details.task_id.length > 0 ? details.task_id : undefined;
    const status = typeof details?.status === 'string' ? details.status.toLowerCase() : undefined;
    const text = resultContent(event.result);
    const label = text?.split('\n')[0]?.trim() || (typeof details?.summary === 'string' ? details.summary : undefined);

    if (taskId) {
      const tasks = this.backgroundTasks.get(activationId) ?? new Map<string, BackgroundTaskRef>();
      if (status !== undefined && TERMINAL_BACKGROUND_STATUSES.has(status)) {
        // A task or monitor the tool just reported as finished (BackgroundStop, or an
        // immediate exit) is dead now; keep the map so `liveBackgroundTasks` can prune.
        const existing = tasks.get(taskId);
        if (existing) existing.live = false;
        this.backgroundTasks.set(activationId, tasks);
        return;
      }
      if (status === undefined || !LIVE_BACKGROUND_STATUSES.has(status)) return;
      tasks.set(taskId, {
        id: taskId,
        label: label ?? taskId,
        // No pid is reported, so liveness is proved by the end notification (noteBackgroundEnd)
        // with this ceiling as the fail-closed backstop: past it the task cannot still be
        // running, because the extension kills it at its own maximum timeout.
        deadlineMs: this.now() + BACKGROUND_TASK_MAX_HOLD_MS,
        live: true,
      });
      this.backgroundTasks.set(activationId, tasks);
      return;
    }

    const pid = Number(text?.match(/^PID: (\d+)$/m)?.[1]);
    if (!text || !/^Status: running$/m.test(text) || !Number.isInteger(pid) || pid <= 0) return;
    const tasks = this.backgroundTasks.get(activationId) ?? new Map<string, BackgroundTaskRef>();
    tasks.set(`pid:${pid}`, { id: `pid:${pid}`, label: label ?? `pid ${pid}`, pid, live: true });
    this.backgroundTasks.set(activationId, tasks);
  }

  /**
   * A background notification that reaches the session ends the task it names. The wake itself
   * is how a settled activation resumes, so this is the same channel that proves the task is
   * over; anything the extension sends with a terminal status retires the record.
   */
  private noteBackgroundEnd(activationId: string, event: PiAgentSessionEvent): void {
    const message = recordOf(event.message);
    const details = recordOf(message?.details);
    const taskId = typeof details?.task_id === 'string' && details.task_id.length > 0 ? details.task_id : undefined;
    if (!taskId) return;
    const status = typeof details?.status === 'string' ? details.status.toLowerCase() : undefined;
    if (status !== undefined && LIVE_BACKGROUND_STATUSES.has(status)) return;
    const existing = this.backgroundTasks.get(activationId)?.get(taskId);
    if (existing) existing.live = false;
  }

  /**
   * Release the held lease once the background tasks exit, if the activation is still idle.
   * A resumed turn holds the lease itself and re-checks on its own settle.
   */
  private watchBackgroundTasks(snapshot: ActivationSnapshot): void {
    if (this.backgroundWatch.has(snapshot.activationId)) return;
    const timer = setInterval(() => {
      if (this.liveBackgroundTasks(snapshot.activationId).length > 0) return;
      this.forgetBackgroundTasks(snapshot.activationId);
      if (snapshot.state === 'settled') this.releaseIfWriter(snapshot, 'background_tasks_exited');
    }, this.backgroundPollMs);
    timer.unref();
    this.backgroundWatch.set(snapshot.activationId, timer);
  }

  private forgetBackgroundTasks(activationId: string): void {
    clearInterval(this.backgroundWatch.get(activationId));
    this.backgroundWatch.delete(activationId);
    this.backgroundTasks.delete(activationId);
  }

  /** This activation's background tasks that are still alive; dead ones are forgotten. */
  private liveBackgroundTasks(activationId: string): string[] {
    const tasks = this.backgroundTasks.get(activationId);
    if (!tasks) return [];
    const nowMs = this.now();
    for (const [key, ref] of tasks) {
      if (!ref.live) {
        tasks.delete(key);
        continue;
      }
      if (ref.pid !== undefined) {
        if (!this.backgroundTaskAlive(ref.pid)) tasks.delete(key);
        continue;
      }
      if (ref.deadlineMs !== undefined && nowMs > ref.deadlineMs) tasks.delete(key);
    }
    return [...tasks.values()].map((ref) =>
      ref.pid !== undefined ? `${ref.label} (pid ${ref.pid})` : `${ref.label} (${ref.id})`,
    );
  }

  /** Clear the watch when the tool call ends; a stray end never kills a live call. */
  private noteToolEnd(activationId: string, event: PiAgentSessionEvent): void {
    const watch = this.toolDurationWatch.get(activationId);
    if (!watch) return;
    const toolCallId = typeof event.toolCallId === 'string' && event.toolCallId.length > 0 ? event.toolCallId : undefined;
    if (toolCallId !== undefined && watch.toolCallId !== undefined && watch.toolCallId !== toolCallId) return;
    this.stopToolDurationWatch(activationId);
  }

  /**
   * One checker tick: warn at most once per tool call (SPECIALISTS-102) via the
   * warned flag. Driven by the interval in production and directly (with the
   * injected clock) in tests. Cross-leg attempt attribution of the emitted row
   * is owned by SPECIALISTS-113; no claim is made here about which attempt a
   * spanning call would be attributed to.
   */
  private checkToolDuration(activationId: string): void {
    const watch = this.toolDurationWatch.get(activationId);
    if (!watch || watch.warned) return;
    // Per-activation resolution from start(): dep > spec > shared default.
    const thresholdMs = this.toolDurationWarnMsByActivation.get(activationId) ?? this.toolDurationWarnMs;
    const elapsed = this.now() - watch.startMs;
    if (elapsed <= thresholdMs) return;
    watch.warned = true;
    const record = this.registry.get(activationId);
    // No record (stopped/disposed) means nobody can attribute the row: drop it and the watch.
    // Same when the turn is no longer live: settle/failure already ended watching below,
    // so a surviving entry is skew — drop it rather than warning a dead activation.
    if (!record || (record.snapshot.state !== 'starting' && record.snapshot.state !== 'running')) {
      this.stopToolDurationWatch(activationId);
      return;
    }
    try {
      this.forensics.emit({
        activationId,
        attemptId: record.snapshot.attemptId,
        participantId: record.snapshot.participantId,
        specialist: record.snapshot.specialist,
        beadId: record.snapshot.issueRef,
        name: 'stale_warning',
        payload: {
          reason: 'tool_duration',
          silence_ms: elapsed,
          threshold_ms: thresholdMs,
          tool: watch.tool,
        },
      });
    } catch {
      // A timer callback must never throw into the host: forensic evidence
      // never alters activation behaviour (same rule as onSessionEvent).
    }
  }

  /** Clear the poll timer and drop the watch. Idempotent; safe on every exit path. */
  private stopToolDurationWatch(activationId: string): void {
    const watch = this.toolDurationWatch.get(activationId);
    if (!watch) return;
    clearInterval(watch.timer);
    this.toolDurationWatch.delete(activationId);
  }

  private async runToSettled(
    snapshot: ActivationSnapshot,
    session: PiAgentSessionLike,
    initialPrompt: string,
    emit: (name: string, payload?: Record<string, unknown>) => void,
    record: ActivationRecord,
  ): Promise<ActivationResult> {
    // Framed-turn marker for the unframed-wake detector in onSessionEvent: every
    // settle while this flag is set belongs to this run, and the terminal below
    // publishes through the funnel that clears it (SPECIALISTS-4322).
    this.framedTurns.add(snapshot.activationId);
    // SPECIALISTS-120 criterion 3 / F2: the settlement capture also runs on the FAILURE path.
    // A prompt rejection or a mid-run throw used to settle with no snapshot AND no
    // `session_stats_failed`, which is indistinguishable from a run Pi never measured. The
    // absence has to be explicit. `captureSessionStats` never throws and is bounded, so this
    // cannot block completion, and the flag keeps it to one outcome per attempt.
    let settlementRecorded = false;
    const recordSettlementOnce = async (): Promise<void> => {
      if (settlementRecorded) return;
      settlementRecorded = true;
      await this.captureSessionStats(session, emit);
    };
    try {
      await session.prompt(initialPrompt);
      await session.waitForIdle();

      // SPECIALISTS-120 criterion 3: Pi's session totals are captured at settlement, before
      // any terminal activation event, so run_complete can carry the snapshot and its
      // reconciliation. Bounded and failure-tolerant by construction — see the helper.
      await recordSettlementOnce();

      return this.settleTurnTail(snapshot, session, emit, record, { notifyWake: false });
    } catch (error) {
      snapshot.state = 'failed';
      this.save(snapshot);
      // A throw is a terminal state too: nothing of this activation may outlive it.
      const message = error instanceof Error ? error.message : String(error);
      // The run failed by THROWING, not by settling: without this the terminal event would be
      // the only record, and a reader could not tell "Pi never reported totals" from "the
      // capture was never attempted" (SPECIALISTS-120 F2). Bounded, never throws.
      await recordSettlementOnce();
      emit('activation_failed', { error: message });
      // SPECIALISTS-51: a rejected prompt is not always a settled one. pi emits agent_settled from a
      // finally around its agent loop, so a turn that fails by THROWING still settles and the settle
      // handler releases — but the paths outside that finally (the prompt() preflight and its
      // activeRun guard) reject without ever emitting it. On those the activation went terminal
      // holding the lease, held by this long-lived process, and every later writer was refused.
      // Idempotent by construction: release() returns early for a free workspace, and
      // releaseIfWriter turns an uncertain or not-held release into evidence rather than stealing.
      // One seam for all four acquire sites, since each of them ends here.
      this.releaseIfWriter(snapshot, 'failed');

      const thrownResult: ActivationResult = {
        activationId: snapshot.activationId,
        participantId: snapshot.participantId,
        attemptId: snapshot.attemptId,
        issueId: snapshot.issueId,
        issueRef: snapshot.issueRef,
        issueRevision: snapshot.issueRevision,
        contractHash: snapshot.contractHash,
        executionBindingId: snapshot.executionBindingId,
        status: 'failed',
        output: undefined,
        validation: { valid: false, errors: [message] },
        piSessionId: session.sessionId,
        configuredModel: snapshot.configuredModel,
      requestedModel: snapshot.requestedModel,
        resolvedModel: snapshot.resolvedModel,
        modelOverride: snapshot.modelOverride,
        ...(snapshot.thinkingLevel ? { thinkingLevel: snapshot.thinkingLevel } : {}),
        thinkingOverride: snapshot.thinkingOverride,
        fallbackUsed: false,
        completedAt: this.now(),
      };
      await this.publishTerminalSettlement(snapshot, thrownResult, record, emit);
      return thrownResult;
    }
    // Deliberately no dispose(): a settled Specialist remains alive and resumable.
  }

  /**
   * Shared settle tail for framed legs and background-woken wake turns (SPECIALISTS-4354).
   *
   * Settles an already-idle session by the same rule on both paths: stopReason
   * inspection, validation with the live-background-tasks carve-out
   * (SPECIALISTS-4310), terminal emits, lease release and publication. The wake
   * difference is explicit in `opts.notifyWake`: only the wake path reports the
   * superseding result through the outward `onWakeSettlement` seam. Session-stats
   * capture stays with the callers — framed legs use the once-guard
   * (SPECIALISTS-120 F2), the wake captures once — so this tail starts at
   * stopReason inspection.
   */
  private async settleTurnTail(
    snapshot: ActivationSnapshot,
    session: PiAgentSessionLike,
    emit: (name: string, payload?: Record<string, unknown>) => void,
    record: ActivationRecord,
    opts: { notifyWake: boolean },
  ): Promise<ActivationResult> {
    // A settled session is NOT a successful one. pi records a failed turn as an
    // assistant message with stopReason 'error' (or 'aborted') and an errorMessage —
    // provider 429s, auth failures and aborts all land here — while `waitForIdle`
    // returns normally. Reporting that as `completed` with empty output is exactly the
    // silent-success failure the result contract exists to prevent.
    const last = lastAssistantMessage(session.messages);
    if (last && (last.stopReason === 'error' || last.stopReason === 'aborted')) {
      const detail = last.errorMessage ?? `turn ended with stopReason "${last.stopReason}"`;
      snapshot.state = 'failed';
      this.save(snapshot);
      emit('activation_failed', { error: detail, stop_reason: last.stopReason });
      const failedResult: ActivationResult = {
        activationId: snapshot.activationId,
        participantId: snapshot.participantId,
        attemptId: snapshot.attemptId,
        issueId: snapshot.issueId,
        issueRef: snapshot.issueRef,
        issueRevision: snapshot.issueRevision,
        contractHash: snapshot.contractHash,
        executionBindingId: snapshot.executionBindingId,
        status: 'failed',
        output: undefined,
        validation: { valid: false, errors: [detail] },
        piSessionId: session.sessionId,
        configuredModel: snapshot.configuredModel,
        requestedModel: snapshot.requestedModel,
        resolvedModel: snapshot.resolvedModel,
        modelOverride: snapshot.modelOverride,
        ...(snapshot.thinkingLevel ? { thinkingLevel: snapshot.thinkingLevel } : {}),
        thinkingOverride: snapshot.thinkingOverride,
        fallbackUsed: false,
        completedAt: this.now(),
      };
      await this.publishTerminalSettlement(snapshot, failedResult, record, emit);
      if (opts.notifyWake) this.notifyWakeSettlement(failedResult);
      return failedResult;
    }

    const output = textOf(last);

    // The turn reached idle without an error/aborted stopReason — the one terminal
    // event this disposal reports (unitAI-8s7xx). Fired here, after stopReason
    // inspection, instead of unconditionally on every settle in `onSessionEvent`.
    emit('activation_settled');

    emit('output_validation_started');
    // Phase 1 carries no output schema; schema/expected-key enforcement arrives with the
    // result-contract work (unitAI-v2om5 NON_GOALS). One check is always available
    // regardless: a specialist that produced no output has not delivered, whitespace
    // included — so empty/whitespace-only output fails validation on an otherwise
    // settled (not failed) activation.
    // An idle session whose own background tasks still run has not finished: it is waiting on
    // them (SPECIALISTS-4310). Settled and resumable, but `uncertain`, never `completed`.
    const pendingTasks = this.liveBackgroundTasks(snapshot.activationId);
    const validation = pendingTasks.length > 0
      ? { valid: false as const, errors: [`background tasks still running: ${pendingTasks.join(', ')}; resume the activation after they finish`] }
      : output.trim().length > 0
      ? { valid: true as const }
      : { valid: false as const, errors: ['empty output: specialist produced no output'] };
    if (validation.valid) {
      emit('output_validation_passed');
    } else {
      emit('output_validation_failed', { errors: validation.errors });
    }

    snapshot.state = 'settled';
    this.save(snapshot);
    emit('activation_completed', { pi_session_id: session.sessionId, output });
    this.releaseIfWriter(snapshot, 'completed');

    const completedResult: ActivationResult = {
      activationId: snapshot.activationId,
      participantId: snapshot.participantId,
      attemptId: snapshot.attemptId,
      issueId: snapshot.issueId,
      issueRef: snapshot.issueRef,
      issueRevision: snapshot.issueRevision,
      contractHash: snapshot.contractHash,
      executionBindingId: snapshot.executionBindingId,
      status: pendingTasks.length > 0 ? 'uncertain' : 'completed',
      output,
      validation,
      piSessionId: session.sessionId,
      configuredModel: snapshot.configuredModel,
      requestedModel: snapshot.requestedModel,
      resolvedModel: snapshot.resolvedModel,
      modelOverride: snapshot.modelOverride,
      ...(snapshot.thinkingLevel ? { thinkingLevel: snapshot.thinkingLevel } : {}),
      thinkingOverride: snapshot.thinkingOverride,
      fallbackUsed: false,
      completedAt: this.now(),
    };
    await this.publishTerminalSettlement(snapshot, completedResult, record, emit);
    if (opts.notifyWake) this.notifyWakeSettlement(completedResult);
    return completedResult;
  }

  /**
   * Mark an activation whose turn starts on an already-settled snapshot: a
   * background-woken wake, not a framed leg (SPECIALISTS-4322). Framed turns always
   * pass through starting/running first (resume/retry set starting, agent_start sets
   * running), so a turn starting from settled can only be the model's own wake after
   * a background notification. The flag is consumed when that turn's settle
   * finalises; a redelivered settle with no new turn behind it finalises nothing.
   */
  private noteWakeTurnStart(snapshot: ActivationSnapshot): void {
    if (snapshot.state === 'settled') this.wakeDirty.add(snapshot.activationId);
  }

  /**
   * Finalise a background-woken wake turn that no runToSettled frames (SPECIALISTS-4322).
   *
   * Pi delivers a finished background task as a notification into the live session and
   * the model takes a wake turn on its own. That turn settles through onSessionEvent
   * only — no prompt window, no terminal emit, no metrics refresh — so without this
   * the job parks in `waiting` with a stale metrics row and the activation is never
   * finalised. The tail is shared with runToSettled through settleTurnTail
   * (SPECIALISTS-4354: stats capture stays with the caller, stopReason
   * inspection, validation with the live-background-tasks carve-out, terminal emits,
   * release, publication): the wake is settled by the same rule as every framed turn,
   * including `uncertain` while its own background tasks still run (SPECIALISTS-4310)
   * and `failed` for a genuinely failed wake (never `completed`).
   *
   * Fire-and-forget from the session fan-out: bounded awaits only, never throws, and
   * redelivery-safe (the dirty flag is consumed synchronously before the first await).
   */
  private async finalizeWakeTurn(
    snapshot: ActivationSnapshot,
    record: ActivationRecord,
    emit: (name: string, payload?: Record<string, unknown>) => void,
  ): Promise<void> {
    try {
      const session = record.session;
      // Same bounded, failure-tolerant capture as the framed path: the settlement
      // capture runs on failure legs too, so a missing snapshot stays explicit.
      await this.captureSessionStats(session, emit);
      this.settleTurnTail(snapshot, session, emit, record, { notifyWake: true });
    } catch {
      // Finalisation is diagnostic plumbing on top of an already-settled turn:
      // it must never throw into the session fan-out.
    }
  }

  /** Report an unframed wake settlement outward; an observer must not break finalisation. */
  private notifyWakeSettlement(result: ActivationResult): void {
    const notify = this.wakeSettlement;
    if (!notify) return;
    try {
      notify(result);
    } catch {
      // Observer failure is not activation failure.
    }
  }

  /**
   * S1 automatic settlement publication (ADR §38).
   *
   * Host-driven: called on every terminal settlement with the live snapshot,
   * so the Specialist is involved in no step. Intermediate fallback attempts
   * settle `failed` and store only; the walk's winner publishes. Retry/resume
   * legs publish under their own attempt id through the same call, because
   * they funnel through runToSettled after advancing the snapshot.
   *
   * Best-effort twice over: publishSettlement degrades internally, and this
   * guards the call, because settlement evidence must never alter the result
   * the activation reports.
   */
  private async publishTerminalSettlement(
    snapshot: ActivationSnapshot,
    result: ActivationResult,
    record: ActivationRecord,
    emit: (name: string, payload?: Record<string, unknown>) => void,
  ): Promise<void> {
    // A framed terminal supersedes any pending wake dirt and closes the framed
    // window: the settle was driven by runToSettled, not by an unframed wake, so a
    // later redelivered settle finalises nothing (SPECIALISTS-4322).
    this.wakeDirty.delete(snapshot.activationId);
    this.framedTurns.delete(snapshot.activationId);
    try {
      const subject: SettlementSubject = {
        activationId: snapshot.activationId,
        participantId: snapshot.participantId,
        attemptId: snapshot.attemptId,
        specialist: snapshot.specialist,
        issueRef: snapshot.issueRef,
        issueRevision: snapshot.issueRevision,
        contractHash: snapshot.contractHash,
        executionBindingId: snapshot.executionBindingId,
        ...(snapshot.piSessionId ? { piSessionId: snapshot.piSessionId } : {}),
        repositoryRoot: snapshot.workspace.repositoryRoot,
        worktreePath: snapshot.workspace.worktreePath,
        ...(snapshot.workspace.branch ? { branch: snapshot.workspace.branch } : {}),
        ...(record.bindingBaseCommit ? { bindingBaseCommit: record.bindingBaseCommit } : {}),
      };
      await publishSettlement({
        boundary: record.workItems,
        store: this.settlements,
        subject,
        status: result.status,
        output: result.output,
        validation: result.validation,
        coordinator: {
          ...(record.lineage.coordinatorParticipantId
            ? { participantId: record.lineage.coordinatorParticipantId }
            : {}),
          ...(record.lineage.coordinatorSessionId ? { sessionId: record.lineage.coordinatorSessionId } : {}),
        },
        env: this.env,
        now: this.now(),
        emit,
      });
    } catch {
      // Settlement evidence never fails an activation.
    }
    // Terminal settle ends duration watching for this activation (SPECIALISTS-102):
    // the single call site all three runToSettled terminal legs funnel through.
    // Intermediate fallback failures also land here; the walk restarts the watch
    // lazily on the next tool start, which is a NEW call and warns at most once.
    this.stopToolDurationWatch(snapshot.activationId);
    // An `uncertain` settle still needs its tasks: the lease watch forgets them when they exit.
    if (result.status !== 'uncertain') this.forgetBackgroundTasks(snapshot.activationId);
  }

  /**
   * Run the turn-1 attempt, walking the model chain on retryable provider failures.
   *
   * The first attempt runs on the dispatch-time session; a failure whose class is
   * retryable (rate_limit/timeout/transient per the classifier shared with the CLI
   * runner) disposes that session and continues on the next chain model under the SAME
   * activation and attempt id. Auth, unknown and abort-class failures settle failed
   * immediately — retrying those on another model is either wrong (auth) or blind
   * (unknown), exactly the CLI rule. The winner lands on the snapshot (`resolvedModel`,
   * `piSessionId`) and on the result (`resolvedModel`, `fallbackUsed`), so attribution
   * answers what actually ran.
   *
   * Runs inside the dispatch result promise: dispatch already returned, so the walk never
   * blocks admission. A record removed mid-walk (stop) ends the walk — a disposed
   * activation must never resurrect.
   */
  private async runWithFallback(
    record: ActivationRecord,
    ctx: {
      modelChain: string[];
      modelIndex: number;
      sdk: PiSdk;
      modelRuntime: PiModelRuntimeLike;
      initialPrompt: string;
      emit: (name: string, payload?: Record<string, unknown>) => void;
    },
  ): Promise<ActivationResult> {
    let index = ctx.modelIndex;
    // A dispatch-time skip (unavailable primary) already advanced past the chain head.
    let fallbackUsed = index > 0;
    // SPECIALISTS-4253: a leg's activation_failed is held until the walk decides. A leg that
    // a fallback follows is recorded as `intermediate`, which the channel does not push;
    // otherwise the coordinator was woken with "failed" while the next model was still
    // running, and woken again if that one failed too. The forensic event is never dropped.
    let heldFailure: Record<string, unknown> | undefined;
    const legEmit = (name: string, payload?: Record<string, unknown>): void => {
      if (name === 'activation_failed') {
        heldFailure = payload ?? {};
        return;
      }
      ctx.emit(name, payload);
    };
    const flushFailure = (intermediate: boolean): void => {
      if (!heldFailure) return;
      const payload = intermediate ? { ...heldFailure, intermediate: true } : heldFailure;
      heldFailure = undefined;
      ctx.emit('activation_failed', payload);
    };
    try {
      return await this.walkFallbackChain(record, ctx, legEmit, flushFailure, index, fallbackUsed);
    } finally {
      flushFailure(false);
      // The framed walk is over: no further leg is pending, so this is terminal for the
      // activation even though it stays resumable.
    }
  }

  private async walkFallbackChain(
    record: ActivationRecord,
    ctx: {
      modelChain: string[];
      modelIndex: number;
      sdk: PiSdk;
      modelRuntime: PiModelRuntimeLike;
      initialPrompt: string;
      emit: (name: string, payload?: Record<string, unknown>) => void;
    },
    legEmit: (name: string, payload?: Record<string, unknown>) => void,
    flushFailure: (intermediate: boolean) => void,
    index: number,
    fallbackUsed: boolean,
  ): Promise<ActivationResult> {
    let result = await this.runToSettled(record.snapshot, record.session, ctx.initialPrompt, legEmit, record);

    while (result.status === 'failed' && index < ctx.modelChain.length - 1) {
      if (this.registry.get(record.snapshot.activationId) !== record) break;
      const detail = result.validation.errors?.[0] ?? 'unknown failure';
      const errorClass = classifyFallbackError(detail);
      if (!FALLBACK_RETRYABLE_CLASSES.has(errorClass)) break;
      const nextModel = ctx.modelChain[index + 1];
      const fromModel = record.snapshot.resolvedModel;
      // SPECIALISTS-4425: a bridged primary that was admitted and then failed at runtime is not
      // walked. The operator chose the subscription surface; continuing on the next model would
      // bill a different one and report a run the definition never asked for. The failure keeps
      // its cause, and the event says the walk was skipped rather than silently stopping.
      if (isBridgedModel(fromModel)) {
        ctx.emit('model_fallback', bridgedFallbackSkipEvent({
          fromModel: fromModel as string,
          toModel: nextModel,
          errorClass,
          cause: detail,
        }));
        break;
      }
      // Validate BEFORE disposing: a fallback that cannot be honoured keeps the failed
      // session and its context rather than trading them for nothing.
      const check = await checkModelForRuntime(ctx.sdk, ctx.modelRuntime, nextModel);
      if (!check.ok || !check.model) {
        ctx.emit('model_fallback', {
          from_model: fromModel,
          to_model: nextModel,
          error_class: errorClass,
          terminal: true,
          note: `fallback unavailable: ${check.reason ?? 'unresolvable'}`,
          resolved_model: fromModel,
        });
        break;
      }
      ctx.emit('model_fallback', {
        from_model: fromModel,
        to_model: nextModel,
        error_class: errorClass,
        terminal: false,
        attempt_n: index + 2,
        resolved_model: check.resolvedModel ?? nextModel,
      });
      // SPECIALISTS-46: re-acquire before creating the next session, exactly as retry() does.
      // Settling releases the lease unconditionally (onSessionEvent, agent_settled), and a
      // retryable failure is normally a settled turn with a bad stopReason — so without this the
      // fallback attempt ran holding nothing, and every mutating call it made was refused by
      // admitToolCall. The result was a full model turn spent on writes that could not happen,
      // reported as the model's outcome rather than as "fallback could not proceed".
      // The SAME attempt id: a fallback is a new model under one attempt, not a new attempt.
      if (record.snapshot.access === 'write' || record.snapshot.leaseWaiver) {
        try {
          acquireLease({
            workspace: record.snapshot.workspace,
            activationId: record.snapshot.activationId,
            attemptId: record.snapshot.attemptId,
            specialist: record.snapshot.specialist,
            ...(record.snapshot.leaseWaiver ? { leaseWaiver: true } : {}),
          });
        } catch (error) {
          // Contention ends the walk with a reason that names the lease. A silent
          // model_fallback here would leave the operator reading a model failure for what is
          // actually a workspace that could not be taken.
          if (error instanceof DispatchRejectedError) {
            this.forensics.emit({
              activationId: record.snapshot.activationId,
              attemptId: record.snapshot.attemptId,
              participantId: record.snapshot.participantId,
              specialist: record.snapshot.specialist,
              beadId: record.snapshot.issueRef,
              name: 'lease_denied',
              payload: { reason: error.reason, note: error.detail.holder, on: 'fallback' },
            });
          }
          ctx.emit('model_fallback', {
            from_model: fromModel,
            to_model: nextModel,
            error_class: errorClass,
            terminal: true,
            note:
              'fallback could not acquire the workspace lease: ' +
              (error instanceof Error ? error.message : String(error)),
            resolved_model: fromModel,
          });
          break;
        }
      }

      let nextSession: PiAgentSessionLike;
      try {
        nextSession = await record.createSession(check.model);
      } catch (error) {
        // The lease was taken above and no session will run under it, so it must go back or it
        // is held by this long-lived process for the rest of its life (SPECIALISTS-46 review).
        // Nothing else releases on this path: the settle release needs a session to settle, and
        // releaseIfWriter on completion sits inside runToSettled's success branch, which never
        // runs. This is the likely branch too - a fallback walk runs precisely because a
        // provider is misbehaving, so a failed session creation is expected rather than exotic.
        // Same shape as retry() after the #354 review.
        this.releaseIfWriter(record.snapshot, 'fallback_session_unavailable');
        ctx.emit('model_fallback', {
          from_model: fromModel,
          to_model: nextModel,
          error_class: errorClass,
          terminal: true,
          note: error instanceof Error ? error.message : String(error),
          resolved_model: fromModel,
        });
        break;
      }
      try { record.session.dispose(); } catch { /* best effort; the lease is untouched */ }
      record.unsubscribe();
      record.session = nextSession;
      record.snapshot.resolvedModel = check.resolvedModel ?? nextModel;
      record.snapshot.piSessionId = nextSession.sessionId;
      record.snapshot.state = 'starting';
      record.snapshot.lastActivityAt = this.now();
      this.save(record.snapshot);
      record.unsubscribe = nextSession.subscribe((event) => this.onSessionEvent(record.snapshot, event, ctx.emit));
      flushFailure(true);
      ctx.emit('activation_started', { pi_session_id: nextSession.sessionId });
      index += 1;
      fallbackUsed = true;
      result = await this.runToSettled(record.snapshot, record.session, ctx.initialPrompt, legEmit, record);
    }

    result.fallbackUsed = fallbackUsed;
    return result;
  }

  /**
   * Re-run a FAILED activation in place — the native equivalent of `sp retry`.
   *
   * Keeps `activationId` and advances `attemptId`: a retry is a new attempt under one
   * activation, never a second dispatch, so lineage and the workspace lease survive it.
   * Without a model override the SAME session is re-prompted, so its context survives
   * too; with one a new session is built identically except for the model, and the
   * failed session is disposed. The turn prompt defaults to the dispatch-time render of
   * the same bead — pass `prompt` to say something new, or dispatch fresh when the bead
   * itself was rewritten.
   *
   * Gating mirrors the CLI retry: failed only. A waiting/settled/needs_reply/escalated
   * activation resumes (its session is alive); a running one steers or stops first.
   * A refused model override leaves the activation failed-and-retryable, never
   * half-advanced. Writers reacquire their own lease for the new attempt — the workspace
   * is held across the retry, never dropped, so no orphan is possible.
   */
  async retry(activationId: string, opts?: { modelOverride?: string; prompt?: string }): Promise<ActivationHandle> {
    const record = this.registry.get(activationId);
    if (!record) {
      throw new DispatchRejectedError('unknown_activation', { activationId });
    }
    if (!RETRYABLE_STATES.has(record.snapshot.state)) {
      const state = record.snapshot.state;
      const hint = state === 'waiting' || state === 'settled' || state === 'needs_reply' || state === 'escalated'
        ? `Activation ${activationId} is ${state} — use resume, which keeps the live session.`
        : `Activation ${activationId} is ${state} — steer it or stop it first.`;
      throw new DispatchRejectedError('not_resumable', {
        activationId,
        note: `state is "${state}". retry only re-runs failed activations. ${hint}`,
      });
    }

    // Validate an override BEFORE touching lease or snapshot: a refused model leaves the
    // activation failed-and-retryable rather than half-advanced.
    let overrideName = opts?.modelOverride;
    let overrideModel: { id?: string; provider?: string } | undefined;
    let overrideResolved: string | undefined;
    if (overrideName) {
      const sdk = await this.loadSdk();
      const retryRuntime = await createGateModelRuntime(sdk);
      // SPECIALISTS-4405: the override must be able to name a bridged model too. The flag is a
      // property of the definition, so it is read from the definition rather than guessed.
      // SPECIALISTS-4442: retry re-reads the SAME merged spec, so a retry of a listed
      // Specialist cannot silently change the model, and a refused one stays refused.
      const retrySpecialist = await this.loader.get(record.snapshot.specialist).catch((error: unknown) => {
        if (error instanceof ClaudeBridgeRouteModelMismatchError) {
          throw new DispatchRejectedError('claude_bridge_route_model_mismatch', {
            activationId,
            requestedModel: error.model ?? undefined,
            note: error.message,
          });
        }
        return undefined;
      });
      // The same two halves as dispatch: the definition selects, the operator grants.
      const retryBridge = retrySpecialist
        ? claudeBridgeRouteEnabled(retrySpecialist.specialist.execution)
        : false;
      // SPECIALISTS-4600: a bare `claude-…` retry override on a route-enabled Specialist is
      // normalized to its bridged form before the gate, exactly as at dispatch — otherwise the
      // gate resolves it to the direct anthropic provider and turn 1 dies on OAuth refresh.
      const effectiveOverrideName = normalizeClaudeBridgeOverride(overrideName, retryBridge) ?? overrideName;
      gateExtensionProviders.set(retryRuntime, claudeBridgeExtensionProviders(retryBridge));
      const check = await checkModelForRuntime(sdk, retryRuntime, effectiveOverrideName);
      if (!check.ok || !check.model) {
        throw new DispatchRejectedError('model_unavailable', {
          activationId,
          requestedModel: effectiveOverrideName,
          note: check.reason,
        });
      }
      overrideModel = check.model;
      overrideResolved = check.resolvedModel ?? effectiveOverrideName;
      overrideName = effectiveOverrideName;
    }

    const attemptId = nextAttemptId(record.snapshot.attemptId);
    if (record.snapshot.access === 'write' || record.snapshot.leaseWaiver) {
      try {
        acquireLease({
          workspace: record.snapshot.workspace,
          activationId, attemptId, specialist: record.snapshot.specialist,
          ...(record.snapshot.leaseWaiver ? { leaseWaiver: true } : {}),
        });
      } catch (error) {
        if (error instanceof DispatchRejectedError) {
          this.forensics.emit({
            activationId, attemptId, participantId: record.snapshot.participantId,
            specialist: record.snapshot.specialist, beadId: record.snapshot.issueRef,
            name: 'lease_denied',
            payload: { reason: error.reason, note: error.detail.holder, on: 'retry' },
          });
        }
        throw error;
      }
    }
    record.snapshot.attemptId = attemptId;
    record.snapshot.state = 'starting';
    record.snapshot.lastActivityAt = this.now();
    this.save(record.snapshot);

    const emit = (name: string, payload?: Record<string, unknown>) =>
      this.forensics.emit({
        activationId, attemptId, participantId: record.snapshot.participantId,
        specialist: record.snapshot.specialist, beadId: record.snapshot.issueRef, name, payload,
      });

    let reusedSession = true;
    if (overrideModel && overrideResolved && overrideName) {
      // A new model needs a new session — the model is fixed at creation. The failed
      // session is disposed; same-session context survives only on the no-override path.
      let nextSession: PiAgentSessionLike;
      try {
        nextSession = await record.createSession(overrideModel);
      } catch (error) {
        // A refused session left the activation half-advanced otherwise: `state` was set to
        // 'starting' and saved just above, and nothing after this line runs. Terminal it
        // explicitly and release through the snapshot lifecycle, which owns the lease after
        // admission. The failed session stays the live record.session and is deliberately NOT
        // disposed: it is what a later retry without an override re-prompts, and trading its
        // context for nothing is the mistake the fallback walk refuses to make.
        record.snapshot.state = 'failed';
        record.snapshot.lastActivityAt = this.now();
        this.save(record.snapshot);
        this.releaseIfWriter(record.snapshot, 'tool_contract_unsatisfied_on_retry');
        throw error;
      }
      try { record.session.dispose(); } catch { /* best effort */ }
      record.unsubscribe();
      record.session = nextSession;
      const replacedModel = record.snapshot.requestedModel;
      record.snapshot.requestedModel = overrideName;
      record.snapshot.resolvedModel = overrideResolved;
      record.snapshot.modelOverride = true;
      record.snapshot.piSessionId = nextSession.sessionId;
      if (record.snapshot.issueRef) {
        await journalModelOverrideDecision(record.workItems, {
          issueRef: record.snapshot.issueRef,
          participantId: record.snapshot.participantId,
          activationId,
          specialist: record.snapshot.specialist,
          override: overrideName,
          requestedBy: undefined,
          // The model this attempt was REQUESTED on (a table pick, the spec model or an earlier
          // override). After a fallback walk it may have run on `resolvedModel`; the entry names the
          // requested one, which is the choice the override replaces.
          replacedModel: { source: 'previous attempt', model: replacedModel },
          on: 'retry',
        });
      }
      reusedSession = false;
    } else {
      record.unsubscribe();
    }
    // Re-subscribe under the new attempt id: the old listener would emit forensics
    // against the closed attempt (the resume() shape).
    record.unsubscribe = record.session.subscribe((event) => this.onSessionEvent(record.snapshot, event, emit));

    emit('activation_retried', {
      requested_model: record.snapshot.requestedModel ?? null,
      resolved_model: record.snapshot.resolvedModel,
      model_override: record.snapshot.modelOverride,
      reused_session: reusedSession,
    });

    const result = this.runToSettled(record.snapshot, record.session, opts?.prompt ?? record.initialPrompt, emit, record);
    record.result = result;

    return {
      activationId, participantId: record.snapshot.participantId, attemptId,
      specialist: record.snapshot.specialist,
      issueId: record.snapshot.issueId,
      issueRef: record.snapshot.issueRef,
      access: record.snapshot.access, workspace: record.snapshot.workspace,
      resolvedModel: record.snapshot.resolvedModel,
      stepContract: record.stepContract,
      result,
    };
  }

  /**
   * Answer an outstanding ask, resuming the child inside its existing tool call.
   *
   * The answer returns as that tool's result, so the SAME AgentSession continues with its
   * context intact. Correlation is by `messageId`; there is deliberately no "answer the
   * latest ask" convenience, because with two asks outstanding that is a coin flip.
   */
  async answer(messageId: string, body: string): Promise<InteractionMessage | undefined> {
    const ask = this.interactions.pendingAsks().find(a => a.message.messageId === messageId);
    if (!ask) return undefined;

    const reply = await this.interactions.send({
      kind: 'reply',
      from: ask.message.to,
      to: ask.message.from,
      activationId: ask.message.activationId,
      attemptId: ask.message.attemptId,
      body,
      inReplyTo: messageId,
    });
    // An answered ask changes pendingAsks() with no forensic emit of its own — the raise
    // had one (clarification_requested), the resolution is only this transport send. Parked
    // fleet-change waiters must see the ask disappear within the latency bound, not at
    // their timeout (SPECIALISTS-4218).
    this.wakeFleetWaiters();
    return reply;
  }

  /**
   * Mirror one snapshot to the Substrate authority. Best-effort twice over: the
   * writer swallows its own errors, and this guards the call, because a store
   * failure must never alter activation behaviour.
   */
  private save(snapshot: ActivationSnapshot): void {
    try {
      this.authority.record(snapshot);
    } catch {
      // Authority writes never fail an activation.
    }
  }

  /**
   * Mirror disposal to the authority: the row goes with the activation, so
   * SessionStart never surfaces stopped work as live. Guarded like `save`.
   */
  private forget(activationId: string, specialist: string): void {
    try {
      this.authority.remove(activationId, specialist);
    } catch {
      // Authority writes never fail an activation.
    }
  }

  /**
   * Release a writer's lease, converting an uncertain release into evidence.
   *
   * `release` THROWS when the holder's liveness cannot be established, and that throw is
   * the point: it refuses to guess whether the previous writer finished. Swallowing it
   * would silently free a workspace that may still be under mutation, which is the exact
   * inference the uncertain state exists to prevent. So the throw becomes a
   * `lease_uncertain` event and the workspace stays uncertain until an operator reconciles
   * it through `specialist_status` — the shape argued by the unitAI-rrdnt.31 lane.
   *
   * Teardown is never failed by this. A stop that could not release is still a stop.
   */
  private releaseIfWriter(snapshot: ActivationSnapshot, reason: string): void {
    if (snapshot.access !== 'write' && !snapshot.leaseWaiver) return;
    // An idle writer whose own background tasks still run keeps the lease: the tasks still
    // write its worktree, and the next writer on the Issue reuses that worktree
    // (SPECIALISTS-4310). Stop, failure and refusal paths release regardless.
    if ((reason === 'settled' || reason === 'completed') && this.liveBackgroundTasks(snapshot.activationId).length > 0) {
      this.watchBackgroundTasks(snapshot);
      return;
    }
    try {
      releaseLease(snapshot.workspace, snapshot.activationId);
      this.forensics.emit({
        activationId: snapshot.activationId,
        attemptId: snapshot.attemptId,
        participantId: snapshot.participantId,
        specialist: snapshot.specialist,
        beadId: snapshot.issueRef,
        name: 'lease_released',
        payload: { workspace: snapshot.workspace.worktreePath, reason },
      });
    } catch (error) {
      this.forensics.emit({
        activationId: snapshot.activationId,
        attemptId: snapshot.attemptId,
        participantId: snapshot.participantId,
        specialist: snapshot.specialist,
        beadId: snapshot.issueRef,
        name: 'lease_uncertain',
        payload: {
          workspace: snapshot.workspace.worktreePath,
          note: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  /**
   * Decide whether one planned tool call may run — PRD §52, the per-call block.
   *
   * This must be a per-call verdict and NOT `setActiveToolsByName`. Within a turn the agent
   * loop runs against a tool snapshot taken at turn start, so revoking a tool cannot cancel
   * a call that is already planned; every handler in a batch fires before any execution, so
   * a block is enforceable exactly where a tool-set change is not (unitAI-rrdnt.7).
   *
   * A read-only activation is refused every mutating call. That is not an error — it holds
   * no lease because it is not entitled to one, and this is the only choke point where the
   * capability grant can actually be enforced.
   *
   * KNOWN HOLE, unclosed and not closable on pi 0.85.1: this guards the LLM tool path only.
   * `AgentSession.executeBash()` and `pi.exec()` fire the extension `tool_call` handler
   * ZERO times, re-verified on 0.85.1 (unitAI-rrdnt.6). An extension that mutates the
   * workspace through those bypasses this gate entirely. Do not document the lease as
   * protecting a worktree against arbitrary extension effects; it does not.
   */
  admitToolCall(activationId: string, toolName: string): { allow: boolean; reason?: string } {
    const record = this.registry.get(activationId);
    if (!record) return { allow: false, reason: `unknown activation ${activationId}` };

    const verdict = admitToolCall({
      toolName,
      workspace: record.snapshot.workspace,
      activationId,
    });

    if (!verdict.allow) {
      this.forensics.emit({
        activationId,
        attemptId: record.snapshot.attemptId,
        participantId: record.snapshot.participantId,
        specialist: record.snapshot.specialist,
        beadId: record.snapshot.issueRef,
        name: 'tool_blocked',
        payload: { tool: toolName, note: verdict.reason },
      });
    }
    return verdict;
  }

  /** Every outstanding ask across the Fleet, oldest first. */
  pendingAsks(): PendingAsk[] {
    return this.interactions.pendingAsks();
  }

  /** Current state of one activation, or undefined if unknown to this host. */
  inspect(activationId: string): ActivationSnapshot | undefined {
    return this.registry.projection(activationId);
  }

  /**
   * Live per-activation stats over existing in-memory state: one Map read plus
   * arithmetic, never an observability.db query, so the 1s widget tick stays cheap.
   */
  liveStats(activationId: string): LiveActivationStats | undefined {
    const snapshot = this.registry.projection(activationId);
    if (!snapshot) return undefined;
    return {
      activationId: snapshot.activationId,
      elapsed_s: Math.max(0, Math.floor((this.now() - snapshot.startedAt) / 1000)),
      last_activity_at: snapshot.lastActivityAt,
      ...(snapshot.thinkingLevel ? { thinking_level: snapshot.thinkingLevel } : {}),
      ...(snapshot.turnCount !== undefined ? { turn_count: snapshot.turnCount } : {}),
      ...(snapshot.tokenUsage ? { token_usage: { ...snapshot.tokenUsage } } : {}),
    };
  }

  /**
   * Build the delivery hook for a configured coordinator.
   *
   * Called from the constructor, so it must not read any field the constructor has not yet
   * assigned — `repoRoot` is taken from the config or from `deps.cwd` directly rather than
   * from `this.cwd`, which is set on the line above but would be a trap to depend on if the
   * order ever changed.
   */
  private wirePeerDelivery(peer: PeerDelivery) {
    const repoRoot = peer.repoRoot ?? this.cwd;
    return createPeerDelivery({
      transport: () => this.interactions,
      adapter: peer.adapter ?? new PeerAdapter({
        repoRoot,
        emit: event => this.forensics.peerTransportEvent?.(event),
      }),
      repoRoot,
      coordinatorSessionId: peer.coordinatorSessionId,
      ...(peer.replyTimeoutMs !== undefined ? { replyTimeoutMs: peer.replyTimeoutMs } : {}),
      ...(peer.pollIntervalMs !== undefined ? { pollIntervalMs: peer.pollIntervalMs } : {}),
    });
  }

  /** The Fleet projection: every activation this process knows about, transport-neutral. */
  list(): ActivationSnapshot[] {
    return this.registry.list();
  }

  /** Monotonic Fleet-change epoch; see {@link waitForFleetChange}. */
  fleetChangeEpoch(): number {
    return this.fleetEpoch;
  }

  /**
   * The operator control socket for this process, started at most once (XTRM-1062).
   *
   * Called by the frontends after they construct the host — never from the constructor: a
   * test that builds a host must not write into the user's home directory, and an embedder
   * that does not want a control surface must not get one by accident. `SPECIALISTS_CONTROL=0`
   * disables it even for a frontend.
   *
   * Returns the host's advertisement (pid, proc_start, socket) so the caller can report where
   * the channel is; `null` when disabled or when the socket could not be created.
   */
  async startControlChannel(options: { dir?: string } = {}): Promise<ControlHostMeta | null> {
    if (this.env.SPECIALISTS_CONTROL === '0') return null;
    this.controlServer ??= startControlServer({
      target: this,
      ...(options.dir ? { dir: options.dir } : {}),
      env: this.env,
      now: this.now,
    }).catch((error: unknown) => {
      // A channel that failed to bind must not look like `SPECIALISTS_CONTROL=0`: the
      // operator loses stop/resume/retry/reply and nothing else reports it. One durable
      // warning per process (this promise is memoized) names the cause and the consequence.
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `specialists: control channel unavailable (${message}); operator stop/resume/retry/reply will not reach this host\n`,
      );
      return null;
    });
    const handle = await this.controlServer;
    return handle?.meta ?? null;
  }

  /** Close and unlink the control socket. Safe to call when it was never started. */
  async closeControlChannel(): Promise<void> {
    const pending = this.controlServer;
    this.controlServer = undefined;
    if (!pending) return;
    const handle = await pending;
    await handle?.close();
  }

  /**
   * Park until the Fleet epoch passes `sinceEpoch` — or, when it already has, resolve
   * immediately — and return 'change'; 'timeout' after `timeoutMs` (SPECIALISTS-4218).
   *
   * Level-triggered on purpose: a wake that lands between the caller's snapshot and its
   * registration is still caught by the epoch comparison, so a change cannot be missed to
   * a race and then sit unseen until the timeout. Pure in-process promise: no timer-backed
   * database handle, no read transaction held while parked (the observability.db WAL
   * constraint), no CPU while waiting.
   */
  waitForFleetChange(timeoutMs: number, sinceEpoch = this.fleetEpoch): Promise<'change' | 'timeout'> {
    if (this.fleetEpoch > sinceEpoch) return Promise.resolve('change');
    return new Promise((resolve) => {
      const settle = (outcome: 'change' | 'timeout') => {
        clearTimeout(timer);
        this.fleetWaiters.delete(wake);
        resolve(outcome);
      };
      const wake = () => settle('change');
      const timer = setTimeout(() => settle('timeout'), Math.max(0, timeoutMs));
      this.fleetWaiters.add(wake);
    });
  }

  /** Tell the host budget how many in-process activations this host keeps alive (CORE-2920). */
  private publishLiveAgents(): void {
    this.liveAgents.update(countInProcessActivations(this.registry.list()));
  }

  /** Bump the epoch and wake every parked waiter. Forensic emits and answered asks. */
  private wakeFleetWaiters(): void {
    this.publishLiveAgents();
    this.fleetEpoch += 1;
    for (const wake of this.fleetWaiters) wake();
    this.fleetWaiters.clear();
  }

  /**
   * Explicitly stop and dispose an activation.
   *
   * This is the only ordinary path to disposal — settling is not one.
   *
   * Outstanding asks are CANCELLED first, never waited on: the child is suspended inside
   * the ask tool call, and `abort()` only returns once the session is idle, so a stop that
   * aborted first waited for an answer nobody was going to give and sat in `stopping` for
   * hours (SPECIALISTS-4505). Cancelling unblocks the child, the abort completes, and each
   * cancellation is returned to the caller and emitted as `activation_ask_cancelled`.
   *
   * The emitted event is NOT persisted today: the forensic sink stores status transitions
   * only, and both new kinds are listed in NATIVE_LIFECYCLE_OBSERVABILITY_GAPS. The stop
   * result is therefore the only record of which asks went unanswered.
   *
   * A writer whose abort hit the bound keeps its lease and emits `lease_uncertain`: pi's
   * `dispose()` does not wait for a tool that ignores the abort signal, so that tool may
   * still be writing the worktree. The lease holder is this host process, which is alive, so
   * `inspect` reports it `held` and `specialist_lease_reconcile` refuses it (`holder_is_live`).
   * The workspace stays fenced for later writers until the host process exits. That is the
   * safe direction; the remedy is a host restart, not a reconcile.
   */
  async stop(activationId: string, reason = 'operator request'): Promise<ActivationStopOutcome> {
    const record = this.registry.get(activationId);
    if (!record) return { cancelledAskIds: [], abortTimedOut: false };

    record.snapshot.state = 'stopping';
    const cancelledAskIds = this.cancelPendingAsks(record.snapshot, reason);
    let abortTimedOut = false;
    try {
      abortTimedOut = await this.abortWithin(record.session, record.snapshot);
    } finally {
      // Explicit disposal ends duration watching: no timer survives activation end.
      // The per-activation threshold dies with the registry entry (same lifetime).
      this.stopToolDurationWatch(activationId);
      this.toolDurationWarnMsByActivation.delete(activationId);
      // abort() is not guaranteed to emit agent_settled, so the disposal path owns the
      // bookkeeping itself; otherwise a stopped activation keeps its watchers alive.
      this.forgetBackgroundTasks(activationId);
      this.wakeDirty.delete(activationId);
      this.wakeFinalising.delete(activationId);
      this.framedTurns.delete(activationId);
      record.unsubscribe();
      record.session.dispose();
      record.snapshot.state = 'stopped';
      this.forget(record.snapshot.activationId, record.snapshot.specialist);
      if (abortTimedOut && (record.snapshot.access === 'write' || record.snapshot.leaseWaiver)) {
        this.forensics.emit({
          activationId,
          attemptId: record.snapshot.attemptId,
          participantId: record.snapshot.participantId,
          specialist: record.snapshot.specialist,
          beadId: record.snapshot.issueRef,
          name: 'lease_uncertain',
          payload: {
            workspace: record.snapshot.workspace.worktreePath,
            note: 'abort did not finish within the stop bound; a tool call may still be writing the worktree, so the lease was not released. The holder is this host process, so specialist_lease_reconcile refuses it until the host process exits.',
          },
        });
      } else {
        this.releaseIfWriter(record.snapshot, reason);
      }
      this.forensics.emit({
        activationId,
        attemptId: record.snapshot.attemptId,
        participantId: record.snapshot.participantId,
        specialist: record.snapshot.specialist,
        beadId: record.snapshot.issueRef,
        name: 'activation_disposed',
        payload: { reason },
      });
      this.registry.remove(activationId);
      this.publishLiveAgents();
    }
    return { cancelledAskIds, abortTimedOut };
  }

  /**
   * Cancel this activation's outstanding asks so a blocked child can be aborted.
   *
   * `pendingAsks()` stops projecting an ask the moment it is cancelled. The emission gives
   * live forensic listeners the event; the stop result carries the ids back to the caller.
   * Neither is persisted by the current status sink (see `stop`).
   */
  private cancelPendingAsks(snapshot: ActivationSnapshot, reason: string): string[] {
    const cancelled = this.interactions.cancelAsks(snapshot.activationId, reason);
    if (cancelled.length === 0) return [];
    for (const messageId of cancelled) {
      this.forensics.emit({
        activationId: snapshot.activationId,
        attemptId: snapshot.attemptId,
        participantId: snapshot.participantId,
        specialist: snapshot.specialist,
        beadId: snapshot.issueRef,
        name: 'activation_ask_cancelled',
        payload: { message_id: messageId, reason },
      });
    }
    this.wakeFleetWaiters();
    return cancelled;
  }

  /**
   * Await `abort()`, but never past the stop bound.
   *
   * Returns whether the bound was hit. A timed-out abort keeps running; disposal has
   * already taken the activation out of the fleet, so its late outcome is irrelevant — its
   * rejection is observed here so it cannot surface as an unhandled rejection.
   */
  private async abortWithin(session: PiAgentSessionLike, snapshot: ActivationSnapshot): Promise<boolean> {
    const abort = session.abort();
    const timeoutMs = this.stopAbortTimeoutMs ?? STOP_ABORT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), timeoutMs);
    });
    const hitBound = await Promise
      .race([abort.then(() => false), timedOut])
      .finally(() => {
        clearTimeout(timer);
        abort.catch(() => { /* a stale abort cannot change a disposed activation */ });
      });
    if (hitBound) {
      this.forensics.emit({
        activationId: snapshot.activationId,
        attemptId: snapshot.attemptId,
        participantId: snapshot.participantId,
        specialist: snapshot.specialist,
        beadId: snapshot.issueRef,
        name: 'activation_abort_timeout',
        payload: { timeout_ms: timeoutMs },
      });
    }
    return hitBound;
  }

  /**
   * Steer a RUNNING activation mid-run with a new instruction, keeping its
   * session and context intact (SPECIALISTS-141).
   *
   * This is the channel `specialist_reply` (ask-only) and `specialist_resume`
   * (settled/waiting only) cannot provide: a quiet executor in `running` or
   * `starting` state that never raised a question. Delivery goes through the
   * live `PiAgentSessionLike.steer`, so no new session is built, the attempt id
   * does not advance, and no lease is touched. Every other state is refused
   * with a pointer to the tool that owns it (resume for settled/waiting, retry
   * for failed, reply for outstanding asks, stop for disposal).
   */
  async steer(activationId: string, message: string): Promise<void> {
    const record = this.registry.get(activationId);
    if (!record) {
      throw new DispatchRejectedError('unknown_activation', { activationId });
    }
    if (record.snapshot.state !== 'running' && record.snapshot.state !== 'starting') {
      const state = record.snapshot.state;
      const hint = state === 'settled' || state === 'waiting' || state === 'needs_reply' || state === 'escalated'
        ? `Activation ${activationId} is ${state} — use resume, which keeps the live session.`
        : state === 'failed'
          ? `Activation ${activationId} is failed — use retry to re-run it in place.`
          : `Activation ${activationId} is ${state} — steer it or stop it first.`;
      throw new DispatchRejectedError('not_steerable', {
        activationId,
        note: `state is "${state}". steer only redirects running activations. ${hint}`,
      });
    }
    await record.session.steer(message);
    this.forensics.emit({
      activationId,
      attemptId: record.snapshot.attemptId,
      participantId: record.snapshot.participantId,
      specialist: record.snapshot.specialist,
      beadId: record.snapshot.issueRef,
      name: 'activation_steered',
      payload: {},
    });
  }

  /**
   * Attach a listener to a live activation's event stream without perturbing its turn.
   *
   * Subscribing is additive — `PiAgentSessionLike.subscribe` fans out to every listener —
   * so an attached observer (a Fleet view, a follow MCP call) never displaces the host's
   * own lifecycle subscription or any other attachment on the same activation.
   */
  attach(
    activationId: string,
    listener: (event: PiAgentSessionEvent) => void,
  ): ActivationAttachment | undefined {
    const record = this.registry.get(activationId);
    if (!record) return undefined;
    return { snapshot: record.snapshot, detach: record.session.subscribe(listener) };
  }

  /** Release an attachment. Symmetric with `attach`; the activation itself is unaffected. */
  return(attachment: ActivationAttachment): void {
    attachment.detach();
  }

  /**
   * Resume a settled or waiting activation with a new prompt.
   *
   * Keeps `activationId` and advances `attemptId` — a resume is never a second activation.
   * The host's own lifecycle listener is re-subscribed so forensics for the new attempt
   * carry the new `attemptId` rather than the one closed over at `start()`.
   */
  async resume(activationId: string, prompt: string, opts: {
    /**
     * PR-review family continuity (SPECIALISTS-4545). Recorded on the resume event so a delta
     * review can be told apart from an ordinary resume when the forensic log is the only evidence.
     */
    review?: { familyKey: string; pr?: string; head?: string; previousHead?: string };
  } = {}): Promise<ActivationHandle> {
    const record = this.registry.get(activationId);
    if (!record) {
      throw new DispatchRejectedError('unknown_activation', { activationId });
    }
    if (!RESUMABLE_STATES.has(record.snapshot.state)) {
      throw new DispatchRejectedError('not_resumable', {
        activationId,
        note: `state is "${record.snapshot.state}"`,
      });
    }

    const attemptId = nextAttemptId(record.snapshot.attemptId);
    if (record.snapshot.access === 'write' || record.snapshot.leaseWaiver) {
      try {
        acquireLease({
          workspace: record.snapshot.workspace,
          activationId, attemptId, specialist: record.snapshot.specialist,
          ...(record.snapshot.leaseWaiver ? { leaseWaiver: true } : {}),
        });
      } catch (error) {
        if (error instanceof DispatchRejectedError) {
          this.forensics.emit({
            activationId, attemptId, participantId: record.snapshot.participantId,
            specialist: record.snapshot.specialist, beadId: record.snapshot.issueRef,
            name: 'lease_denied',
            payload: { reason: error.reason, note: error.detail.holder, on: 'resume' },
          });
        }
        throw error;
      }
    }
    record.snapshot.attemptId = attemptId;
    record.snapshot.state = 'starting';
    this.save(record.snapshot);
    const emit = (name: string, payload?: Record<string, unknown>) =>
      this.forensics.emit({
        activationId, attemptId, participantId: record.snapshot.participantId,
        specialist: record.snapshot.specialist, beadId: record.snapshot.issueRef, name, payload,
      });
    // A resumed attempt carried no payload, so an override could not be shown to survive a
    // resume from observability.db — only from memory, which is not evidence.
    emit('activation_resumed', {
      requested_model: record.snapshot.requestedModel,
      resolved_model: record.snapshot.resolvedModel,
      model_override: record.snapshot.modelOverride,
      thinking_level: record.snapshot.thinkingLevel ?? null,
      thinking_override: record.snapshot.thinkingOverride,
      ...(opts.review
        ? {
          review_family: {
            key: opts.review.familyKey,
            pr: opts.review.pr ?? null,
            head: opts.review.head ?? null,
            previous_head: opts.review.previousHead ?? null,
          },
        }
        : {}),
    });

    record.unsubscribe();
    record.unsubscribe = record.session.subscribe((event) => this.onSessionEvent(record.snapshot, event, emit));

    // Resume runs one leg on the live session. It shares the dispatch's hooked shell tools,
    // so it needs no identity bookkeeping of its own — only the terminal side belongs here.
    const result = this.runToSettled(record.snapshot, record.session, prompt, emit, record);

    record.result = result;

    return {
      activationId, participantId: record.snapshot.participantId, attemptId,
      specialist: record.snapshot.specialist,
      issueId: record.snapshot.issueId,
      issueRef: record.snapshot.issueRef,
      access: record.snapshot.access, workspace: record.snapshot.workspace,
      resolvedModel: record.snapshot.resolvedModel,
      stepContract: record.stepContract,
      result,
    };
  }
}

/**
 * Project a resolved issue view onto the record shape the shared prompt
 * renderer consumes. The renderer's parameter type predates the substrate
 * boundary and is shared with the legacy CLI surface; the projection keeps
 * this host decoupled from it without forking the renderer (PR2 migrates the
 * renderer vocabulary itself).
 */
function workItemAsRecord(view: WorkItemView): { id: string; title: string; description?: string } {
  return { id: view.ref, title: view.title, description: contractToMarkdown(view.contract) };
}

function workAncestorAsRecord(ancestor: EpicAncestor): { id: string; title: string; description?: string } {
  return { id: ancestor.ref, title: ancestor.title, ...(ancestor.description ? { description: ancestor.description } : {}) };
}

/**
 * Default title for an issue auto-created from an inline contract (XT-108): the
 * Specialist that will do the work, then the contract's first PROBLEM line.
 * An explicit `title` always wins; this is only the default. Exported for tests.
 */
export function defaultInlineTitle(specialist: string, contract: string): string {
  const problem = extractSections(contract ?? '').get('PROBLEM') ?? '';
  const firstLine = problem.split('\n').map((s) => s.trim()).find(Boolean) ?? '';
  return `${specialist}: ${firstLine}`.trim();
}

/** Capture the same one-line purpose projection as the legacy path, without markdown bullets. */
/** Narrow an unknown tool result / message to its record view, or undefined. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

/**
 * The `details` a tool attached to its result. This is where `xtrm-background` reports the
 * task identity (`task_id`, `status`); the text content never carries it (SPECIALISTS-4320).
 */
function resultDetails(result: unknown): Record<string, unknown> | undefined {
  return recordOf(recordOf(result)?.details);
}

function purposeExcerptFromContract(contract: unknown): string {
  if (contract !== null && typeof contract === 'object') {
    const c = contract as Record<string, unknown>;
    const scope = Array.isArray(c['scope']) ? c['scope'].filter((item): item is string => typeof item === 'string') : [];
    const success = typeof c['success'] === 'string' ? c['success'] : '';
    const first = scope[0] ?? success;
    if (first) {
      const flat = first.trim().replace(/\s+/g, ' ');
      return flat.length <= 160 ? flat : `${flat.slice(0, 159)}…`;
    }
  }
  return extractPurposeExcerpt(contractToMarkdown(contract)) ?? '';
}


export { contractToMarkdown };

/** Structural view of a pi assistant message. */
interface AssistantMessageLike {
  role?: string;
  content?: unknown;
  stopReason?: string;
  errorMessage?: string;
}

/** The last assistant message in a Pi message list, or undefined. */
function lastAssistantMessage(messages: unknown[]): AssistantMessageLike | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as AssistantMessageLike | undefined;
    if (message?.role === 'assistant') return message;
  }
  return undefined;
}

/** Concatenated text content of an assistant message, defensively. */
function textOf(message: AssistantMessageLike | undefined): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part): part is { type: string; text: string } =>
      typeof part === 'object' && part !== null &&
      (part as { type?: string }).type === 'text' &&
      typeof (part as { text?: string }).text === 'string')
    .map(part => part.text)
    .join('');
}

/**
 * SPECIALISTS-52: `beads_integration` and `beads_write_notes` are read only by the legacy sp
 * CLI. At their defaults they are noise on every spec; a non-default value is a user's intent
 * that this runtime cannot honour, so it is named rather than dropped.
 */
export function legacyOnlyConfigNotes(spec: { beads_integration?: string; beads_write_notes?: boolean }): string[] {
  const notes: string[] = [];
  if (spec.beads_write_notes === false) {
    notes.push('beads_write_notes=false applies to the legacy sp CLI only; native activations ignore it and publish their result to the Substrate Journal');
  }
  if (spec.beads_integration !== undefined && spec.beads_integration !== 'auto') {
    notes.push(`beads_integration=${spec.beads_integration} applies to the legacy sp CLI only; native activations ignore it`);
  }
  return notes;
}
