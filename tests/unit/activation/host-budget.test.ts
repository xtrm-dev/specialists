import { describe, it, expect, vi } from 'vitest';

import {
  HOST_BUDGET_SCHEMA,
  createXtHostBudgetGate,
  interpretHostBudgetAnswer,
} from '../../../src/activation/host-budget.js';
import { NativeActivationHost, type ActivationForensicSink } from '../../../src/activation/native-host.js';
import { DispatchRejectedError } from '../../../src/activation/types.js';
import { FIX_BY_REASON, fixForRefusalReason } from '../../../src/activation/rejection.js';
import { dispatchReasonCode } from '../../../src/activation/control/server.js';
import { testWorkItems } from '../../utils/test-work-items.js';
import { tempDir } from '../../utils/temp-dir.js';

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
    expect(result.message).toContain('XTRM_HOST_BUDGET_OVERRIDE');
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

describe('refusal reason wiring', () => {
  it('has a fix and a control code', () => {
    expect(FIX_BY_REASON.host_budget_exceeded).toContain('XTRM_HOST_BUDGET_OVERRIDE');
    expect(fixForRefusalReason('host_budget_exceeded')).toBeDefined();
    expect(dispatchReasonCode('host_budget_exceeded')).toBe('invalid_state');
  });
});

function workerSpec() {
  return {
    specialist: {
      metadata: { name: 'worker', version: '0.0.0-test', description: 'test', category: 'quality' },
      execution: { model: 'testprov/test-model', permission_required: 'READ_ONLY', response_format: 'markdown', output_type: 'review', bare: false },
      prompt: { system: 'You are the worker.', task_template: 'Do $bead_id' },
    },
  };
}

function hostWith(hostBudget: Parameters<typeof Object>[0], names: string[], claimed: string[] = []) {
  const workItems = testWorkItems({});
  const check = workItems.check.bind(workItems);
  workItems.check = ((...args: Parameters<typeof check>) => { claimed.push('check'); return check(...args); }) as typeof workItems.check;
  const forensics: ActivationForensicSink = { emit(e) { names.push(e.name); } };
  return new NativeActivationHost({
    loader: { get: async () => workerSpec() } as never,
    workItems,
    forensics,
    cwd: tempDir('host-budget-ws-'),
    identityEnvRun: () => ({ status: 0, stdout: JSON.stringify({ env: {} }) }),
    hostBudget: hostBudget as never,
  });
}

describe('dispatch under the host budget', () => {
  it('refuses with host_budget_exceeded before the work check, any session or workspace exists', async () => {
    const names: string[] = [];
    const claimed: string[] = [];
    const gate = vi.fn().mockResolvedValue({ action: 'refuse', message: 'Host budget refuses specialist_dispatch worker:\n  - load (load1) is above the limit (reading 22.5, required <= 15)', reasons: ['load'] });
    const host = hostWith(gate, names, claimed);
    const error = await host.start({ specialist: 'worker', issueRef: 'ISSUE-1' }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchRejectedError);
    expect((error as DispatchRejectedError).reason).toBe('host_budget_exceeded');
    expect(String((error as DispatchRejectedError).detail.note)).toContain('reading 22.5, required <= 15');
    expect(gate).toHaveBeenCalledWith(expect.objectContaining({ subject: 'specialist_dispatch worker', issueRef: 'ISSUE-1' }));
    expect(names).toContain('activation_rejected');
    expect(names).not.toContain('activation_admitted');
    expect(claimed).toEqual([]);
    expect(host.list()).toHaveLength(0);
  });

  it('records an unchecked gate as a forensic event and does not refuse on it', async () => {
    const names: string[] = [];
    const host = hostWith(vi.fn().mockResolvedValue({ action: 'unchecked', reason: 'xt missing' }), names);
    // Dispatch continues past the gate; it may fail later for reasons of this stub (no Pi SDK).
    await host.start({ specialist: 'worker', issueRef: 'ISSUE-1' }).catch((e: unknown) => {
      expect((e as DispatchRejectedError).reason).not.toBe('host_budget_exceeded');
    });
    expect(names).toContain('host_budget_unchecked');
  });
});
