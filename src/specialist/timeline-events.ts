// src/specialist/timeline-events.ts
/**
 * Feed v2 Timeline Event Model
 *
 * This module defines the canonical event types for the specialists feed v2 timeline.
 * It is grounded in the actual Pi RPC lifecycle, not in legacy callback abstractions.
 *
 * ## Source of truth
 *
 * This model was derived from:
 * - Live `pi --mode rpc` traces (see unitAI-4pq.1 exploration notes)
 * - Official docs in docs/pi-rpc.md
 * - Current implementation analysis in src/pi/session.ts, src/specialist/supervisor.ts
 *
 * ## Layer model (from RPC reality)
 *
 * 1. **Message construction layer** (nested under message_update.assistantMessageEvent):
 *    - text_start, text_delta, text_end
 *    - thinking_start, thinking_delta, thinking_end
 *    - toolcall_start, toolcall_delta, toolcall_end
 *    - done (message-level completion, reasons: stop | length | toolUse)
 *    - error (message-level failure, reasons: aborted | error)
 *
 * 2. **Tool execution layer** (top-level):
 *    - tool_execution_start
 *    - tool_execution_update (optional, streaming)
 *    - tool_execution_end
 *
 * 3. **Tool result layer** (message role: toolResult):
 *    - message_start (role: toolResult)
 *    - message_end
 *
 * 4. **Turn boundary layer**:
 *    - turn_start
 *    - turn_end (includes assistant message + toolResults[])
 *
 * 5. **Run boundary layer**:
 *    - agent_start
 *    - agent_end (run completion, contains all messages[])
 *
 * ## Completion semantic
 *
 * For feed v2, the canonical completion event is a single `run_complete` event.
 * This resolves the historical ambiguity between:
 * - callback-level `done` (synthetic, from agent_end)
 * - persisted `agent_end` (added after runner returns)
 *
 * The `run_complete` event is emitted once per job and contains:
 * - final status (COMPLETE | ERROR | CANCELLED)
 * - elapsed time
 * - model/backend
 * - error message if applicable
 *
 * ## Persistence contract
 *
 * events.jsonl contains TimelineEvent records (one per line, NDJSON).
 * status.json remains the live mutable state snapshot.
 * result.txt remains final output storage.
 */

// ============================================================================
// CANONICAL TIMELINE EVENT TYPES
// ============================================================================

// SPECIALISTS-120: telemetry shapes are shared with the neutral session-metrics contract so a
// cost breakdown or a Pi session snapshot has ONE definition, not one per producer.
import type {
  PiSessionStats,
  PiUsageVerbatim,
  SessionUsageCost,
  SessionUsageReconciliation,
} from './session-metrics-contract.js';

/**
 * Base fields present in every timeline event.
 * Written to events.jsonl as NDJSON (one event per line).
 */
export interface TimelineEventBase {
  /** Unix timestamp in milliseconds when the event was written */
  t: number;
  /** Per-job monotonic sequence assigned on write */
  seq?: number;
  /** Event type (see TimelineEventType constants) */
  type: string;
}

/**
 * Run started event.
 * Emitted once when the specialist begins processing.
 */
export interface TimelineEventRunStart extends TimelineEventBase {
  type: 'run_start';
  /** Specialist name */
  specialist: string;
  /** Bead ID if tracking is enabled */
  bead_id?: string;
  startup_snapshot?: {
    job_id?: string;
    specialist_name?: string;
    bead_id?: string;
    reused_from_job_id?: string;
    worktree_owner_job_id?: string;
    chain_id?: string;
    chain_root_job_id?: string;
    chain_root_bead_id?: string;
    worktree_path?: string;
    branch?: string;
    variables_keys?: string[];
    reviewed_job_id_present?: boolean;
    reused_worktree_awareness_present?: boolean;
    bead_context_present?: boolean;
    memory_injection?: {
      static_tokens: number;
      memory_tokens: number;
      gitnexus_tokens: number;
      total_tokens: number;
    };
    mandatory_rules_injection?: {
      sets_loaded: string[];
      rules_count: number;
      inline_rules_count: number;
      globals_disabled: boolean;
      token_estimate: number;
    };
    skills?: {
      count: number;
      activated: string[];
    };
    // Runtime-origin projection (spec docs/xtmux-gaps.md §13.3-§13.5).
    // Compact form embedded into the timeline event; the full origin is stored
    // in SupervisorStatus.spawn_origin / .root_runtime_origin.
    spawn_origin_kind?: 'xtmux.agent_instance' | 'specialist.job' | 'unknown';
    parent_job_id?: string;
    root_pane_id?: string;
    root_agent_instance_id?: string;
  };
}

/**
 * Model/backend metadata event.
 * Emitted when the first assistant message_start reveals provider info.
 */
export interface TimelineEventPayloadBreakdown extends TimelineEventBase {
  type: 'payload_breakdown';
  payload_breakdown: {
    components: Array<{ kind: string; name: string; tokens: number; bytes: number }>;
    totals: { tokens: number; bytes: number };
  };
}

export interface TimelineEventMeta extends TimelineEventBase {
  type: 'meta';
  /** Resolved model ID (e.g., 'claude-sonnet-4-6') */
  model: string;
  /** Backend provider (e.g., 'anthropic') */
  backend: string;
  /** Pi version for this run, when known at meta time (SPECIALISTS-120 criterion 7). */
  pi_version?: string;
  memory_injection?: {
    static_tokens: number;
    memory_tokens: number;
    gitnexus_tokens: number;
    total_tokens: number;
  };
  source?: string;
  data?: Record<string, unknown>;
}

/**
 * Thinking event.
 * Emitted once when reasoning/thinking activity is detected.
 * Note: thinking_* are optional and backend-dependent.
 */
export interface TimelineEventThinking extends TimelineEventBase {
  type: 'thinking';
  char_count?: number;
}

/**
 * Tool activity event.
 * Represents tool execution lifecycle (construction + execution + result).
 *
 * Feed v2 collapses toolcall_* and tool_execution_* into a single tool event
 * because:
 * - toolcall construction is nested under message_update (not durable)
 * - tool execution is the observable action
 * - the combined view is what operators care about
 */
export interface TimelineEventTool extends TimelineEventBase {
  type: 'tool';
  /** Tool name (e.g., 'bash', 'read', 'ls') */
  tool: string;
  /** Execution phase */
  phase: 'start' | 'update' | 'end';
  /** Tool call ID for correlation across start/end events */
  tool_call_id?: string;
  /** True when tool event cannot be correlated to a concrete tool call ID */
  uncorrelated?: boolean;
  /** Whether execution resulted in error */
  is_error?: boolean;
  /** tool_use.input payload forwarded from tool_execution_start */
  args?: Record<string, unknown>;
  /** ISO timestamp of tool start — present on phase=start events for duration computation */
  started_at?: string;
  /** Summarized tool result content (truncated to keep timeline compact) */
  result_summary?: string;
  /** Raw structured tool result payload (when available) */
  result_raw?: Record<string, unknown>;
}

/**
 * Text output event.
 * Emitted once when text content is first detected.
 * Feed v2 does not persist text deltas (too verbose); just presence.
 */
export interface TimelineEventText extends TimelineEventBase {
  type: 'text';
  char_count?: number;
  content?: string;
}

/**
 * Message boundary event.
 * Captures assistant/toolResult message lifecycle boundaries.
 */
export interface TimelineEventMessage extends TimelineEventBase {
  type: 'message';
  phase: 'start' | 'end';
  role: 'assistant' | 'toolResult';
}

/**
 * Turn boundary event.
 * Captures RPC turn_start / turn_end lifecycle phases.
 */
export interface TimelineEventTurn extends TimelineEventBase {
  type: 'turn';
  phase: 'start' | 'end';
}

export interface TimelineEventStatusChange extends TimelineEventBase {
  type: 'status_change';
  status: 'starting' | 'running' | 'waiting' | 'done' | 'error' | 'cancelled';
  previous_status?: 'starting' | 'running' | 'waiting' | 'done' | 'error' | 'cancelled';
}

/**
 * Run completion event.
 * THE CANONICAL COMPLETION SIGNAL FOR FEED V2.
 *
 * Emitted exactly once per run, containing final status and metadata.
 * This replaces the historical double-completion (done + agent_end).
 */
export interface TimelineTokenUsage {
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
   * Provenance of `total_tokens` (SPECIALISTS-120 F3): `provider` when Pi reported the total,
   * `derived` when Specialists computed it from the provider's components because Pi omitted it.
   */
  total_tokens_source?: 'provider' | 'derived';
  usage_source?: 'provider_usage' | 'runtime_estimate' | 'local_estimate' | 'unknown';
  /** Cost as reported by Pi; never estimated by Specialists. */
  cost?: SessionUsageCost;
  /** Pi's provider-reported usage object, verbatim (SPECIALISTS-120). */
  pi_usage?: PiUsageVerbatim;
}

export interface TimelineRunMetrics {
  token_usage?: TimelineTokenUsage;
  /** Summed cost across every usage record observed for the run. */
  cost?: SessionUsageCost;
  /** Pi's terminal `get_session_stats` snapshot (Pi session totals, including compaction). */
  session_stats?: PiSessionStats;
  /** Failure detail when the settlement `get_session_stats` call failed or timed out. */
  session_stats_error?: string;
  /** Summed per-message usage vs the Pi session-stats snapshot. */
  reconciliation?: SessionUsageReconciliation;
  /** Pi version recorded for this run (binary on PATH, or the native SDK package). */
  pi_version?: string;
  finish_reason?: string;
  exit_reason?: string;
  turns?: number;
  tool_calls?: number;
  tool_call_names?: string[];
  auto_compactions?: number;
  auto_retries?: number;
  output_type?: string;
}

export interface TimelineEventRunComplete extends TimelineEventBase {
  type: 'run_complete';
  /** Final status */
  status: 'COMPLETE' | 'ERROR' | 'CANCELLED';
  /** Elapsed time in seconds */
  elapsed_s: number;
  /**
   * False when the event marks a per-turn completion of a keep-alive session
   * (non-terminal: the session stays alive and waiting). Absent on events from
   * older builds, which readers must treat as terminal.
   */
  final?: boolean;
  /** Model ID */
  model?: string;
  /** Backend provider */
  backend?: string;
  /** Bead ID if tracking was enabled */
  bead_id?: string;
  /** Error message if status is ERROR */
  error?: string;
  /** Final assistant output text */
  output?: string;
  /** Aggregated metrics promoted for easy JSON consumption */
  token_usage?: TimelineTokenUsage;
  finish_reason?: string;
  tool_calls?: string[];
  exit_reason?: string;
  /** Pi version recorded for this run (SPECIALISTS-120 criterion 7). */
  pi_version?: string;
  /** Optional additive metrics summary */
  metrics?: TimelineRunMetrics;
  gitnexus_summary?: {
    files_touched: string[];
    symbols_analyzed: string[];
    highest_risk?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    tool_invocations: number;
  };
}

/**
 * Stale warning event.
 * Emitted when a job has been silent (no activity) beyond a configured threshold,
 * or when a single tool execution exceeds its duration threshold.
 *
 * `reason` discriminates the type of staleness:
 * - `running_silence`       — job running, no events for > running_silence_warn_ms
 * - `running_silence_error` — job running, no events for > running_silence_error_ms
 * - `waiting_stale`         — job waiting for follow-up for > waiting_stale_ms
 * - `tool_duration`         — single tool execution running for > tool_duration_warn_ms
 */
export interface TimelineEventStaleWarning extends TimelineEventBase {
  type: 'stale_warning';
  reason: 'running_silence' | 'running_silence_error' | 'waiting_stale' | 'tool_duration';
  /** How many ms have elapsed without activity */
  silence_ms: number;
  /** The threshold that was crossed */
  threshold_ms: number;
  /** Tool name, present for tool_duration reason */
  tool?: string;
}

/**
 * A requested thinking level could not be re-applied after a model switch
 * (SPECIALISTS-4405). Cosmetic, not route-fatal: the run continues at the SDK's default depth,
 * and this row is how the operator learns that the Specialist did not run at the level it asked
 * for. Recorded instead of dropped, because a silently different reasoning depth is exactly the
 * kind of difference that makes a run unreproducible.
 */
export interface TimelineEventThinkingLevelUnavailable extends TimelineEventBase {
  type: 'thinking_level_unavailable';
  requested_level: string;
  note: string;
}

export interface TimelineEventTokenUsage extends TimelineEventBase {
  type: 'token_usage';
  token_usage: TimelineTokenUsage;
  source: 'message_done' | 'turn_end' | 'agent_end';
}

/** Provenance of a `context_pct` value on a turn summary. */
export type TimelineContextPctSource = 'pi_session_stats' | 'specialists_fallback';

/**
 * Terminal Pi session-stats snapshot (SPECIALISTS-120).
 *
 * Recorded once per run at settlement from Pi's `get_session_stats`, BEFORE the Pi process
 * exits. Unlike `token_usage` (per-message deltas), this is Pi's own session total: it covers
 * every assistant message, tool-reported usage and compaction/branch-summary generation,
 * including history that was compacted away. `context_usage_*` carries Pi's native context
 * window reading, which Specialists must never recompute.
 */
export interface TimelineEventSessionStats extends TimelineEventBase {
  type: 'session_stats';
  source: 'settlement';
  session_stats: PiSessionStats;
}

/** Explicit failure of the settlement `get_session_stats` call; the job still settles. */
export interface TimelineEventSessionStatsError extends TimelineEventBase {
  type: 'session_stats_error';
  source: 'settlement';
  error_message: string;
  timeout_ms?: number;
}

export interface TimelineEventFinishReason extends TimelineEventBase {
  type: 'finish_reason';
  finish_reason: string;
  source: 'message_done' | 'turn_end' | 'agent_end';
}

export interface TimelineEventTurnSummary extends TimelineEventBase {
  type: 'turn_summary';
  turn_index: number;
  token_usage?: TimelineTokenUsage;
  finish_reason?: string;
  text_content?: string;
  context_pct?: number;
  context_health?: 'OK' | 'MONITOR' | 'WARN' | 'CRITICAL';
  /**
   * Where `context_pct` came from. `pi_session_stats` is Pi's own native context reading;
   * `specialists_fallback` is the local MODEL_CONTEXT_WINDOWS estimate, which covers only
   * the model families it knows and is never authoritative (SPECIALISTS-120 criterion 2).
   */
  context_pct_source?: TimelineContextPctSource;
}

export interface TimelineEventCompaction extends TimelineEventBase {
  type: 'compaction';
  phase: 'start' | 'end';
  /** Compaction trigger (manual | threshold | overflow); SPECIALISTS-114. */
  reason?: string;
  tokens_before?: number;
  estimated_tokens_after?: number;
  summary?: string;
  first_kept_entry_id?: string;
  /** Usage of the summarization LLM call; contributes to Pi's session totals. */
  token_usage?: TimelineTokenUsage;
}

export interface TimelineEventRetry extends TimelineEventBase {
  type: 'retry';
  phase: 'start' | 'end';
  attempt?: number;
  max_attempts?: number;
  delay_ms?: number;
  error_message?: string;
}

export interface TimelineEventModelChange extends TimelineEventBase {
  type: 'model_change';
  action: 'set_model' | 'cycle_model';
  model?: string;
  previous_model?: string;
  // SPECIALISTS-103: native model_fallback diagnostics, preserved additively.
  // The closed `action` union is NOT widened; these optional fields carry the
  // producer payload (src/activation/native-host.ts 5 emit sites) onto the
  // durable row. Each mirrors a producer key verbatim; absent when the emit
  // site did not carry it (e.g. attempt_n only on the retry-walk site).
  error_class?: string;
  terminal?: boolean;
  note?: string;
  attempt_n?: number;
  resolved_model?: string;
  // SPECIALISTS-4425: a skipped fallback is not a cycle. `model` then stays the model that RAN
  // (the bridged primary), and the model that was deliberately not started is named separately.
  skipped?: boolean;
  not_started_model?: string;
}

export interface TimelineEventExtensionError extends TimelineEventBase {
  type: 'extension_error';
  extension?: string;
  error_message?: string;
}

export interface TimelineEventApiError extends TimelineEventBase {
  type: 'error';
  source: 'rpc' | 'stderr';
  error_message: string;
}

export interface TimelineEventEvidenceRef {
  evidence_kind: 'diff' | 'commit' | 'pr';
  evidence_ref?: string;
  evidence_url?: string;
  evidence_state?: string;
  base_ref?: string;
  base_sha?: string;
  head_sha?: string;
  pr_id?: string | number;
  pr_url?: string;
  pr_state?: string;
  trace_id?: string;
  span_id?: string;
  parent_span_id?: string;
  diff?: {
    changed_files: Array<{ path: string; added_lines: number; removed_lines: number }>;
    hunks?: string;
    hunks_artifact_ref?: string;
    hunks_inline?: boolean;
    hunks_truncated?: boolean;
  };
}

export interface TimelineEventAutoCommit extends TimelineEventBase {
  type: 'auto_commit_success' | 'auto_commit_skipped' | 'auto_commit_failed';
  reason?: string;
  commit_sha?: string;
  committed_files?: string[];
  evidence?: TimelineEventEvidenceRef[];
}

export interface TimelineEventControlSignal extends TimelineEventBase {
  type: 'control_signal';
  action: string;
  source: 'cli' | 'supervisor' | 'watchdog' | 'runtime';
  message_preview?: string;
  task_preview?: string;
  reason?: string;
  signal?: string;
  pid?: number;
  previous_status?: string;
  next_status?: string;
  force?: boolean;
  fifo_path?: string;
  tmux_session?: string;
  error_message?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Settlement publication evidence (SPECIALISTS-101).
 *
 * Each of the 10 settlement_* emit sites keeps its own timeline type so the
 * forensic event_name equals the emitted name (no collapsing into one generic
 * arm). The forensic writer maps these 1:1 (family 'settlement', name = type).
 */
export type SettlementTimelineType =
  | 'settlement_stored'
  | 'settlement_receipt_allocated'
  | 'settlement_artifact_attached'
  | 'settlement_result_published'
  | 'settlement_republish_deferred'
  | 'settlement_republish_error'
  | 'settlement_republish_reconciled'
  | 'settlement_republish_refused'
  | 'settlement_degraded'
  | 'settlement_store_failed';

export interface TimelineEventSettlement extends TimelineEventBase {
  type: SettlementTimelineType;
  bead_id?: string;
  ref?: string;
  status?: string;
  receipt?: string;
  kind?: string;
  entry?: string;
  note?: string;
  republish?: boolean;
  activationId?: string;
  attemptId?: string;
  partial_receipt?: string;
  contended?: boolean;
}

/**
 * Legacy completion events that still exist in older jobs.
 * These are accepted for backward compatibility while feed v2 migrates history.
 */
export interface TimelineEventLegacyComplete extends TimelineEventBase {
  type: 'done' | 'agent_end';
  elapsed_s?: number;
}

/**
 * Union of all timeline event types.
 * This is the canonical type for events.jsonl records.
 */
export type TimelineEvent =
  | TimelineEventRunStart
  | TimelineEventPayloadBreakdown
  | TimelineEventMeta
  | TimelineEventThinking
  | TimelineEventTool
  | TimelineEventText
  | TimelineEventMessage
  | TimelineEventTurn
  | TimelineEventStatusChange
  | TimelineEventRunComplete
  | TimelineEventStaleWarning
  | TimelineEventThinkingLevelUnavailable
  | TimelineEventTokenUsage
  | TimelineEventSessionStats
  | TimelineEventSessionStatsError
  | TimelineEventFinishReason
  | TimelineEventTurnSummary
  | TimelineEventCompaction
  | TimelineEventRetry
  | TimelineEventModelChange
  | TimelineEventExtensionError
  | TimelineEventApiError
  | TimelineEventAutoCommit
  | TimelineEventControlSignal
  | TimelineEventSettlement
  | TimelineEventLegacyComplete;

// ============================================================================
// EVENT TYPE CONSTANTS
// ============================================================================

export const TIMELINE_EVENT_TYPES = {
  RUN_START: 'run_start',
  META: 'meta',
  PAYLOAD_BREAKDOWN: 'payload_breakdown',
  THINKING: 'thinking',
  TOOL: 'tool',
  TEXT: 'text',
  MESSAGE: 'message',
  TURN: 'turn',
  STATUS_CHANGE: 'status_change',
  RUN_COMPLETE: 'run_complete',
  STALE_WARNING: 'stale_warning',
  TOKEN_USAGE: 'token_usage',
  SESSION_STATS: 'session_stats',
  SESSION_STATS_ERROR: 'session_stats_error',
  FINISH_REASON: 'finish_reason',
  TURN_SUMMARY: 'turn_summary',
  COMPACTION: 'compaction',
  RETRY: 'retry',
  MODEL_CHANGE: 'model_change',
  EXTENSION_ERROR: 'extension_error',
  ERROR: 'error',
  AUTO_COMMIT_SUCCESS: 'auto_commit_success',
  AUTO_COMMIT_SKIPPED: 'auto_commit_skipped',
  AUTO_COMMIT_FAILED: 'auto_commit_failed',
  COMMAND_COMPLETED: 'command_completed',
  COMMAND_FAILED: 'command_failed',
  REVIEW_VERDICT_PASS: 'review_verdict_pass',
  REVIEW_VERDICT_PARTIAL: 'review_verdict_partial',
  REVIEW_VERDICT_FAIL: 'review_verdict_fail',
  REVIEW_VERDICT_WAIVED: 'review_verdict_waived',
  CHAIN_READY_FOR_REVIEW: 'chain_ready_for_review',
  CHAIN_FINALIZED: 'chain_finalized',
  WORKTREE_MERGED: 'worktree_merged',
  CONTROL_SIGNAL: 'control_signal',
  SETTLEMENT_STORED: 'settlement_stored',
  SETTLEMENT_RECEIPT_ALLOCATED: 'settlement_receipt_allocated',
  SETTLEMENT_ARTIFACT_ATTACHED: 'settlement_artifact_attached',
  SETTLEMENT_RESULT_PUBLISHED: 'settlement_result_published',
  SETTLEMENT_REPUBLISH_DEFERRED: 'settlement_republish_deferred',
  SETTLEMENT_REPUBLISH_ERROR: 'settlement_republish_error',
  SETTLEMENT_REPUBLISH_RECONCILED: 'settlement_republish_reconciled',
  SETTLEMENT_REPUBLISH_REFUSED: 'settlement_republish_refused',
  SETTLEMENT_DEGRADED: 'settlement_degraded',
  SETTLEMENT_STORE_FAILED: 'settlement_store_failed',
  DONE: 'done',
  AGENT_END: 'agent_end',
} as const;

// ============================================================================
// MAPPING FROM RPC/CALLBACK EVENTS TO TIMELINE EVENTS
// ============================================================================

/**
 * Maps PiAgentSession callback event types to timeline event types.
 *
 * Canonical callback events (post unitAI-4rn fix):
 * - 'thinking'              -> TIMELINE_EVENT_TYPES.THINKING
 * - 'toolcall'              -> TIMELINE_EVENT_TYPES.TOOL (phase: start)
 * - 'tool_execution_start'  -> TIMELINE_EVENT_TYPES.TOOL (phase: start)
 * - 'tool_execution_update' -> TIMELINE_EVENT_TYPES.TOOL (phase: update)
 * - 'tool_execution_end'    -> TIMELINE_EVENT_TYPES.TOOL (phase: end)
 * - 'text'                  -> TIMELINE_EVENT_TYPES.TEXT
 * - 'message_start_*'       -> TIMELINE_EVENT_TYPES.MESSAGE
 * - 'message_end_*'         -> TIMELINE_EVENT_TYPES.MESSAGE
 * - 'turn_start/turn_end'   -> TIMELINE_EVENT_TYPES.TURN
 * - 'agent_end'             -> IGNORED (run-level completion handled as run_complete by supervisor)
 * - 'message_done'          -> IGNORED (message-level completion, not persisted to timeline)
 * - 'done'                  -> IGNORED (legacy name for agent_end, kept for safety)
 */
const TOOL_RESULT_SUMMARY_LIMIT = 500;

function summarizeToolResult(resultContent: string | undefined): string | undefined {
  if (!resultContent) return undefined;
  const compact = resultContent.trim();
  if (!compact) return undefined;
  if (compact.length <= TOOL_RESULT_SUMMARY_LIMIT) return compact;
  return `${compact.slice(0, TOOL_RESULT_SUMMARY_LIMIT)}…`;
}

export function mapCallbackEventToTimelineEvent(
  callbackEvent: string,
  context: {
    tool?: string;
    toolCallId?: string;
    isError?: boolean;
    args?: Record<string, unknown>;
    resultContent?: string;
    resultRaw?: Record<string, unknown>;
    charCount?: number;
    content?: string;
    compaction?: {
      reason?: string;
      tokensBefore?: number;
      estimatedTokensAfter?: number;
      summary?: string;
      firstKeptEntryId?: string;
      token_usage?: TimelineTokenUsage;
    };
    retry?: {
      attempt?: number;
      maxAttempts?: number;
      delayMs?: number;
      errorMessage?: string;
    };
    modelChange?: {
      action: 'set_model' | 'cycle_model';
      model?: string;
      previousModel?: string;
    };
    extensionError?: {
      extension?: string;
      errorMessage?: string;
    };
    apiError?: {
      source: 'rpc' | 'stderr';
      errorMessage: string;
    };
    payloadBreakdown?: {
      components: Array<{ kind: string; name: string; tokens: number; bytes: number }>;
      totals: { tokens: number; bytes: number };
    };
    memoryInjection?: {
      static_tokens: number;
      memory_tokens: number;
      gitnexus_tokens: number;
      total_tokens: number;
    };
    metaPayload?: {
      model?: string;
      backend?: string;
      source?: string;
      data?: Record<string, unknown>;
    };
  }
): TimelineEvent | null {
  const t = Date.now();

  switch (callbackEvent) {
    case 'payload_breakdown':
      return { t, type: 'payload_breakdown', payload_breakdown: context.payloadBreakdown ?? { components: [], totals: { tokens: 0, bytes: 0 } } };

    case 'thinking':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.THINKING,
        ...(context.charCount !== undefined ? { char_count: context.charCount } : {}),
      };

    case 'tool_execution_start':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.TOOL,
        tool: context.tool ?? 'unknown',
        phase: 'start',
        tool_call_id: context.toolCallId,
        ...(context.toolCallId ? {} : { uncorrelated: true }),
        args: context.args,
        started_at: new Date(t).toISOString(),
      };

    case 'tool_execution_update':
    case 'tool_execution':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.TOOL,
        tool: context.tool ?? 'unknown',
        phase: 'update',
        tool_call_id: context.toolCallId,
        ...(context.toolCallId ? {} : { uncorrelated: true }),
      };

    case 'tool_execution_end': {
      // Tool execution completed
      const resultSummary = summarizeToolResult(context.resultContent);
      return {
        t,
        type: TIMELINE_EVENT_TYPES.TOOL,
        tool: context.tool ?? 'unknown',
        phase: 'end',
        tool_call_id: context.toolCallId,
        ...(context.toolCallId ? {} : { uncorrelated: true }),
        is_error: context.isError,
        ...(resultSummary ? { result_summary: resultSummary } : {}),
        ...(context.resultRaw ? { result_raw: context.resultRaw } : {}),
      };
    }

    case 'message_start_assistant':
      return { t, type: TIMELINE_EVENT_TYPES.MESSAGE, phase: 'start', role: 'assistant' };

    case 'message_end_assistant':
      return { t, type: TIMELINE_EVENT_TYPES.MESSAGE, phase: 'end', role: 'assistant' };

    case 'message_start_tool_result':
      return { t, type: TIMELINE_EVENT_TYPES.MESSAGE, phase: 'start', role: 'toolResult' };

    case 'message_end_tool_result':
      return { t, type: TIMELINE_EVENT_TYPES.MESSAGE, phase: 'end', role: 'toolResult' };

    case 'turn_start':
      return { t, type: TIMELINE_EVENT_TYPES.TURN, phase: 'start' };

    case 'turn_end':
      return { t, type: TIMELINE_EVENT_TYPES.TURN, phase: 'end' };

    case 'auto_compaction_start':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.COMPACTION,
        phase: 'start',
        ...(context.compaction?.reason ? { reason: context.compaction.reason } : {}),
        ...(context.compaction?.tokensBefore !== undefined ? { tokens_before: context.compaction.tokensBefore } : {}),
        ...(context.compaction?.estimatedTokensAfter !== undefined ? { estimated_tokens_after: context.compaction.estimatedTokensAfter } : {}),
        ...(context.compaction?.summary ? { summary: context.compaction.summary } : {}),
        ...(context.compaction?.firstKeptEntryId ? { first_kept_entry_id: context.compaction.firstKeptEntryId } : {}),
        ...(context.compaction?.token_usage ? { token_usage: context.compaction.token_usage } : {}),
      };

    case 'auto_compaction_end':
    case 'auto_compaction':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.COMPACTION,
        phase: 'end',
        ...(context.compaction?.reason ? { reason: context.compaction.reason } : {}),
        ...(context.compaction?.tokensBefore !== undefined ? { tokens_before: context.compaction.tokensBefore } : {}),
        ...(context.compaction?.estimatedTokensAfter !== undefined ? { estimated_tokens_after: context.compaction.estimatedTokensAfter } : {}),
        ...(context.compaction?.summary ? { summary: context.compaction.summary } : {}),
        ...(context.compaction?.firstKeptEntryId ? { first_kept_entry_id: context.compaction.firstKeptEntryId } : {}),
        ...(context.compaction?.token_usage ? { token_usage: context.compaction.token_usage } : {}),
      };

    case 'auto_retry_start':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.RETRY,
        phase: 'start',
        ...(context.retry?.attempt !== undefined ? { attempt: context.retry.attempt } : {}),
        ...(context.retry?.maxAttempts !== undefined ? { max_attempts: context.retry.maxAttempts } : {}),
        ...(context.retry?.delayMs !== undefined ? { delay_ms: context.retry.delayMs } : {}),
        ...(context.retry?.errorMessage ? { error_message: context.retry.errorMessage } : {}),
      };

    case 'auto_retry_end':
    case 'auto_retry':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.RETRY,
        phase: 'end',
        ...(context.retry?.attempt !== undefined ? { attempt: context.retry.attempt } : {}),
        ...(context.retry?.maxAttempts !== undefined ? { max_attempts: context.retry.maxAttempts } : {}),
        ...(context.retry?.delayMs !== undefined ? { delay_ms: context.retry.delayMs } : {}),
        ...(context.retry?.errorMessage ? { error_message: context.retry.errorMessage } : {}),
      };

    case 'set_model':
    case 'cycle_model':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.MODEL_CHANGE,
        action: callbackEvent,
        ...(context.modelChange?.model ? { model: context.modelChange.model } : {}),
        ...(context.modelChange?.previousModel ? { previous_model: context.modelChange.previousModel } : {}),
      };

    case 'extension_error':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.EXTENSION_ERROR,
        ...(context.extensionError?.extension ? { extension: context.extensionError.extension } : {}),
        ...(context.extensionError?.errorMessage ? { error_message: context.extensionError.errorMessage } : {}),
      };

    case 'api_error':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.ERROR,
        source: context.apiError?.source ?? 'rpc',
        error_message: context.apiError?.errorMessage ?? 'Unknown API error',
      };

    case 'memory_injection':
      return {
        t,
        type: TIMELINE_EVENT_TYPES.META,
        model: 'memory_injection',
        backend: 'injected',
        ...(context.memoryInjection ? { memory_injection: context.memoryInjection } : {}),
      };

    case 'meta': {
      const payload = context.metaPayload;
      return {
        t,
        type: TIMELINE_EVENT_TYPES.META,
        model: payload?.model ?? 'meta',
        backend: payload?.backend ?? 'injected',
        ...(payload?.source ? { source: payload.source } : {}),
        ...(payload?.data ? { data: payload.data } : {}),
      };
    }

    case 'text':
      return null;

    case 'agent_end':
    case 'message_done':
    case 'done':
      // IGNORE on the write path: supervisor emits run_complete instead.
      // Legacy 'done' kept for safety; 'agent_end' is the post-unitAI-4rn name.
      return null;

    default:
      // Unknown callback event - don't persist
      return null;
  }
}

// ============================================================================
// TIMELINE EVENT CONSTRUCTORS
// ============================================================================

/**
 * Create a run_start event.
 */
export function createRunStartEvent(
  specialist: string,
  beadId?: string,
  startupSnapshot?: TimelineEventRunStart['startup_snapshot'],
): TimelineEventRunStart {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.RUN_START,
    specialist,
    bead_id: beadId,
    ...(startupSnapshot ? { startup_snapshot: startupSnapshot } : {}),
  };
}

/**
 * Create a meta event.
 */
export function createMetaEvent(
  model: string,
  backend: string,
  options?: { piVersion?: string }
): TimelineEventMeta {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.META,
    model,
    backend,
    ...(options?.piVersion !== undefined ? { pi_version: options.piVersion } : {}),
  };
}

/**
 * Create a stale_warning event.
 * Emitted when stuck detection thresholds are crossed.
 */
export function createStatusChangeEvent(
  status: TimelineEventStatusChange['status'],
  previousStatus?: TimelineEventStatusChange['previous_status']
): TimelineEventStatusChange {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.STATUS_CHANGE,
    status,
    ...(previousStatus !== undefined ? { previous_status: previousStatus } : {}),
  };
}

export function createStaleWarningEvent(
  reason: TimelineEventStaleWarning['reason'],
  options: { silence_ms: number; threshold_ms: number; tool?: string }
): TimelineEventStaleWarning {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.STALE_WARNING,
    reason,
    silence_ms: options.silence_ms,
    threshold_ms: options.threshold_ms,
    ...(options.tool !== undefined ? { tool: options.tool } : {}),
  };
}

export function createTokenUsageEvent(
  token_usage: TimelineTokenUsage,
  source: 'message_done' | 'turn_end' | 'agent_end'
): TimelineEventTokenUsage {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.TOKEN_USAGE,
    token_usage,
    source,
  };
}

/** Terminal Pi session-stats snapshot, written once per run at settlement (SPECIALISTS-120). */
export function createSessionStatsEvent(session_stats: PiSessionStats): TimelineEventSessionStats {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.SESSION_STATS,
    source: 'settlement',
    session_stats,
  };
}

/** Explicit settlement failure: the snapshot is missing and the reason is durable. */
export function createSessionStatsErrorEvent(errorMessage: string, timeoutMs?: number): TimelineEventSessionStatsError {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.SESSION_STATS_ERROR,
    source: 'settlement',
    error_message: errorMessage,
    ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
  };
}

export function createFinishReasonEvent(
  finish_reason: string,
  source: 'message_done' | 'turn_end' | 'agent_end'
): TimelineEventFinishReason {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.FINISH_REASON,
    finish_reason,
    source,
  };
}

export function createTurnSummaryEvent(
  turn_index: number,
  token_usage?: TimelineTokenUsage,
  finish_reason?: string,
  textContent?: string,
  contextPct?: number,
  contextHealth?: 'OK' | 'MONITOR' | 'WARN' | 'CRITICAL',
  contextPctSource?: TimelineContextPctSource,
): TimelineEventTurnSummary {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.TURN_SUMMARY,
    turn_index,
    ...(token_usage ? { token_usage } : {}),
    ...(finish_reason ? { finish_reason } : {}),
    ...(textContent ? { text_content: textContent } : {}),
    ...(contextPct !== undefined ? { context_pct: contextPct } : {}),
    ...(contextHealth ? { context_health: contextHealth } : {}),
    ...(contextPct !== undefined && contextPctSource ? { context_pct_source: contextPctSource } : {}),
  };
}

export function createCompactionEvent(
  phase: 'start' | 'end',
  options?: { reason?: string; tokensBefore?: number; estimatedTokensAfter?: number; summary?: string; firstKeptEntryId?: string; tokenUsage?: TimelineTokenUsage },
): TimelineEventCompaction {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.COMPACTION,
    phase,
    ...(options?.reason ? { reason: options.reason } : {}),
    ...(options?.tokensBefore !== undefined ? { tokens_before: options.tokensBefore } : {}),
    ...(options?.estimatedTokensAfter !== undefined ? { estimated_tokens_after: options.estimatedTokensAfter } : {}),
    ...(options?.summary ? { summary: options.summary } : {}),
    ...(options?.firstKeptEntryId ? { first_kept_entry_id: options.firstKeptEntryId } : {}),
    ...(options?.tokenUsage ? { token_usage: options.tokenUsage } : {}),
  };
}

export function createRetryEvent(
  phase: 'start' | 'end',
  options?: { attempt?: number; maxAttempts?: number; delayMs?: number; errorMessage?: string },
): TimelineEventRetry {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.RETRY,
    phase,
    ...(options?.attempt !== undefined ? { attempt: options.attempt } : {}),
    ...(options?.maxAttempts !== undefined ? { max_attempts: options.maxAttempts } : {}),
    ...(options?.delayMs !== undefined ? { delay_ms: options.delayMs } : {}),
    ...(options?.errorMessage ? { error_message: options.errorMessage } : {}),
  };
}

/**
 * Create a run_complete event.
 * THE CANONICAL COMPLETION EVENT.
 */
export function createRunCompleteEvent(
  status: 'COMPLETE' | 'ERROR' | 'CANCELLED',
  elapsed_s: number,
  options?: {
    model?: string;
    backend?: string;
    bead_id?: string;
    error?: string;
    output?: string;
    token_usage?: TimelineTokenUsage;
    finish_reason?: string;
    tool_calls?: string[];
    exit_reason?: string;
    final?: boolean;
    pi_version?: string;
    metrics?: TimelineRunMetrics;
    evidence?: TimelineEventEvidenceRef[];
    gitnexus_summary?: {
      files_touched: string[];
      symbols_analyzed: string[];
      highest_risk?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
      tool_invocations: number;
    };
  }
): TimelineEventRunComplete {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.RUN_COMPLETE,
    status,
    elapsed_s,
    ...options,
  };
}

export function createControlSignalEvent(
  action: string,
  options: Omit<TimelineEventControlSignal, 't' | 'type' | 'action'>,
): TimelineEventControlSignal {
  return {
    t: Date.now(),
    type: TIMELINE_EVENT_TYPES.CONTROL_SIGNAL,
    action,
    ...options,
  };
}

/**
 * Create a settlement evidence event. The type IS the emitted settlement name
 * so the forensic event_name equals it (SPECIALISTS-101 carrier decision).
 */
export function createSettlementEvent(
  type: SettlementTimelineType,
  options?: Omit<TimelineEventSettlement, 't' | 'type'>,
): TimelineEventSettlement {
  return {
    t: Date.now(),
    type,
    ...(options ?? {}),
  };
}

export function createAutoCommitEvent(
  status: 'success' | 'skipped' | 'failed',
  options?: { reason?: string; commit_sha?: string; committed_files?: string[]; evidence?: TimelineEventEvidenceRef[] },
): TimelineEventAutoCommit {
  const type = status === 'success'
    ? TIMELINE_EVENT_TYPES.AUTO_COMMIT_SUCCESS
    : status === 'skipped'
      ? TIMELINE_EVENT_TYPES.AUTO_COMMIT_SKIPPED
      : TIMELINE_EVENT_TYPES.AUTO_COMMIT_FAILED;

  return {
    t: Date.now(),
    type,
    ...(options?.reason ? { reason: options.reason } : {}),
    ...(options?.commit_sha ? { commit_sha: options.commit_sha } : {}),
    ...(options?.committed_files ? { committed_files: options.committed_files } : {}),
    ...(options?.evidence ? { evidence: options.evidence } : {}),
  };
}

export function createCommandEvent(status: 'completed' | 'failed', options: { command_kind: string; duration_ms?: number; command?: string; args?: string[]; exit_code?: number; stderr?: string; redacted?: boolean }): TimelineEventBase & { type: 'command_completed' | 'command_failed'; command_kind: string; duration_ms?: number; command?: string; args?: string[]; exit_code?: number; stderr?: string; redacted?: boolean } {
  return { t: Date.now(), type: status === 'completed' ? TIMELINE_EVENT_TYPES.COMMAND_COMPLETED : TIMELINE_EVENT_TYPES.COMMAND_FAILED, ...options };
}

export function createReviewVerdictEvent(verdict: 'pass' | 'partial' | 'fail' | 'waived', body: Record<string, unknown> = {}): TimelineEventBase & { type: string } {
  return { t: Date.now(), type: 'review_verdict_' + verdict, ...body };
}

export function createChainEvent(type: 'chain_ready_for_review' | 'chain_finalized', body: Record<string, unknown> = {}): TimelineEventBase & { type: string } {
  return { t: Date.now(), type, ...body };
}

export function createWorktreeMergedEvent(body: Record<string, unknown> = {}): TimelineEventBase & { type: 'worktree_merged' } {
  return { t: Date.now(), type: TIMELINE_EVENT_TYPES.WORKTREE_MERGED, ...body };
}

// ============================================================================
// PARSING HELPERS
// ============================================================================

/**
 * Parse a timeline event from an events.jsonl line.
 * Returns null for malformed or unknown event types.
 */
export function parseTimelineEvent(line: string): TimelineEvent | null {
  try {
    const parsed = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.t !== 'number') return null;
    if (typeof parsed.type !== 'string') return null;

    if (parsed.type === TIMELINE_EVENT_TYPES.DONE) {
      return {
        t: parsed.t,
        type: TIMELINE_EVENT_TYPES.DONE,
        elapsed_s: typeof parsed.elapsed_s === 'number' ? parsed.elapsed_s : undefined,
      };
    }

    if (parsed.type === TIMELINE_EVENT_TYPES.AGENT_END) {
      return {
        t: parsed.t,
        type: TIMELINE_EVENT_TYPES.AGENT_END,
        elapsed_s: typeof parsed.elapsed_s === 'number' ? parsed.elapsed_s : undefined,
      };
    }

    // Validate against canonical types
    const knownTypes = Object.values(TIMELINE_EVENT_TYPES)
      .filter((type) => type !== TIMELINE_EVENT_TYPES.DONE && type !== TIMELINE_EVENT_TYPES.AGENT_END);
    if (!knownTypes.includes(parsed.type as any)) return null;

    return parsed as TimelineEvent;
  } catch {
    return null;
  }
}

/**
 * Check if an event is the canonical completion event.
 */
export function isRunCompleteEvent(event: TimelineEvent): event is TimelineEventRunComplete {
  return event.type === TIMELINE_EVENT_TYPES.RUN_COMPLETE;
}

/**
 * Check if an event represents tool activity.
 */
export function isToolEvent(event: TimelineEvent): event is TimelineEventTool {
  return event.type === TIMELINE_EVENT_TYPES.TOOL;
}

// ============================================================================
// ORDERING SEMANTICS
// ============================================================================

/**
 * Compare two timeline events by timestamp for sorting.
 * Earlier events come first (ascending order).
 *
 * For events with identical timestamps, the order is preserved (stable sort).
 */
export function compareTimelineEvents(a: TimelineEvent, b: TimelineEvent): number {
  const timeDiff = a.t - b.t;
  if (timeDiff !== 0) return timeDiff;
  return (a.seq ?? 0) - (b.seq ?? 0);
}

/**
 * Merge timeline events from multiple jobs into a single chronological stream.
 * Events are sorted by timestamp ascending.
 *
 * @param eventBatches - Array of { jobId, events } objects
 * @returns Merged and sorted events with job attribution
 */
export function mergeTimelineEvents(
  eventBatches: Array<{ jobId: string; specialist: string; events: TimelineEvent[] }>
): Array<{ jobId: string; specialist: string; event: TimelineEvent }> {
  const merged: Array<{ jobId: string; specialist: string; event: TimelineEvent }> = [];

  for (const batch of eventBatches) {
    for (const event of batch.events) {
      merged.push({
        jobId: batch.jobId,
        specialist: batch.specialist,
        event,
      });
    }
  }

  // Sort globally by (t, job_id, seq)
  merged.sort((a, b) => {
    const timeDiff = a.event.t - b.event.t;
    if (timeDiff !== 0) return timeDiff;
    const jobDiff = a.jobId.localeCompare(b.jobId);
    if (jobDiff !== 0) return jobDiff;
    return (a.event.seq ?? 0) - (b.event.seq ?? 0);
  });

  return merged;
}

// ============================================================================
// FEED V2 DESIGN NOTES (for implementers)
// ============================================================================

/**
 * ## What to persist (events.jsonl)
 *
 * For feed v2, persist these event types only:
 *
 * 1. `run_start` - once per job
 * 2. `meta` - once when model/backend known
 * 3. `thinking` - once if reasoning detected
 * 4. `tool` - per tool start/end
 * 5. `text` - once if text output detected
 * 6. `run_complete` - ONCE per job (canonical completion)
 *
 * Do NOT persist:
 * - `done` (legacy, ambiguous)
 * - `agent_end` (replaced by run_complete)
 * - Streaming deltas (text_delta, thinking_delta, toolcall_delta)
 *
 * ## What to read from status.json
 *
 * status.json provides live mutable state:
 * - current_event, current_tool (for in-progress jobs)
 * - status (starting | running | done | error)
 * - elapsed_s, last_event_at_ms
 * - bead_id
 * - error message
 *
 * For completed jobs, events.jsonl is the source of truth.
 * status.json may be consulted for real-time state.
 *
 * ## What to read from result.txt
 *
 * result.txt contains the final assistant output text.
 * It is NOT part of the event timeline.
 * Use it for result display, not for timeline rendering.
 *
 * ## Completion semantic (repeated for emphasis)
 *
 * There is ONE canonical completion event: `run_complete`.
 * It replaces both:
 * - legacy callback-level `done`
 * - persisted `agent_end`
 *
 * When updating Supervisor to use this model:
 * 1. Remove 'done' from LOGGED_EVENTS
 * 2. Add run_complete emission instead of agent_end
 * 3. Include status, elapsed_s, model, backend, bead_id, error in run_complete
 */