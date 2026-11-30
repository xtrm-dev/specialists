/**
 * The host-side end of the operator control channel: one unix socket per host process.
 *
 * Started by the frontends (Pi extension, Claude MCP server) after they construct the host,
 * never by the constructor itself — tests construct hosts freely and must not litter the
 * user's home directory with sockets, and an embedder that does not want a control surface
 * should not get one by accident.
 *
 * Lifetime rules, all learned from the peer-registration module's approval conditions:
 *
 *   - **One socket per PROCESS, never per activation.** Activations come and go underneath
 *     it; the socket's identity is the host process.
 *   - **Cleanup only touches files this module wrote.** The directory is ours, the naming is
 *     ours (`<pid>.sock`, `<pid>.json`), and stale cleanup only removes pairs whose PID is
 *     dead or whose `proc_start` no longer matches — a live host is never unlinked.
 *   - **The socket never keeps the process alive.** `unref()` plus an `exit` hook: a host
 *     with no activations can still exit on its own terms.
 *   - **Mutating verbs run one at a time.** stop/resume/retry/reply change the fleet; two
 *     concurrent resumes of one activation would race inside the host's own state machine,
 *     so the server serializes them and refuses nothing on that account — it queues.
 */
import type { DispatchRefusalReason } from '../rejection.js';
import type { ActivationId, ActivationSnapshot } from '../types.js';
import type { MessageId, PendingAsk } from '../interaction.js';
import type { ActivationStopOutcome } from '../native-host.js';
import { type ControlErrorCode, type ControlHostMeta, type ControlRequest, type ControlResponse } from './protocol.js';
/**
 * The host operations the channel exposes. Narrow on purpose: the socket must not become a
 * second runtime API that can outrun the tools the dispatcher already has.
 */
export interface ControlTarget {
    list(): ActivationSnapshot[];
    inspect(activationId: ActivationId): ActivationSnapshot | undefined;
    pendingAsks(): PendingAsk[];
    stop(activationId: ActivationId, reason?: string): Promise<ActivationStopOutcome>;
    resume(activationId: ActivationId, prompt: string): Promise<unknown>;
    retry(activationId: ActivationId, opts?: {
        modelOverride?: string;
        prompt?: string;
    }): Promise<unknown>;
    answer(messageId: MessageId, body: string): Promise<unknown>;
}
export interface ControlServerOptions {
    target: ControlTarget;
    /** Overrides the directory (tests, or an operator running several hosts deliberately). */
    dir?: string;
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    packageVersion?: string;
}
export interface ControlServerHandle {
    meta: ControlHostMeta;
    path: string;
    close(): Promise<void>;
}
/** `$SPECIALISTS_CONTROL_DIR`, else `$XDG_STATE_HOME/specialists/control`, else `~/.local/state/...`. */
export declare function controlDir(env?: NodeJS.ProcessEnv): string;
/** Raw `/proc/<pid>/stat` field 22, or 0 when unreadable. The same value the roster compares. */
export declare function procStartOf(pid: number): number;
/**
 * Remove socket/meta pairs left by dead hosts. Runs at start only, and only inside the
 * control directory, with the naming this module owns.
 */
export declare function reapStaleControlFiles(dir: string): string[];
export declare const DISPATCH_REASON_CODES: Readonly<Record<DispatchRefusalReason, ControlErrorCode>>;
/**
 * The code for a structured dispatch reason, or undefined when no throw site uses it.
 * Exported for the totality test: every literal under src/activation/ must answer here.
 */
export declare function dispatchReasonCode(reason: string): ControlErrorCode | undefined;
/**
 * Handle one parsed request. Exported for tests: the socket path is trivial, the verbs are
 * the part worth pinning.
 */
export declare function handleControlRequest(target: ControlTarget, request: ControlRequest): Promise<ControlResponse>;
/**
 * Start the control socket for one host process. Idempotent per process only in the sense
 * that a second call fails on `EADDRINUSE` — a host has one control surface, and a second
 * one would be a second answer to the same question.
 */
export declare function startControlServer(options: ControlServerOptions): Promise<ControlServerHandle>;
//# sourceMappingURL=server.d.ts.map