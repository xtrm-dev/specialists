/**
 * Canonical object model for native Specialist activation.
 *
 * The distinction between role, activation and physical session is load-bearing and is
 * preserved here deliberately:
 *
 *   SpecialistDefinition → SpecialistLoader → Activation → Attempt → Pi AgentSession
 *
 * These types are transport-neutral and carry no TUI state, so a future scheduler can
 * construct the same `ActivationRequest` that the Pi extension and the Claude Code MCP
 * server construct.
 */

import type { PiUsageVerbatim, SessionUsageCost } from '../specialist/session-metrics-contract.js';
import type { StepContract } from './step-contract.js';
import type { DispatcherIdentity } from './dispatcher-identity.js';
import type { ReviewDispatchOutcome, ReviewRequest } from './pr-review-family.js';

/** Stable logical participant identity — the role, across activations. */
export type ParticipantId = string;

/** One activation of a participant. Canonical runtime identity; maps to job_id. */
export type ActivationId = string;

/**
 * One retry/recovery attempt within an activation.
 *
 * Retries are attempts under a single activation, never new participants — otherwise
 * lineage cannot answer "did this Specialist retry, or did two Specialists run?".
 */
export type AttemptId = string;

/** Physical Pi session id. Correlation metadata only — never durable Specialist identity. */
export type PiSessionId = string;

/**
 * A mutable workspace.
 *
 * The worktree path is the mutation domain: two linked git worktrees sharing one common
 * repo are DISTINCT mutable workspaces, even though they share history and one
 * observability database.
 */
export interface WorkspaceIdentity {
  repositoryRoot: string;
  gitCommonDir?: string;
  worktreePath: string;
  branch?: string;
}

/**
 * Resolved mutation authority for an activation.
 *
 * Derived from the Specialist's resolved capability grant, never from its name — a custom
 * Specialist with edit tools is a writer regardless of what it is called, and a Specialist
 * named "executor" with a read-only grant is not.
 */
export type WorkspaceAccess = 'read' | 'write';

/**
 * Thinking levels the Pi session runtime accepts.
 *
 * Mirrors `thinking_level` in `src/specialist/schema.ts` — a manual dispatch override is
 * constrained to the same set, never a free-form string the session would reject mid-turn.
 */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type ThinkingLevel = typeof THINKING_LEVELS[number];

/** Where a fix-round executor works. See `ActivationRequest.fixRound`. */
export interface FixRoundPlacement {
  /** The PR's Substrate Issue. With the head it keys the fix worktree, so one PR head has one worktree. */
  prIssueRef: string;
  /** The PR head branch the executor pushes to. */
  branch: string;
  /** The reviewed head the workspace starts at. */
  head: string;
  /** Repo-relative files the findings name; each must already exist at `head`. */
  files: readonly string[];
}

/**
 * A request to activate a Specialist.
 *
 * Independent of TUI state by design. Tracked work is identified by `issueRef` only:
 * any locator the shared WorkItemStore resolves (iss_..., XTRM-227, XTRM-184.2.3,
 * a historical locator, or a legacy imported Beads alias). There is deliberately
 * no free-form task field, because supplementing an incomplete Issue through
 * delegation prose is how durable work silently loses scope.
 */
export interface ActivationRequest {
  specialist: string;
  /** Existing issue locator. Mutually exclusive with `contract`. */
  issueRef?: string;

  /**
   * Overrides the effective configured model for THIS activation only.
   *
   * Never mutates Specialist config. An explicitly requested unavailable model must be
   * rejected before session creation rather than silently replaced.
   */
  modelOverride?: string;

  /**
   * Overrides the definition's `thinking_level` for THIS activation only.
   *
   * Never mutates Specialist config. Absent means exactly the definition level, so a
   * model-only override keeps current behavior. An unknown value is rejected before
   * session creation rather than passed through to the Pi session.
   */
  thinkingOverride?: ThinkingLevel;

  /**
   * The dispatcher of THIS dispatch (SPECIALISTS-4503). One value, resolved once by the
   * frontend where the information exists; `requestedByParticipantId` and
   * `coordinatorSessionId` default from it, and its `participant`/`name`/`address` reach the
   * activation's env from the same object. Absent means the dispatcher is unknown: nothing is
   * inherited and no literal is fabricated.
   */
  dispatcher?: DispatcherIdentity;
  requestedByParticipantId?: ParticipantId;
  coordinatorSessionId?: string;

  /**
   * Up-walk hops along parent_child edges for epic lineage in the turn-1 prompt.
   * 1 = immediate parent, 2 = parent + grandparent. Absent = no lineage.
   * Distinct from the CLI's downward --context-depth over completed blockers.
   */
  epicContextDepth?: number;

  /**
   * PR-review family identity (SPECIALISTS-4545).
   *
   * Present when the dispatch names a PR and/or a head for a `pr-reviewer`. The host resumes a
   * live reviewer that already owns the family instead of starting a cold one, unless `fresh`
   * forces a new activation. Absent means an ordinary dispatch with no family semantics.
   */
  review?: ReviewRequest;

  /**
   * The dispatcher's reason for dispatching past a failing host budget (CORE-2920). Passed to
   * `xt budget check --override`, which records it in its audit log and the Issue Journal.
   * Absent means no override; an unused override is not recorded.
   */
  hostBudgetOverride?: string;

  /**
   * Fix-round placement (SPECIALISTS-4544). INTERNAL, never a public tool param: only the
   * reviewer's `dispatch_fix_round` tool sets it, on an executor it dispatches. The writer
   * workspace then sits on the PR branch (detached at the named head) instead of on `sp/<issue>`,
   * and the host refuses the dispatch when a named file is not already in the tree, so the fix
   * adds no file.
   */
  fixRound?: FixRoundPlacement;

  // No workspace field: the native runtime runs IN PLACE. See the rationale on
  // `resolveWorkspace` in native-host.ts. A per-activation worktree was rejected
  // deliberately, not forgotten (SPECIALISTS-21).

  /**
   * Inline task contract, used INSTEAD of issueRef: the host creates the issue
   * through the work boundary (validation → create → attest → claim) and
   * dispatches against it. Mutually exclusive with issueRef — never both.
   * The owning adapter pre-checks with validateContractText for the refusal
   * shape; this path re-validates authoritatively inside inlineCreate.
   */
  contract?: string;
  /** Optional title for the issue created from `contract`. Ignored with issueRef. */
  title?: string;
  /**
   * Parent locator for the issue created from `contract` (XT-108): any locator the
   * shared WorkItemStore resolves. Only meaningful WITH `contract` — refused as
   * conflicting alongside `issueRef`, and refused without `contract` (nothing to parent).
   * The parent must exist and its lifecycleState must not be terminal
   * (done/cancelled/archived; deferred is accepted). Checked BEFORE any issue is
   * created; creation-with-parent is one atomic step (Substrate checks existence +
   * writes the link), never a later setParent.
   */
  parentRef?: string;
  /**
   * Substrate kind for the issue created from `contract`
   * (task|bug|research|decision|followup — never epic). Only meaningful WITH
   * `contract`; refused alongside `issueRef`. Absent means the default derived from
   * the Specialist's `output_type` (research/analysis → research, else task).
   */
  kind?: string;
  /**
   * Dispatch surface that admitted this request ('mcp' for the Claude plugin tool,
   * 'pi-extension' for the Pi native tool). INTERNAL, never a public tool param:
   * adapters set it so the creation-evidence journal note can record where an ad hoc
   * dispatch came from. Absent for programmatic callers.
   */
  surface?: string;
}

/** Presentation state. Not necessarily durable workflow state. */
export type ActivationState =
  | 'starting'
  | 'running'
  | 'waiting'
  | 'needs_reply'
  | 'escalated'
  | 'settled'
  | 'stopping'
  | 'stopped'
  | 'failed'
  | 'uncertain';

/** Point-in-time view of an activation, for Fleet projection and diagnostics. */
export interface ActivationSnapshot {
  activationId: ActivationId;
  participantId: ParticipantId;
  attemptId: AttemptId;
  specialist: string;
  /** The substrate issue this activation was bound to (iss_... machine id). */
  issueId: string;
  /** Human-readable issue ref (XTRM-227) for rendering and forensics. */
  issueRef: string;
  /** The exact revision the ExecutionBinding pinned; a worker never sees "latest". */
  issueRevision: number;
  /** Contract hash of the pinned revision. */
  contractHash: string;
  /** The immutable ExecutionBinding id (exb_...) recorded at activation start. */
  executionBindingId: string;
  state: ActivationState;
  access: WorkspaceAccess;
  /** Lease-waiver flag (specialist `execution.lease_waiver`): this activation holds a lease on
   *  its isolated per-Issue worktree despite a read tier. Absent/false for writers (implied by
   *  access) and for ordinary readers (no lease). */
  leaseWaiver?: boolean;
  workspace: WorkspaceIdentity;
  piSessionId?: PiSessionId;
  configuredModel?: string;
  /**
   * The model this activation ASKED for: the override when one was given, the configured
   * model otherwise.
   *
   * Recorded separately from `resolvedModel` and kept even when the two are equal.
   * `configuredModel` plus the `modelOverride` boolean cannot reconstruct it, because the
   * override string itself is nowhere else on the snapshot; and the query this exists to
   * answer — "which activations ran on something other than what was asked for" — is
   * unanswerable if the equal case is omitted from the record.
   */
  requestedModel?: string;
  resolvedModel: string;
  /** True iff an explicit `modelOverride` was supplied. `requestedModel` carries which. */
  modelOverride: boolean;
  /** Thinking level passed to session creation. Absent when unset — never fabricated. */
  thinkingLevel?: string;
  /** True iff an explicit `thinkingOverride` was supplied. `thinkingLevel` carries the resolved value. */
  thinkingOverride: boolean;
  /**
   * Completed child model turns so far. Initialized to 0 at dispatch; every raw Pi
   * `turn_end` adds exactly one.
   *
   * Cumulative for the LOGICAL ACTIVATION across attempts, not per attempt: the snapshot is
   * mutated in place by resume and retry, and the Fleet answers "how much work has this
   * activation done", not "how much of the current attempt". `turn_end` (one finished
   * assistant message plus its tool results) is the raw per-turn boundary; `agent_start` and
   * `agent_end` bracket a whole run, and the message/streaming events would double-count.
   */
  turnCount?: number;
  /** Cumulative spend counts from the session event stream. Absent until the first usage event. */
  tokenUsage?: ActivationTokenUsage;
  /**
   * PR-review family this activation owns (SPECIALISTS-4545). Absent for every other dispatch.
   * `reviewFamilyKey` is the Issue ref when one was named, else the repo+PR pair; `reviewPr` is
   * kept separately so the repo+PR fallback can match a reviewer dispatched under another Issue.
   */
  reviewFamilyKey?: string;
  reviewPr?: string;
  /** The head this activation last reviewed. Advanced on every family resume. */
  reviewHead?: string;
  /**
   * One-line purpose excerpt captured once at dispatch from the BOUND Issue contract
   * (first meaningful SCOPE line, else SUCCESS). Absent when unreadable — never fabricated.
   */
  purpose?: string;
  startedAt: number;
  lastActivityAt: number;
  /**
   * Tool-surface notes captured at dispatch (SPECIALISTS-42): the resolved contract's warnings
   * and downgrade reasons, when there are any. A reduced capability surface is a fact about the
   * activation, so it belongs on the record the coordinator reads — not only inside the contract
   * string handed to the child. Omitted when empty (never an empty-array zero-fill).
   */
  toolContractNotes?: string[];
  /**
   * Configuration the resolved spec sets that this runtime does not honour (SPECIALISTS-52):
   * the legacy-CLI-only `beads_*` fields at a non-default value. Recorded so a user who set
   * them sees they did nothing here, instead of the setting being ignored silently.
   * Omitted when empty.
   */
  configNotes?: string[];
}

/**
 * Cumulative token spend for one activation.
 *
 * Spend counts only. Window-context % is coordinator-owned (it needs the model's context
 * window, which the host never sees) and is deliberately not computed here.
 */
export interface ActivationTokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_tokens?: number;
  cache_read_tokens?: number;
  /** Anthropic 1-hour cache writes (`cacheWrite1h`); a subset of cache_creation_tokens. */
  cache_write_1h_tokens?: number;
  reasoning_tokens?: number;
  tool_tokens?: number;
  total_tokens?: number;
  /**
   * Provenance of the usage carried here. `provider_usage` means Pi reported it; the value is
   * carried rather than stripped from the live snapshot, because the durable timeline row can
   * already express provenance and the in-memory representation must not be the one place that
   * cannot (SPECIALISTS-120).
   */
  usage_source?: 'provider_usage' | 'runtime_estimate' | 'local_estimate' | 'unknown';
  /** `derived` when the total is Specialists arithmetic on provider components (SPECIALISTS-120 F3). */
  total_tokens_source?: 'provider' | 'derived';
  /**
   * Cost as reported by Pi (SPECIALISTS-120). Carried on the cumulative spend so a native
   * activation can reconcile its summed cost against Pi's session total instead of reporting
   * a cost the runtime never collected.
   */
  cost?: SessionUsageCost;
  /** Pi's provider-reported usage, verbatim. Present only when Pi reported it. */
  pi_usage?: PiUsageVerbatim;
}

/**
 * Live per-activation stats over existing in-memory state.
 *
 * A Map read plus arithmetic — never an observability.db query — so the 1s widget tick
 * stays cheap. Window-context % is omitted by design (see `ActivationTokenUsage`).
 */
export interface LiveActivationStats {
  activationId: ActivationId;
  elapsed_s: number;
  last_activity_at: number;
  thinking_level?: string;
  /** Completed child turns, cumulative for the activation. Omitted when the runtime has none. */
  turn_count?: number;
  token_usage?: ActivationTokenUsage;
}

/**
 * The validated outcome of an activation.
 *
 * Distinct from an interaction message by design. A model that stopped has not necessarily
 * produced a result: completion runs output validation and post-execution logic, whereas a
 * progress message performs no state transition at all. A completion *notification* is a
 * projection of this object, never a substitute for it.
 */
export interface ActivationResult {
  activationId: ActivationId;
  participantId: ParticipantId;
  attemptId: AttemptId;
  issueId: string;
  issueRef: string;
  /** The exact revision/hash this result was produced against. */
  issueRevision: number;
  contractHash: string;
  executionBindingId: string;

  status: 'completed' | 'failed' | 'uncertain';

  output: unknown;

  validation: {
    valid: boolean;
    schema?: string;
    errors?: string[];
  };

  piSessionId?: PiSessionId;

  configuredModel?: string;
  /**
   * The model this activation ASKED for: the override when one was given, the configured
   * model otherwise.
   *
   * Recorded separately from `resolvedModel` and kept even when the two are equal.
   * `configuredModel` plus the `modelOverride` boolean cannot reconstruct it, because the
   * override string itself is nowhere else on the snapshot; and the query this exists to
   * answer — "which activations ran on something other than what was asked for" — is
   * unanswerable if the equal case is omitted from the record.
   */
  requestedModel?: string;
  resolvedModel: string;
  /** True iff an explicit `modelOverride` was supplied. `requestedModel` carries which. */
  modelOverride: boolean;
  /** Thinking level the session was created with. Absent when unset — never fabricated. */
  thinkingLevel?: string;
  /** True iff an explicit `thinkingOverride` was supplied for this activation. */
  thinkingOverride: boolean;
  /**
   * True when a fallback model produced this result.
   *
   * Set when the native fallback walk (unitAI-3emr7) advances past the chain head after a
   * retryable provider error, or when the pre-session walk skips an unavailable primary.
   * An explicit `modelOverride` is a chain of one, so it never reads as a fallback — the
   * same rule as the CLI runner's `fallback_used`.
   */
  fallbackUsed: boolean;

  completedAt: number;
}

/** A live activation. */
export interface ActivationHandle {
  activationId: ActivationId;
  participantId: ParticipantId;
  attemptId: AttemptId;
  specialist: string;
  issueId: string;
  issueRef: string;
  access: WorkspaceAccess;
  workspace: WorkspaceIdentity;
  resolvedModel: string;
  /** The bounded contract this activation was compiled to. Derived, never persisted. */
  stepContract: StepContract;
  /** Resolves when the activation reaches a validated result. */
  result: Promise<ActivationResult>;
  /**
   * How the PR-review family served this dispatch (SPECIALISTS-4545): absent for an ordinary
   * dispatch, `resumed` when an existing reviewer took the new head, `fresh` when the caller
   * forced a new reviewer over a live one. Lets a coordinator see the reuse in the tool result.
   */
  review?: ReviewDispatchOutcome;
  /**
   * Present only when the dispatch was NOT a plain pass of the host budget (CORE-2920):
   * `unchecked` means the gate could not run and this activation was never checked;
   * `overridden` means a failing gate was dispatched past on the dispatcher's word.
   */
  hostBudget?: import('./host-budget.js').HostBudgetOutcome;
}

/** Structured dispatch refusal. Every refusal is forensic evidence. */
export class DispatchRejectedError extends Error {
  constructor(
    public readonly reason: string,
    public readonly detail: {
      specialist?: string;
      issueRef?: string;
      missing?: string[];
      workspace?: string;
      holder?: string;
      requestedModel?: string;
      activationId?: string;
      /**
       * The issue an inline contract created and claimed before the refusal fired
       * (SPECIALISTS-45). Named so a caller is told about durable work it cannot otherwise
       * discover: the refusal never returns the `created_bead_id` the success path would.
       */
      created_ref?: string;
      note?: string;
    } = {},
  ) {
    const lines = [
      'SPECIALIST_DISPATCH_REJECTED',
      '',
      ...(detail.activationId ? [`activation:\n  ${detail.activationId}`, ''] : []),
      ...(detail.issueRef ? [`issue:\n  ${detail.issueRef}`, ''] : []),
      ...(detail.specialist ? [`specialist:\n  ${detail.specialist}`, ''] : []),
      ...(detail.note ? [`note:\n  ${detail.note}`, ''] : []),
      `reason:\n  ${reason}`,
      ...(detail.missing?.length ? ['', `missing:\n${detail.missing.map(m => `  - ${m}`).join('\n')}`] : []),
      ...(detail.requestedModel ? ['', `requested model:\n  ${detail.requestedModel}`] : []),
      ...(detail.workspace ? ['', `workspace:\n  ${detail.workspace}`] : []),
      ...(detail.created_ref ? ['', `created issue (claimed, left behind):\n  ${detail.created_ref}`] : []),
      ...(detail.holder ? ['', `holder:\n  ${detail.holder}`] : []),
      '',
      'AgentSession:\n  not created',
    ];
    super(lines.join('\n'));
    this.name = 'DispatchRejectedError';
  }
}
