/**
 * CORE-2920: the host budget gate at dispatch.
 *
 * `xt claude|pi|codex` refuse a launch the host cannot carry (memory pressure, available
 * memory, load, live agent processes). A specialist activation is a launch too, so the
 * dispatch runs the SAME gate through the same command, `xt budget check`: one set of
 * thresholds (Core's `~/.xtrm/config/host-budget.json`), one override record, one refusal text.
 * Nothing here restates a threshold.
 *
 * Fail-open only where the gate cannot run: `xt` missing, too old to know `budget`, timing out
 * or answering something other than the `xtrm.host-budget.v1` object. That case is reported as
 * `unchecked` and journaled as a forensic event, never as a pass. A host that answers and says
 * "refuse" always refuses.
 *
 * The operator override is `XTRM_HOST_BUDGET_OVERRIDE=<reason>` in the dispatching process's
 * environment; `xt budget check` records it in its audit log and in the Issue's Journal.
 */

import { defaultDispatcherRun, type DispatcherRun } from './dispatcher-identity.js';

export const HOST_BUDGET_SCHEMA = 'xtrm.host-budget.v1';
export const HOST_BUDGET_TIMEOUT_MS = 5_000;

export interface HostBudgetGateInput {
  /** What is about to start, e.g. `specialist_dispatch executor`. */
  subject: string;
  /** The Issue the dispatch is bound to, when known; the override decision is journaled there. */
  issueRef?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export type HostBudgetGateResult =
  | { action: 'proceed'; overridden: boolean; note?: string }
  | { action: 'refuse'; message: string; reasons: string[] }
  | { action: 'unchecked'; reason: string };

export type HostBudgetGate = (input: HostBudgetGateInput) => Promise<HostBudgetGateResult>;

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
    '  Thresholds live in the Core host budget config (`xt budget check` shows them). '
      + 'Retry when the host recovers, or reap an agent. Operator override, recorded in the audit log: '
      + 'set XTRM_HOST_BUDGET_OVERRIDE="<reason>" in the dispatching process.',
  ];
  return { action: 'refuse', message: lines.join('\n'), reasons: failures.map((f) => f.reason) };
}

/** The gate backed by the `xt` CLI. `run` is injectable so a test needs no `xt`. */
export function createXtHostBudgetGate(run: DispatcherRun = defaultDispatcherRun): HostBudgetGate {
  return async (input) => {
    const args = ['budget', 'check', '--json', '--subject', input.subject, ...(input.issueRef ? ['--issue', input.issueRef] : [])];
    let result;
    try {
      result = await run('xt', args, { cwd: input.cwd, env: input.env ?? process.env, timeoutMs: HOST_BUDGET_TIMEOUT_MS });
    } catch (error) {
      return { action: 'unchecked', reason: `xt budget check threw ${error instanceof Error ? error.name : 'an error'}` };
    }
    if (result.error) return { action: 'unchecked', reason: `xt budget check could not run: ${result.error instanceof Error ? result.error.message : String(result.error)}` };
    // Exit 1 is the gate's own refusal; its JSON is still on stdout. Anything else (an `xt`
    // without the `budget` command exits non-zero with usage on stderr) means the gate did not run.
    if (result.status !== 0 && result.status !== 1) return { action: 'unchecked', reason: `xt budget check exited ${result.status ?? 'without a status'}` };
    return interpretHostBudgetAnswer(result.stdout, input.subject);
  };
}
