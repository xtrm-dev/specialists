import { afterEach, describe, it, expect, vi } from 'vitest';

/** The native path must never spawn a subprocess: the gate is injected, `xt` is never run. */
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => {
      throw new Error(`native activation must not spawn a subprocess; got spawn(${String(args[0])})`);
    },
  };
});

const warned = vi.hoisted(() => [] as Array<{ tag: string; message: string }>);
vi.mock('../../../src/utils/runtime-diagnostics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/utils/runtime-diagnostics.js')>()),
  runtimeWarn: (tag: string, message: string) => { warned.push({ tag, message }); },
}));

import { NativeActivationHost, type ActivationForensicSink } from '../../../src/activation/native-host.js';
import { DispatchRejectedError } from '../../../src/activation/types.js';
import type { HostBudgetGate, HostBudgetGateResult } from '../../../src/activation/host-budget.js';
import { countInProcessActivations, type LiveAgentsReporter } from '../../../src/activation/live-agents-report.js';
import { createSpecialistDispatchTool } from '../../../src/tools/specialist/activation.tool.js';
import { testWorkItems } from '../../utils/test-work-items.js';
import { FAKE_AGENT_DIR, FakeResourceLoader } from '../../utils/pi-resource-loader-double.js';
import { tempDir } from '../../utils/temp-dir.js';
import type { PiAgentSessionLike, PiAgentSessionEvent, PiSdk } from '../../../src/activation/pi-sdk.js';

/**
 * CORE-2920 review of specialists#605: the dispatch under the host budget, driven through the REAL
 * host. Only the Pi SDK, the work boundary, the identity lookup, the gate and the live-agents
 * reporter are faked. The assertions are on what a caller sees (the returned handle, the tool
 * response, the refusal) and on what the host publishes (the reporter), not on a fake sink.
 */

interface FakeSession extends PiAgentSessionLike {
  disposed: boolean;
  prompts: string[];
  activeTools: string[];
  failNext: boolean;
  holdOpen: boolean;
}

/**
 * A reviewer turn that settles immediately, or fails on demand, or never returns while
 * `holdOpen` is set (a live reviewer the next dispatch must NOT duplicate).
 */
function fakeSession(): FakeSession {
  const listeners: Array<(e: PiAgentSessionEvent) => void> = [];
  const messages: unknown[] = [];
  const session: FakeSession = {
    sessionId: 'pi-sess-review-family',
    messages,
    isIdle: true,
    disposed: false,
    prompts: [],
    failNext: false,
    holdOpen: false,
    activeTools: ['read', 'grep'],
    async prompt(text: string) {
      session.prompts.push(text);
      listeners.forEach(l => l({ type: 'agent_start' }));
      if (session.holdOpen) return new Promise<never>(() => {});
      if (session.failNext) {
        messages.push({ role: 'assistant', content: '', stopReason: 'error', errorMessage: 'boom: provider refused' });
      } else {
        messages.push({ role: 'assistant', content: 'APPROVED — verdict posted at the dispatched head' });
      }
      listeners.forEach(l => l({ type: 'agent_end', willRetry: false }));
      listeners.forEach(l => l({ type: 'agent_settled' }));
    },
    async steer() {}, async followUp() {}, async abort() {},
    dispose() { session.disposed = true; },
    subscribe(l: (e: PiAgentSessionEvent) => void) {
      listeners.push(l);
      return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
    },
    getActiveToolNames: () => session.activeTools,
    setActiveToolsByName(names: string[]) { session.activeTools = names; },
    async waitForIdle() {},
  };
  return session as unknown as FakeSession;
}

function makeSdk(session: PiAgentSessionLike): PiSdk {
  return {
    createAgentSession: async (options?: Record<string, unknown>) => {
      // Model pi's hard filter: the session exposes exactly the tools it was named, so the
      // post-load verification passes for the same reason it does in production.
      if (Array.isArray(options?.tools)) session.getActiveToolNames = () => options!.tools as string[];
      return { session };
    },
    DefaultResourceLoader: FakeResourceLoader,
    getAgentDir: () => FAKE_AGENT_DIR,
    ModelRuntime: { create: async () => ({ hasConfiguredAuth: () => true }) },
    resolveModelScopeWithDiagnostics: () => ({
      scopedModels: [{ model: { id: 'test-model', provider: 'testprov' } }],
      diagnostics: [],
    }),
    defineTool: (d: unknown) => d,
    createEditTool: () => ({ name: 'edit', execute: async () => 'edited' }),
    createWriteTool: () => ({ name: 'write', execute: async () => 'written' }),
    createBashTool: () => ({ name: 'bash', execute: async () => 'ran' }),
    createPowerShellTool: () => ({ name: 'powershell', execute: async () => 'ran' }),
  } as unknown as PiSdk;
}


const CONTRACT = [
  'PROBLEM', 'Work to do.', '',
  'SUCCESS', 'Done.', '',
  'SCOPE', 'Here.', '',
  'NON_GOALS', 'None.', '',
  'CONSTRAINTS', 'None.', '',
  'VALIDATION', 'A check.', '',
  'OUTPUT', 'A result.', '',
  'SCRUTINY', 'LOW.',
].join('\n');

function workerSpec(model = 'testprov/test-model') {
  return {
    specialist: {
      metadata: { name: 'worker', version: '0.0.0-test', description: 'test', category: 'quality' },
      execution: { model, permission_required: 'READ_ONLY', response_format: 'markdown', output_type: 'review', bare: false },
      prompt: { system: 'You are the worker.', task_template: 'Do $bead_id' },
    },
  };
}

const PASS: HostBudgetGateResult = { action: 'proceed', overridden: false };

function newHost(gate: HostBudgetGate, opts: { model?: string; session?: FakeSession } = {}) {
  const names: string[] = [];
  const checked: string[] = [];
  const workItems = testWorkItems({ description: CONTRACT });
  const check = workItems.check.bind(workItems);
  workItems.check = ((...args: Parameters<typeof check>) => { checked.push('check'); return check(...args); }) as typeof workItems.check;
  const counts: number[] = [];
  const liveAgents: LiveAgentsReporter = { update: (n) => { counts.push(n); }, close: () => { counts.push(-1); } };
  const forensics: ActivationForensicSink = { emit(e) { names.push(e.name); } };
  const session = opts.session ?? fakeSession();
  const host = new NativeActivationHost({
    loader: { get: async () => workerSpec(opts.model) } as never,
    workItems,
    forensics,
    loadSdk: async () => makeSdk(session),
    cwd: tempDir('host-budget-dispatch-'),
    identityEnvRun: () => ({ status: 0, stdout: JSON.stringify({ env: {} }) }),
    hostBudget: gate,
    liveAgents,
  });
  return { host, names, checked, counts, session };
}

const dispatcherLookup = {
  env: { SUBSTRATE_HOLDER: 'sp-lead-1' },
  pid: 4242,
  run: () => ({ status: 0 as const, stdout: JSON.stringify({ name: 'lead', sessionId: 'lead-sess' }) }),
};

afterEach(() => { warned.length = 0; });

describe('dispatch under the host budget', () => {
  it('a plain pass dispatches, passes the subject and the Issue to the gate, and says nothing extra', async () => {
    const gate = vi.fn<HostBudgetGate>().mockResolvedValue(PASS);
    const { host } = newHost(gate);
    const handle = await host.start({ specialist: 'worker', issueRef: 'ISSUE-1' });
    await handle.result;
    expect(handle.hostBudget).toBeUndefined();
    expect(gate).toHaveBeenCalledWith(expect.objectContaining({ subject: 'specialist_dispatch worker', issueRef: 'ISSUE-1' }));
    expect(gate.mock.calls[0][0].override).toBeUndefined();
    expect(warned).toEqual([]);
  });

  it('a refusal comes back as host_budget_exceeded before the work check, with every reading', async () => {
    const gate = vi.fn<HostBudgetGate>().mockResolvedValue({
      action: 'refuse',
      reasons: ['load'],
      message: 'Host budget refuses specialist_dispatch worker:\n  - load (load1) is above the limit (reading 22.5, required <= 15)',
    });
    const { host, checked, names } = newHost(gate);
    const error = await host.start({ specialist: 'worker', issueRef: 'ISSUE-1' }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchRejectedError);
    expect((error as DispatchRejectedError).reason).toBe('host_budget_exceeded');
    expect(String((error as DispatchRejectedError).detail.note)).toContain('reading 22.5, required <= 15');
    expect(checked).toEqual([]);
    expect(names).toContain('activation_rejected');
    expect(host.list()).toHaveLength(0);
  });

  it('an unchecked gate is visible: handle.hostBudget, a runtime warning and the tool response', async () => {
    const gate = vi.fn<HostBudgetGate>().mockResolvedValue({ action: 'unchecked', reason: 'xt budget check could not run: spawn xt ENOENT' });
    const { host, names } = newHost(gate);
    const handle = await host.start({ specialist: 'worker', issueRef: 'ISSUE-1' });
    await handle.result;
    expect(handle.hostBudget).toEqual({
      status: 'unchecked',
      detail: 'xt budget check could not run: spawn xt ENOENT; this dispatch was NOT checked against the host budget',
    });
    expect(warned).toHaveLength(1);
    expect(warned[0].tag).toBe('host-budget');
    expect(warned[0].message).toContain('UNCHECKED');
    expect(names).toContain('host_budget_unchecked');

    const second = newHost(gate);
    const tool = createSpecialistDispatchTool(() => second.host, undefined, dispatcherLookup);
    const out = await tool.execute({ specialist: 'worker', issue_ref: 'ISSUE-1' }) as Record<string, unknown>;
    expect(out.status).toBe('dispatched');
    expect(out.host_budget).toMatchObject({ status: 'unchecked' });
    expect(String((out.host_budget as { detail: string }).detail)).toContain('NOT checked');
  });

  it('a per-dispatch override reaches the gate, is reported as overridden and is emitted', async () => {
    const gate = vi.fn<HostBudgetGate>().mockResolvedValue({ action: 'proceed', overridden: true, note: 'Host budget overridden for specialist_dispatch worker' });
    const { host, names } = newHost(gate);
    const handle = await host.start({ specialist: 'worker', issueRef: 'ISSUE-1', hostBudgetOverride: 'operator: urgent' });
    await handle.result;
    expect(gate.mock.calls[0][0].override).toBe('operator: urgent');
    expect(handle.hostBudget).toEqual({ status: 'overridden', detail: 'Host budget overridden for specialist_dispatch worker' });
    expect(names).toContain('host_budget_overridden');
    // The host's own durable record, for the case xt never ran (a timeout the dispatcher overrode).
    expect(warned).toHaveLength(1);
    expect(warned[0].message).toContain('OVERRIDDEN ("operator: urgent")');
  });

  it('the dispatch tool accepts host_budget_override and forwards it', async () => {
    const gate = vi.fn<HostBudgetGate>().mockResolvedValue({ action: 'proceed', overridden: true, note: 'n' });
    const { host } = newHost(gate);
    const tool = createSpecialistDispatchTool(() => host, undefined, dispatcherLookup);
    const out = await tool.execute({ specialist: 'worker', issue_ref: 'ISSUE-1', host_budget_override: '  operator: urgent  ' }) as Record<string, unknown>;
    expect(out.status).toBe('dispatched');
    expect(gate.mock.calls[0][0].override).toBe('operator: urgent');
    expect(out.host_budget).toMatchObject({ status: 'overridden' });
  });

  it('a refused dispatch through the tool is a structured rejection with the fix', async () => {
    const gate = vi.fn<HostBudgetGate>().mockResolvedValue({ action: 'refuse', reasons: ['agent_cap'], message: 'Host budget refuses specialist_dispatch worker:\n  - agent cap' });
    const { host } = newHost(gate);
    const tool = createSpecialistDispatchTool(() => host, undefined, dispatcherLookup);
    const out = await tool.execute({ specialist: 'worker', issue_ref: 'ISSUE-1' }) as Record<string, unknown>;
    expect(out.status).toBe('rejected');
    expect(String(out.reason)).toContain('host_budget_exceeded');
    expect(String(out.fix)).toContain('host_budget_override');
  });
});

describe('in-process activations are reported to the agent cap', () => {
  it('publishes the live count as activations start and settle, and drops it on stop', async () => {
    const { host, counts } = newHost(vi.fn<HostBudgetGate>().mockResolvedValue(PASS));
    expect(counts).toEqual([]);
    const first = await host.start({ specialist: 'worker', issueRef: 'ISSUE-1' });
    await first.result;
    expect(Math.max(...counts)).toBe(1);
    expect(counts.at(-1)).toBe(1); // settled, kept alive and resumable: still a live session
    await host.stop(first.activationId);
    expect(counts.at(-1)).toBe(0);
  });

  it('countInProcessActivations counts live sessions without a bridge child', () => {
    const snap = (state: string, resolvedModel: string) => ({ state, resolvedModel }) as never;
    expect(countInProcessActivations([
      snap('running', 'testprov/a'),
      snap('settled', 'testprov/a'),
      snap('waiting', 'testprov/b'),
      snap('needs_reply', 'testprov/b'),
      snap('running', 'claude-bridge/claude-opus-5-5'),
      snap('stopped', 'testprov/a'),
      snap('failed', 'testprov/a'),
    ])).toBe(4);
    expect(countInProcessActivations([])).toBe(0);
  });
});
