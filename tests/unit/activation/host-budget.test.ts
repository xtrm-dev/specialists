import { describe, it, expect, vi } from 'vitest';

import {
  HOST_BUDGET_SCHEMA,
  createXtHostBudgetGate,
  hostBudgetOutcome,
  interpretHostBudgetAnswer,
} from '../../../src/activation/host-budget.js';
import { FIX_BY_REASON, fixForRefusalReason } from '../../../src/activation/rejection.js';
import { dispatchReasonCode } from '../../../src/activation/control/server.js';

const refusal = {
  schema: HOST_BUDGET_SCHEMA,
  ok: false,
  action: 'refuse',
  overridden: false,
  failures: [
    { reason: 'load', reading: '22.5', threshold: '<= 15', message: 'load (load1) is above the limit' },
    { reason: 'agent_cap', reading: '19 live (pi=19)', threshold: '< 18 before a launch', message: 'agent cap: live agent processes; one more would pass the cap' },
  ],
  readings: { load1: 22.5, agentProcesses: 19 },
};
const open = { schema: HOST_BUDGET_SCHEMA, ok: true, action: 'proceed', overridden: false, failures: [], message: null };

describe('interpretHostBudgetAnswer', () => {
  it('turns a refusal into a message with every reading, limit and the override', () => {
    const result = interpretHostBudgetAnswer(JSON.stringify(refusal), 'specialist_dispatch executor');
    expect(result.action).toBe('refuse');
    if (result.action !== 'refuse') throw new Error('unreachable');
    expect(result.reasons).toEqual(['load', 'agent_cap']);
    expect(result.message).toContain('Host budget refuses specialist_dispatch executor');
    expect(result.message).toContain('load (load1) is above the limit (reading 22.5, required <= 15)');
    expect(result.message).toContain('(reading 19 live (pi=19), required < 18 before a launch)');
    expect(result.message).toContain('"load1":22.5');
    expect(result.message).toContain('host_budget_override="<reason>"');
    expect(result.message).toContain('--host-budget-override');
  });

  it('passes an open gate, and reports an override', () => {
    expect(interpretHostBudgetAnswer(JSON.stringify(open), 's')).toEqual({ action: 'proceed', overridden: false });
    const overridden = interpretHostBudgetAnswer(JSON.stringify({ ...open, overridden: true, message: 'Host budget overridden for s' }), 's');
    expect(overridden).toEqual({ action: 'proceed', overridden: true, note: 'Host budget overridden for s' });
  });

  it('reports unchecked, never a pass or a refusal, for output it does not understand', () => {
    expect(interpretHostBudgetAnswer('', 's').action).toBe('unchecked');
    expect(interpretHostBudgetAnswer('not json', 's').action).toBe('unchecked');
    expect(interpretHostBudgetAnswer(JSON.stringify({ schema: 'other' }), 's').action).toBe('unchecked');
  });
});

describe('createXtHostBudgetGate', () => {
  it('runs `xt budget check --json` with the subject and the issue', async () => {
    const run = vi.fn().mockResolvedValue({ status: 0, stdout: JSON.stringify(open) });
    const result = await createXtHostBudgetGate(run)({ subject: 'specialist_dispatch worker', issueRef: 'CORE-1', env: { A: '1' } });
    expect(result.action).toBe('proceed');
    expect(run).toHaveBeenCalledWith(
      'xt',
      ['budget', 'check', '--json', '--subject', 'specialist_dispatch worker', '--issue', 'CORE-1'],
      expect.objectContaining({ env: { A: '1' } }),
    );
  });

  it('reads the refusal JSON from an exit-1 answer', async () => {
    const run = vi.fn().mockResolvedValue({ status: 1, stdout: JSON.stringify(refusal) });
    expect((await createXtHostBudgetGate(run)({ subject: 's' })).action).toBe('refuse');
  });

  it.each([
    ['xt missing', { status: null, stdout: '', error: new Error('spawn xt ENOENT') }],
    ['xt without the budget command', { status: 1, stdout: '', stderr: "error: unknown command 'budget'" }],
    ['xt crashed', { status: 137, stdout: '' }],
  ])('is unchecked when %s', async (_name, result) => {
    const gate = createXtHostBudgetGate(vi.fn().mockResolvedValue(result));
    expect((await gate({ subject: 's' })).action).toBe('unchecked');
  });

  it('is unchecked when the run throws', async () => {
    const gate = createXtHostBudgetGate(vi.fn().mockRejectedValue(new TypeError('boom')));
    expect(await gate({ subject: 's' })).toEqual({ action: 'unchecked', reason: 'xt budget check threw TypeError' });
  });
});

describe('createXtHostBudgetGate: override and timeout', () => {
  it('passes a per-dispatch override to `xt budget check --override`', async () => {
    const run = vi.fn().mockResolvedValue({ status: 0, stdout: JSON.stringify({ ...open, overridden: true }) });
    const result = await createXtHostBudgetGate(run)({ subject: 's', override: '  operator: urgent  ' });
    expect(run.mock.calls[0][1]).toEqual(['budget', 'check', '--json', '--subject', 's', '--override', 'operator: urgent']);
    expect(result).toEqual({ action: 'proceed', overridden: true });
  });

  it('does not pass an empty override', async () => {
    const run = vi.fn().mockResolvedValue({ status: 0, stdout: JSON.stringify(open) });
    await createXtHostBudgetGate(run)({ subject: 's', override: '   ' });
    expect(run.mock.calls[0][1]).not.toContain('--override');
  });

  it('FAILS CLOSED when xt starts and does not answer in time', async () => {
    const run = vi.fn().mockResolvedValue({ status: null, stdout: '', error: new Error('timed out after 5000 ms') });
    const result = await createXtHostBudgetGate(run)({ subject: 'specialist_dispatch worker' });
    expect(result.action).toBe('refuse');
    if (result.action !== 'refuse') throw new Error('unreachable');
    expect(result.reasons).toEqual(['gate_timeout']);
    expect(result.message).toContain('did not answer within 5 s');
    expect(result.message).toContain('host_budget_override');
  });

  it('a timeout still yields to an explicit override, and says xt did not record it', async () => {
    const run = vi.fn().mockResolvedValue({ status: null, stdout: '', error: new Error('timed out after 5000 ms') });
    const result = await createXtHostBudgetGate(run)({ subject: 's', override: 'operator: urgent' });
    expect(result).toMatchObject({ action: 'proceed', overridden: true });
    expect(hostBudgetOutcome(result)?.detail).toContain('not recorded by xt');
  });

  it('other spawn errors are unchecked, not a timeout', async () => {
    const run = vi.fn().mockResolvedValue({ status: null, stdout: '', error: new Error('spawn xt ENOENT') });
    expect((await createXtHostBudgetGate(run)({ subject: 's' })).action).toBe('unchecked');
  });
});

describe('hostBudgetOutcome', () => {
  it('is absent for a plain pass and a refusal, and names unchecked and overridden', () => {
    expect(hostBudgetOutcome({ action: 'proceed', overridden: false })).toBeUndefined();
    expect(hostBudgetOutcome({ action: 'refuse', message: 'm', reasons: [] })).toBeUndefined();
    expect(hostBudgetOutcome({ action: 'unchecked', reason: 'xt missing' })).toEqual({
      status: 'unchecked',
      detail: 'xt missing; this dispatch was NOT checked against the host budget',
    });
    expect(hostBudgetOutcome({ action: 'proceed', overridden: true, note: 'n' })).toEqual({ status: 'overridden', detail: 'n' });
  });
});

describe('refusal reason wiring', () => {
  it('has a fix and a control code', () => {
    expect(FIX_BY_REASON.host_budget_exceeded).toContain('host_budget_override');
    expect(fixForRefusalReason('host_budget_exceeded')).toBeDefined();
    expect(dispatchReasonCode('host_budget_exceeded')).toBe('invalid_state');
  });
});
