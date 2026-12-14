/**
 * CORE-2920: the host budget gate at dispatch.
 *
 * `xt claude|pi|codex` refuse a launch the host cannot carry (memory pressure, available
 * memory, load, live agents). A specialist activation is a launch too, so the dispatch runs the
 * SAME gate through the same command, `xt budget check`: one set of thresholds (Core's
 * `~/.xtrm/config/host-budget.json`), one override record, one refusal text. Nothing here
 * restates a threshold. `sp run` calls the same gate.
 *
 * Outcomes, and what each one means for the caller:
 *  - `proceed`   the gate answered and the host has room (or an override was recorded).
 *  - `refuse`    the gate answered "no", OR it started and did not answer in time. A host busy
 *                enough that `xt` cannot answer is a host the budget exists for, so a timeout
 *                fails CLOSED. An operator override still goes through.
 *  - `unchecked` the gate could not run at all: `xt` missing, `xt` without `budget`, a crash or
 *                output that is not the `xtrm.host-budget.v1` object. The dispatch is NOT
 *                refused (the host would be unusable on an old install) but it is never reported
 *                as a pass: the caller records a runtime warning and puts `host_budget` on the
 *                dispatch response, so the dispatcher sees that this run was ungated.
 *
 * The operator override is per dispatch: `host_budget_override: "<reason>"` on
 * `specialist_dispatch`, or `--host-budget-override <reason>` on `sp run`. Both go to
 * `xt budget check --override`, which writes its audit log and the Issue Journal.
 * `XTRM_HOST_BUDGET_OVERRIDE` in the host's environment is the host-wide form.
 */
import { type DispatcherRun } from './dispatcher-identity.js';
export declare const HOST_BUDGET_SCHEMA = "xtrm.host-budget.v1";
export declare const HOST_BUDGET_TIMEOUT_MS = 5000;
export interface HostBudgetGateInput {
    /** What is about to start, e.g. `specialist_dispatch executor`. */
    subject: string;
    /** The Issue the dispatch is bound to, when known; the override decision is journaled there. */
    issueRef?: string;
    /** The operator's reason for dispatching past a refusal. Absent means no override. */
    override?: string;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
}
export type HostBudgetGateResult = {
    action: 'proceed';
    overridden: boolean;
    note?: string;
} | {
    action: 'refuse';
    message: string;
    reasons: string[];
} | {
    action: 'unchecked';
    reason: string;
};
export type HostBudgetGate = (input: HostBudgetGateInput) => Promise<HostBudgetGateResult>;
/** What a dispatch response says about the gate when it was not a plain pass. */
export interface HostBudgetOutcome {
    status: 'unchecked' | 'overridden';
    /** Why the gate did not run, or the override note. */
    detail: string;
}
/** Pure: turn one `xt budget check --json` answer into a gate result. */
export declare function interpretHostBudgetAnswer(stdout: string, subject: string): HostBudgetGateResult;
/** The gate backed by the `xt` CLI. `run` is injectable so a test needs no `xt`. */
export declare function createXtHostBudgetGate(run?: DispatcherRun): HostBudgetGate;
/** The `host_budget` field of a dispatch response, or undefined for a plain pass. */
export declare function hostBudgetOutcome(result: HostBudgetGateResult): HostBudgetOutcome | undefined;
//# sourceMappingURL=host-budget.d.ts.map