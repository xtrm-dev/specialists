import { describe, expect, it, vi } from 'vitest';

import { HOST_BUDGET_CHECKED_ENV, gateRunOnHostBudget } from '../../../src/cli/run.js';
import type { HostBudgetGate } from '../../../src/activation/host-budget.js';

/** CORE-2920 review of specialists#605: `sp run` is a launch path too and runs the same gate. */
describe('sp run host budget gate', () => {
  const args = { name: 'executor', beadId: 'CORE-1' };
  const say = () => { const lines: string[] = []; return { lines, stderr: (t: string) => { lines.push(t); } }; };

  it('refuses with the gate message and exit 1', async () => {
    const gate = vi.fn<HostBudgetGate>().mockResolvedValue({ action: 'refuse', reasons: ['load'], message: 'Host budget refuses sp run executor:\n  - load' });
    const out = say();
    expect(await gateRunOnHostBudget(args, { gate, env: {}, stderr: out.stderr })).toBe(1);
    expect(out.lines.join('')).toContain('Host budget refuses sp run executor');
    expect(gate).toHaveBeenCalledWith(expect.objectContaining({ subject: 'sp run executor', issueRef: 'CORE-1', env: {} }));
  });

  it('goes on after a pass and says nothing', async () => {
    const out = say();
    expect(await gateRunOnHostBudget(args, { gate: async () => ({ action: 'proceed', overridden: false }), env: {}, stderr: out.stderr })).toBeNull();
    expect(out.lines).toEqual([]);
  });

  it('forwards --host-budget-override and reports an override', async () => {
    const gate = vi.fn<HostBudgetGate>().mockResolvedValue({ action: 'proceed', overridden: true, note: 'overridden' });
    const out = say();
    expect(await gateRunOnHostBudget({ ...args, hostBudgetOverride: 'operator: urgent' }, { gate, env: {}, stderr: out.stderr })).toBeNull();
    expect(gate.mock.calls[0][0].override).toBe('operator: urgent');
    expect(out.lines.join('')).toContain('Host budget overridden for sp run executor');
  });

  it('an unchecked gate goes on, loudly', async () => {
    const out = say();
    const gate: HostBudgetGate = async () => ({ action: 'unchecked', reason: 'xt missing' });
    expect(await gateRunOnHostBudget(args, { gate, env: {}, stderr: out.stderr })).toBeNull();
    expect(out.lines.join('')).toContain('Warning: host budget gate did not run: xt missing');
    expect(out.lines.join('')).toContain('NOT checked');
  });

  it('a detached child of a --background run does not run the gate a second time, says so, and consumes the marker', async () => {
    const gate = vi.fn<HostBudgetGate>();
    const env: NodeJS.ProcessEnv = { [HOST_BUDGET_CHECKED_ENV]: '1' };
    const out = say();
    expect(await gateRunOnHostBudget(args, { gate, env, stderr: out.stderr })).toBeNull();
    expect(gate).not.toHaveBeenCalled();
    expect(out.lines.join('')).toContain('was gated by its --background parent');
    // Consumed: a process started under this child no longer inherits the skip.
    expect(env[HOST_BUDGET_CHECKED_ENV]).toBeUndefined();
    expect(await gateRunOnHostBudget(args, { gate: async () => ({ action: 'refuse', reasons: [], message: 'refused' }), env, stderr: out.stderr })).toBe(1);
  });
});
