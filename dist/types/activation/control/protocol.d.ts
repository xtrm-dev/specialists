/**
 * The operator control protocol for a native activation host.
 *
 * Why this exists: a native activation runs INSIDE its dispatcher's process. That design is
 * the point (no child process to herd, tools live in one extension), but it leaves the
 * operator with no way to reach the thing they can see. The Fleet is a projection; the only
 * handle on a running activation was the dispatcher's own model turn. `stop` was worse than
 * that: a stop issued by the extension's UI or by the CLI left no transcript trace, so any
 * observer reconstructing state from transcripts kept showing a row the host had already
 * disposed of (XTRM-1062 §3.9).
 *
 * The protocol is deliberately small, versioned, and one request per connection:
 *
 *   - **One request, one response, then close.** No framing state to get wrong, no
 *     half-parsed stream to recover, and a client that dies mid-call cannot wedge the host.
 *   - **Newline-delimited JSON.** Readable with `socat`; the same shape a test can write.
 *   - **Versioned envelope.** A future verb must not be guessed at by an older host: an
 *     unknown `v` or `op` is a clean refusal, never a partial action.
 *   - **No transport-level identity.** The socket lives in a 0700 directory with 0600
 *     permissions; the filesystem is the authorization boundary, which matches how `xt`
 *     treats a tmux socket. Anything stronger needs a credential store this runtime does
 *     not have.
 *
 * The response carries `data` shaped per op (see `ControlStatusData`). Field names match
 * the runtime's own vocabulary (`activation_id`, `state`, `issue_ref`) so the viewer and the
 * CLI never translate one into another and drift.
 */
/** Bumped only when an existing verb's request or response shape changes incompatibly. */
export declare const CONTROL_PROTOCOL_VERSION: 1;
/** Hard cap on a request body. A control request names an activation; it never carries work. */
export declare const CONTROL_MAX_REQUEST_BYTES: number;
/** Wall-clock budget for one call. A host that cannot answer in this time is not reachable. */
export declare const CONTROL_DEFAULT_TIMEOUT_MS = 5000;
export type ControlOp = 'ping' | 'status' | 'stop' | 'resume' | 'retry' | 'reply';
export declare const CONTROL_OPS: readonly ControlOp[];
export interface ControlRequest {
    v: typeof CONTROL_PROTOCOL_VERSION;
    op: ControlOp;
    /** Target activation: `act:<uuid>`. Required by stop/resume/retry. */
    activation_id?: string;
    /** Human-readable reason recorded on a stop (forensics: who stopped it and why). */
    reason?: string;
    /** Required by resume; optional for retry (a retry without one re-runs the same turn). */
    prompt?: string;
    /** Retry only: run the new attempt on a different model. */
    model_override?: string;
    /** Reply only: the ask being answered, from `status.asks[].message_id`. */
    message_id?: string;
    /** Reply only: the answer body. */
    body?: string;
}
/**
 * Why a control call was refused. Codes are part of the contract: the viewer maps them to
 * HTTP status codes and the CLI maps them to exit codes, and neither may invent a new one.
 */
export type ControlErrorCode = 'bad_request' | 'unsupported_version' | 'not_found' | 'invalid_state' | 'internal';
export interface ControlError {
    code: ControlErrorCode;
    message: string;
    /**
     * Client-side only: the socket could not be reached, or the host never answered. A host
     * never sends this field. The CLI maps it to exit 2 ("no live host"), because a dead
     * socket is not a refusal by the host.
     */
    transport?: true;
}
export type ControlResponse = {
    ok: true;
    op: ControlOp;
    data: unknown;
} | {
    ok: false;
    op?: ControlOp;
    error: ControlError;
};
/** One activation, projected for an outside reader. Deliberately smaller than the snapshot. */
export interface ControlActivation {
    activation_id: string;
    specialist: string;
    state: string;
    access: string;
    issue_ref: string;
    issue_id: string;
    issue_revision: number;
    attempt_id: string;
    pi_session_id: string | null;
    worktree: string;
    model: string;
    thinking_level: string | null;
    turn_count: number;
    /**
     * Raw spend counters, under the runtime's own names, so `activationDisplayEntry` (and every
     * frontend that already reads `token_usage`) can consume this row without a translation
     * table. `null` until the first usage event, never a zero-filled object.
     */
    token_usage: {
        input_tokens: number;
        output_tokens: number;
        cache_creation_tokens: number;
        cache_read_tokens: number;
    } | null;
    started_at: number;
    last_activity_at: number;
    purpose: string | null;
}
/** One unanswered ask, projected so an operator can answer it without the Fleet tool. */
export interface ControlAsk {
    message_id: string;
    activation_id: string;
    attempt_id: string;
    kind: string;
    asked_at: number;
    body: string;
}
export interface ControlStatusData {
    activations: ControlActivation[];
    asks: ControlAsk[];
}
/** What the host advertises so a client can decide the socket is really the process it wants. */
export interface ControlHostMeta {
    v: typeof CONTROL_PROTOCOL_VERSION;
    pid: number;
    /** Raw `/proc/<pid>/stat` field 22. Guards against PID reuse, the same check the roster uses. */
    proc_start: number;
    cwd: string;
    started_at: number;
    package_version: string;
    socket: string;
}
export declare function controlError(code: ControlErrorCode, message: string): ControlResponse;
//# sourceMappingURL=protocol.d.ts.map