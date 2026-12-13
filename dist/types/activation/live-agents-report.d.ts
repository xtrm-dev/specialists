/**
 * CORE-2920: the live-agents report a specialists host publishes for the host budget gate.
 *
 * `xt budget check` counts agent processes. A Pi-runtime activation runs INSIDE its host (the
 * `bun` MCP server, or the Pi process itself) and has no process of its own, so activation
 * fan-out would be invisible to the agent cap. Each host therefore writes one small file,
 * `<dir>/<host pid>.json`, holding how many in-process activations it keeps alive; the gate sums
 * the files whose pid is still a live process of the user and ignores the rest.
 *
 * The contract is owned by Core (`cli/src/core/host-budget.ts`, `xtrm.live-agents.v1`; directory
 * `~/.xtrm/state/live-agents`, override `XTRM_LIVE_AGENTS_DIR`). An activation routed through
 * the Claude bridge already has a child `claude` process that the process count sees, so it is
 * NOT reported here: nothing is counted twice.
 */
import type { ActivationSnapshot } from './types.js';
export declare const LIVE_AGENTS_SCHEMA = "xtrm.live-agents.v1";
export declare function liveAgentsDir(env?: NodeJS.ProcessEnv, home?: string): string;
/**
 * Activations that cost this host a session and have no process of their own: every
 * non-terminal activation that did not run through the Claude bridge. A settled activation keeps
 * its session (kept alive, resumable) and counts, as the doctrine counts idle sessions.
 */
export declare function countInProcessActivations(snapshots: readonly Pick<ActivationSnapshot, 'state' | 'resolvedModel'>[]): number;
export interface LiveAgentsReporter {
    /** Publish the current count. Cheap and idempotent: an unchanged count writes nothing. */
    update(count: number): void;
    /** Remove this host's report. Safe to call twice. */
    close(): void;
}
export declare const NULL_LIVE_AGENTS_REPORTER: LiveAgentsReporter;
/** One file per host process; best effort, and a write failure is said once. */
export declare function createFileLiveAgentsReporter(input?: {
    dir?: string;
    pid?: number;
}): LiveAgentsReporter;
//# sourceMappingURL=live-agents-report.d.ts.map