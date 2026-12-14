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

import { defaultDispatcherRun, type DispatcherRun } from './dispatcher-identity.js';

export const HOST_BUDGET_SCHEMA = 'xtrm.host-budget.v1';
export const HOST_BUDGET_TIMEOUT_MS = 5_000;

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

export type HostBudgetGateResult =
  | { action: 'proceed'; overridden: boolean; note?: string }
  | { action: 'refuse'; message: string; reasons: string[] }
  | { action: 'unchecked'; reason: string };

export type HostBudgetGate = (input: HostBudgetGateInput) => Promise<HostBudgetGateResult>;

/** What a dispatch response says about the gate when it was not a plain pass. */
export interface HostBudgetOutcome {
  status: 'unchecked' | 'overridden';
  /** Why the gate did not run, or the override note. */
  detail: string;
}

interface HostBudgetAnswer {
  schema?: unknown;
  ok?: unknown;
  action?: unknown;
  overridden?: unknown;
  failures?: unknown;
  readings?: unknown;
  thresholds?: unknown;
  message?: unknown;
}

const OVERRIDE_ADVICE =
  'Retry when the host recovers, or reap an agent. Operator override, recorded in the audit log and the Issue Journal: '
  + 'host_budget_override="<reason>" on specialist_dispatch (--host-budget-override on sp run).';

function describeFailure(failure: unknown): { reason: string; line: string } {
  const f = (failure ?? {}) as { reason?: unknown; message?: unknown; reading?: unknown; threshold?: unknown };
  const reason = typeof f.reason === 'string' ? f.reason : 'unknown';
  const message = typeof f.message === 'string' ? f.message : reason;
  return { reason, line: `${message} (reading ${String(f.reading ?? 'n/a')}, required ${String(f.threshold ?? 'n/a')})` };
}

/** Pure: turn one `xt budget check --json` answer into a gate result. */
export function interpretHostBudgetAnswer(stdout: string, subject: string): HostBudgetGateResult {
  let answer: HostBudgetAnswer;
  try {
    answer = JSON.parse(stdout) as HostBudgetAnswer;
  } catch {
    return { action: 'unchecked', reason: 'xt budget check returned unparseable output' };
  }
  if (!answer || answer.schema !== HOST_BUDGET_SCHEMA) {
    return { action: 'unchecked', reason: 'xt budget check answered with an unknown schema' };
  }
  if (answer.action === 'proceed') {
    return {
      action: 'proceed',
      overridden: answer.overridden === true,
      ...(typeof answer.message === 'string' && answer.message ? { note: answer.message } : {}),
    };
  }
  const failures = Array.isArray(answer.failures) ? answer.failures.map(describeFailure) : [];
  const readings = answer.readings && typeof answer.readings === 'object' ? JSON.stringify(answer.readings) : 'n/a';
  const lines = [
    `Host budget refuses ${subject}:`,
    ...failures.map((f) => `  - ${f.line}`),
    `  readings: ${readings}`,
    `  Thresholds live in the Core host budget config (\`xt budget check\` shows them). ${OVERRIDE_ADVICE}`,
  ];
  return { action: 'refuse', message: lines.join('\n'), reasons: failures.map((f) => f.reason) };
}

function timedOut(error: unknown): boolean {
  return error instanceof Error && /timed out/i.test(error.message);
}

/** The gate backed by the `xt` CLI. `run` is injectable so a test needs no `xt`. */
export function createXtHostBudgetGate(run: DispatcherRun = defaultDispatcherRun): HostBudgetGate {
  return async (input) => {
    const override = input.override?.trim();
    const args = [
      'budget', 'check', '--json', '--subject', input.subject,
      ...(input.issueRef ? ['--issue', input.issueRef] : []),
      ...(override ? ['--override', override] : []),
    ];
    let result;
    try {
      result = await run('xt', args, { cwd: input.cwd, env: input.env ?? process.env, timeoutMs: HOST_BUDGET_TIMEOUT_MS });
    } catch (error) {
      return { action: 'unchecked', reason: `xt budget check threw ${error instanceof Error ? error.name : 'an error'}` };
    }
    if (result.error) {
      if (timedOut(result.error)) {
        const seconds = HOST_BUDGET_TIMEOUT_MS / 1000;
        // Fails closed: a host too busy for `xt` to answer is the host the budget protects.
        if (override) {
          return { action: 'proceed', overridden: true, note: `xt budget check timed out after ${seconds} s; the override "${override}" was not recorded by xt` };
        }
        return {
          action: 'refuse',
          reasons: ['gate_timeout'],
          message: `Host budget refuses ${input.subject}:\n  - xt budget check did not answer within ${seconds} s; a host this busy is refused (the gate fails closed on a timeout)\n  ${OVERRIDE_ADVICE}`,
        };
      }
      return { action: 'unchecked', reason: `xt budget check could not run: ${result.error instanceof Error ? result.error.message : String(result.error)}` };
    }
    // Exit 1 is the gate's own refusal; its JSON is still on stdout. Anything else (an `xt`
    // without the `budget` command exits non-zero with usage on stderr) means the gate did not run.
    if (result.status !== 0 && result.status !== 1) return { action: 'unchecked', reason: `xt budget check exited ${result.status ?? 'without a status'}` };
    return interpretHostBudgetAnswer(result.stdout, input.subject);
  };
}

/** The `host_budget` field of a dispatch response, or undefined for a plain pass. */
export function hostBudgetOutcome(result: HostBudgetGateResult): HostBudgetOutcome | undefined {
  if (result.action === 'unchecked') {
    return { status: 'unchecked', detail: `${result.reason}; this dispatch was NOT checked against the host budget` };
  }
  if (result.action === 'proceed' && result.overridden) {
    return { status: 'overridden', detail: result.note ?? 'the host budget was overridden by the dispatcher' };
  }
  return undefined;
}
