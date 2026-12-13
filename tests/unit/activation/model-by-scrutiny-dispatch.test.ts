import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NativeActivationHost } from '../../../src/activation/native-host.js';
import { resetModelByScrutinyWarnings } from '../../../src/specialist/model-by-scrutiny.js';
import { resetRuntimeDiagnosticsSink, setRuntimeDiagnosticsSink } from '../../../src/utils/runtime-diagnostics.js';
import { FAKE_AGENT_DIR, FakeResourceLoader } from '../../utils/pi-resource-loader-double.js';
import { testWorkItems } from '../../utils/test-work-items.js';
import type { PiAgentSessionEvent, PiAgentSessionLike, PiSdk } from '../../../src/activation/pi-sdk.js';
import type { SpecialistWorkItemBoundary } from '../../../src/activation/workitem-store.js';

/**
 * SPECIALISTS-4542: a dispatch that names an Issue picks the model from the spec's
 * `execution.model_by_scrutiny` and the PINNED revision's SCRUTINY; an explicit override wins and
 * is journaled as a `decision`.
 */

const FLASH = 'testprov/flash-model';
const SONNET = 'testprov/sonnet-model';
const TABLE = { LOW: FLASH, MEDIUM: FLASH, HIGH: SONNET, CRITICAL: SONNET };

const DESCRIPTION = [
  'PROBLEM', 'p', '', 'SUCCESS', 's', '', 'SCOPE', 'x', '', 'NON_GOALS', 'n', '',
  'CONSTRAINTS', 'c', '', 'VALIDATION', 'v', '', 'OUTPUT', 'o',
].join('\n');

function fakeSession(stopReason?: string): PiAgentSessionLike {
  const listeners: Array<(e: PiAgentSessionEvent) => void> = [];
  const messages: unknown[] = [];
  const session = {
    sessionId: 'pi-sess-scrutiny',
    messages,
    isIdle: true,
    activeTools: ['read', 'grep'],
    async prompt() {
      listeners.forEach((l) => l({ type: 'agent_start' }));
      messages.push({ role: 'assistant', content: 'done', ...(stopReason ? { stopReason } : {}) });
      listeners.forEach((l) => l({ type: 'agent_end', willRetry: false }));
      listeners.forEach((l) => l({ type: 'agent_settled' }));
    },
    async steer() {}, async followUp() {}, async abort() {},
    dispose() {},
    subscribe(l: (e: PiAgentSessionEvent) => void) {
      listeners.push(l);
      return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
    },
    getActiveToolNames: () => session.activeTools,
    setActiveToolsByName(names: string[]) { session.activeTools = names; },
    async waitForIdle() {},
  };
  return session as unknown as PiAgentSessionLike;
}

const KNOWN_MODELS = [FLASH, SONNET, 'testprov/override-model', 'testprov/spec-model'];

function makeSdk(failFirst = false): PiSdk {
  let created = 0;
  return {
    createAgentSession: async (options?: Record<string, unknown>) => {
      created += 1;
      const session = fakeSession(failFirst && created === 1 ? 'error' : undefined);
      if (Array.isArray(options?.tools)) session.getActiveToolNames = () => options!.tools as string[];
      return { session };
    },
    DefaultResourceLoader: FakeResourceLoader,
    getAgentDir: () => FAKE_AGENT_DIR,
    ModelRuntime: { create: async () => ({ hasConfiguredAuth: () => true }) },
    resolveModelScopeWithDiagnostics: (patterns: string[]) => ({
      scopedModels: KNOWN_MODELS
        .filter((m) => patterns.includes(m))
        .map((m) => ({ model: { id: m.split('/')[1], provider: m.split('/')[0] } })),
      diagnostics: [],
    }),
    defineTool: (d: unknown) => d,
    createEditTool: () => ({ name: 'edit', execute: async () => 'edited' }),
    createWriteTool: () => ({ name: 'write', execute: async () => 'written' }),
    createBashTool: () => ({ name: 'bash', execute: async () => 'ran' }),
    createPowerShellTool: () => ({ name: 'powershell', execute: async () => 'ran' }),
  } as unknown as PiSdk;
}

interface Journaled { ref: string; kind: string; summary?: string }

function setup(options: {
  table?: Record<string, string> | undefined;
  scrutiny?: unknown;
  journalThrows?: boolean;
  failFirst?: boolean;
  fallbackModels?: string[];
  /** `bind` throws, as a Substrate dispatch gate that refuses the binding does. */
  bindThrows?: boolean;
  /** The context hash the prompt is rendered from; the test double's binding pins 'context-test'. */
  renderedContextHash?: string;
}) {
  const journal: Journaled[] = [];
  const base = testWorkItems({ description: DESCRIPTION });
  const workItems: SpecialistWorkItemBoundary = {
    ...base,
    view: async (ref) => {
      const view = await base.view(ref);
      const contract = { ...(view.contract as object), ...(options.scrutiny === undefined ? {} : { scrutiny: options.scrutiny }) };
      return { ...view, contract };
    },
    ...(options.bindThrows ? { bind: () => { throw new Error('substrate refused the binding'); } } : {}),
    ...(options.renderedContextHash ? { resolvedContext: async () => ({ hash: options.renderedContextHash!, entries: [] }) } : {}),
    journal: async (ref, kind, opts) => {
      if (options.journalThrows) throw new Error('journal down');
      journal.push({ ref, kind, summary: opts?.summary });
    },
  };
  const host = new NativeActivationHost({
    workItems,
    loader: {
      get: async () => ({
        specialist: {
          metadata: { name: 'worker', version: '1.0.0', description: 'd', category: 'c' },
          execution: {
            model: 'testprov/spec-model',
            ...(options.fallbackModels ? { fallback_models: options.fallbackModels } : {}),
            ...(options.table ? { model_by_scrutiny: options.table } : {}),
            permission_required: 'READ_ONLY',
            response_format: 'text',
            output_type: 'research',
            bare: false,
          },
          prompt: { system: 'You are the worker.', task_template: 'Do: $bead_id' },
        },
      }),
    } as never,
    loadSdk: async () => makeSdk(options.failFirst),
    identityEnvRun: () => ({ status: 0, stdout: JSON.stringify({ env: { XTRM_ROLE: 'worker' } }) }),
    cwd: process.cwd(),
  });
  // The host constructor installs its own file sink; take the sink over once it is built.
  setRuntimeDiagnosticsSink((line: string) => { if (line.startsWith('[WARN]')) warnings.push(line); });
  return { host, journal };
}

async function dispatch(host: NativeActivationHost, modelOverride?: string) {
  const handle = await host.start({
    specialist: 'worker',
    issueRef: 'ISSUE-1',
    requestedByParticipantId: 'coordinator',
    ...(modelOverride ? { modelOverride } : {}),
  });
  await handle.result;
  return host.inspect(handle.activationId)!;
}

let warnings: string[] = [];
beforeEach(() => {
  resetModelByScrutinyWarnings();
  warnings = [];
});
afterEach(() => resetRuntimeDiagnosticsSink());

describe('model_by_scrutiny on dispatch (SPECIALISTS-4542)', () => {
  it('runs a HIGH Issue on the Sonnet entry and a LOW Issue on the flash entry', async () => {
    const high = await dispatch(setup({ table: TABLE, scrutiny: 'HIGH' }).host);
    const low = await dispatch(setup({ table: TABLE, scrutiny: 'LOW' }).host);

    expect(high.requestedModel).toBe(SONNET);
    expect(high.resolvedModel).toBe(SONNET);
    expect(low.requestedModel).toBe(FLASH);
    expect(low.resolvedModel).toBe(FLASH);
    // The spec model stays the "configured" model, so the record shows the table acted.
    expect(high.configuredModel).toBe('testprov/spec-model');
    expect(high.modelOverride).toBe(false);
  });

  it.each([['MEDIUM', FLASH], ['CRITICAL', SONNET]])('maps %s', async (level, model) => {
    const snap = await dispatch(setup({ table: TABLE, scrutiny: level }).host);
    expect(snap.resolvedModel).toBe(model);
  });

  it('keeps the spec model when the spec has no table', async () => {
    const snap = await dispatch(setup({ table: undefined, scrutiny: 'HIGH' }).host);
    expect(snap.resolvedModel).toBe('testprov/spec-model');
    expect(warnings).toEqual([]);
  });

  it('keeps the spec model and warns once when the scrutiny is unreadable', async () => {
    const first = await dispatch(setup({ table: TABLE, scrutiny: undefined }).host);
    const second = await dispatch(setup({ table: TABLE, scrutiny: undefined }).host);
    expect(first.resolvedModel).toBe('testprov/spec-model');
    expect(second.resolvedModel).toBe('testprov/spec-model');
    expect(warnings.filter((w) => w.includes('model_by_scrutiny'))).toHaveLength(1);
  });

  it('keeps the spec model when the table has no entry for the level', async () => {
    const snap = await dispatch(setup({ table: { HIGH: SONNET }, scrutiny: 'LOW' }).host);
    expect(snap.resolvedModel).toBe('testprov/spec-model');
  });

  it('lets an explicit override win and journals exactly one decision naming it', async () => {
    const { host, journal } = setup({ table: TABLE, scrutiny: 'HIGH' });
    const snap = await dispatch(host, 'testprov/override-model');

    expect(snap.resolvedModel).toBe('testprov/override-model');
    expect(snap.modelOverride).toBe(true);
    const decisions = journal.filter((entry) => entry.kind === 'decision');
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.ref).toBe('ISSUE-1');
    expect(decisions[0]!.summary).toContain('testprov/override-model');
    expect(decisions[0]!.summary).toContain(`not ${SONNET} (HIGH model_by_scrutiny pick)`);
  });

  it('journals the decision for an override on a spec without a table too', async () => {
    const { host, journal } = setup({ table: undefined, scrutiny: 'HIGH' });
    await dispatch(host, 'testprov/override-model');
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(1);
  });

  it('writes no decision entry when no override is given', async () => {
    const { host, journal } = setup({ table: TABLE, scrutiny: 'HIGH' });
    await dispatch(host);
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(0);
  });

  it('never blocks the dispatch when the decision cannot be journaled', async () => {
    const { host } = setup({ table: TABLE, scrutiny: 'HIGH', journalThrows: true });
    const snap = await dispatch(host, 'testprov/override-model');
    expect(snap.resolvedModel).toBe('testprov/override-model');
    expect(warnings.some((w) => w.includes('could not journal'))).toBe(true);
  });

  it('journals a decision for an override given on retry', async () => {
    const { host, journal } = setup({ table: TABLE, scrutiny: 'HIGH', failFirst: true });
    const first = await host.start({ specialist: 'worker', issueRef: 'ISSUE-1', requestedByParticipantId: 'coordinator' });
    await first.result;
    expect(host.inspect(first.activationId)!.state).toBe('failed');
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(0);

    const retried = await host.retry(first.activationId, { modelOverride: 'testprov/override-model' });
    await retried.result;

    const decisions = journal.filter((entry) => entry.kind === 'decision');
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.summary).toContain('(retry)');
    expect(decisions[0]!.summary).toContain('testprov/override-model');
    // It names the model the override replaced (the HIGH table pick), not the spec model.
    expect(decisions[0]!.summary).toContain(`not ${SONNET}`);
    expect(decisions[0]!.summary).not.toContain('testprov/spec-model');
  });

  // Review findings on PR #604 (SPECIALISTS-4542).

  it('writes NO decision for an override dispatch that is then refused (model_unavailable)', async () => {
    const { host, journal } = setup({ table: TABLE, scrutiny: 'HIGH' });
    await expect(host.start({
      specialist: 'worker', issueRef: 'ISSUE-1', requestedByParticipantId: 'coordinator',
      modelOverride: 'testprov/nope',
    })).rejects.toMatchObject({ reason: 'model_unavailable' });
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(0);
  });

  it('writes NO decision for an override dispatch refused by an invalid thinking override', async () => {
    const { host, journal } = setup({ table: TABLE, scrutiny: 'HIGH' });
    await expect(host.start({
      specialist: 'worker', issueRef: 'ISSUE-1', requestedByParticipantId: 'coordinator',
      modelOverride: 'testprov/override-model', thinkingOverride: 'bogus',
    })).rejects.toMatchObject({ reason: 'invalid_thinking_override' });
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(0);
  });

  it('refuses a table model that is unavailable when no fallback exists, and writes no decision', async () => {
    const { host, journal } = setup({ table: { HIGH: 'testprov/not-installed' }, scrutiny: 'HIGH' });
    await expect(host.start({
      specialist: 'worker', issueRef: 'ISSUE-1', requestedByParticipantId: 'coordinator',
    })).rejects.toMatchObject({ reason: 'model_unavailable' });
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(0);
  });

  it('walks fallback_models when the table model is unavailable', async () => {
    const { host } = setup({
      table: { HIGH: 'testprov/not-installed' }, scrutiny: 'HIGH', fallbackModels: [FLASH],
    });
    const snap = await dispatch(host);
    expect(snap.requestedModel).toBe('testprov/not-installed');
    expect(snap.resolvedModel).toBe(FLASH);
  });

  it('records the table decision on activation_admitted', async () => {
    const events: Array<{ name: string; payload?: Record<string, unknown> }> = [];
    const { host } = setup({ table: TABLE, scrutiny: 'HIGH' });
    (host as unknown as { forensics: { emit: (e: { name: string; payload?: Record<string, unknown> }) => void } })
      .forensics.emit = (e) => { events.push(e); };
    await dispatch(host);
    const admitted = events.find((e) => e.name === 'activation_admitted');
    expect(admitted?.payload?.model_by_scrutiny).toBe('HIGH');
    expect(admitted?.payload?.model_by_scrutiny_fallback).toBeNull();

    events.length = 0;
    const unreadable = setup({ table: TABLE, scrutiny: undefined });
    (unreadable.host as unknown as { forensics: { emit: (e: { name: string; payload?: Record<string, unknown> }) => void } })
      .forensics.emit = (e) => { events.push(e); };
    await dispatch(unreadable.host);
    const fallback = events.find((e) => e.name === 'activation_admitted');
    expect(fallback?.payload?.model_by_scrutiny).toBeNull();
    expect(fallback?.payload?.model_by_scrutiny_fallback).toBe('scrutiny_unreadable');
  });

  it('a retry without an override keeps the table model', async () => {
    const { host } = setup({ table: TABLE, scrutiny: 'HIGH', failFirst: true });
    const first = await host.start({ specialist: 'worker', issueRef: 'ISSUE-1', requestedByParticipantId: 'coordinator' });
    await first.result;
    const retried = await host.retry(first.activationId);
    await retried.result;
    const snap = host.inspect(first.activationId)!;
    expect(snap.requestedModel).toBe(SONNET);
    expect(snap.resolvedModel).toBe(SONNET);
  });

  // Re-review of PR #604: refusals AFTER activation_admitted must not leave a decision either.
  const OVERRIDE_REQUEST = {
    specialist: 'worker', issueRef: 'ISSUE-1', requestedByParticipantId: 'coordinator',
    modelOverride: 'testprov/override-model',
  } as const;

  it('writes NO decision when the override dispatch is refused at the binding (issue_binding_failed)', async () => {
    const { host, journal } = setup({ table: TABLE, scrutiny: 'HIGH', bindThrows: true });
    await expect(host.start({ ...OVERRIDE_REQUEST })).rejects.toMatchObject({ reason: 'issue_binding_failed' });
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(0);
  });

  it('writes NO decision when the override dispatch is refused for a changed context (context_changed)', async () => {
    const { host, journal } = setup({ table: TABLE, scrutiny: 'HIGH', renderedContextHash: 'stale-hash' });
    await expect(host.start({ ...OVERRIDE_REQUEST })).rejects.toMatchObject({ reason: 'context_changed' });
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(0);
  });

  it('still writes exactly one decision when the same override dispatch is admitted', async () => {
    const { host, journal } = setup({ table: TABLE, scrutiny: 'HIGH', renderedContextHash: 'context-test' });
    const handle = await host.start({ ...OVERRIDE_REQUEST });
    await handle.result;
    expect(journal.filter((entry) => entry.kind === 'decision')).toHaveLength(1);
  });
});
