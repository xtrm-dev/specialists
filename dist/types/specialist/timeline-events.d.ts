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
import type { PiSessionStats, PiUsageVerbatim, SessionUsageCost, SessionUsageReconciliation } from './session-metrics-contract.js';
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
        components: Array<{
            kind: string;
            name: string;
            tokens: number;
            bytes: number;
        }>;
        totals: {
            tokens: number;
            bytes: number;
        };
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
    error_class?: string;
    terminal?: boolean;
    note?: string;
    attempt_n?: number;
    resolved_model?: string;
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
        changed_files: Array<{
            path: string;
            added_lines: number;
            removed_lines: number;
        }>;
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
export type SettlementTimelineType = 'settlement_stored' | 'settlement_receipt_allocated' | 'settlement_artifact_attached' | 'settlement_result_published' | 'settlement_republish_deferred' | 'settlement_republish_error' | 'settlement_republish_reconciled' | 'settlement_republish_refused' | 'settlement_degraded' | 'settlement_store_failed';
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
export type TimelineEvent = TimelineEventRunStart | TimelineEventPayloadBreakdown | TimelineEventMeta | TimelineEventThinking | TimelineEventTool | TimelineEventText | TimelineEventMessage | TimelineEventTurn | TimelineEventStatusChange | TimelineEventRunComplete | TimelineEventStaleWarning | TimelineEventThinkingLevelUnavailable | TimelineEventTokenUsage | TimelineEventSessionStats | TimelineEventSessionStatsError | TimelineEventFinishReason | TimelineEventTurnSummary | TimelineEventCompaction | TimelineEventRetry | TimelineEventModelChange | TimelineEventExtensionError | TimelineEventApiError | TimelineEventAutoCommit | TimelineEventControlSignal | TimelineEventSettlement | TimelineEventLegacyComplete;
export declare const TIMELINE_EVENT_TYPES: {
    readonly RUN_START: 'run_start';
    readonly META: 'meta';
    readonly PAYLOAD_BREAKDOWN: 'payload_breakdown';
    readonly THINKING: 'thinking';
    readonly TOOL: 'tool';
    readonly TEXT: 'text';
    readonly MESSAGE: 'message';
    readonly TURN: 'turn';
    readonly STATUS_CHANGE: 'status_change';
    readonly RUN_COMPLETE: 'run_complete';
    readonly STALE_WARNING: 'stale_warning';
    readonly TOKEN_USAGE: 'token_usage';
    readonly SESSION_STATS: 'session_stats';
    readonly SESSION_STATS_ERROR: 'session_stats_error';
    readonly FINISH_REASON: 'finish_reason';
    readonly TURN_SUMMARY: 'turn_summary';
    readonly COMPACTION: 'compaction';
    readonly RETRY: 'retry';
    readonly MODEL_CHANGE: 'model_change';
    readonly EXTENSION_ERROR: 'extension_error';
    readonly ERROR: 'error';
    readonly AUTO_COMMIT_SUCCESS: 'auto_commit_success';
    readonly AUTO_COMMIT_SKIPPED: 'auto_commit_skipped';
    readonly AUTO_COMMIT_FAILED: 'auto_commit_failed';
    readonly COMMAND_COMPLETED: 'command_completed';
    readonly COMMAND_FAILED: 'command_failed';
    readonly REVIEW_VERDICT_PASS: 'review_verdict_pass';
    readonly REVIEW_VERDICT_PARTIAL: 'review_verdict_partial';
    readonly REVIEW_VERDICT_FAIL: 'review_verdict_fail';
    readonly REVIEW_VERDICT_WAIVED: 'review_verdict_waived';
    readonly CHAIN_READY_FOR_REVIEW: 'chain_ready_for_review';
    readonly CHAIN_FINALIZED: 'chain_finalized';
    readonly WORKTREE_MERGED: 'worktree_merged';
    readonly CONTROL_SIGNAL: 'control_signal';
    readonly SETTLEMENT_STORED: 'settlement_stored';
    readonly SETTLEMENT_RECEIPT_ALLOCATED: 'settlement_receipt_allocated';
    readonly SETTLEMENT_ARTIFACT_ATTACHED: 'settlement_artifact_attached';
    readonly SETTLEMENT_RESULT_PUBLISHED: 'settlement_result_published';
    readonly SETTLEMENT_REPUBLISH_DEFERRED: 'settlement_republish_deferred';
    readonly SETTLEMENT_REPUBLISH_ERROR: 'settlement_republish_error';
    readonly SETTLEMENT_REPUBLISH_RECONCILED: 'settlement_republish_reconciled';
    readonly SETTLEMENT_REPUBLISH_REFUSED: 'settlement_republish_refused';
    readonly SETTLEMENT_DEGRADED: 'settlement_degraded';
    readonly SETTLEMENT_STORE_FAILED: 'settlement_store_failed';
    readonly DONE: 'done';
    readonly AGENT_END: 'agent_end';
};
export declare function mapCallbackEventToTimelineEvent(callbackEvent: string, context: {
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
        components: Array<{
            kind: string;
            name: string;
            tokens: number;
            bytes: number;
        }>;
        totals: {
            tokens: number;
            bytes: number;
        };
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
}): TimelineEvent | null;
/**
 * Create a run_start event.
 */
export declare function createRunStartEvent(specialist: string, beadId?: string, startupSnapshot?: TimelineEventRunStart['startup_snapshot']): TimelineEventRunStart;
/**
 * Create a meta event.
 */
export declare function createMetaEvent(model: string, backend: string, options?: {
    piVersion?: string;
}): TimelineEventMeta;
/**
 * Create a stale_warning event.
 * Emitted when stuck detection thresholds are crossed.
 */
export declare function createStatusChangeEvent(status: TimelineEventStatusChange['status'], previousStatus?: TimelineEventStatusChange['previous_status']): TimelineEventStatusChange;
export declare function createStaleWarningEvent(reason: TimelineEventStaleWarning['reason'], options: {
    silence_ms: number;
    threshold_ms: number;
    tool?: string;
}): TimelineEventStaleWarning;
export declare function createTokenUsageEvent(token_usage: TimelineTokenUsage, source: 'message_done' | 'turn_end' | 'agent_end'): TimelineEventTokenUsage;
/** Terminal Pi session-stats snapshot, written once per run at settlement (SPECIALISTS-120). */
export declare function createSessionStatsEvent(session_stats: PiSessionStats): TimelineEventSessionStats;
/** Explicit settlement failure: the snapshot is missing and the reason is durable. */
export declare function createSessionStatsErrorEvent(errorMessage: string, timeoutMs?: number): TimelineEventSessionStatsError;
export declare function createFinishReasonEvent(finish_reason: string, source: 'message_done' | 'turn_end' | 'agent_end'): TimelineEventFinishReason;
export declare function createTurnSummaryEvent(turn_index: number, token_usage?: TimelineTokenUsage, finish_reason?: string, textContent?: string, contextPct?: number, contextHealth?: 'OK' | 'MONITOR' | 'WARN' | 'CRITICAL', contextPctSource?: TimelineContextPctSource): TimelineEventTurnSummary;
export declare function createCompactionEvent(phase: 'start' | 'end', options?: {
    reason?: string;
    tokensBefore?: number;
    estimatedTokensAfter?: number;
    summary?: string;
    firstKeptEntryId?: string;
    tokenUsage?: TimelineTokenUsage;
}): TimelineEventCompaction;
export declare function createRetryEvent(phase: 'start' | 'end', options?: {
    attempt?: number;
    maxAttempts?: number;
    delayMs?: number;
    errorMessage?: string;
}): TimelineEventRetry;
/**
 * Create a run_complete event.
 * THE CANONICAL COMPLETION EVENT.
 */
export declare function createRunCompleteEvent(status: 'COMPLETE' | 'ERROR' | 'CANCELLED', elapsed_s: number, options?: {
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
}): TimelineEventRunComplete;
export declare function createControlSignalEvent(action: string, options: Omit<TimelineEventControlSignal, 't' | 'type' | 'action'>): TimelineEventControlSignal;
/**
 * Create a settlement evidence event. The type IS the emitted settlement name
 * so the forensic event_name equals it (SPECIALISTS-101 carrier decision).
 */
export declare function createSettlementEvent(type: SettlementTimelineType, options?: Omit<TimelineEventSettlement, 't' | 'type'>): TimelineEventSettlement;
export declare function createAutoCommitEvent(status: 'success' | 'skipped' | 'failed', options?: {
    reason?: string;
    commit_sha?: string;
    committed_files?: string[];
    evidence?: TimelineEventEvidenceRef[];
}): TimelineEventAutoCommit;
export declare function createCommandEvent(status: 'completed' | 'failed', options: {
    command_kind: string;
    duration_ms?: number;
    command?: string;
    args?: string[];
    exit_code?: number;
    stderr?: string;
    redacted?: boolean;
}): TimelineEventBase & {
    type: 'command_completed' | 'command_failed';
    command_kind: string;
    duration_ms?: number;
    command?: string;
    args?: string[];
    exit_code?: number;
    stderr?: string;
    redacted?: boolean;
};
export declare function createReviewVerdictEvent(verdict: 'pass' | 'partial' | 'fail' | 'waived', body?: Record<string, unknown>): TimelineEventBase & {
    type: string;
};
export declare function createChainEvent(type: 'chain_ready_for_review' | 'chain_finalized', body?: Record<string, unknown>): TimelineEventBase & {
    type: string;
};
export declare function createWorktreeMergedEvent(body?: Record<string, unknown>): TimelineEventBase & {
    type: 'worktree_merged';
};
/**
 * Parse a timeline event from an events.jsonl line.
 * Returns null for malformed or unknown event types.
 */
export declare function parseTimelineEvent(line: string): TimelineEvent | null;
/**
 * Check if an event is the canonical completion event.
 */
export declare function isRunCompleteEvent(event: TimelineEvent): event is TimelineEventRunComplete;
/**
 * Check if an event represents tool activity.
 */
export declare function isToolEvent(event: TimelineEvent): event is TimelineEventTool;
/**
 * Compare two timeline events by timestamp for sorting.
 * Earlier events come first (ascending order).
 *
 * For events with identical timestamps, the order is preserved (stable sort).
 */
export declare function compareTimelineEvents(a: TimelineEvent, b: TimelineEvent): number;
/**
 * Merge timeline events from multiple jobs into a single chronological stream.
 * Events are sorted by timestamp ascending.
 *
 * @param eventBatches - Array of { jobId, events } objects
 * @returns Merged and sorted events with job attribution
 */
export declare function mergeTimelineEvents(eventBatches: Array<{
    jobId: string;
    specialist: string;
    events: TimelineEvent[];
}>): Array<{
    jobId: string;
    specialist: string;
    event: TimelineEvent;
}>;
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
//# sourceMappingURL=timeline-events.d.ts.map