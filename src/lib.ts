// src/lib.ts — Library entry point for Node consumers.
// Importable via: import { runScript, ... } from '@jaggerxtrm/specialists/lib'
//
// Stable surface for embedding script-class specialist invocations into
// other Node services without spawning the CLI or running sp serve.
//
// Native activation seam (unitAI-rrdnt.37): the Pi coordinator extension
// (config/pi-extensions/native-specialists) and the Claude Code MCP server are
// frontends over the SAME `NativeActivationHost`; this is the single runtime export
// through which they reach it. Re-exports only — the classes and types below are
// defined in src/activation/* and nothing here widens their shape.

export {
  runScriptSpecialist as runScript,
} from './specialist/script-runner.js';

export type {
  ScriptGenerateRequest,
  ScriptGenerateResult,
  ScriptGenerateSuccess,
  ScriptGenerateFailure,
  ScriptSpecialistErrorType,
  ScriptRunnerOptions,
} from './specialist/script-runner.js';

// In-process diagnostics boundary: a frontend running inside another
// process's TUI (the Pi coordinator extension) installs the file sink at load,
// before any loader use can warn to that process's stderr.
export { installRuntimeDiagnosticsFileSink, resetRuntimeDiagnosticsSink } from './utils/runtime-diagnostics.js';
export { SpecialistLoader } from './specialist/loader.js';
export type { Specialist } from './specialist/schema.js';

// Dispatchability projection (unitAI-rrdnt.49): the SAME checks the host runs at
// admission (model chain, tool contract, preflight), exposed so a frontend can
// distinguish dispatchable specialists from undispatchable ones without writing a
// second resolution.
export { resolveModelChain } from './specialist/model-chain.js';
export { resolveRuntimeToolContract } from './pi/session.js';
// SPECIALISTS-4349: the Pi extension bundle resolves the tool contract itself, so it must reach
// the SAME definition-scoped extension selection every other call site uses. Exporting it from
// the library entry is what lets the bundle pass the argument instead of dropping it.
export { resolveExecutionExtensionSelection } from './pi/session.js';
export { validateBeforeRun } from './specialist/runner.js';

// ── Native activation seam (unitAI-rrdnt.37) ─────────────────────────────────
// One host process-lifetime per coordinator surface; both frontends and a future
// Chain scheduler construct the same `ActivationRequest` against it.

export { NativeActivationHost } from './activation/native-host.js';
export type { NativeActivationHostDeps, ActivationForensicSink, ActivationAttachment } from './activation/native-host.js';
// PR-review family (SPECIALISTS-4545): one vocabulary for both coordinator surfaces. The Pi
// extension gates and projects with these same functions, so the two fronts cannot drift.
export {
  deltaReviewPrompt,
  FAMILY_BUSY_STATES,
  FAMILY_RESUMABLE_STATES,
  matchingFamilyActivations,
  normalizeHeadSha,
  normalizePrRef,
  PR_REVIEWER_SPECIALIST,
  reviewFamilyKey,
  reviewOutcomePayload,
  validateReviewParams,
} from './activation/pr-review-family.js';
export type {
  ReviewDispatchOutcome,
  ReviewParamValidation,
  ReviewRefusalCode,
  ReviewRequest,
} from './activation/pr-review-family.js';
export {
  createWorkItemBoundary,
  openWorkItemBoundary,
  openSubstrateDb,
  resolveWorkItemDbPath,
  selectWorkItemStore,
  NULL_WORK_ITEMS,
} from './activation/workitem-store.js';
export { createRemoteWorkItemPorts, createReopeningService, isDroppedLink } from './activation/workitem-remote.js';
export type { RemoteWorkItemService, RemoteProjectTarget } from './activation/workitem-remote.js';
export type {
  SpecialistWorkItemBoundary,
  WorkItemView,
  EpicAncestor,
  InlineIssueResult,
  CheckResult,
  BindResult,
  DispatchRequest,
  ExecutionBindingView,
  WorkItemPorts,
  IssueServicePort,
  IssueStorePort,
  DispatchGatePort,
  ActiveClaimView,
  OpenWorkItemsOptions,
  WorkItemStoreSelection,
} from './activation/workitem-store.js';

export { validateContractText } from './activation/contract-sections.js';
export type { ContractTextValidation } from './activation/contract-sections.js';
export { DispatchRejectedError, THINKING_LEVELS } from './activation/types.js';
export type {
  ActivationId,
  ActivationRequest,
  ActivationResult,
  ActivationSnapshot,
  ActivationState,
  ActivationHandle,
  AttemptId,
  ParticipantId,
  PiSessionId,
  WorkspaceAccess,
  WorkspaceIdentity,
} from './activation/types.js';

export type {
  DeliveryState,
  InteractionKind,
  InteractionMessage,
  MessageId,
  PendingAsk,
} from './activation/interaction.js';

// The dispatcher of one dispatch (SPECIALISTS-4503): the Pi extension resolves it from the
// host env it already runs in, and hands the SAME value to the request/env sinks. The
// sanitizer and normalizer are exported too, so the extension bounds a caller-supplied
// `requested_by`/`coordinator_session_id` with the host's own rule instead of a second one
// (SPECIALISTS-4510).
export { dispatcherFromHostEnv, normalizeDispatcherIdentity, sanitizeDispatcherValue, warnDispatcherIdentity } from './activation/dispatcher-identity.js';
export type { DispatcherIdentity, DispatcherEnvOverlay } from './activation/dispatcher-identity.js';

// Shared frontend projections (unitAI-rrdnt.33): the SAME snapshot→wire mapping both
// coordinator surfaces use. One vocabulary, imported not re-implemented — two
// hand-written projections agree until the next field is added, then diverge silently.
export { toActivationView, toActivationCompactView, toActivationResultView, toPendingAskView, toPendingAskCompactView } from './tools/specialist/activation.tool.js';
export type { ActivationView, ActivationCompactView, ActivationResultView, PendingAskView, PendingAskCompactView } from './tools/specialist/activation.tool.js';
// Canonical fleet display fields (SPECIALISTS-4365): the runtime computes them once;
// the Pi extension styles them and the Claude mod reads them from the MCP payload.
export {
  activationDisplayEntry,
  activationDisplayMarker,
  activationDisplayMetrics,
  buildFleetDisplay,
  fleetDisplayHeader,
  formatDisplayElapsed,
  formatDisplaySpend,
  formatDisplayTurns,
  DISPLAY_IDLE_AFTER_S,
  DISPLAY_SPINNER_FRAME_MS,
  DISPLAY_SPINNER_FRAMES,
} from './tools/specialist/specialist-display.js';
export type {
  ActivationDisplayEntry,
  DisplayActivationInput,
  DisplayAskInput,
  FleetDisplayBlock,
} from './tools/specialist/specialist-display.js';
export { RuntimeEventPusher, ResultNotValidatedError, completionBody, parseCompletionBody } from './activation/async-events.js';
export type { EventRoute, RuntimeEventPusherOptions } from './activation/async-events.js';

// Canonical forensic store (unitAI-rrdnt.37.1): the SAME observability.db the
// legacy runner and the MCP frontend write. No parallel store (PRD §73/AP).
export {
  createActivationForensicSink,
} from './activation/forensic-sink.js';
export {
  createObservabilitySqliteClientAtPath,
  createObservabilitySqliteClient,
} from './specialist/observability-sqlite.js';
export type { ObservabilitySqliteClient } from './specialist/observability-sqlite.js';
export {
  createSpecialistFeedTool,
  feedLine,
  specialistFeedSchema,
  FEED_DEFAULT_LIMIT,
  FEED_MAX_LIMIT,
  FEED_LINE_MAX,
} from './tools/specialist/specialist_feed.tool.js';
export { resolveObservabilityDbLocation } from './specialist/observability-db.js';
export {
  asObservabilityReadSource,
  parseForensicRecord,
  parseForensicRecords,
  readActivationInspect,
  readFleetSnapshot,
  readForensicWindow,
  readResultProjection,
} from './specialist/observability-read-model.js';
export type {
  ActivationInspect,
  FleetAttention,
  FleetNode,
  FleetSnapshot,
  ForensicCursor,
  ForensicWindow,
  ObservabilityReadSource,
  ReadFleetOptions,
  ReadForensicWindowOptions,
  ResultProjection,
  RuntimeAttachment,
} from './specialist/observability-read-model.js';
export { isForensicAgentInternal } from './specialist/forensic-presentation.js';

// Bead readiness gate (unitAI-rrdnt.48): the SAME parser and gate the host runs,
// exposed so a frontend can gate an inline dispatch contract BEFORE creating a
// bead — a refused dispatch must leave the board unchanged.
export { evaluateBeadReadiness, extractSections } from './specialist/bead-gate.js';
// Build identity for the stale-build refusal (unitAI-rrdnt.55): the single
// source of the identity wording every frontend uses.
export {
  describeBuildIdentity,
  hashFileBytes,
  isBuildStale,
  readBuildId,
  shortBuildId,
  BUILD_ID_BYTES,
  UNKNOWN_BUILD_ID,
} from './activation/build-identity.js';
export type { BeadRecord } from './specialist/beads.js';
// Shared bead-creation path for inline dispatch (unitAI-t2kol.5): the single
// `bd create` both coordinator surfaces use. The Pi extension imports it rather
// than restating it — a second creation path is a fork of admission authority.
export { createBeadFromContract } from './specialist/beads.js';

// K4 (unitAI-e67up.4): Core K2 launcher-outcome consumer contract surface.
export {
  LAUNCH_OUTCOME_SCHEMA_VERSION,
  LaunchOutcomeError,
  parseLaunchOutcome,
  validateLaunchOutcome,
  projectLaunchOutcome,
} from './specialist/launch-outcome.js';

export {
  readVerifiedCitationWindow,
  verifyExactLineCitation,
} from './specialist/citation-evidence.js';
export type {
  CitationLine,
  VerifiedCitationWindow,
  VerifiedCitationWindowOptions,
  RawPiReadEvidence,
  ExactLineClaim,
  ExactLineCitationResult,
} from './specialist/citation-evidence.js';
export type {
  LaunchOutcome,
  LaunchOutcomeProjection,
  LaunchOutcomeErrorCode,
  LaunchOutcomeAction,
  LaunchOutcomeIdentity,
  LaunchOutcomeReadiness,
  LaunchOutcomeWorktree,
  LaunchOutcomeRuntime,
  LaunchOutcomeSafetyProfile,
  LaunchOutcomeSideEffect,
  LaunchOutcomeMutationRecord,
} from './specialist/launch-outcome.js';

// Coordinator-side workspace advisory (unitAI-rrdnt.61). The coordinator is fully waived from
// the lease and is never blocked; `admitCoordinatorToolCall` only returns a non-blocking
// warning. `leaseScopeFor` turns a cwd into the workspace identity it keys on.
export { admitCoordinatorToolCall } from './activation/workspace-lease.js';
// SPECIALISTS-4275: the coordinator needs its lease affordances in-session, and the Pi
// extension wraps these rather than reimplementing the recovery logic.
export { isWorkspaceWriteTool, recoverDeadHolder, releaseHolderLease, WORKSPACE_WRITE_TOOLS } from './activation/workspace-lease.js';
export { createSpecialistLeaseReconcileTool } from './tools/specialist/specialist_lease_reconcile.tool.js';
export { leaseScopeFor } from './activation/workspace-reconcile.js';
// Read-only lease inspection for the coordinator PreToolUse warning hook
// (SPECIALISTS-23): the hook must never acquire, rewrite or release a lease, and it must
// read the SAME verdict the runtime uses rather than re-deriving one.
export { inspect as inspectWorkspaceLease } from './activation/workspace-lease.js';

// One source for specialist_* tool descriptions (SPECIALISTS-4342): the MCP servers
// consume them through the tool factories; the Pi extension imports them from here.
// The drift test pins the expected tool set per surface against these sets.
export {
  SPECIALIST_TOOL_NAMES,
  V2_SPECIALIST_TOOL_NAMES,
  V1_SPECIALIST_TOOL_NAMES,
  PI_SPECIALIST_TOOL_NAMES,
  SPECIALIST_TOOL_DESCRIPTIONS,
  MCP_TOOL_DESCRIPTION_SUFFIXES,
  PI_TOOL_DESCRIPTION_SUFFIXES,
  specialistToolDescription,
  specialistFeedLimitDescription,
  SPECIALIST_FULL_PARAM,
  SPECIALIST_DISPATCH_PARAMS,
  SPECIALIST_DISPATCH_RUNTIME_PARAMS,
  SPECIALIST_STATUS_PARAMS,
  SPECIALIST_RESULT_PARAMS,
  SPECIALIST_FEED_PARAMS,
  SPECIALIST_REPLY_PARAMS,
  SPECIALIST_RESUME_PARAMS,
  SPECIALIST_RETRY_PARAMS,
  SPECIALIST_STEER_PARAMS,
  SPECIALIST_STOP_PARAMS,
  SPECIALIST_LIST_PARAMS,
  SPECIALIST_LEASE_PARAMS,
  SPECIALIST_TOOL_PARAM_DESCRIPTIONS,
} from './tools/specialist/descriptions.js';
export type { SpecialistToolName } from './tools/specialist/descriptions.js';

// Shared refusal renderer (unitAI-t2kol.4): the single gate-outcome shape both
// coordinator surfaces use. MCP imports it; the Pi extension follows (recorded follow-up).
export {
  DISPATCH_REFUSAL_REASONS,
  FIX_BY_REASON,
  fixForRefusalReason,
  renderRejection,
  supersedeStaleRefusal,
  STALE_RUNTIME_REASON,
} from './activation/rejection.js';
export type { DispatchRefusalReason, RejectionInput, RefusalPayload } from './activation/rejection.js';
