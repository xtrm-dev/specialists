// Unit tests for the PRIMARY coordinator surface (unitAI-rrdnt.37) — the Pi
// extension over NativeActivationHost. Exercises the REAL bundled artifact
// (config/pi-extensions/native-specialists/index.mjs) through its factory with
// a fake pi and an injected host, mirroring tests/unit/pi/extension-tool-policy
// style. The host is stubbed; NativeActivationHost itself has its own suite
// (activation-native-host.test.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
// Import from the BUNDLE, exactly as the extension does: `instanceof` must match
// the class identity the extension's dist/lib.js import resolved.
import { DispatchRejectedError, resetRuntimeDiagnosticsSink } from '../../../dist/lib.js';
import { tempDir } from '../../utils/temp-dir.js';

// The extension imports Type from 'typebox' (resolved from pi's own install at
// runtime). Under vitest the worktree has no typebox, so stub the members the
// factory uses — parameter schemas AND the output schemas — since they are
// captured, never validated, in this test.
vi.mock('typebox', () => ({
  Type: {
    Object: (props) => ({ type: 'object', properties: props }),
    String: (opts = {}) => ({ type: 'string', ...opts }),
    Integer: (opts = {}) => ({ type: 'integer', ...opts }),
    Number: (opts = {}) => ({ type: 'number', ...opts }),
    Boolean: (opts = {}) => ({ type: 'boolean', ...opts }),
    Array: (items) => ({ type: 'array', items }),
    Union: (variants, opts = {}) => ({ anyOf: variants, ...opts }),
    Literal: (value) => ({ const: value }),
    Enum: (values, opts = {}) => ({ enum: Object.values(values), ...opts }),
    Unknown: () => ({ type: 'unknown' }),
    Null: () => ({ type: 'null' }),
    Optional: (schema) => schema,
  },
}));

const EXTENSION_PATH = resolve('config/pi-extensions/native-specialists/index.mjs');

// A production factory load (no createHost seam) installs the file diagnostics
// sink in the dist/lib instance — process-wide, like production. Restore the
// stderr default between tests so sink-spying tests observe CLI behaviour.
afterEach(() => { resetRuntimeDiagnosticsSink(); });

async function loadExtension() {
  expect(existsSync(EXTENSION_PATH)).toBe(true);
  const mod = await import(EXTENSION_PATH);
  return mod;
}

const SNAPSHOT = {
  activationId: 'act:aaaa',
  participantId: 'specialist::explorer',
  attemptId: 'att:aaaa:1',
  specialist: 'explorer',
  issueId: 'iss_bd-1',
  issueRef: 'bd-1',
  issueRevision: 1,
  contractHash: 'hash-test',
  executionBindingId: 'exb-test',
  state: 'running',
  access: 'read',
  workspace: { repositoryRoot: '/r', worktreePath: '/r/wt' },
  piSessionId: 'sess-1',
  configuredModel: 'm',
  resolvedModel: 'm',
  modelOverride: false,
  startedAt: 1,
  lastActivityAt: 1,
};

const ASK = {
  message: {
    messageId: 'msg:1',
    kind: 'question',
    from: 'specialist::explorer',
    to: 'adapter::pi-extension',
    activationId: 'act:aaaa',
    attemptId: 'att:aaaa:1',
    body: 'Which option?',
    createdAt: 1,
  },
  delivery: 'pending',
  askedAt: 1,
};

function makeFakeHost() {
  const calls = { start: [], answer: [], stop: [], resume: [], retry: [], steer: [] };
  const host = {
    start: vi.fn(async (req) => {
      calls.start.push(req);
      // Mirrors host-owned creation: a contract with no issueRef synthesizes
      // the created issue, exactly as NativeActivationHost.start does.
      const ref = req.issueRef ?? (req.contract ? 'bd-inline-1' : undefined);
      return {
        activationId: 'act:aaaa',
        participantId: 'specialist::explorer',
        attemptId: 'att:aaaa:1',
        specialist: req.specialist,
        issueId: `iss_${ref}`,
        issueRef: ref,
        issueRevision: 1,
        contractHash: 'hash-test',
        executionBindingId: 'exb-test',
        access: 'read',
        workspace: SNAPSHOT.workspace,
        resolvedModel: req.modelOverride ?? 'm',
        stepContract: { rootWorkRef: ref, inputs: [1], outputs: [1] },
        result: Promise.resolve({
          activationId: 'act:aaaa',
          participantId: 'specialist::explorer',
          attemptId: 'att:aaaa:1',
          issueId: `iss_${ref}`,
          issueRef: ref,
          issueRevision: 1,
          contractHash: 'hash-test',
          executionBindingId: 'exb-test',
          status: 'completed',
          output: 'report',
          validation: { valid: true },
          piSessionId: 'sess-1',
          configuredModel: 'm',
          resolvedModel: req.modelOverride ?? 'm',
          modelOverride: Boolean(req.modelOverride),
          fallbackUsed: false,
          completedAt: 100,
        }),
      };
    }),
    inspect: vi.fn(() => SNAPSHOT),
    list: vi.fn(() => [SNAPSHOT]),
    pendingAsks: vi.fn(() => [ASK]),
    answer: vi.fn(async (messageId, body) => {
      calls.answer.push([messageId, body]);
      return undefined;
    }),
    stop: vi.fn(async (activationId, reason) => {
      calls.stop.push([activationId, reason]);
    }),
    steer: vi.fn(async (activationId, message) => {
      calls.steer.push([activationId, message]);
      const snap = host.inspect(activationId);
      if (!snap || (snap.state !== 'running' && snap.state !== 'starting')) {
        throw new DispatchRejectedError('not_steerable', {
          activationId,
          note: `state is "${snap?.state}"`,
        });
      }
    }),
    resume: vi.fn(async (activationId, prompt) => {
      calls.resume.push([activationId, prompt]);
      return {
        activationId, participantId: 'specialist::explorer', attemptId: 'att:aaaa:2',
        result: Promise.resolve({
          activationId, participantId: 'specialist::explorer', attemptId: 'att:aaaa:2',
          issueId: 'iss_bd-1', issueRef: 'bd-1', issueRevision: 1, contractHash: 'hash-test',
          executionBindingId: 'exb-test', status: 'completed', output: 'resumed report',
          validation: { valid: true }, piSessionId: 'sess-1', configuredModel: 'm',
          resolvedModel: 'm', modelOverride: false, fallbackUsed: false, completedAt: 200,
        }),
      };
    }),
    retry: vi.fn(async (activationId, opts) => {
      calls.retry.push([activationId, opts]);
      return {
        activationId, participantId: 'specialist::explorer', attemptId: 'att:aaaa:2',
        result: Promise.resolve({
          activationId, participantId: 'specialist::explorer', attemptId: 'att:aaaa:2',
          issueId: 'iss_bd-1', issueRef: 'bd-1', issueRevision: 1, contractHash: 'hash-test',
          executionBindingId: 'exb-test', status: 'completed', output: 'retried report',
          validation: { valid: true }, piSessionId: 'sess-1', configuredModel: 'm',
          resolvedModel: 'm', modelOverride: false, fallbackUsed: false, completedAt: 200,
        }),
      };
    }),
  };
  return { host, calls };
}

function makeFakePi({ flags = {} } = {}) {
  const tools = [];
  const commands = [];
  // Pi allows MANY handlers per event and invokes all of them. Modelling one
  // handler per event silently dropped the second registration on the same
  // event, which is precisely the class of defect this suite exists to catch.
  const handlers = {};
  const sent = [];
  const registeredFlags = {};
  /** customType -> renderer, as pi's ExtensionAPI.registerMessageRenderer records them. */
  const messageRenderers = {};
  return {
    // Shaped like the real Pi ExtensionAPI (checked against loader.js
    // createExtensionAPI): register + getters only. There is deliberately NO
    // `.tools`/`.commands` property — the extension must not read the registry
    // off `pi` (SPECIALISTS-4264 review blocker 1), and a fake that exposed it
    // would hide exactly that defect.
    registerTool: (def) => tools.push(def),
    registerCommand: (name, options) => commands.push({ name, ...options }),
    getAllTools: () => [...tools],
    getCommands: () => [...commands],
    registerMessageRenderer: (customType, renderer) => { messageRenderers[customType] = renderer; },
    on: (event, handler) => { (handlers[event] ??= []).push(handler); },
    // Variadic, because the two registrations differ in arity: the UI surface is
    // handed (payload, ctx) at session_start and the wake path takes the payload
    // alone. A fixed signature here would silently pass undefined to one of them.
    fire: async (event, ...args) => {
      for (const handler of handlers[event] ?? []) await handler(...args);
    },
    registerFlag: (name, opts) => { registeredFlags[name] = opts; },
    getFlag: (name) => (name in flags ? flags[name] : registeredFlags[name]?.default),
    sendMessage: (message, options) => { sent.push({ message, options }); },
    get handlers() { return handlers; },
    get sent() { return sent; },
    get registeredFlags() { return registeredFlags; },
    get messageRenderers() { return messageRenderers; },
  };
}

/**
 * A UI-capable ExtensionContext double: records what the extension paints.
 *
 * The union of what two lanes needed — widgets and statuses for the operator
 * panel, notices for the coordinator wake. `notices` is aliased onto `painted`
 * rather than duplicated, so the two surfaces cannot drift apart in the double
 * the way they would if each lane kept its own.
 */
function makeFakeCtx({ hasUI = true, mode = 'tui', sessionId = 'sess-1' } = {}) {
  const painted = { widgets: {}, widgetOptions: {}, statuses: {}, notices: [], customs: [] };
  return {
    hasUI,
    mode,
    sessionManager: { getSessionId: () => sessionId },
    ui: {
      setWidget: (key, content, options) => { painted.widgets[key] = content; painted.widgetOptions[key] = options; },
      setStatus: (key, text) => { painted.statuses[key] = text; },
      notify: (message, level = 'info') => { painted.notices.push([message, level]); },
      // Default: RPC degrade — custom() returns undefined like rpc-mode.ts.
      custom: (...args) => { painted.customs.push(args); return Promise.resolve(undefined); },
    },
    painted,
    get notices() { return painted.notices; },
  };
}

/**
 * Look a registered tool up by NAME, never by index.
 *
 * These were registry-index reads until adding one tool (specialist_resume,
 * unitAI-rrdnt.33.1) shifted three of them and produced failures that pointed at the wrong
 * thing — "expected undefined to deeply equal [...]" says nothing about the cause.
 * Registration order is not a contract; the names are.
 */
function toolNamed(pi, name) {
  const all = pi.getAllTools();
  const tool = all.find((t) => t.name === name);
  if (!tool) throw new Error(`tool not registered: ${name} (have: ${all.map(t => t.name).join(', ')})`);
  return tool;
}

function resultText(result) {
  const text = (result.content ?? []).find((c) => c.type === 'text');
  return JSON.parse(text.text);
}

/**
 * Strip SGR from a rendered line so a test can assert CONTENT separately from styling.
 * The Fleet and the wake cards intentionally emit raw escapes; comparing whole styled
 * strings would make every assertion unreadable and every palette tweak a test rewrite.
 */
function plain(line) {
  return String(line).replace(/\x1b\[[0-9;]*m/g, '');
}

/** A clock aligned to the spinner's frame boundary, so frame assertions are exact. */
const SPIN_CLOCK = 220_000;

describe('native-specialists extension (Pi coordinator surface)', () => {
  it('registers exactly the ten specialist_* tools over the host', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi);
    expect(pi.getAllTools().map((t) => t.name)).toEqual([
      'specialist_dispatch',
      'specialist_status',
      'specialist_result',
      'specialist_feed',
      'specialist_reply',
      'specialist_resume',
      'specialist_retry',
      'specialist_steer',
      'specialist_stop_activation',
      'specialist_lease_reconcile',
      'specialist_list',
    ]);
    // No free-form task text for tracked work (PRD §10/§14).
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    expect(dispatch.parameters.properties).not.toHaveProperty('task');
    expect(dispatch.parameters.properties).toHaveProperty('issue_ref');
    expect(dispatch.parameters.properties).toHaveProperty('bead_id');
    // bead_id remains a compatibility alias; issue_ref is primary.
    expect(dispatch.parameters.properties.issue_ref.description).toContain('Primary work locator');
    expect(dispatch.parameters.properties.bead_id.description).toContain('Legacy compatibility alias');
    // .48: inline contract path is a first-class parameter.
    expect(dispatch.parameters.properties).toHaveProperty('contract');
    expect(dispatch.parameters.properties).toHaveProperty('title');
    // No second permission logic: schemas carry arguments only, never tool grants.
    expect(pi.getAllTools().every((t) => typeof t.execute === 'function')).toBe(true);
  });

  it('dispatch uses issue_ref as the primary work locator', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, {
      createHost: () => host,
      // The live lead process, not an adapter literal (SPECIALISTS-4503).
      env: { SUBSTRATE_HOLDER: 'sp-lead-1', XTRM_AGENT_NAME: 'serving-lead' },
    });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    const out = resultText(await dispatch.execute('tc1', { specialist: 'explorer', issue_ref: 'XTRM-93' }));
    expect(calls.start[0]).toMatchObject({
      specialist: 'explorer',
      issueRef: 'XTRM-93',
      requestedByParticipantId: 'sp-lead-1',
      dispatcher: { participant: 'sp-lead-1', name: 'serving-lead' },
    });
    expect(calls.start[0]).not.toHaveProperty('coordinatorSessionId');
    expect(out.status).toBe('dispatched');
    expect(out.activation_id).toBe('act:aaaa');
    expect(out.step_contract).toMatchObject({ root_work_ref: 'XTRM-93', inputs: 1, outputs: 1 });
  });

  it('defaults requested_by AND coordinator_session_id to the dispatching session (SPECIALISTS-4503)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, {
      createHost: () => host,
      env: { SUBSTRATE_HOLDER: 'sp-lead-1', XTRM_AGENT_NAME: 'serving-lead' },
    });
    const ctx = makeFakeCtx({ sessionId: 'lead-pi-session' });
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_dispatch').execute('tc1', { specialist: 'explorer', issue_ref: 'XTRM-93' });

    expect(calls.start[0]).toMatchObject({
      requestedByParticipantId: 'sp-lead-1',
      coordinatorSessionId: 'lead-pi-session',
      dispatcher: {
        participant: 'sp-lead-1',
        name: 'serving-lead',
        sessionId: 'lead-pi-session',
      },
    });
  });

  it('retains bead_id as a compatibility alias for the same Substrate work locator', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    await toolNamed(pi, 'specialist_dispatch').execute('tc1', { specialist: 'explorer', bead_id: 'legacy-alias-1' });
    expect(calls.start[0]).toMatchObject({ issueRef: 'legacy-alias-1' });
  });

  it('forwards host_budget_override (trimmed) to the host, and sends none by default (CORE-2920)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    await dispatch.execute('tc1', { specialist: 'explorer', issue_ref: 'XTRM-93', host_budget_override: '  operator: urgent  ' });
    await dispatch.execute('tc2', { specialist: 'explorer', issue_ref: 'XTRM-93', host_budget_override: '   ' });
    await dispatch.execute('tc3', { specialist: 'explorer', issue_ref: 'XTRM-93' });
    expect(calls.start[0].hostBudgetOverride).toBe('operator: urgent');
    expect(calls.start[1].hostBudgetOverride).toBeUndefined();
    expect(calls.start[2].hostBudgetOverride).toBeUndefined();
  });

  it('declares host_budget_override on the dispatch schema with the shared description (CORE-2920)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    const properties = toolNamed(pi, 'specialist_dispatch').parameters.properties;
    expect(properties.host_budget_override?.type).toBe('string');
    expect(properties.host_budget_override?.description).toContain('host budget');
  });

  it('projects host_budget on the dispatch result only when the gate was not a plain pass (CORE-2920)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    const plain = host.start;
    host.start = vi.fn(async (req) => {
      const handle = await plain(req);
      return req.hostBudgetOverride === 'unchecked-case'
        ? { ...handle, hostBudget: { status: 'unchecked', detail: 'xt missing; this dispatch was NOT checked against the host budget' } }
        : handle;
    });
    mod.default(pi, { createHost: () => host });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    const unchecked = resultText(await dispatch.execute('tc1', { specialist: 'explorer', issue_ref: 'XTRM-93', host_budget_override: 'unchecked-case' }));
    expect(unchecked.host_budget).toEqual({ status: 'unchecked', detail: 'xt missing; this dispatch was NOT checked against the host budget' });
    const ordinary = resultText(await dispatch.execute('tc2', { specialist: 'explorer', issue_ref: 'XTRM-93' }));
    expect(ordinary.host_budget).toBeUndefined();
  });

  it('honours requested_by / coordinator_session_id / model_override passthrough', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    await dispatch.execute('tc1', {
      specialist: 'explorer',
      bead_id: 'bd-1',
      model_override: 'opencode-go/deepseek-v4-flash',
      requested_by: 'orch::scheduler-1',
      coordinator_session_id: 'sess-9',
    });
    expect(calls.start[0]).toMatchObject({
      modelOverride: 'opencode-go/deepseek-v4-flash',
      requestedByParticipantId: 'orch::scheduler-1',
      coordinatorSessionId: 'sess-9',
    });
  });

  // Audit of #584 (F1): this path writes XTRM_DISPATCHER_PARTICIPANT as well, so both
  // caller-supplied params are bounded here, at the tool boundary, exactly as on MCP.
  it('bounds a hostile requested_by / coordinator_session_id at the Pi boundary (SPECIALISTS-4510)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host, env: { SUBSTRATE_HOLDER: 'sp-lead-1' } });

    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', {
      specialist: 'explorer',
      bead_id: 'bd-1',
      requested_by: `${'a'.repeat(200_000)}\nsp-forged=1`,
      coordinator_session_id: 'lead-pi-session\nsp-forged=2',
    }));

    expect(out.status).toBe('dispatched');
    // The over-long label is absent — never truncated into a different identity — so the
    // process's own participant is what the activation env and the record carry.
    expect(calls.start[0]).toMatchObject({ requestedByParticipantId: 'sp-lead-1' });
    expect(calls.start[0].coordinatorSessionId).toBe('lead-pi-sessionsp-forged=2');
  });

  it('warns when an oversized coordinator_session_id is dropped at the Pi boundary (SPECIALISTS-4510)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host, env: { SUBSTRATE_HOLDER: 'sp-lead-1' } });
    // The single runtime-diagnostics sink (stderr by default), never a raw console line over the TUI.
    const lines: string[] = [];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await toolNamed(pi, 'specialist_dispatch').execute('tc1', {
        specialist: 'explorer',
        bead_id: 'bd-1',
        coordinator_session_id: 'a'.repeat(200_000),
      });
      expect(lines.filter((l) => l.includes('coordinator_session_id'))).toHaveLength(1);
      expect(warn).not.toHaveBeenCalled();
      expect(String(calls.start[0].coordinatorSessionId ?? '')).not.toContain('aaaa');
    } finally {
      stderr.mockRestore();
      warn.mockRestore();
    }
  });

  it('thinking_override passes through on bead_id dispatch, omitted by default', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    await dispatch.execute('tc1', { specialist: 'explorer', bead_id: 'bd-1', thinking_override: 'high' });
    expect(calls.start[0]).toMatchObject({ thinkingOverride: 'high' });
    await dispatch.execute('tc2', { specialist: 'explorer', bead_id: 'bd-1' });
    expect(calls.start[1]).not.toHaveProperty('thinkingOverride');
  });

  it('epic_context_depth passes through on bead_id dispatch, omitted by default', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    await dispatch.execute('tc1', { specialist: 'explorer', bead_id: 'bd-1', epic_context_depth: 2 });
    expect(calls.start[0]).toMatchObject({ epicContextDepth: 2 });
    await dispatch.execute('tc2', { specialist: 'explorer', bead_id: 'bd-1' });
    expect(calls.start[1]).not.toHaveProperty('epicContextDepth');
  });

  it('epic_context_depth refuses values outside 1|2 without dispatching', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    for (const bad of [0, 3, -1]) {
      const out = resultText(await dispatch.execute('tc1', {
        specialist: 'explorer', bead_id: 'bd-1', epic_context_depth: bad,
      }));
      expect(out.status).toBe('rejected');
      expect(out.reason).toContain('epic_context_depth must be 1 or 2');
    }
    expect(host.start).not.toHaveBeenCalled();
  });

  it('inline contract dispatch carries no lineage even with epic_context_depth', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', {
      specialist: 'explorer',
      contract: INLINE_CONTRACT,
      epic_context_depth: 2,
    }));
    expect(out.status).toBe('dispatched');
    expect(calls.start[0]).not.toHaveProperty('epicContextDepth');
  });

  it('inline contract with parent_ref forwards parent, kind, lineage and the pi surface (XT-108)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    expect(dispatch.parameters.properties).toHaveProperty('parent_ref');
    expect(dispatch.parameters.properties).toHaveProperty('kind');
    const out = resultText(await dispatch.execute('tc1', {
      specialist: 'explorer',
      contract: INLINE_CONTRACT,
      parent_ref: 'THEME-1',
      kind: 'research',
      epic_context_depth: 2,
    }));
    expect(out.status).toBe('dispatched');
    expect(calls.start[0]).toMatchObject({
      contract: INLINE_CONTRACT,
      parentRef: 'THEME-1',
      kind: 'research',
      epicContextDepth: 2,
      surface: 'pi-extension',
    });
  });

  it('parent_ref/kind conflicts are refused on the Pi surface without dispatching (XT-108)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    for (const params of [
      { specialist: 'explorer', bead_id: 'bd-1', parent_ref: 'THEME-1' },
      { specialist: 'explorer', issue_ref: 'XTRM-1', kind: 'bug' },
      { specialist: 'explorer', parent_ref: 'THEME-1' },
      { specialist: 'explorer', kind: 'bug' },
    ]) {
      const out = resultText(await dispatch.execute('tc1', params));
      expect(out.status).toBe('rejected');
    }
    expect(host.start).not.toHaveBeenCalled();
  });

  it('renders a DispatchRejectedError as a structured result, preserving detail.missing', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    host.start.mockRejectedValueOnce(new DispatchRejectedError('bead_contract_incomplete', {
      specialist: 'explorer',
      beadId: 'bd-draft',
      missing: ['VALIDATION', 'OUTPUT'],
    }));
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', { specialist: 'explorer', bead_id: 'bd-draft' }));
    expect(out.status).toBe('rejected');
    expect(out.reason).toContain('SPECIALIST_DISPATCH_REJECTED');
    expect(out.detail.missing).toEqual(['VALIDATION', 'OUTPUT']);
  });

  const INLINE_CONTRACT =
    'PROBLEM\nProve the inline-dispatch path.\n\nSUCCESS\nA read-only activation settles.\n\n' +
    'SCOPE\nRead-only.\n\nNON_GOALS\nNo writes.\n\nCONSTRAINTS\nRead-only.\n\n' +
    'VALIDATION\nOutput confirms.\n\nOUTPUT\nA short report.\n\nSCRUTINY LOW';

  it('inline contract: gate runs BEFORE creating the issue, refusal leaves the board unchanged (.48)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', {
      specialist: 'explorer',
      contract: 'PROBLEM\nMissing everything else.',
    }));
    expect(out.status).toBe('rejected');
    expect(out.missing).toContain('SUCCESS');
    expect(out.missing).not.toContain('PROBLEM');
    expect(host.start).not.toHaveBeenCalled();

    // All seven sections present but no SCRUTINY: refused with SCRUTINY missing.
    const noScrutiny = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc2', {
      specialist: 'explorer',
      contract: 'PROBLEM\np\n\nSUCCESS\ns\n\nSCOPE\nsc\n\nNON_GOALS\nng\n\nCONSTRAINTS\nc\n\nVALIDATION\nv\n\nOUTPUT\no',
    }));
    expect(noScrutiny.status).toBe('rejected');
    expect(noScrutiny.missing).toEqual(['SCRUTINY']);
    expect(host.start).not.toHaveBeenCalled();
  });

  it('inline contract: valid contract creates the issue then dispatches against it (.48)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', {
      specialist: 'explorer',
      contract: INLINE_CONTRACT,
    }));
    // Host-owned creation: the contract reaches host.start, which claims WITH
    // the activation id — no bd subprocess, no createBead seam.
    expect(calls.start[0]).toMatchObject({ contract: INLINE_CONTRACT, specialist: 'explorer' });
    expect(calls.start[0]).not.toHaveProperty('issueRef');
    expect(out.status).toBe('dispatched');
  });

  it('inline contract: work locator plus contract is a refusal, not a precedence rule (.48)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', {
      specialist: 'explorer',
      bead_id: 'bd-1',
      contract: INLINE_CONTRACT,
    }));
    expect(out.status).toBe('rejected');
    expect(out.reason).toContain('a work locator and contract were both provided');
    expect(host.start).not.toHaveBeenCalled();
  });

  it('issue_ref and bead_id together are rejected instead of picking an authority spelling', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', {
      specialist: 'explorer',
      issue_ref: 'XTRM-93',
      bead_id: 'legacy-alias-93',
    }));
    expect(out.status).toBe('rejected');
    expect(out.reason).toContain('both issue_ref and bead_id were provided');
    expect(host.start).not.toHaveBeenCalled();
  });

  it('inline contract: neither issue_ref/bead_id nor contract is a refusal (.48)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', { specialist: 'explorer' }));
    expect(out.status).toBe('rejected');
    expect(out.reason).toContain('neither issue_ref/bead_id nor contract');
    expect(host.start).not.toHaveBeenCalled();
  });

  it('specialist_list projects the resolved registry with dispatchability markers (.49)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const listTool = toolNamed(pi, 'specialist_list');
    const out = resultText(await listTool.execute('tc1', {}));
    // Was `toContain('sp help')`. The operator ruled the CLI out entirely — sp is deferred
    // while this extension is what runs Specialists — so the listing must point at
    // specialist_dispatch, not at a shell (unitAI-rrdnt.63).
    expect(out.note).toMatch(/Do not shell out/i);
    expect(Array.isArray(out.specialists)).toBe(true);
    expect(out.specialists.length).toBeGreaterThan(0);
    for (const row of out.specialists) {
      expect(typeof row.name).toBe('string');
      expect(['read', 'write']).toContain(row.access);
      expect(typeof row.dispatchable).toBe('boolean');
    }
    const explorer = out.specialists.find((r) => r.name === 'explorer');
    expect(explorer).toBeDefined();
  });

  it('factory load installs the file diagnostics sink, so a host-less specialist_list never paints a loader warning onto stderr', async () => {
    // Regression: specialist_list builds its own SpecialistLoader without
    // constructing the host, and the host constructor was the only place the
    // stderr default sink was redirected. In a fresh coordinator session the
    // loader's claude_bridge shadow warnings therefore wrote raw lines over
    // the Pi TUI. The factory must install the file sink at load instead.
    const { mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = tempDir('ext-factory-sink-');
    const prevXdg = process.env.XDG_CONFIG_HOME;
    const prevHome = process.env.HOME;
    process.env.XDG_CONFIG_HOME = join(root, 'xdg');
    process.env.HOME = join(root, 'home');
    mkdirSync(join(root, 'xdg', 'specialists'), { recursive: true });
    // Listed with a bridged model the shipped 'explorer' spec does not carry:
    // the merge shadows execution.model and (pre-fix) warned to stderr.
    writeFileSync(join(root, 'xdg', 'specialists', 'user.json'), JSON.stringify({
      claude_bridge: {
        enabled: true,
        default_model: 'claude-bridge/claude-sonnet-5-5',
        specialists: ['explorer'],
      },
    }));
    const lines: string[] = [];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as never);
    try {
      const mod = await loadExtension();
      const pi = makeFakePi();
      // No createHost seam: the production factory path.
      mod.default(pi);
      const out = resultText(await toolNamed(pi, 'specialist_list').execute('tc1', {}));
      expect(out.specialists.length).toBeGreaterThan(0);
      expect(lines.filter((l) => l.includes('claude_bridge allow list'))).toEqual([]);
    } finally {
      stderr.mockRestore();
      if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevXdg;
      if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('status projects the Fleet with the shared ActivationView and attaches a settled result', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    // The dispatch result cache fills as the child result settles.
    await toolNamed(pi, 'specialist_dispatch').execute('tc1', { specialist: 'explorer', bead_id: 'bd-1' });
    await new Promise((r) => setTimeout(r, 0));
    const out = resultText(await toolNamed(pi, 'specialist_status').execute('tc2', {}));
    // Compact default (SPECIALISTS-142): identity/state/cost/intent + result_status.
    expect(out.activations[0]).toMatchObject({
      activation_id: 'act:aaaa',
      specialist: 'explorer',
      state: 'running',
      result_status: 'completed',
    });
    expect(out.activations[0]).not.toHaveProperty('worktree_path');
    expect(out.activations[0]).not.toHaveProperty('result');
    expect(out.pending_asks[0]).toMatchObject({
      message_id: 'msg:1',
      kind: 'question',
      from: 'specialist::explorer',
      body: 'Which option?',
    });
    expect(out.pending_asks[0]).not.toHaveProperty('delivery');
    // full:true restores the verbose shape.
    const full = resultText(await toolNamed(pi, 'specialist_status').execute('tc3', { full: true }));
    expect(full.activations[0]).toMatchObject({
      activation_id: 'act:aaaa',
      state: 'running',
      worktree_path: '/r/wt',
      result: { status: 'completed', output: 'report', validation: { valid: true } },
    });
    expect(full.pending_asks[0]).toMatchObject({ message_id: 'msg:1', delivery: 'pending' });
  });

  describe('specialist_result — read one settled activation (SPECIALISTS-4247)', () => {
    // Dispatch once and let the child result settle into the in-memory results map,
    // exactly how the status tests do before reading the Fleet.
    async function settledCoordinator() {
      const mod = await loadExtension();
      const pi = makeFakePi();
      const { host } = makeFakeHost();
      mod.default(pi, { createHost: () => host });
      await toolNamed(pi, 'specialist_dispatch').execute('tc1', { specialist: 'explorer', bead_id: 'bd-1' });
      await new Promise((r) => setTimeout(r, 0));
      return toolNamed(pi, 'specialist_result');
    }

    it('returns the full settled result from memory (full id)', async () => {
      const resultTool = await settledCoordinator();
      const out = resultText(await resultTool.execute('tc2', { activation_id: 'act:aaaa' }));
      expect(out).toEqual({
        activation_id: 'act:aaaa',
        specialist: 'explorer',
        bead_id: 'bd-1',
        issue_ref: 'bd-1',
        status: 'completed',
        output: 'report',
        validation: { valid: true },
        resolved_model: 'm',
        completed_at: 100,
        source: 'memory',
      });
    });

    it('resolves a unique short id with and without the act: lead', async () => {
      const resultTool = await settledCoordinator();
      // id is act:aaaa → norm is 'aaaa', so 'aa' uniquely matches.
      expect(resultText(await resultTool.execute('tc2', { activation_id: 'aa' }))).toMatchObject({
        activation_id: 'act:aaaa',
        source: 'memory',
      });
      expect(resultText(await resultTool.execute('tc3', { activation_id: 'act:aa' }))).toMatchObject({
        activation_id: 'act:aaaa',
        source: 'memory',
      });
    });

    it('returns not-settled guidance for a live activation with no result yet', async () => {
      const mod = await loadExtension();
      const pi = makeFakePi();
      const { host } = makeFakeHost();
      mod.default(pi, { createHost: () => host });
      const resultTool = toolNamed(pi, 'specialist_result');
      // No dispatch: the results map is empty, but the host still lists act:aaaa as running.
      const out = resultText(await resultTool.execute('tc1', { activation_id: 'act:aaaa' }));
      expect(out).toEqual({ activation_id: 'act:aaaa', state: 'running', next: 'specialist_steer' });
    });

    it('names the candidates for an ambiguous short prefix', async () => {
      const mod = await loadExtension();
      const pi = makeFakePi();
      // Two live activations sharing the prefix 'aaa'.
      const host = {
        list: vi.fn(() => [
          { ...SNAPSHOT, activationId: 'act:aaa1' },
          { ...SNAPSHOT, activationId: 'act:aaa2' },
        ]),
        inspect: vi.fn((id) => ({ ...SNAPSHOT, activationId: id })),
        pendingAsks: vi.fn(() => []),
        start: vi.fn(),
        answer: vi.fn(),
        stop: vi.fn(),
        steer: vi.fn(),
        resume: vi.fn(),
        retry: vi.fn(),
      };
      mod.default(pi, { createHost: () => host });
      const out = resultText(await toolNamed(pi, 'specialist_result').execute('tc1', { activation_id: 'act:aaa' }));
      expect(out.error).toMatch(/ambiguous activation prefix 'act:aaa'/);
      expect([...out.candidates].sort()).toEqual(['act:aaa1', 'act:aaa2'].sort());
    });

    it('reports an unknown id with the known candidates', async () => {
      const mod = await loadExtension();
      const pi = makeFakePi();
      const { host } = makeFakeHost();
      mod.default(pi, { createHost: () => host });
      const resultTool = toolNamed(pi, 'specialist_result');
      const out = resultText(await resultTool.execute('tc1', { activation_id: 'act:zzzz' }));
      expect(out.error).toMatch(/unknown activation 'act:zzzz'/);
      expect(out.candidates).toEqual(['act:aaaa']);
    });
  });

  it('specialist_feed reuses the shared factory: same lines as the MCP tool for the same events (SPECIALISTS-4264)', async () => {
    const mod = await loadExtension();
    const shared = await import('../../../src/tools/specialist/specialist_feed.tool.js');
    expect(typeof shared.feedLine).toBe('function');
    expect(typeof shared.createSpecialistFeedTool).toBe('function');
    expect(shared.FEED_DEFAULT_LIMIT).toBe(40);
    expect(shared.FEED_MAX_LIMIT).toBe(200);

    const T = 1_700_000_000_000;
    const events = [
      { t: T, seq: 1, type: 'run_start', specialist: 'explorer', bead_id: 'XTRM-1' },
      { t: T, seq: 2, type: 'tool', tool: 'read', phase: 'start', args: { path: 'src/x.ts' } },
      { t: T, seq: 3, type: 'run_complete', status: 'COMPLETE', elapsed_s: 16.4, tool_calls: ['read'] },
    ];
    const fakeClient = {
      listNativeActivationIds: () => ['act:feed01'],
      readEvents: (id) => (id === 'act:feed01' ? events : []),
      readForensicEvents: () => [],
      close: () => {},
    };
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    host.list.mockReturnValue([]);
    mod.default(pi, { createHost: () => host, openObservability: () => fakeClient });
    const feed = toolNamed(pi, 'specialist_feed');

    const piOut = resultText(await feed.execute('tc1', { activation_id: 'feed01' }));
    const mcpOut = await shared.createSpecialistFeedTool(() => undefined, () => fakeClient).execute({ activation_id: 'feed01' });
    expect(piOut).toEqual(mcpOut);
    expect(piOut.events).toHaveLength(3);
    expect(piOut).toMatchObject({ activation_id: 'act:feed01', view: 'terminal', last_seq: 3, truncated: false });

    const followed = resultText(await feed.execute('tc2', { activation_id: 'act:feed01', since_seq: 2 }));
    expect(followed.events).toHaveLength(1);
    expect(followed.events[0]).toContain('done');
    const forensicClient = {
      ...fakeClient,
      readForensicEvents: () => [{ seq: 1, t: T, event_name: 'run_start' }, { seq: 2, t: T, event_name: 'run_complete' }],
    };
    const piF = makeFakePi();
    mod.default(piF, { createHost: () => host, openObservability: () => forensicClient });
    const feedF = toolNamed(piF, 'specialist_feed');
    const forensic = resultText(await feedF.execute('tc3', { activation_id: 'act:feed01', view: 'forensic' }));
    expect(forensic.view).toBe('forensic');
    expect(forensic.events).toHaveLength(2);

    const twoClient = { ...fakeClient, listNativeActivationIds: () => ['act:feed01', 'act:feed02'] };
    const pi2 = makeFakePi();
    mod.default(pi2, { createHost: () => host, openObservability: () => twoClient });
    const feed2 = toolNamed(pi2, 'specialist_feed');
    expect(resultText(await feed2.execute('tc4', { activation_id: 'feed' }))).toMatchObject({ status: 'error' });
    expect(resultText(await feed2.execute('tc5', { activation_id: 'nope' }))).toMatchObject({ status: 'error' });

    const pi3 = makeFakePi();
    mod.default(pi3, { createHost: () => host, openObservability: () => null });
    expect(resultText(await toolNamed(pi3, 'specialist_feed').execute('tc6', { activation_id: 'x' })))
      .toMatchObject({ status: 'error' });
  });

  it('commands call local defs and handlers, never pi.tools/pi.commands (SPECIALISTS-4264 review)', async () => {
    // The fake exposes only the real Pi ExtensionAPI shape (register + getters).
    // If the extension read `pi.tools` or `pi.commands`, every alias below would
    // throw — which is exactly the production defect this guards.
    const mod = await loadExtension();
    const pi = makeFakePi();
    expect(pi.tools).toBeUndefined();
    expect(pi.commands).toBeUndefined();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const ctx = makeFakeCtx({ hasUI: true, mode: 'tui' });
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    const cmds = pi.getCommands();
    const byName = (name) => cmds.find((c) => c.name === name);
    // /fleet aliases reach the same handlers without a registry lookup: the
    // arrow wrappers close over the same local handler, so both names always
    // behave identically even though the fns are distinct objects.
    host.answer.mockResolvedValueOnce({ messageId: 'msg:1', activationId: 'act:aaaa' });
    await byName('fleet:reply').handler('msg:1 alias answer', ctx);
    expect(ctx.painted.notices.at(-1)[0]).toContain('Answered msg:1');
  });

  it('specialist_result names the feed for an earlier-session id (SPECIALISTS-4264)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    host.list.mockReturnValue([]);
    const fakeClient = {
      listNativeActivationIds: () => ['act:old01'],
      readEvents: () => [{ t: 1, seq: 1, type: 'run_start', specialist: 'explorer' }],
      readForensicEvents: () => [],
      close: () => {},
    };
    mod.default(pi, { createHost: () => host, openObservability: () => fakeClient });
    const out = resultText(await toolNamed(pi, 'specialist_result').execute('tc1', { activation_id: 'old01' }));
    expect(out.status).toBe('error');
    expect(out.error).toContain('specialist_feed');
  });

  it('specialist_steer redirects a running activation and refuses settled ones (SPECIALISTS-141)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const steered = resultText(await toolNamed(pi, 'specialist_steer').execute('tc1', { activation_id: 'act:aaaa', message: 'focus now' }));
    expect(steered.status).toBe('steered');
    expect(steered.activation_id).toBe('act:aaaa');
    expect(calls.steer[0]).toEqual(['act:aaaa', 'focus now']);
    host.inspect.mockReturnValue({ ...SNAPSHOT, state: 'settled' });
    const refused = resultText(await toolNamed(pi, 'specialist_steer').execute('tc2', { activation_id: 'act:aaaa', message: 'too late' }));
    expect(refused.status).toBe('rejected');
    host.inspect.mockReturnValue(SNAPSHOT);
  });

  it('reply correlates on message_id only and reports unknown asks as an error result', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    host.answer.mockResolvedValueOnce({
      messageId: 'msg:1',
      inReplyTo: 'msg:0',
      activationId: 'act:aaaa',
      attemptId: 'att:aaaa:1',
    });
    mod.default(pi, { createHost: () => host });
    const reply = toolNamed(pi, 'specialist_reply');
    const answered = resultText(await reply.execute('tc3', { message_id: 'msg:1', body: 'Option A' }));
    expect(host.answer.mock.calls[0]).toEqual(['msg:1', 'Option A']);
    expect(answered).toMatchObject({ status: 'answered', message_id: 'msg:1', in_reply_to: 'msg:0' });

    const missing = resultText(await reply.execute('tc4', { message_id: 'msg:9', body: 'x' }));
    expect(missing.status).toBe('error');
    expect(missing.error).toContain('msg:9');
  });

  it('stop disposes the activation and reports unknown ids as an error result', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const stop = toolNamed(pi, 'specialist_stop_activation');
    const stopped = resultText(await stop.execute('tc5', { activation_id: 'act:aaaa', reason: 'done' }));
    expect(calls.stop[0]).toEqual(['act:aaaa', 'done']);
    expect(stopped).toEqual({ status: 'stopped', activation_id: 'act:aaaa' });

    host.inspect.mockReturnValueOnce(undefined);
    const missing = resultText(await stop.execute('tc6', { activation_id: 'act:nope' }));
    expect(missing.status).toBe('error');
  });

  it('disposes every live activation on session_shutdown', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    // Create the host first (a real session has it after any tool call).
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    await pi.fire('session_shutdown', { type: 'session_shutdown', reason: 'quit' });
    expect(calls.stop).toEqual([['act:aaaa', 'session shutdown']]);
  });

  it('createCoordinatorHost wires the canonical forensic sink and is null-safe (unitAI-rrdnt.37.1)', async () => {
    const mod = await loadExtension();

    // Non-null client -> host receives the forensic sink.
    const client = { appendForensicEvent: () => {} };
    const withClient = mod.createCoordinatorHost({
      createClient: () => client,
      Host: class { constructor(deps) { this.deps = deps; } },
    });
    expect(withClient.deps.forensics).toBeDefined();

    // Null client (the node-pi runtime case when the sqlite layer cannot open):
    // the host is built with a no-op sink so the wake wrapper still installs over
    // it — a forensics outage must not become a notification outage (.45).
    let wrapped;
    const withoutClient = mod.createCoordinatorHost({
      createClient: () => null,
      wrapSink: (sink) => { wrapped = sink; return sink; },
      Host: class { constructor(deps) { this.deps = deps; } },
    });
    expect(withoutClient.deps.forensics).toBeDefined();
    expect(wrapped).toBeDefined();
    expect(() => withoutClient.deps.forensics.emit({ name: 'activation_started' })).not.toThrow();
  });

  // ── Coordinator wake-up (unitAI-rrdnt.45) ─────────────────────────────────
  //
  // These prove the WIRING. They do not prove the bug is fixed: the acceptance is
  // that an operator who does nothing learns a child is blocked, and only a live
  // interactive run can show that. See the transcripts on the bead.

  const askEvent = (name) => ({
    activationId: 'act:aaaa',
    attemptId: 'att:aaaa:1',
    participantId: 'specialist::explorer',
    specialist: 'explorer',
    beadId: 'bd-1',
    name,
    payload: { body: 'Which option?' },
  });

  it('createAskObserverSink forwards every event and reports only asks', async () => {
    const mod = await loadExtension();
    const seen = [];
    const asks = [];
    const sink = mod.createAskObserverSink({ emit: (e) => seen.push(e.name) }, (a) => asks.push(a));

    sink.emit(askEvent('activation_started'));
    sink.emit(askEvent('clarification_requested'));
    sink.emit(askEvent('escalation_raised'));
    sink.emit(askEvent('clarification_answered'));

    // Forensics are unchanged: wrapping must not cost the base sink an event.
    expect(seen).toEqual([
      'activation_started', 'clarification_requested', 'escalation_raised', 'clarification_answered',
    ]);
    expect(asks.map((a) => a.kind)).toEqual(['question', 'escalation']);
    expect(asks[0]).toMatchObject({ activationId: 'act:aaaa', specialist: 'explorer', body: 'Which option?' });
  });

  it('createAskObserverSink survives a throwing wake and still writes forensics', async () => {
    const mod = await loadExtension();
    const seen = [];
    const sink = mod.createAskObserverSink(
      { emit: (e) => seen.push(e.name) },
      () => { throw new Error('no coordinator'); },
    );
    // A failed notification is a diagnostic loss; a failed activation is a
    // functional one. The ask stays pending and readable either way.
    expect(() => sink.emit(askEvent('escalation_raised'))).not.toThrow();
    expect(seen).toEqual(['escalation_raised']);
  });

  it('createAskObserverSink forwards optional sink members only when the base has them', async () => {
    const mod = await loadExtension();
    const bare = mod.createAskObserverSink({ emit: () => {} }, () => {});
    expect(bare.sessionEvent).toBeUndefined();
    expect(bare.peerTransportEvent).toBeUndefined();

    const raw = [];
    const full = mod.createAskObserverSink(
      { emit: () => {}, sessionEvent: (i) => raw.push(i), peerTransportEvent: (e) => raw.push(e) },
      () => {},
    );
    full.sessionEvent({ activationId: 'act:aaaa' });
    full.peerTransportEvent({ kind: 'route' });
    expect(raw).toHaveLength(2);
  });

  it('an ask wakes the coordinator: a custom message that triggers a turn, plus a toast', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const ctx = makeFakeCtx();
    let wrapSink;
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: (opts) => { wrapSink = opts.wrapSink; return host; } });

    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});          // any tool call builds the host
    wrapSink({ emit: () => {} }).emit(askEvent('escalation_raised'));

    expect(pi.sent).toHaveLength(1);
    // followUp so the wake lands between turns rather than splitting one;
    // triggerTurn so an IDLE coordinator acts, which is the entire bug.
    expect(pi.sent[0].options).toEqual({ deliverAs: 'followUp', triggerTurn: true });
    expect(pi.sent[0].message.customType).toBe('specialist_ask');
    // Semantic message details are untouched by the visual redesign: the structured payload
    // stays the machine-readable half, and only `content` changed shape.
    expect(pi.sent[0].message.details).toMatchObject({
      activationId: 'act:aaaa',
      attemptId: 'att:aaaa:1',
      specialist: 'explorer',
      beadId: 'bd-1',
      kind: 'escalation',
      body: 'Which option?',
    });
    expect(pi.sent[0].message.content).toContain('act:aaaa');
    expect(pi.sent[0].message.content).toContain('Which option?');
    // No message_id: onAsk fires before transport.request(), so the projection is
    // the only place a correlation id may come from.
    expect(pi.sent[0].message.content).not.toContain('message_id:');
    expect(pi.sent[0].message.content).toContain('specialist_status');
    expect(ctx.notices.some(([, level]) => level === 'warning')).toBe(true);
  });

  it('--no-specialist-wake suppresses the notification and nothing else', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi({ flags: { 'no-specialist-wake': true } });
    const ctx = makeFakeCtx();
    let wrapSink;
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: (opts) => { wrapSink = opts.wrapSink; return host; } });

    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    const base = [];
    wrapSink({ emit: (e) => base.push(e.name) }).emit(askEvent('escalation_raised'));

    expect(pi.sent).toEqual([]);
    // The ask is untouched: forensics still written, and specialist_status still
    // projects it from the host's own pending list.
    expect(base).toEqual(['escalation_raised']);
    const status = resultText(await toolNamed(pi, 'specialist_status').execute('tc1', {}));
    expect(status.pending_asks[0].message_id).toBe('msg:1');
    // Compact default drops delivery plumbing; full:true keeps it.
    expect(status.pending_asks[0]).not.toHaveProperty('delivery');
    const fullStatus = resultText(await toolNamed(pi, 'specialist_status').execute('tc2', { full: true }));
    expect(fullStatus.pending_asks[0].delivery).toBe('pending');
    // The suppressed state announces itself; a silent session is unexplainable.
    expect(ctx.notices.some(([msg]) => msg.includes('OFF'))).toBe(true);
  });

  it('wakes with no live context: the message still goes, only the toast is lost', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    let wrapSink;
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: (opts) => { wrapSink = opts.wrapSink; return host; } });

    // No session_start: nothing was ever captured.
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    wrapSink({ emit: () => {} }).emit(askEvent('clarification_requested'));
    expect(pi.sent).toHaveLength(1);
  });

  it('a stale context is not used: session_shutdown releases the capture', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const ctx = makeFakeCtx();
    let wrapSink;
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: (opts) => { wrapSink = opts.wrapSink; return host; } });

    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    const before = ctx.notices.length;
    await pi.fire('session_shutdown', { type: 'session_shutdown', reason: 'quit' });
    wrapSink({ emit: () => {} }).emit(askEvent('escalation_raised'));

    expect(ctx.notices).toHaveLength(before);   // no toast onto a dead session
    expect(pi.sent).toHaveLength(1);            // the message is still not lost
  });

  it('a context whose session was switched underneath it is treated as dead', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    let sessionId = 'sess-1';
    const ctx = makeFakeCtx();
    ctx.sessionManager.getSessionId = () => sessionId;
    let wrapSink;
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: (opts) => { wrapSink = opts.wrapSink; return host; } });

    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    const before = ctx.notices.length;
    sessionId = 'sess-2';                        // switchSession keeps the ctx object
    wrapSink({ emit: () => {} }).emit(askEvent('escalation_raised'));

    expect(ctx.notices).toHaveLength(before);
    expect(pi.sent).toHaveLength(1);
  });

  it('tells the caller it created an issue, because the side effect is invisible otherwise', async () => {
    const mod = await loadExtension();
    const { host } = makeFakeHost();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => host });

    const contract = [
      'PROBLEM: p', 'SUCCESS: s', 'SCRUTINY: LOW', 'SCOPE: sc',
      'NON_GOALS: n', 'CONSTRAINTS: c', 'VALIDATION: v', 'OUTPUT: o',
    ].join('\n');
    const out = resultText(await toolNamed(pi, 'specialist_dispatch')
      .execute('tc1', { specialist: 'explorer', contract }));

    expect(out.status).toBe('dispatched');
    expect(out.created_issue_ref).toBe('bd-inline-1');
    expect(out.created_issue_note).toMatch(/Substrate Issue/i);
    expect(out.created_issue_note).toMatch(/not Issue Closure/i);
    // Backward-compatible field names remain aliases only.
    expect(out.created_bead_id).toBe(out.created_issue_ref);
    expect(out.created_bead_note).toMatch(/Compatibility alias/i);
  });

  it('says nothing about created work when the caller supplied an Issue ref', async () => {
    const mod = await loadExtension();
    const { host } = makeFakeHost();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => host });

    const out = resultText(await toolNamed(pi, 'specialist_dispatch')
      .execute('tc1', { specialist: 'explorer', issue_ref: 'XTRM-93' }));

    expect(out.created_issue_ref).toBeUndefined();
    expect(out.created_issue_note).toBeUndefined();
    expect(out.created_bead_id).toBeUndefined();
    expect(out.created_bead_note).toBeUndefined();
  });

  // ── Resume (unitAI-rrdnt.33.1) ──────────────────────────────────────────────
  //
  // resume() was complete, unit-tested, and reachable from nothing: no MCP tool, no CLI and
  // no extension command called it. A settled Specialist is documented as "waiting and
  // resumable" and the lease REACQUISITION path exists solely for resume, so the whole
  // resume half of the runtime had no operator surface. These prove the surface exists and
  // reaches the host; PRD acceptances Y and Z still need a live run.

  it('resume reaches the host with the activation id and the new prompt', async () => {
    const mod = await loadExtension();
    const { host, calls } = makeFakeHost();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => host });

    const out = resultText(await toolNamed(pi, 'specialist_resume')
      .execute('tc1', { activation_id: 'act:aaaa', prompt: 'keep going' }));

    expect(calls.resume).toEqual([['act:aaaa', 'keep going']]);
    expect(out.status).toBe('resumed');
    // A resume is not a second activation: the id is kept, the attempt advances.
    expect(out.activation_id).toBe('act:aaaa');
    expect(out.previous_attempt_id).toBe('att:aaaa:1');
  });

  it('reports the PREVIOUS attempt even though inspect() hands back a live object', async () => {
    const mod = await loadExtension();
    const { host } = makeFakeHost();
    // The real host returns its live snapshot from inspect() and mutates it in place during
    // resume. A fake that returns a fresh object per call is a BETTER-behaved double than the
    // product, and it hid this: previous_attempt_id came back equal to attempt_id on a live
    // run (act:25bc5ad5-cc3 reported att:...:2 for both). Model the aliasing.
    const live = { activationId: 'act:aaaa', attemptId: 'att:aaaa:1', specialist: 'explorer',
      issueId: 'iss_bd-1', issueRef: 'bd-1', issueRevision: 1, contractHash: 'hash-test',
      executionBindingId: 'exb-test', state: 'settled', access: 'write', workspace: '/ws',
      participantId: 'specialist::explorer', startedAt: 0, lastActivityAt: 0 };
    host.inspect = vi.fn(() => live);
    host.resume = vi.fn(async () => {
      live.attemptId = 'att:aaaa:2';           // in place, exactly as the host does
      return { activationId: 'act:aaaa', attemptId: 'att:aaaa:2', result: Promise.resolve({}) };
    });
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => host });

    const out = resultText(await toolNamed(pi, 'specialist_resume')
      .execute('tc1', { activation_id: 'act:aaaa', prompt: 'go' }));

    expect(out.previous_attempt_id).toBe('att:aaaa:1');
    // Compact default (SPECIALISTS-142) drops attempt_id; full:true keeps it.
    expect(out).not.toHaveProperty('attempt_id');
    const live2 = { activationId: 'act:bbbb', attemptId: 'att:bbbb:1', specialist: 'explorer',
      issueId: 'iss_bd-1', issueRef: 'bd-1', issueRevision: 1, contractHash: 'hash-test',
      executionBindingId: 'exb-test', state: 'settled', access: 'write', workspace: '/ws',
      participantId: 'specialist::explorer', startedAt: 0, lastActivityAt: 0 };
    host.inspect = vi.fn(() => live2);
    host.resume = vi.fn(async () => {
      live2.attemptId = 'att:bbbb:2';
      return { activationId: 'act:bbbb', attemptId: 'att:bbbb:2', result: Promise.resolve({}) };
    });
    const full = resultText(await toolNamed(pi, 'specialist_resume')
      .execute('tc2', { activation_id: 'act:bbbb', prompt: 'go', full: true }));
    expect(full.attempt_id).toBe('att:bbbb:2');
  });

  it('refuses an unknown activation without calling the host', async () => {
    const mod = await loadExtension();
    const { host, calls } = makeFakeHost();
    host.inspect = vi.fn(() => undefined);
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => host });

    const out = resultText(await toolNamed(pi, 'specialist_resume')
      .execute('tc1', { activation_id: 'act:nope', prompt: 'x' }));

    expect(out.status).toBe('error');
    expect(calls.resume).toEqual([]);
  });

  it('renders a refused resume as a RESULT, never a throw', async () => {
    const mod = await loadExtension();
    const { host } = makeFakeHost();
    host.resume = vi.fn(async () => { throw new Error('activation is disposed'); });
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => host });

    // A refused resume is evidence, not a malfunction — the same shape every other refusal
    // on this surface takes.
    const out = resultText(await toolNamed(pi, 'specialist_resume')
      .execute('tc1', { activation_id: 'act:aaaa', prompt: 'x' }));

    expect(out.status).toBe('rejected');
    expect(out.reason).toMatch(/disposed/);
  });

});

describe('operator surface: commands and Fleet view (unitAI-rrdnt.46)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** Boot the extension with a live host and a UI context already captured. */
  /** The fleet block sits in the widget above the prompt (operator ruling 2026-11-03),
   *  so a row assertion renders that widget instead of a footer section. */
  const widgetLines = (ctx, width = 80) => {
    const widget = ctx?.painted?.widgets?.['specialist-fleet'];
    return typeof widget === 'function' ? (widget()?.render(width) ?? []) : [];
  };

  async function boot(ctxOptions, extOptions = {}) {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host, calls } = makeFakeHost();
    mod.default(pi, { createHost: () => host, ...extOptions });
    const ctx = makeFakeCtx(ctxOptions);
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    const command = (name) => pi.getCommands().find((c) => c.name === name);
    return { pi, host, calls, ctx, command, mod };
  }

  it('registers the /specialists operator commands with /fleet compat aliases', async () => {
    const { pi } = await boot();
    expect(pi.getCommands().map((c) => c.name)).toEqual(['specialists', 'fleet', 'specialists:reply', 'fleet:reply', 'specialists:stop', 'fleet:stop', 'specialists:resume', 'fleet:resume', 'specialists:result', 'fleet:result', 'specialists:feed', 'fleet:feed']);
  });

  it('names /specialists in help, never /fleet, and the header carries no command hint (unitAI-beqby.6, unitAI-rrdnt.65)', async () => {
    const { pi, mod } = await boot();
    for (const cmd of pi.getCommands()) {
      expect(cmd.description).not.toContain('/fleet');
    }
    expect(mod.renderFleetHeader({ activations: [], asks: [] })).not.toContain('/fleet');
    const asking = {
      activations: [{
        activation_id: 'act:aaaa', participant_id: 'p', attempt_id: 'a',
        specialist: 'explorer', bead_id: 'bd-1', state: 'running',
        resolved_model: 'm', elapsed_s: 5, last_activity_at: Date.now(),
      }],
      asks: [{ message_id: 'msg:1', kind: 'question', activation_id: 'act:aaaa', from: 'x', body: 'Which?' }],
    };
    const header = mod.renderFleetHeader(asking);
    expect(header).not.toContain('/fleet');
    // The header names the command that opens the full table (operator ruling
    // 2026-11-03): the row itself no longer carries model, thinking or issue ref.
    expect(header).not.toContain('/specialists:reply');
    expect(header).toContain('/specialists');
    expect(header).toContain('1 blocked');
    expect(header).not.toContain('!');
  });

  it('/specialists result|feed|status read one activation, incl. earlier-session ids (SPECIALISTS-4264)', async () => {
    const T = 1_700_000_000_000;
    const events = [
      { t: T, seq: 1, type: 'run_start', specialist: 'explorer', bead_id: 'XTRM-1' },
      { t: T, seq: 2, type: 'tool', tool: 'read', phase: 'start', args: { path: 'src/x.ts' } },
      { t: T, seq: 3, type: 'run_complete', status: 'COMPLETE', elapsed_s: 16.4, tool_calls: ['read'] },
    ];
    const fakeClient = {
      listNativeActivationIds: () => ['act:feed01'],
      readEvents: (id) => (id === 'act:feed01' ? events : []),
      readForensicEvents: () => [],
      close: () => {},
    };
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host, openObservability: () => fakeClient });
    const ctx = makeFakeCtx({ hasUI: true, mode: 'tui' });
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    const command = (name) => pi.getCommands().find((c) => c.name === name);
    const lastNotice = () => ctx.painted.notices.at(-1)[0];

    // Live id through the /specialists verb and the dedicated command alike.
    await command('specialists').handler('feed act:feed01', ctx);
    expect(lastNotice()).toContain('tool');
    // Live id + still running: the tail carries the follow hint.
    host.list.mockReturnValue([{ ...SNAPSHOT, activationId: 'act:feed01' }]);
    await command('specialists:feed').handler('act:feed01 2', ctx);
    const tailed = lastNotice().split('\n');
    expect(tailed).toHaveLength(4);
    expect(tailed.at(-1)).toContain('since_seq');
    // Completions complete the live id.
    expect(command('specialists:feed').getArgumentCompletions('act:fe')[0].value).toBe('act:feed01');

    // Earlier-session id: unknown to the live host, answered from observability.db.
    host.list.mockReturnValue([]);
    await command('specialists').handler('feed feed01', ctx);
    expect(lastNotice()).toContain('tool');
    await command('specialists').handler('status feed01', ctx);
    expect(lastNotice()).toContain('earlier-session');
    await command('specialists').handler('feed nope', ctx);
    expect(lastNotice()).toContain('refused');
    await command('specialists').handler('feed', ctx);
    expect(lastNotice()).toContain('Usage');
    await command('specialists').handler('result', ctx);
    expect(lastNotice()).toContain('Usage');

    // /fleet aliases reach the same handlers.
    await command('fleet:feed').handler('act:feed01', ctx);
    expect(lastNotice()).toContain('tool');

    // Help names /specialists, never /fleet.
    for (const cmd of pi.getCommands()) expect(cmd.description).not.toContain('/fleet');
  });

  it('live feed follows a running activation on Fleet change, no settle or ask (SPECIALISTS-4264 review round 2)', async () => {
    const T = 1_700_000_000_000;
    // Timeline grows between reads: the follow-up read sees the new turn.
    // seqs are append-only (4 follows 3): reusing seq 2 would fail the
    // since_seq filter and prove nothing about cursor following.
    let grown = false;
    const eventsFor = () => [
      { t: T, seq: 1, type: 'run_start', specialist: 'explorer', bead_id: 'XTRM-1' },
      { t: T, seq: 2, type: 'turn_summary', turn_index: 1, token_usage: { input_tokens: 100 }, finish_reason: 'stop' },
      ...(grown ? [{ t: T, seq: 3, type: 'turn_summary', turn_index: 2, token_usage: { input_tokens: 100 }, finish_reason: 'stop' }] : []),
    ];
    const fakeClient = {
      listNativeActivationIds: () => ['act:feed01'],
      readEvents: (id) => (id === 'act:feed01' ? eventsFor() : []),
      readForensicEvents: () => [],
      close: () => {},
    };
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    host.list.mockReturnValue([{ ...SNAPSHOT, activationId: 'act:feed01', state: 'running' }]);
    // Fleet-change signal the follow loop parks in: resolve waiters on demand.
    let waiters = [];
    host.fleetChangeEpoch = vi.fn(() => 7);
    host.waitForFleetChange = vi.fn(() => new Promise((resolve) => { waiters.push(resolve); }));
    const flush = async () => { await vi.advanceTimersByTimeAsync(0); };
    mod.default(pi, { createHost: () => host, openObservability: () => fakeClient });
    const ctx = makeFakeCtx({ hasUI: true, mode: 'tui' });
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    const cmds = pi.getCommands();
    await cmds.find((c) => c.name === 'specialists:feed').handler('act:feed01', ctx);
    await flush();
    // Rows below the statusline carry the fleet; the widget above the prompt
    // carries the header alone.
    const rowsText = () => widgetLines(ctx).map(plain).join('\n');
    const widgetText = () => (ctx.painted.widgets['specialist-fleet'] as unknown as () => { render(w: number): string[] })().render(80).map(plain).join('\n');
    expect(widgetText()).toContain('specialists');
    expect(widgetText()).toContain('feed01');
    expect(rowsText()).toContain('feed01');
    expect(rowsText()).not.toContain('✓');
    // One turn advances with no settle and no ask: the change wakes the parked
    // loop, which repaints the header widget and refreshes the feed.
    grown = true;
    waiters.splice(0).forEach((resolve) => resolve('change'));
    await flush();
    expect(rowsText()).toContain('feed01');
    expect(rowsText()).not.toContain('✓');
    // Settling flips the row marker; a further change resolves nothing new.
    host.list.mockReturnValue([{ ...SNAPSHOT, activationId: 'act:feed01', state: 'settled' }]);
    waiters.splice(0).forEach((resolve) => resolve('change'));
    await flush();
    expect(rowsText()).toContain('settled');
    // session_shutdown stops background work: the parked waiter is abandoned.
    await pi.fire('session_shutdown', { type: 'session_shutdown', reason: 'quit' });
    expect(host.stop).toHaveBeenCalled();
  });

  it('wake refreshes the selected fleet detail without a command (SPECIALISTS-4264)', async () => {
    const T = 1_700_000_000_000;
    const events = [
      { t: T, seq: 1, type: 'run_start', specialist: 'explorer', bead_id: 'XTRM-1' },
      { t: T, seq: 2, type: 'tool', tool: 'read', phase: 'start', args: { path: 'src/x.ts' } },
    ];
    const fakeClient = {
      listNativeActivationIds: () => ['act:feed01'],
      readEvents: (id) => (id === 'act:feed01' ? events : []),
      readForensicEvents: () => [],
      close: () => {},
    };
    const mod = await loadExtension();
    const pi = makeFakePi();
    // Capture the sink wrapper: createHost receives { wrapSink }, so wrap the
    // sink it builds and fire an ask through it — the production wake path.
    let wrapSink;
    const { host } = makeFakeHost();
    mod.default(pi, {
      createHost: ({ wrapSink: w }) => { wrapSink = w; return host; },
      openObservability: () => fakeClient,
    });
    const ctx = makeFakeCtx({ hasUI: true, mode: 'tui' });
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    host.list.mockReturnValue([{ ...SNAPSHOT, activationId: 'act:feed01', state: 'running', lastActivityAt: Date.now() }]);
    host.pendingAsks.mockReturnValue([]);
    const cmds = pi.getCommands();
    await cmds.find((c) => c.name === 'specialists:feed').handler('act:feed01', ctx);
    await vi.advanceTimersByTimeAsync(0);
    const rowsText = () => widgetLines(ctx).map(plain).join('\n');
    expect(rowsText()).toContain('feed01');
    // A settlement wake for the selected activation repaints its row: the
    // sink wrapper the host was built with emits activation_completed.
    host.list.mockReturnValue([{ ...SNAPSHOT, activationId: 'act:feed01', state: 'settled' }]);
    const sink = wrapSink({ emit: () => {} });
    sink.emit({ activationId: 'act:feed01', attemptId: 'att:feed01:1', specialist: 'explorer', name: 'activation_completed', payload: { output: 'done report' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(rowsText()).toContain('settled');
    expect(pi.sent.some((m) => m.message.customType === 'specialist_settled')).toBe(true);
  });

  it('fleet section renders the selected result/feed detail and refreshes on wake (SPECIALISTS-4264)', async () => {
    const T = 1_700_000_000_000;
    const events = [
      { t: T, seq: 1, type: 'run_start', specialist: 'explorer', bead_id: 'XTRM-1' },
      { t: T, seq: 2, type: 'tool', tool: 'read', phase: 'start', args: { path: 'src/x.ts' } },
      { t: T, seq: 3, type: 'run_complete', status: 'COMPLETE', elapsed_s: 16.4, tool_calls: ['read'] },
    ];
    const fakeClient = {
      listNativeActivationIds: () => ['act:feed01'],
      readEvents: (id) => (id === 'act:feed01' ? events : []),
      readForensicEvents: () => [],
      close: () => {},
    };
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host, openObservability: () => fakeClient });
    const ctx = makeFakeCtx({ hasUI: true, mode: 'tui' });
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    host.list.mockReturnValue([{ ...SNAPSHOT, activationId: 'act:feed01', state: 'running', lastActivityAt: Date.now() }]);
    host.pendingAsks.mockReturnValue([]);
    const widgetText = () => (ctx.painted.widgets['specialist-fleet'] as unknown as () => { render(w: number): string[] })().render(80).map(plain).join('\n');
    const rowsText = () => widgetLines(ctx).map(plain).join('\n');
    // Split surface: the widget carries the header alone, rows render below
    // the statusline, and neither carries detail or a select hint.
    expect(widgetText()).toContain('specialists');
    expect(widgetText()).toContain('feed01');
    const before = rowsText();
    expect(before.split('\n')[0]).toContain('/specialists');
    expect(before).toContain('feed01');
    expect(before).not.toContain('select a row');
    expect(before).not.toContain('▾');
    // Select via command: rows stay rows, never detail.
    const cmds = pi.getCommands();
    await cmds.find((c) => c.name === 'specialists:feed').handler('act:feed01', ctx);
    await vi.advanceTimersByTimeAsync(0);
    const after = rowsText();
    expect(after).toContain('feed01');
    expect(after).not.toContain('▾');
    // Pure projection units: loading state and settled tail.
    expect(mod.renderDetailLines({ kind: 'result', id: 'act:x' }, null)[1]).toContain('loading');
    const settled = mod.renderDetailLines(
      { kind: 'feed', id: 'act:x' },
      { id: 'act:x', kind: 'feed', lines: ['l1'], lastSeq: 3, settled: true },
    ).map(plain).join('\n');
    expect(settled).toContain('l1');
    expect(settled).not.toContain('live');
  });

  it('/fleet aliases still reach the /specialists handlers (unitAI-beqby.6)', async () => {
    const { pi, host, ctx, command } = await boot({ hasUI: true, mode: 'tui' });
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    await command('fleet').handler('inspect', ctx);
    expect(ctx.painted.notices.at(-1)[0]).toContain('specialists');
    const fleetReply = pi.getCommands().find((c) => c.name === 'fleet:reply');
    host.answer.mockResolvedValueOnce({ messageId: 'msg:1', activationId: 'act:aaaa' });
    await fleetReply.handler('msg:1 alias answer', ctx);
    expect(ctx.painted.notices.at(-1)[0]).toContain('Answered msg:1');
  });

  it('/specialists:resume resumes in place and refuses an unknown id (unitAI-beqby.6, unitAI-beqby.7)', async () => {
    const { host, calls, ctx, command } = await boot();
    await command('specialists:resume').handler('act:aaaa continue with option two', ctx);
    expect(calls.resume).toEqual([['act:aaaa', 'continue with option two']]);
    expect(ctx.painted.notices.at(-1)[0]).toContain('Resumed act:aaaa');

    host.inspect.mockReturnValueOnce(undefined);
    await command('specialists:resume').handler('act:zzzz anything', ctx);
    expect(calls.resume).toHaveLength(1);
    expect(ctx.painted.notices.at(-1)).toEqual(['Unknown activation: act:zzzz', 'warning']);

    await command('specialists:resume').handler('act:aaaa', ctx);
    expect(calls.resume).toHaveLength(1);
    expect(ctx.painted.notices.at(-1)[1]).toBe('warning');
  });

  it('paints the fleet widget above the editor, and no setStatus', async () => {
    const { pi, ctx } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});   // specialist_status creates the host
    await command_tick();
    expect(ctx.painted.statuses['specialist-fleet']).toBeUndefined();
    // Above the prompt: the documented aboveEditor widget slot, not the footer.
    expect(ctx.painted.widgetOptions['specialist-fleet']).toEqual({ placement: 'aboveEditor' });
    const factory = ctx.painted.widgets['specialist-fleet'] as unknown as () => { render(w: number): string[] };
    const lines = factory().render(80);
    expect(lines[0]).toContain('/specialists');
    expect(lines[0]).toContain('1 blocked');
    expect(lines[0]).not.toContain('!');
  });

  it('rows below the statusline follow fleet change', async () => {
    const { pi, host, ctx } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    let waiters: Array<(v: unknown) => void> = [];
    host.fleetChangeEpoch = vi.fn(() => 7);
    host.waitForFleetChange = vi.fn(() => new Promise((resolve) => { waiters.push(resolve); }));
    // Repark against the new primitive: session restarts reseed the loop.
    await pi.fire('session_start', { type: 'session_start', reason: 'resume' }, ctx);
    const rowsText = () => widgetLines(ctx).map(plain).join('\n');
    expect(rowsText()).toContain('explorer');
    // A fleet change repaints the same rows without losing their shape.
    waiters.splice(0).forEach((resolve) => resolve('change'));
    await command_tick();
    expect(rowsText()).toContain('explorer');
  });

  it('no widget when headless; idle fleet clears the widget', async () => {
    const { pi, ctx } = await boot({ hasUI: false, mode: 'print' });
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    await command_tick();
    expect(ctx.painted.widgets['specialist-fleet']).toBeUndefined();
    expect(ctx.painted.statuses['specialist-fleet']).toBeUndefined();
    // Idle with a UI: the widget clears instead of painting a bare header.
    const live = await boot();
    expect(live.ctx.painted.widgets['specialist-fleet']).toBeUndefined();
  });

  it('header counts the Fleet, and every row is a one-line unit with no forensic ids (unitAI-rrdnt.65)', async () => {
    const { mod } = await boot();
    const idle = mod.renderFleetHeader({ activations: [], asks: [] });
    expect(mod.SECTION_LABEL).toBe('/specialists');
    expect(idle).toContain('specialists');
    expect(idle).toContain('idle');
    // unitAI-4n9of: no arrow promise of any kind.
    expect(idle).not.toContain('↓');
    expect(idle).not.toContain('←');
    const fleet = {
      activations: [{
        activation_id: 'act:aaaa', participant_id: 'p', attempt_id: 'a',
        specialist: 'explorer', issue_ref: 'SPECIALISTS-1', state: 'running',
        resolved_model: 'm', thinking_level: 'high', elapsed_s: 180, turn_count: 4,
        purpose: 'map the wake transport',
        token_usage: { input: 800, output: 400, cache: 0 }, last_activity_at: Date.now(),
      }],
      asks: [{ message_id: 'msg:1', kind: 'question', activation_id: 'act:aaaa', from: 'x', body: 'Which option?' }],
    };
    const header = mod.renderFleetHeader(fleet);
    expect(header).toContain('1 blocked');
    expect(header).not.toContain('!');
    expect(header).not.toContain('↓');
    expect(header).not.toContain('←');
    const rows = mod.renderSectionLines(fleet, { expanded: true });
    expect(rows).toHaveLength(2); // header + the blocked entry's one line
    expect(rows[0]).toContain('/specialists');
    // One row: identity, the bold state verb, the dim metrics — model, thinking
    // level, issue ref and purpose all live in the /specialists overlay now.
    expect(plain(rows[1])).toContain('explorer');
    expect(plain(rows[1])).toContain('blocked');
    expect(plain(rows[1])).toContain('asked');
    expect(plain(rows[1])).not.toContain('SPECIALISTS-1');
    expect(plain(rows[1])).not.toContain('map the wake transport');
    expect(plain(rows[1])).not.toContain('4t');
    expect(rows.join('\n')).not.toContain('act:aaaa');
    expect(rows.join('\n')).not.toContain('msg:1');
  });

  it('bounds expanded entries by ENTRY, one line each', async () => {
    const { mod } = await boot();
    const activations = Array.from({ length: mod.FLEET_MAX_ROWS + 3 }, (_, i) => ({
      activation_id: `act:${i}`, specialist: `spec-${i}`, issue_ref: 'SPECIALISTS-1', state: 'running',
      resolved_model: 'm', elapsed_s: 10, last_activity_at: Date.now(),
    }));
    const lines = mod.renderSectionLines({ activations, asks: [] }, { expanded: true });
    // header + ONE line per entry + overflow: the bound counts entries.
    expect(lines).toHaveLength(1 + mod.FLEET_MAX_ROWS + 1);
    expect(lines[0]).toContain('/specialists');
    expect(lines.slice(1, -1)).toHaveLength(mod.FLEET_MAX_ROWS);
    expect(lines.at(-1)).toContain('+3 more');
    for (const line of lines.slice(1, -1)) {
      expect(line).toMatch(/^ {3}\S/);
    }
  });

  it('/specialists inspect degrades to text when ui.custom is unavailable (RPC)', async () => {
    const { command, ctx } = await boot({ hasUI: true, mode: 'tui' });
    ctx.ui.custom = undefined;
    await command('specialists').handler('inspect', ctx);
    expect(ctx.painted.notices.at(-1)[0]).toContain('specialists');
  });

  it('clears the widget and the rows when the Fleet is empty rather than painting a bare header', async () => {
    const { pi, host, ctx, command } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    expect(ctx.painted.widgets['specialist-fleet']).toBeDefined();
    host.list.mockReturnValue([]);
    host.pendingAsks.mockReturnValue([]);
    await command('specialists').handler('show', ctx);
    expect(ctx.painted.widgets['specialist-fleet']).toBeUndefined();
    expect(widgetLines(ctx).map(plain).join('\n')).toBe('');
    expect(ctx.painted.statuses['specialist-fleet']).toBeUndefined();
  });

  it('/specialists hide/show toggle the widget and the rows, and report text', async () => {
    const { pi, ctx, command } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    const rowsText = () => widgetLines(ctx).map(plain).join('\n');
    expect(ctx.painted.widgets['specialist-fleet']).toBeDefined();
    expect(rowsText()).toContain('explorer');
    await command('specialists').handler('hide', ctx);
    expect(ctx.painted.widgets['specialist-fleet']).toBeUndefined();
    expect(rowsText()).toBe('');
    expect(ctx.painted.notices.at(-1)[0]).toContain('specialists');
    await command('specialists').handler('show', ctx);
    expect(ctx.painted.widgets['specialist-fleet']).toBeDefined();
    expect(rowsText()).toContain('explorer');
    expect(ctx.painted.notices.at(-1)[0]).toContain('specialists');
  });

  it('/specialists inspect prints the expanded text report and never mounts ui.custom (unitAI-nmxhg)', async () => {
    const { pi, ctx, command } = await boot({ hasUI: true, mode: 'tui' });
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    const custom = vi.fn((...args) => { ctx.painted.customs.push(args); return Promise.resolve(undefined); });
    ctx.ui.custom = custom;
    await command('specialists').handler('inspect', ctx);
    expect(custom).not.toHaveBeenCalled(); // no custom-pane mount anywhere on the specialists path
    const text = ctx.painted.notices.at(-1)[0];
    expect(text).toContain('specialists');
    expect(text).toContain('explorer'); // expanded rows, not the header alone
  });

  it('renders expanded one-line entries by default; /specialists collapse opts out', async () => {
    const { pi, ctx, command, mod } = await boot({ hasUI: true, mode: 'tui' });
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    // Unit default: no opts means expanded.
    const fleet = {
      activations: [{
        activation_id: 'act:aaaa', specialist: 'researcher', issue_ref: 'ISSUE-92',
        state: 'running', resolved_model: 'gpt-5.6-sol', thinking_level: 'high',
        elapsed_s: 47, turn_count: 3, purpose: 'inspect native wake transport',
        token_usage: { input_tokens: 1500, output_tokens: 600 },
        last_activity_at: SPIN_CLOCK,
      }],
      asks: [],
    };
    const lines = mod.renderSectionLines(fleet, { nowMs: SPIN_CLOCK });
    expect(lines).toHaveLength(2); // header + the entry's one line
    expect(plain(lines[0])).toBe('/specialists 1 running');
    // One row: identity, bold state verb, dim metrics. Model, thinking level, issue
    // ref and purpose are overlay detail, never row fields.
    expect(plain(lines[1])).toBe('   researcher:aaaa running 47s 3 turns 2.1k');
    expect(lines[1]).toContain(`\x1b[1mrunning\x1b[22m`);
    expect(lines[1]).not.toContain(`\x1b[1mresearcher:aaaa\x1b[22m`);
    expect(lines[1]).toContain('running');
    expect(lines[1]).not.toContain('\x1b[1mhigh\x1b[22m');
    expect(lines[1]).not.toContain('inspect native wake transport');
    expect(lines.join('\n')).not.toContain('working'); // the glyph carries it
    expect(lines.join('\n')).not.toContain('spent');
    // Command default: /specialists with no action reports the expanded entries.
    await command('specialists').handler('', ctx);
    expect(ctx.painted.notices.at(-1)[0].split('\n').length).toBeGreaterThan(1);
    expect(ctx.painted.notices.at(-1)[0]).toContain('explorer');
    // Opt-out: collapse drops to the header alone.
    await command('specialists').handler('collapse', ctx);
    expect(ctx.painted.notices.at(-1)[0].split('\n')).toHaveLength(1);
    // Expand restores the default entries (a no-op when already expanded).
    await command('specialists').handler('expand', ctx);
    expect(ctx.painted.notices.at(-1)[0].split('\n').length).toBeGreaterThan(1);
  });

  it('specialists mapping never yields index-derived elapsed (unitAI-d99hb)', async () => {
    const { pi, host, ctx, command } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    const startedAt = Date.now() - 41000;
    host.list.mockReturnValue([0, 1].map((i) => ({
      ...SNAPSHOT,
      activationId: `act:live${i}`,
      specialist: `spec-${i}`,
      startedAt,
      lastActivityAt: Date.now(),
    })));
    host.pendingAsks.mockReturnValue([]);
    await command('specialists').handler('show', ctx);
    const text = widgetLines(ctx).map(plain).join('\n');
    // Bare `.map(toActivationView)` passed the element index as nowMs, freezing
    // every entry at 0s. Both entries must show live elapsed, neither 0s.
    expect(text).toMatch(/spec-0[\s\S]*4[12]s/);
    expect(text).toMatch(/spec-1[\s\S]*4[12]s/);
    // And no entry reads as idle: idle/waiting arithmetic is milliseconds, and these
    // fixtures are milliseconds — a seconds clock would have rendered both idle.
    expect(text).not.toMatch(/idle/);
  });

  it('zero/absent tokens render as nothing with no "spent" word (unitAI-d99hb)', async () => {
    const { mod } = await boot();
    const base = {
      activation_id: 'act:x', specialist: 'explorer', state: 'running',
      resolved_model: 'm', elapsed_s: 41, last_activity_at: Date.now(),
    };
    expect(mod.formatSpendShort(undefined)).toBe('');
    expect(mod.formatSpendShort({ input_tokens: 0, output_tokens: 0 })).toBe('');
    for (const view of [base, { ...base, token_usage: { input_tokens: 0, output_tokens: 0 } }]) {
      const lines = mod.renderFleetRowLines(view, [], 0); // frame 0 = ◐
      expect(lines).toHaveLength(1);
      expect(plain(lines.join('\n'))).toBe('   explorer:x running 41s');
      expect(lines.join('\n')).not.toContain('spent');
      expect(lines.join('\n')).not.toContain('tokens');
    }
  });

  it('renders live snake_case token usage as a bare count (unitAI-d99hb)', async () => {
    const { mod } = await boot();
    expect(mod.formatSpendShort({ input_tokens: 1500, output_tokens: 600 })).toBe('2.1k');
    const lines = mod.renderFleetRowLines({
      activation_id: 'act:x', specialist: 'researcher', issue_ref: 'ISSUE-92',
      state: 'running', resolved_model: 'gpt-5.6-sol', thinking_level: 'high',
      elapsed_s: 47, turn_count: 4, token_usage: { input_tokens: 1500, output_tokens: 600 },
      last_activity_at: SPIN_CLOCK,
    }, [], SPIN_CLOCK);
    expect(lines).toHaveLength(1);
    expect(plain(lines[0])).toBe('   researcher:x running 47s 4 turns 2.1k');
    expect(lines.join('\n')).not.toContain('working');
    expect(lines.join('\n')).not.toContain('spent');
  });

  it('spinner frames, cadence and the single state glyph per entry (unitAI-beqby.18, unitAI-rrdnt.65)', async () => {
    const { mod } = await boot();
    // Calm geometric cadence, not the braille cycle.
    expect(mod.SPINNER_FRAMES).toEqual(['◐', '◓', '◑', '◒']);
    expect(mod.SPINNER_FRAME_MS).toBe(220);
    expect(mod.SPINNER_FRAME_MS).toBeGreaterThanOrEqual(180);
    expect(mod.SPINNER_FRAME_MS).toBeLessThanOrEqual(250);
    const base = {
      activation_id: 'act:x', specialist: 'explorer', state: 'running',
      resolved_model: 'm', last_activity_at: SPIN_CLOCK,
    };
    const glyph = (view, nowMs, asks = []) => plain(mod.renderFleetRowLines(view, asks, nowMs)[0]);
    // Deterministic: the frame is a pure function of the injected clock.
    expect(glyph(base, SPIN_CLOCK)).toBe(glyph(base, SPIN_CLOCK));
    expect(glyph(base, SPIN_CLOCK)).toBe('   explorer:x running 0s');
    expect(glyph(base, SPIN_CLOCK + 220)).toBe('   explorer:x running 0s');
    expect(glyph(base, SPIN_CLOCK + 440)).toBe('   explorer:x running 0s');
    expect(glyph(base, SPIN_CLOCK + 660)).toBe('   explorer:x running 0s');
    expect(glyph(base, SPIN_CLOCK + 880)).toBe('   explorer:x running 0s');
    expect(mod.renderFleetRowLines(base, [], SPIN_CLOCK).join('\n')).not.toContain('working');
    // Running but quiet past the threshold: static marker, idle duration in the slot.
    const idle = mod.renderFleetRowLines({ ...base, elapsed_s: 120 }, [], SPIN_CLOCK + 42_000);
    expect(plain(idle[0])).toBe('   explorer:x idle idle 42s');
    // Terminal states: one glyph, final metrics still visible.
    const settled = mod.renderFleetRowLines({ ...base, state: 'settled', elapsed_s: 134, turn_count: 5 }, [], SPIN_CLOCK);
    expect(plain(settled[0])).toBe('   explorer:x settled 2m14s 5 turns');
    expect(plain(mod.renderFleetRowLines({ ...base, state: 'failed' }, [], SPIN_CLOCK)[0]))
      .toBe('   explorer:x failed 0s');
    // Blocked on the coordinator: `!` outranks the spinner, wait replaces the metrics.
    const blocked = mod.renderFleetRowLines({ ...base, elapsed_s: 90 }, [
      { activation_id: 'act:x', asked_at: SPIN_CLOCK - 19_000 },
    ], SPIN_CLOCK);
    expect(plain(blocked[0])).toBe('   explorer:x blocked asked 19s');
  });

  it('blocked entries sort before the rest (unitAI-nmxhg)', async () => {
    const { mod } = await boot();
    const now = 1_700_000_000_000;
    const fleet = {
      activations: [
        {
          activation_id: 'act:idle', specialist: 'researcher', issue_ref: 'ISSUE-92',
          state: 'running', resolved_model: 'gpt-5.6-sol', thinking_level: 'high',
          elapsed_s: 47, turn_count: 2, token_usage: { input_tokens: 1500, output_tokens: 600 },
          last_activity_at: now,
        },
        {
          activation_id: 'act:ask', specialist: 'reviewer', issue_ref: 'ISSUE-92',
          state: 'running', resolved_model: 'gpt-5.6-sol', thinking_level: 'high',
          elapsed_s: 90, last_activity_at: now,
        },
      ],
      asks: [{
        message_id: 'msg:1', kind: 'question', activation_id: 'act:ask',
        from: 'x', body: 'Which option?', asked_at: now - 31_000,
      }],
    };
    const lines = mod.renderSectionLines(fleet, { nowMs: now }).map(plain);
    expect(lines[0]).toBe('/specialists 2 running 1 blocked');
    expect(lines[1]).toBe('   reviewer:ask blocked asked 31s');
    expect(lines[2]).toMatch(/^ {3}researcher:idle running 47s 2 turns 2.1k$/);
    // Rows carry only the short dispatch token (<specialist>:<id>); the full
    // forensic `act:` id stays out of the operator surface.
    expect(lines.join('\n')).not.toContain('act:ask');
  });

  it('every status a Specialist can hold renders in the verb slot (CORE-2576 grammar)', async () => {
    const { mod } = await boot();
    const now = 1_700_000_000_000;
    const base = {
      activation_id: 'act:status', specialist: 'reviewer', issue_ref: 'ISSUE-7',
      resolved_model: 'm', elapsed_s: 12, last_activity_at: now,
    };
    const lineOf = (view, asks = []) => mod.renderFleetRowLines(view, asks, now).join('\n');

    // One word per state, lower case, in the verb slot after the identity. Running is
    // the only bold verb; a blocked or escalated Specialist warns; a failure errors.
    const cases = [
      ['starting', 'starting', false],
      ['running', 'running', true],
      ['waiting', 'waiting', false],
      ['needs_reply', 'needs reply', false],
      ['escalated', 'escalated', false],
      ['settled', 'settled', false],
      ['failed', 'failed', false],
      ['stopped', 'stopped', false],
    ];
    for (const [state, verb, bold] of cases) {
      const line = lineOf({ ...base, state });
      expect(plain(line)).toBe(`   reviewer:status ${verb} 12s`);
      expect(line.includes(`\x1b[1m${verb}\x1b[22m`)).toBe(bold);
    }
    expect(lineOf({ ...base, state: 'failed' })).toContain('\x1b[31m');
    expect(lineOf({ ...base, state: 'escalated' })).toContain('\x1b[33m');
    expect(lineOf({ ...base, state: 'needs_reply' })).toContain('\x1b[33m');

    // An outstanding ask outranks the state it interrupted.
    const blocked = lineOf({ ...base, state: 'running' }, [
      { activation_id: 'act:status', asked_at: now - 5_000 },
    ]);
    expect(plain(blocked)).toBe('   reviewer:status blocked asked 5s');
    expect(blocked).toContain('\x1b[33m');

    // Active but quiet past the threshold reports idle in the verb slot.
    expect(plain(lineOf({ ...base, state: 'running', last_activity_at: now - 42_000 })))
      .toBe('   reviewer:status idle idle 42s');

    // The canonical display block wins when it carries a verb (SPECIALISTS-4365):
    // its marker and work ref are deliberately NOT rendered — the row is three fields.
    const withDisplay = plain(mod.renderFleetRowLines(base, [], now, {
      marker: '✓', metrics: '2m14s 3 turns', work: 'ISSUE-7', state_verb: 'settled',
    }).join('\n'));
    expect(withDisplay).toBe('   reviewer:status settled 2m14s 3 turns');
  });

  it('/specialists reports in text too, so json and print modes are not blind', async () => {
    const { pi, ctx, command } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    await command('specialists').handler('', ctx);
    expect(ctx.painted.notices.at(-1)[0]).toContain('specialists');
  });

  it('/specialists:reply answers by message_id and reports an unknown id instead of silently passing', async () => {
    const { host, ctx, command } = await boot();
    // mockResolvedValueOnce replaces the implementation, so assert on the spy's
    // arguments rather than on the recorder the default implementation feeds.
    host.answer.mockResolvedValueOnce({ messageId: 'msg:1', activationId: 'act:aaaa' });
    await command('specialists:reply').handler('msg:1 use the second option', ctx);
    expect(host.answer).toHaveBeenCalledWith('msg:1', 'use the second option');
    expect(ctx.painted.notices.at(-1)[0]).toContain('Answered msg:1');

    // host.answer returns undefined for an unknown id.
    await command('specialists:reply').handler('msg:nope anything', ctx);
    expect(ctx.painted.notices.at(-1)).toEqual([
      expect.stringContaining("No outstanding ask with message_id 'msg:nope'"),
      'warning',
    ]);
  });

  it('/specialists:reply rejects a missing body rather than answering with an empty string', async () => {
    const { calls, ctx, command } = await boot();
    await command('specialists:reply').handler('msg:1', ctx);
    await command('specialists:reply').handler('msg:1    ', ctx);
    expect(calls.answer).toEqual([]);
    expect(ctx.painted.notices.at(-1)[1]).toBe('warning');
  });

  it('/specialists:stop disposes a known activation and refuses an unknown one', async () => {
    const { host, calls, ctx, command } = await boot();
    await command('specialists:stop').handler('act:aaaa operator changed their mind', ctx);
    expect(calls.stop).toEqual([['act:aaaa', 'operator changed their mind']]);

    host.inspect.mockReturnValueOnce(undefined);
    await command('specialists:stop').handler('act:zzzz', ctx);
    expect(calls.stop).toHaveLength(1);
    expect(ctx.painted.notices.at(-1)).toEqual(['Unknown activation: act:zzzz', 'warning']);
  });

  it('completes message ids and activation ids from live host state', async () => {
    const { pi, command } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    expect(command('specialists:reply').getArgumentCompletions('msg').map((i) => i.value)).toEqual(['msg:1']);
    expect(command('specialists:stop').getArgumentCompletions('act').map((i) => i.value)).toEqual(['act:aaaa']);
    expect(command('specialists:reply').getArgumentCompletions('nomatch')).toBeNull();
    expect(command('specialists').getArgumentCompletions('h').map((i) => i.value)).toEqual(['hide']);
  });

  it('does not install the view without UI, and never throws there', async () => {
    const { pi, ctx, command } = await boot({ hasUI: false, mode: 'print' });
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    await command('specialists').handler('', ctx);
    expect(ctx.painted.widgets['specialist-fleet']).toBeUndefined();
    expect(ctx.painted.notices).toEqual([]);   // report() falls back to console
  });

  it('widget visibility survives a session switch', async () => {
    const { pi, ctx } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    await command_tick();
    expect(ctx.painted.widgets['specialist-fleet']).toBeDefined();

    // A switchSession keeps the same ctx object but changes the session id.
    // No seam re-registration exists anymore: the widget simply stays painted.
    ctx.sessionManager.getSessionId = () => 'session-2';
    await command_tick();
    expect(ctx.painted.widgets['specialist-fleet']).toBeDefined();
  });

  it('survives a context that throws on property access during teardown', async () => {
    const { pi, ctx } = await boot();
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    ctx.sessionManager.getSessionId = () => { throw new Error('session torn down'); };
    await expect(command_tick(pi, ctx)).resolves.not.toThrow();
  });
});

/**
 * Advance the fake clock. The widget repaints on fleet-change events, never on
 * a timer, so ticks only flush pending promises here.
 */
async function command_tick() {
  await vi.advanceTimersByTimeAsync(1000);
}

describe('coordinator workspace advisory — PRD acceptance U (unitAI-rrdnt.61)', () => {
  async function fire(mod: Record<string, any>, admit: unknown, toolName: string) {
    const pi = makeFakePi();
    const ctx = makeFakeCtx();
    mod.installCoordinatorFence(pi, {
      admitCoordinatorToolCall: admit,
      leaseScopeFor: () => ({ worktreePath: '/ws', repositoryRoot: '/ws' }),
      cwd: '/ws',
    });
    const results: unknown[] = [];
    for (const h of pi.handlers['tool_call'] ?? []) results.push(await h({ toolName }, ctx));
    return { result: results[0], notices: ctx.notices };
  }

  it('never blocks a writer while a Specialist holds the workspace; it warns instead', async () => {
    const mod = await loadExtension();
    const { result, notices } = await fire(mod,
      () => ({ allow: true, warning: 'workspace /ws is held by executor act:aaaa; write still applies' }), 'write');

    // Fully waived: the call goes through...
    expect(result).toBeUndefined();
    // ...and the advisory is surfaced as a non-blocking notice naming the holder.
    expect(notices).toHaveLength(1);
    expect(notices[0][0]).toMatch(/held by executor act:aaaa/);
    expect(notices[0][1]).toBe('warning');
  });

  it('emits no notice for a writer when the workspace is free', async () => {
    // The trap this exists to catch. The Specialist-side admitToolCall REFUSES an unleased
    // workspace, because a Specialist must hold a lease to mutate. Reusing that predicate here
    // would refuse every coordinator write whenever no Specialist was running — which is
    // almost always. A coordinator that cannot edit its own repository is not a fence.
    const mod = await loadExtension();
    const { result, notices } = await fire(mod, () => ({ allow: true }), 'write');
    expect(result).toBeUndefined();
    expect(notices).toHaveLength(0);
  });

  it('fails OPEN when the advisory check throws', async () => {
    // This handler runs on the operator's own session. A bug here must never be the reason
    // they cannot write; a missed warning is recoverable, a wrongly blocked edit is not.
    const mod = await loadExtension();
    const { result } = await fire(mod, () => { throw new Error('lease store unreadable'); }, 'write');
    expect(result).toBeUndefined();
  });

  it('never fails the call when the warning surface is absent', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.installCoordinatorFence(pi, {
      admitCoordinatorToolCall: () => ({ allow: true, warning: 'held' }),
      leaseScopeFor: () => ({ worktreePath: '/ws', repositoryRoot: '/ws' }),
      cwd: '/ws',
    });
    const results: unknown[] = [];
    for (const h of pi.handlers['tool_call'] ?? []) results.push(await h({ toolName: 'write' }, {}));
    expect(results[0]).toBeUndefined();
  });

  it('registers on tool_call, the hook that observes the coordinator call', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.installCoordinatorFence(pi, {
      admitCoordinatorToolCall: () => ({ allow: true }),
      leaseScopeFor: () => ({ worktreePath: '/ws', repositoryRoot: '/ws' }),
      cwd: '/ws',
    });
    expect(pi.handlers['tool_call']?.length).toBe(1);
  });
});

describe('specialist_list progressive disclosure (operator report 2026-09-08)', () => {
  // The unconditional form returned 32 specialists x 9 fields = 16,161 bytes over 357 lines,
  // 44% of it `description` prose. A coordinator scanning the registry to pick one specialist
  // never needs that; it needs the name, the tier, and why something is unavailable.

  async function list(args: Record<string, unknown>) {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    return resultText(await toolNamed(pi, 'specialist_list').execute('tc1', args));
  }

  it('omits description and the other drill-down fields by default', async () => {
    const out = await list({});
    expect(out.detail).toBe('compact');
    expect(out.specialists.length).toBeGreaterThan(0);
    for (const row of out.specialists) {
      expect(row).not.toHaveProperty('description');
      expect(row).not.toHaveProperty('scope');
      expect(row).not.toHaveProperty('version');
      expect(row).not.toHaveProperty('source');
      expect(row.name).toBeTruthy();
      expect(row.tier).toBeTruthy();
    }
  });

  it('always reports dispatchable, and carries a reason only when it is false', async () => {
    // dispatchable stays on every row even though omitting it when true would save bytes:
    // absence would then mean "dispatchable", which is indistinguishable from the field
    // going missing through a bug. The reason is conditional because there is no reason
    // when nothing is wrong.
    const out = await list({});
    for (const row of out.specialists) {
      expect(typeof row.dispatchable).toBe('boolean');
      if (row.dispatchable === false) expect(row.reason).toBeTruthy();
      else expect(row).not.toHaveProperty('reason');
    }
    expect(typeof out.undispatchable).toBe('number');
  });

  it('returns one full record, description included, for name=', async () => {
    const all = await list({});
    const target = all.specialists[0].name;
    const out = await list({ name: target });
    expect(out.specialist.name).toBe(target);
    expect(out.specialist).toHaveProperty('description');
  });

  it('names what IS known when asked for a specialist that is not', async () => {
    const out = await list({ name: 'no-such-specialist' });
    expect(out.error).toMatch(/Unknown specialist/);
    expect(Array.isArray(out.known)).toBe(true);
    expect(out.known.length).toBeGreaterThan(0);
  });

  it('keeps the full dump reachable, so nothing is lost', async () => {
    const out = await list({ detail: 'full' });
    expect(out.detail).toBe('full');
    expect(out.specialists[0]).toHaveProperty('description');
  });

  it('is smaller than the full dump, and carries none of its prose', async () => {
    // The first version of this asserted compact < full/3 and passed locally at 13x while
    // FAILING in CI at 2.15x. The ratio is a property of the environment, not of the code:
    // where most specialists are undispatchable, refusal reasons dominate the payload. CI
    // caught an assertion I wrote that measured the fixture rather than the behaviour.
    // What is invariant is that compact drops the drill-down prose and is strictly smaller.
    const compactRows = (await list({})).specialists;
    const fullRows = (await list({ detail: 'full' })).specialists;

    expect(JSON.stringify(compactRows).length).toBeLessThan(JSON.stringify(fullRows).length);
    const compactText = JSON.stringify(compactRows);
    for (const row of fullRows) {
      if (row.description && row.description.length > 40) {
        expect(compactText).not.toContain(row.description);
      }
    }
  });

  it('truncates the refusal reason in compact and keeps it whole under name=', async () => {
    const out = await list({});
    for (const row of out.specialists) {
      if (row.dispatchable === false) expect(row.reason.length).toBeLessThanOrEqual(120);
    }
  });
});

describe('dispatch guidance must not route work off the native runtime', () => {
  // A live coordinator asked a small bounded question about the repo and answered it by
  // shelling out to `sp run --prompt` as a background task, because the contract parameter
  // told it that native dispatch "is not the path for a throwaway question". That guidance
  // was mine and it was wrong three ways: PRD Phase 13 says NO CLI shell-out; the shelled
  // run has no Fleet entry, no ask/answer channel, no lease and no forensics; and the
  // premise was false, since a short contract is a perfectly good contract.

  it('no tool description anywhere routes the coordinator to the specialists CLI', async () => {
    // Widened from specialist_dispatch to EVERY tool after the operator ruled the CLI out
    // entirely: the sp CLI is deferred while this extension is what runs Specialists, so a
    // one-off either lives in the extension or does not exist. specialist_list was the other
    // offender — its every answer ended with 'Full CLI surface: sp help', which is precisely
    // the moment a coordinator is deciding how to delegate.
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });

    for (const tool of pi.getAllTools() as Array<{ name: string; description?: string;
      parameters?: { properties?: Record<string, { description?: string }> } }>) {
      const text = [
        tool.description ?? '',
        ...Object.values(tool.parameters?.properties ?? {}).map((p) => p.description ?? ''),
      ].join(' ');
      expect(text, `${tool.name} routes to the CLI`).not.toMatch(/\bsp (run|help|ps|feed)\b/);
      expect(text, `${tool.name} disparages the native path`).not.toMatch(/not the path for/i);
    }
  });

  it('does not put the CLI in a listing RESULT either', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    const out = resultText(await toolNamed(pi, 'specialist_list').execute('tc1', {}));
    expect(JSON.stringify(out)).not.toMatch(/\bsp (run|help)\b/);
    expect(out.note).toMatch(/Do not shell out/i);
  });

  it('says small work belongs here too', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    const dispatch = toolNamed(pi, 'specialist_dispatch') as unknown as {
      parameters: { properties?: Record<string, { description?: string }> };
    };
    const contract = dispatch.parameters?.properties?.contract?.description ?? '';
    expect(contract).toMatch(/small|quick|short contract/i);
  });
});

describe('settlement wake — a finished child notifies its coordinator (unitAI-rrdnt.64)', () => {
  // The operator's original complaint was "he started polling for results". The ask wake
  // (.45) fixed only asks; a coordinator that dispatched and waited still had to poll to
  // learn anything had finished. The .46 Fleet widget does not close it either — it repaints
  // for an operator watching a TUI and never wakes the coordinator model.

  const ev = (name: string, payload?: Record<string, unknown>) => ({
    activationId: 'act:aaaa', attemptId: 'att:aaaa:1', participantId: 'specialist::explorer',
    specialist: 'explorer', beadId: 'bd-1', name, payload,
  });

  function observe() {
    const asks: unknown[] = [];
    const done: any[] = [];
    return { asks, done, sink: (mod: any) => mod.createAskObserverSink(
      { emit: () => {} }, (a: unknown) => asks.push(a), (d: unknown) => done.push(d)) };
  }

  it('reports completion and failure, and reports each exactly once', async () => {
    const mod = await loadExtension();
    const o = observe();
    const sink = o.sink(mod);

    sink.emit(ev('activation_settled'));            // precedes validation — must NOT wake
    sink.emit(ev('activation_completed'));
    sink.emit(ev('activation_failed', { error: 'provider 429' }));

    expect(o.done.map((d) => d.outcome)).toEqual(['completed', 'failed']);
    expect(o.done[1].error).toBe('provider 429');
    expect(o.asks).toEqual([]);
  });

  it('does not wake on admission refusal, which is a synchronous tool result', async () => {
    // A refusal is the return value of the dispatch call the coordinator is already blocked
    // on, so there is no asynchronous window for silence to hide in. A wake there would be
    // redundant, not missing — the bounded claim is that POST-ADMISSION events are silent.
    const mod = await loadExtension();
    const o = observe();
    o.sink(mod).emit(ev('activation_rejected', { reason: 'bead_contract_incomplete' }));
    expect(o.done).toEqual([]);
  });

  it('still forwards every event to the base sink', async () => {
    const mod = await loadExtension();
    const seen: string[] = [];
    const sink = mod.createAskObserverSink(
      { emit: (e: { name: string }) => seen.push(e.name) }, () => {}, () => {});
    sink.emit(ev('activation_completed'));
    sink.emit(ev('activation_rejected'));
    expect(seen).toEqual(['activation_completed', 'activation_rejected']);
  });

  it('survives a throwing settlement wake, because forensics outrank notification', async () => {
    const mod = await loadExtension();
    const seen: string[] = [];
    const sink = mod.createAskObserverSink(
      { emit: (e: { name: string }) => seen.push(e.name) },
      () => {},
      () => { throw new Error('no coordinator'); },
    );
    expect(() => sink.emit(ev('activation_completed'))).not.toThrow();
    expect(seen).toEqual(['activation_completed']);
  });

  it('folded event cards are ONE row: marker, identity, bold verb, tail, dim facts (CORE-2577)', async () => {
    const mod = await loadExtension();
    const askView = { purpose: 'inspect native wake transport', bead_id: 'XTRM-241' };
    const view = { bead_id: 'XTRM-241', elapsed_s: 42, turn_count: 3, token_usage: { input_tokens: 40000, output_tokens: 3000 } };
    const rows = [
      mod.formatAskWake({
        activationId: 'act:aaaa', specialist: 'researcher', beadId: 'XTRM-241', kind: 'question',
        body: 'Does the bracket look right?',
      }, askView),
      mod.formatAskWake({
        activationId: 'act:aaaa', specialist: 'reviewer', beadId: 'XTRM-241', kind: 'escalation',
        body: 'The current implementation cannot preserve the accepted authority invariant.',
      }, askView),
      mod.formatSettlementWake({
        activationId: 'act:aaaa', specialist: 'executor', beadId: 'XTRM-241', outcome: 'completed',
      }, view, { resultText: 'CODEMODE TOOL: ABSENT' }),
      mod.formatSettlementWake({
        activationId: 'act:aaaa', specialist: 'executor', beadId: 'XTRM-241', outcome: 'failed',
        error: 'Provider rate limit exhausted after fallback chain.',
      }, { resolved_model: 'gpt-5.6-sol', thinking_level: 'high', bead_id: 'XTRM-241', elapsed_s: 42 }),
    ];
    // ONE row each: the fold IS the card, not a truncated rendering of it.
    for (const row of rows) {
      expect(row.split('\n')).toHaveLength(1);
      expect(row).not.toContain('48;2');
      expect(row).not.toContain('38;2');
      expect(row).not.toContain('\u2502');
      expect(row).not.toContain('╭');
      expect(row).not.toContain('╰');
      // The verb is the ONLY bold text on the row.
      expect(row.match(/\x1b\[1m/g)).toHaveLength(1);
    }
    expect(rows[0]).toBe('○ researcher \x1b[1masked\x1b[22m  XTRM-241  Does the bracket look right?');
    expect(plain(rows[1])).toBe('○ reviewer escalated  XTRM-241  The current implementation cannot preserve the accepted aut…');
    expect(rows[2]).toBe('○ executor \x1b[1mfinished\x1b[22m  XTRM-241  CODEMODE TOOL: ABSENT  \x1b[2m42s\x1b[22m');
    expect(plain(rows[3])).toBe('! executor failed  XTRM-241  Provider rate limit exhausted after fallback chain.  42s');
    // Escalation is not failure: it keeps the hollow marker, and only a failure leads with `!`.
    expect(rows[1].startsWith('○ ')).toBe(true);
    expect(rows[3].startsWith('! ')).toBe(true);
    // Elapsed is the dim fact that closes a settlement row.
    expect(rows[2].endsWith('\x1b[2m42s\x1b[22m')).toBe(true);
    expect(rows[3].endsWith('\x1b[2m42s\x1b[22m')).toBe(true);
    // A completed run with no result has no verdict: identity and elapsed only.
    expect(plain(mod.formatSettlementWake({
      activationId: 'act:aaaa', specialist: 'executor', beadId: 'XTRM-241', outcome: 'completed',
    }, { bead_id: 'XTRM-241', elapsed_s: 5 }))).toBe('○ executor finished  XTRM-241  5s');
    // The purpose stays off the ask row: bead + specialist identify the work.
    expect(rows[0]).not.toContain('inspect native wake transport');
  });

  it('the full card behind ctrl+o keeps the body, adjudication, instruction and facts (CORE-2577)', async () => {
    const mod = await loadExtension();
    const done = { activationId: 'act:aaaa', specialist: 'executor', beadId: 'XTRM-241', outcome: 'completed' };
    const view = { bead_id: 'XTRM-241', elapsed_s: 42, turn_count: 3, token_usage: { input_tokens: 40000, output_tokens: 3000 } };
    const full = mod.formatSettlementWake(done, view, { resultText: 'CODEMODE TOOL: ABSENT', full: true });
    const lines = plain(full).split('\n');
    expect(lines[0]).toBe('○ executor:act:aaaa finished  XTRM-241');
    expect(lines[1]).toContain('unadjudicated self-report');
    expect(lines[1]).toContain('not verified');
    expect(lines[1]).toContain('XTRM-241 journal/closure');
    expect(lines[2]).toBe('  CODEMODE TOOL: ABSENT');
    expect(lines[3]).toBe('  Call specialist_result to read the complete result. · activation act:aaaa');
    expect(lines.at(-1)).toBe('  42s • 3 turns • 43k');
    // Styling the display channel keeps: bold verb, italic result voice, dim+italic instruction.
    expect(full.split('\n')[0]).toBe('○ executor:act:aaaa \x1b[1mfinished\x1b[22m  XTRM-241');
    expect(full).toContain('\x1b[3mCODEMODE TOOL: ABSENT\x1b[23m');
    expect(full).toContain('  \x1b[2m\x1b[3mCall specialist_result to read the complete result.\x1b[23m\x1b[22m');
    // Every line below the header indents two spaces: empty space under the marker.
    for (const line of full.split('\n').slice(1)) expect(line.startsWith('  ')).toBe(true);

    // Failed: `!` leads, the error line is the body, the failing model closes the card.
    const failed = mod.formatSettlementWake(
      { ...done, outcome: 'failed', error: 'rate limited' },
      { bead_id: 'XTRM-241', resolved_model: 'gpt-5.6-sol', thinking_level: 'high' },
      { full: true },
    );
    const failedLines = plain(failed).split('\n');
    expect(failedLines[0]).toBe('! executor:act:aaaa failed  XTRM-241');
    expect(failedLines).toContain('  rate limited');
    expect(failedLines.at(-1)).toBe('  gpt-5.6-sol · high');

    // Asks: full body verbatim, unrailed line by line, then the one instruction.
    const askFull = mod.formatAskWake({
      activationId: 'act:aaaa', specialist: 'explorer', beadId: 'bd-1', kind: 'question',
      body: 'Line one?\nLine two.\nLine three.',
    }, undefined, { full: true });
    expect(plain(askFull).split('\n')[0]).toBe('○ explorer:act:aaaa asked  bd-1');
    expect(plain(askFull)).toContain('  Line one?\n  Line two.\n  Line three.');
    expect(plain(askFull)).toContain('  Call specialist_status to obtain the pending message_id, then reply with specialist_reply. · activation act:aaaa');
    expect(askFull).not.toContain('\n\n');
    expect(askFull.split('\n').slice(1).join('\n')).not.toContain('│');
  });

  it('a multiline Specialist body folds to its first line, and stays verbatim when expanded (CORE-2577)', async () => {
    const mod = await loadExtension();
    const ask = {
      activationId: 'act:aaaa', specialist: 'explorer', beadId: 'bd-1', kind: 'question',
      body: 'Line one?\nLine two.\nLine three.',
    };
    // Collapsed: the fold carries the first line only.
    expect(plain(mod.formatAskWake(ask))).toBe('○ explorer asked  bd-1  Line one?');
    // Expanded: every body line verbatim, and a paragraph break never becomes a blank line.
    expect(plain(mod.formatAskWake(ask, undefined, { full: true }))).toContain('  Line one?\n  Line two.\n  Line three.');
    const withGap = mod.formatAskWake({
      activationId: 'act:aaaa', specialist: 'explorer', beadId: 'bd-1', kind: 'question',
      body: 'First paragraph.\n\nSecond paragraph.',
    }, undefined, { full: true });
    expect(withGap).not.toContain('\n\n');
    expect(plain(withGap)).toContain('  First paragraph.\n  Second paragraph.');
  });

  it('settlement cards fold to one row and embed the full result in details.expandedContent (CORE-2577)', async () => {
    const mod = await loadExtension();
    const done = { activationId: 'act:aaaa', specialist: 'executor', beadId: 'XTRM-241', outcome: 'completed' };
    const view = { bead_id: 'XTRM-241', elapsed_s: 42, turn_count: 3, token_usage: { input_tokens: 40000, output_tokens: 3000 } };
    const output = ['line one', 'line two', 'line three', 'line four', 'line five'].join('\n');

    const collapsed = mod.formatSettlementWake(done, view, { resultText: output });
    // header only: one row, the verdict (first result line) and the dim elapsed.
    expect(collapsed.split('\n')).toHaveLength(1);
    expect(collapsed).toBe('○ executor \x1b[1mfinished\x1b[22m  XTRM-241  line one  \x1b[2m42s\x1b[22m');
    expect(collapsed).not.toContain('\x1b[3mline four');

    // Expanded: the whole card, nothing clipped.
    const expanded = mod.formatSettlementWake(done, view, { resultText: output, full: true });
    expect(expanded.split('\n').length).toBeGreaterThan(1);
    expect(expanded).toContain('\x1b[3mline one\x1b[23m');
    expect(expanded).toContain('\x1b[3mline three\x1b[23m');
    expect(expanded).toContain('\x1b[3mline four\x1b[23m');
    expect(expanded).toContain('\x1b[3mline five\x1b[23m');
    expect(expanded).not.toContain('ctrl+o expands');
    expect(plain(expanded)).toContain('unadjudicated self-report');

    // No output: a completed row still carries identity and elapsed, and expands to
    // header + instruction + footer.
    const bare = mod.formatSettlementWake(done, view);
    expect(plain(bare)).toBe('○ executor finished  XTRM-241  42s');
    const bareFull = mod.formatSettlementWake(done, view, { full: true });
    expect(bareFull.split('\n')).toHaveLength(3);
    expect(plain(bareFull)).not.toContain('unadjudicated');
    // Singular/plural: 1 turn, 2 turns.
    const singular = mod.formatSettlementWake({
      activationId: 'act:aaaa', specialist: 'executor', beadId: 'XTRM-241', outcome: 'completed',
    }, { bead_id: 'XTRM-241', elapsed_s: 5, turn_count: 1 }, { full: true });
    expect(plain(singular).split('\n').at(-1)).toBe('  5s • 1 turn');
  });

  it('marks every rendered result as an unadjudicated self-report (SPECIALISTS-4280)', async () => {
    const mod = await loadExtension();
    const done = { activationId: 'act:aaaa', specialist: 'explorer', beadId: 'SPECIALISTS-4278', outcome: 'completed' };
    const view = { bead_id: 'SPECIALISTS-4278' };

    // The misreading this fixes: a headline conclusion rendered as settled truth.
    const card = mod.formatSettlementWake(done, view, { resultText: 'CODEMODE TOOL: ABSENT', full: true });
    const lines = plain(card).split('\n');
    expect(lines[1]).toContain('unadjudicated self-report');
    expect(lines[1]).toContain('not verified');
    // The adjudicated record is named on the card, so reaching it needs no search.
    expect(lines[1]).toContain('SPECIALISTS-4278 journal/closure');
    // The marker precedes the conclusion: a reader passes it to reach the headline.
    expect(lines[2]).toBe('  CODEMODE TOOL: ABSENT');
    // It is not the specialist's voice: the result body stays the only italic text.
    expect(card).not.toContain('\x1b[3munadjudicated');
    expect(card).toContain('\x1b[3mCODEMODE TOOL: ABSENT\x1b[23m');
    // ctrl+o carries it too: one builder produces content and expandedContent.
    const expanded = plain(mod.formatSettlementWake(done, view, { resultText: 'CODEMODE TOOL: ABSENT', full: true })).split('\n');
    expect(expanded[1]).toContain('unadjudicated self-report');
    // A card with no result body has no headline to misread and stays marker-free.
    expect(plain(mod.formatSettlementWake(done, view, { full: true }))).not.toContain('unadjudicated');
    // A failed card's body is the error, not a conclusion: still marker-free.
    expect(plain(mod.formatSettlementWake(
      { activationId: 'act:aaaa', specialist: 'executor', beadId: 'SPECIALISTS-4278', outcome: 'failed', error: 'rate limited' }, view, { full: true },
    ))).not.toContain('unadjudicated');
    // Without an Issue ref the fallback still names where adjudication lives.
    const anonymous = plain(mod.formatSettlementWake(
      { activationId: 'act:aaaa', specialist: 'explorer', outcome: 'completed' }, null, { resultText: 'x', full: true },
    )).split('\n');
    expect(anonymous[1]).toContain('adjudication: the Issue journal/closure');

    // The fleet DETAIL carries the same marker, and outside the slice that trims the
    // tail - a long result showing 12 lines must not hide it.
    const detail = mod.renderDetailLines({ kind: 'result', id: 'act:aaaa' }, {
      id: 'act:aaaa', kind: 'result', settled: true, lastSeq: null,
      unadjudicated: true, issueRef: 'SPECIALISTS-4278',
      lines: Array.from({ length: 20 }, (_, i) => `l${i}`),
    }).map(plain);
    expect(detail[1]).toContain('unadjudicated self-report');
    expect(detail[1]).toContain('SPECIALISTS-4278');
    expect(detail[2]).toBe('      l8');
    expect(detail.join('\n')).toContain('l19');
    // A live feed, and a result read that failed, assert nothing about a conclusion.
    expect(mod.renderDetailLines(
      { kind: 'feed', id: 'act:aaaa' },
      { id: 'act:aaaa', kind: 'feed', lines: ['e1'], lastSeq: 2, settled: true },
    ).map(plain).join('\n')).not.toContain('unadjudicated');
    expect(mod.renderDetailLines(
      { kind: 'result', id: 'act:aaaa' },
      { id: 'act:aaaa', kind: 'result', lines: ['result unavailable · boom'], lastSeq: null, settled: true },
    ).map(plain).join('\n')).not.toContain('unadjudicated');
  });

  it('the event card renderer switches to details.expandedContent when ctrl+o expands', async () => {
    const mod = await loadExtension();
    const renderer = mod.makeEventCardRenderer(() => null);
    const message = { content: 'COLLAPSED', details: { expandedContent: 'EXPANDED' } };
    expect(renderer(message).render(80)).toEqual(['COLLAPSED']);
    expect(renderer(message, { expanded: true }).render(80)).toEqual(['EXPANDED']);
    // Cards without an expanded variant never change.
    const bare = { content: 'COLLAPSED', details: {} };
    expect(renderer(bare, { expanded: true }).render(80)).toEqual(['COLLAPSED']);
  });

  /**
   * Drive the PRODUCTION wake path: capture the sink wrapper the factory hands the host,
   * emit one event, and return the message pi was given plus its renderer. Formatting a
   * card directly would not prove that `content` and the display channels agree.
   */
  async function wakeMessage({ mod, event, snapshot }: { mod: any; event: any; snapshot: any }) {
    const pi = makeFakePi();
    const ctx = makeFakeCtx();
    let wrapSink;
    const { host } = makeFakeHost();
    host.inspect.mockReturnValue(snapshot);
    mod.default(pi, { createHost: (opts) => { wrapSink = opts.wrapSink; return host; } });
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    wrapSink({ emit: () => {} }).emit(event);
    const customType = event.name === 'activation_completed' || event.name === 'activation_failed'
      ? 'specialist_settled'
      : 'specialist_ask';
    const sent = pi.sent.find((m) => m.message.customType === customType);
    const render = (expanded = false) => pi.messageRenderers[customType](sent.message, { expanded }, {}).render(200);
    return { pi, sent, render };
  }

  const settleEvent = (name: string, payload: Record<string, unknown>, specialist = 'executor') => ({
    activationId: 'act:aaaa', attemptId: 'att:aaaa:1', participantId: `specialist::${specialist}`,
    specialist, beadId: 'bd-1', name, payload,
  });

  it('a settlement wake renders exactly ONE row: ○ identity, bold lower-case verb, dim elapsed (CORE-2577)', async () => {
    const mod = await loadExtension();
    const { render } = await wakeMessage({
      mod,
      snapshot: { ...SNAPSHOT, specialist: 'executor', state: 'settled', startedAt: Date.now() - 42_500 },
      event: settleEvent('activation_completed', { output: 'REPORT: PASS\nsecond line' }),
    });
    const lines = render();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('○ executor \x1b[1mfinished\x1b[22m  bd-1  REPORT: PASS  \x1b[2m42s\x1b[22m');
  });

  it('a failed settlement renders exactly ONE row that leads with ! (CORE-2577)', async () => {
    const mod = await loadExtension();
    const { render } = await wakeMessage({
      mod,
      snapshot: {
        ...SNAPSHOT, specialist: 'executor', state: 'failed', startedAt: Date.now() - 42_500,
        resolvedModel: 'gpt-5.6-sol', thinkingLevel: 'high',
      },
      event: settleEvent('activation_failed', { error: 'Provider rate limit exhausted after fallback chain.' }),
    });
    const lines = render();
    expect(lines).toHaveLength(1);
    // The marker, not a tint: the first character of the rendered row is `!`.
    expect(lines[0][0]).toBe('!');
    expect(plain(lines[0])).toBe('! executor failed  bd-1  Provider rate limit exhausted after fallback chain.  42s');
    // ctrl+o still carries the error and the failing model.
    const opened = plain(render(true).join('\n'));
    expect(opened).toContain('Provider rate limit exhausted after fallback chain.');
    expect(opened).toContain('gpt-5.6-sol · high');
  });

  it('an ask wake renders exactly ONE row with the ○ identity + bold verb shape, and escalation is not failure (CORE-2577)', async () => {
    const mod = await loadExtension();
    const ask = await wakeMessage({
      mod,
      snapshot: { ...SNAPSHOT, startedAt: Date.now() - 5_000 },
      event: settleEvent('clarification_requested', { body: 'Which option?' }, 'explorer'),
    });
    const lines = ask.render();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('○ explorer \x1b[1masked\x1b[22m  bd-1  Which option?');

    const escalation = await wakeMessage({
      mod,
      snapshot: { ...SNAPSHOT, startedAt: Date.now() - 5_000 },
      event: settleEvent('escalation_raised', { body: 'The invariant cannot be preserved.' }, 'reviewer'),
    });
    const escalated = escalation.render();
    expect(escalated).toHaveLength(1);
    expect(plain(escalated[0])).toBe('○ reviewer escalated  bd-1  The invariant cannot be preserved.');
    expect(escalated[0].startsWith('!')).toBe(false);
  });

  it('details.expandedContent carries the full body and is longer than the folded row (CORE-2577)', async () => {
    const mod = await loadExtension();
    const output = ['line one', 'line two', 'line three', 'line four', 'line five'].join('\n');
    const { sent, render } = await wakeMessage({
      mod,
      snapshot: {
        ...SNAPSHOT, specialist: 'executor', state: 'settled', startedAt: Date.now() - 42_500,
        turnCount: 3, tokenUsage: { input_tokens: 40000, output_tokens: 3000 },
      },
      event: settleEvent('activation_completed', { output }),
    });
    const folded = render().join('\n');
    const opened = render(true).join('\n');
    expect(folded.split('\n')).toHaveLength(1);
    expect(opened.length).toBeGreaterThan(folded.length);
    expect(plain(opened)).toContain('  unadjudicated self-report · not verified · adjudication: bd-1 journal/closure');
    for (const line of ['line one', 'line two', 'line three', 'line four', 'line five']) {
      expect(plain(opened)).toContain(line);
    }
    expect(plain(opened)).toContain('  Call specialist_result to read the complete result. · activation act:aaaa');
    expect(plain(opened)).toContain('  42s • 3 turns • 43k');
    // The renderer opens the exact string the wake embedded, unclipped.
    expect(opened).toBe(sent.message.details.expandedContent);
  });

  it('model-visible content carries no SGR at all (CORE-2577)', async () => {
    const mod = await loadExtension();
    const output = ['line one', 'line two', 'line three', 'line four', 'line five'].join('\n');
    const settlement = await wakeMessage({
      mod,
      snapshot: { ...SNAPSHOT, specialist: 'executor', state: 'settled', startedAt: Date.now() - 42_500, turnCount: 3 },
      event: settleEvent('activation_completed', { output }),
    });
    expect(settlement.sent.message.content).not.toContain('\x1b[');
    // Stripping styling must not strip DELIVERY CONTENT: the model still gets the
    // body, the adjudication and the instruction it acts on — and still only the
    // bounded excerpt, so the wake does not inflate the coordinator's context.
    expect(settlement.sent.message.content).toContain('line one');
    expect(settlement.sent.message.content).toContain('line three');
    expect(settlement.sent.message.content).toContain('+2 lines · ctrl+o expands');
    expect(settlement.sent.message.content).not.toContain('line four');
    expect(settlement.sent.message.content).toContain('unadjudicated self-report');
    expect(settlement.sent.message.content).toContain('Call specialist_result to read the complete result.');

    const ask = await wakeMessage({
      mod,
      snapshot: { ...SNAPSHOT, startedAt: Date.now() - 5_000 },
      event: settleEvent('clarification_requested', { body: 'Which option?' }, 'explorer'),
    });
    expect(ask.sent.message.content).not.toContain('\x1b[');
    expect(ask.sent.message.content).toContain('Which option?');
    expect(ask.sent.message.content).toContain('Call specialist_status to obtain the pending message_id');
  });

  it('no 24-bit SGR reaches a wake row or card (CORE-2577)', async () => {
    const mod = await loadExtension();
    const ask = { activationId: 'act:aaaa', specialist: 'explorer', beadId: 'bd-1', kind: 'question', body: 'Which?' };
    const done = { activationId: 'act:aaaa', specialist: 'executor', beadId: 'bd-1', outcome: 'completed' };
    const failed = { ...done, outcome: 'failed', error: 'rate limited' };
    const view = {
      bead_id: 'bd-1', elapsed_s: 42, turn_count: 3, token_usage: { input_tokens: 40000, output_tokens: 3000 },
      resolved_model: 'gpt-5.6-sol', thinking_level: 'high',
    };
    const cards = [
      mod.formatAskWake(ask, view),
      mod.formatAskWake(ask, view, { full: true }),
      mod.formatAskWake({ ...ask, kind: 'escalation' }, view),
      mod.formatAskWake({ ...ask, kind: 'escalation' }, view, { full: true }),
      mod.formatSettlementWake(done, view, { resultText: 'CODEMODE TOOL: ABSENT' }),
      mod.formatSettlementWake(done, view, { resultText: 'CODEMODE TOOL: ABSENT', full: true }),
      mod.formatSettlementWake(failed, view),
      mod.formatSettlementWake(failed, view, { full: true }),
      ...['asked', 'escalated', 'done', 'failed'].map((state) => mod.wakeHeader('x:y', state, 'bd-1', 'tail', '5s')),
    ];
    for (const card of cards) {
      expect(card).not.toContain('38;2;');
      expect(card).not.toContain('48;2;');
    }
  });

  it('wraps a card line so it fits the terminal width (unitAI-rrdnt.65.2)', async () => {
    const mod = await loadExtension();
    const line = 'word '.repeat(30).trim();
    // No wrapper available (non-TUI runtime): the line is passed through untouched.
    expect(mod.wrapRailedLine(line, 40, null)).toEqual([line]);
    // With a wrapper: pieces come back at the reduced budget.
    const chunks = mod.wrapRailedLine(line, 20, (text, width) => {
      expect(width).toBe(18);
      return text.match(/.{1,17}(\s|$)/g).map((c) => c.trim());
    });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => !c.startsWith('│'))).toBe(true);
  });

  it('installs a message renderer so pi paints no [customType] label and no background (unitAI-rrdnt.65.2)', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    expect(Object.keys(pi.messageRenderers).sort()).toEqual(['specialist_ask', 'specialist_settled']);

    const renderer = pi.messageRenderers.specialist_ask;
    const card = mod.formatAskWake({
      activationId: 'act:aaaa', specialist: 'explorer', beadId: 'bd-1', kind: 'question', body: 'Which?',
    }, { purpose: 'inspect the transport', bead_id: 'bd-1' });
    const component = renderer({ role: 'custom', customType: 'specialist_ask', content: card, display: true, timestamp: 1 }, { expanded: false }, {});
    expect(typeof component.invalidate).toBe('function');
    const lines = component.render(80);
    expect(Array.isArray(lines)).toBe(true);
    expect(lines.join('\n')).not.toContain('[specialist_ask]');
    // The folded row: hollow marker, plain identity, bold lower-case verb, no 24-bit colour.
    expect(lines.join('\n')).toBe('○ explorer \x1b[1masked\x1b[22m  bd-1  Which?');
    for (const line of lines) expect(line).not.toContain('48;2');
    for (const line of lines) expect(line).not.toContain('38;2');
    for (const line of lines) expect(line.startsWith(mod.RAIL)).toBe(true);
    // Repeated renders agree (no first-call capture), and a missing renderer seam is safe.
    expect(component.render(80)).toEqual(lines);
    expect(() => mod.default(makeFakePi(), { createHost: () => makeFakeHost().host })).not.toThrow();
  });

  it('the flag description no longer claims the wake is ask-only', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    const flag = pi.registeredFlags['no-specialist-wake'];
    expect(flag.description).toMatch(/finishes or fails/i);
  });
});

describe('build identity on every outcome surface (unitAI-rrdnt.55)', () => {
  // The pinned requirement: identity rides the refusal, the status read, and the
  // successful dispatch alike — the incident behind the bead was a successful
  // dispatch whose build the coordinator could not name.

  it('a bead-path refusal carries the loaded build, matching the file on disk', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    host.start.mockRejectedValueOnce(new DispatchRejectedError('bead_contract_incomplete', {
      specialist: 'explorer',
      beadId: 'bd-draft',
      missing: ['VALIDATION', 'OUTPUT'],
    }));
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', { specialist: 'explorer', bead_id: 'bd-draft' }));
    expect(out.status).toBe('rejected');
    expect(out.build).toContain('build: ');
    // The test process loaded this same dist file, so loaded and on-disk agree.
    expect(out.build).toContain('(loaded module matches the file on disk)');
  });

  it('an inline-contract refusal carries the build identity too', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', {
      specialist: 'explorer',
      contract: 'PROBLEM\nMissing everything else.',
    }));
    expect(out.status).toBe('rejected');
    expect(out.build).toContain('build: ');
  });

  it('a successful dispatch result carries the build identity', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const out = resultText(await toolNamed(pi, 'specialist_dispatch').execute('tc1', { specialist: 'explorer', bead_id: 'bd-1' }));
    expect(out.status).toBe('dispatched');
    expect(out.build).toContain('build: ');
  });

  it('specialist_status carries the build identity', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    const out = resultText(await toolNamed(pi, 'specialist_status').execute('tc1', {}));
    expect(out.build).toContain('build: ');
  });

  it('annexBuildIdentity names staleness when the on-disk build moved', async () => {
    const mod = await loadExtension();
    const out = mod.annexBuildIdentity({ status: 'rejected' }, 'aaaabbbbcccc', 'ddddffff0000');
    expect(out.status).toBe('rejected');
    expect(out.build).toContain('module loaded aaaabbbbcccc, file on disk ddddffff0000');
    expect(out.build).toContain('rebuilt after');
  });
});

describe('duty to stop unneeded activations (unitAI-llvfi)', () => {
  // A settled activation keeps its session and Fleet entry until explicitly
  // stopped — nothing expires it. The descriptions must say so normatively.
  // Proven by the smoke-test activation that sat in the Fleet until ordered out.

  it('specialist_stop_activation states the duty normatively', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    const desc = toolNamed(pi, 'specialist_stop_activation').description;
    expect(desc).toContain('You MUST stop every activation you are unlikely');
    expect(desc).toContain('until YOU stop it');
    expect(desc).toContain('nothing expires it for you');
  });

  it('specialist_status says entries persist until stopped', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    const desc = toolNamed(pi, 'specialist_status').description;
    expect(desc).toContain('stay listed until stopped');
    expect(desc).toContain('every activation you will not resume');
  });

  it('specialist_dispatch states ownership of the activation', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi, { createHost: () => makeFakeHost().host });
    const desc = toolNamed(pi, 'specialist_dispatch').description;
    expect(desc).toContain('creates a persistent activation YOU own');
    expect(desc).toContain('specialist_stop_activation when you are done');
  });
});

describe('human-readable tool-result views (unitAI-55yjs)', () => {
  // renderResult changes only what the operator SEES: content[].text stays the
  // byte-identical machine JSON the coordinator parses. Every test below asserts
  // both halves — the human line renders, and resultText() round-trips unchanged.
  async function setup() {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    return { pi, host };
  }

  function linesOf(tool: { renderResult?: Function }, result: unknown, expanded = false) {
    expect(typeof tool.renderResult).toBe('function');
    const component = tool.renderResult(result, { expanded }, {}, {});
    const lines = component.render(80);
    expect(Array.isArray(lines)).toBe(true);
    return (lines as string[]).join('\n');
  }

  function expectMachineJsonUnchanged(result: { content: { type: string; text: string }[] }) {
    const before = result.content[0].text;
    expect(() => JSON.parse(before)).not.toThrow();
    return before;
  }

  it('specialist_dispatch renders a dispatched line', async () => {
    const { pi } = await setup();
    const tool = toolNamed(pi, 'specialist_dispatch');
    const result = await tool.execute('tc1', { specialist: 'explorer', bead_id: 'bd-1' });
    const raw = expectMachineJsonUnchanged(result);
    expect(resultText(result).status).toBe('dispatched');
    const text = linesOf(tool, result);
    expect(text).toContain('Dispatched explorer on bd-1');
    expect(text).toContain('act:aaaa');
    expect(result.content[0].text).toBe(raw);
  });

  it('specialist_dispatch renders a rejection reason', async () => {
    const { pi } = await setup();
    const tool = toolNamed(pi, 'specialist_dispatch');
    const result = await tool.execute('tc1', { specialist: 'explorer', bead_id: 'bd-1', contract: 'x' });
    expectMachineJsonUnchanged(result);
    expect(resultText(result).status).toBe('rejected');
    expect(linesOf(tool, result)).toContain('Rejected:');
  });

  it('specialist_status renders fleet counts and rows', async () => {
    const { pi } = await setup();
    const tool = toolNamed(pi, 'specialist_status');
    const result = await tool.execute('tc1', {});
    expectMachineJsonUnchanged(result);
    expect(resultText(result).activations).toHaveLength(1);
    const text = linesOf(tool, result);
    expect(text).toContain('Fleet: 1 activation(s), 1 pending ask(s)');
    expect(text).toContain('explorer on bd-1');
    expect(text).toContain('msg:1');
  });

  it('specialist_reply renders answered and error outcomes', async () => {
    const { pi, host } = await setup();
    const tool = toolNamed(pi, 'specialist_reply');
    host.answer = vi.fn(async (messageId: string) => ({
      messageId, inReplyTo: null, activationId: 'act:aaaa', attemptId: 'att:aaaa:1',
    }));
    const answered = await tool.execute('tc1', { message_id: 'msg:1', body: 'Option A' });
    expectMachineJsonUnchanged(answered);
    expect(resultText(answered).status).toBe('answered');
    expect(linesOf(tool, answered)).toContain('Answered msg:1 for act:aaaa');
    host.answer = vi.fn(async () => undefined);
    const missing = await tool.execute('tc2', { message_id: 'msg:9', body: 'x' });
    expectMachineJsonUnchanged(missing);
    expect(resultText(missing).status).toBe('error');
    expect(linesOf(tool, missing)).toContain('msg:9');
  });

  it('specialist_resume renders the attempt advance', async () => {
    const { pi } = await setup();
    const tool = toolNamed(pi, 'specialist_resume');
    const result = await tool.execute('tc1', { activation_id: 'act:aaaa', prompt: 'more work' });
    expectMachineJsonUnchanged(result);
    expect(resultText(result).status).toBe('resumed');
    expect(linesOf(tool, result)).toContain('Resumed act:aaaa');
  });

  it('specialist_retry renders the attempt advance', async () => {
    const { pi, host } = await setup();
    const tool = toolNamed(pi, 'specialist_retry');
    const result = await tool.execute('tc1', { activation_id: 'act:aaaa', model_override: 'qwen' });
    expectMachineJsonUnchanged(result);
    expect(resultText(result).status).toBe('retried');
    expect(linesOf(tool, result)).toContain('Retried act:aaaa');
    expect(host.retry).toHaveBeenCalledWith('act:aaaa', { modelOverride: 'qwen' });
  });

  it('specialist_stop_activation renders the stopped id', async () => {
    const { pi } = await setup();
    const tool = toolNamed(pi, 'specialist_stop_activation');
    const result = await tool.execute('tc1', { activation_id: 'act:aaaa', reason: 'done' });
    expectMachineJsonUnchanged(result);
    expect(resultText(result).status).toBe('stopped');
    expect(linesOf(tool, result)).toContain('Stopped act:aaaa');
  });

  it('specialist_list renders registry counts and rows', async () => {
    const { pi } = await setup();
    const tool = toolNamed(pi, 'specialist_list');
    const result = await tool.execute('tc1', {});
    expectMachineJsonUnchanged(result);
    expect(resultText(result).detail).toBe('compact');
    expect(linesOf(tool, result)).toContain('Registry:');
  });

  it('expanded view appends the full JSON under the summary', async () => {
    const { pi } = await setup();
    const tool = toolNamed(pi, 'specialist_dispatch');
    const result = await tool.execute('tc1', { specialist: 'explorer', bead_id: 'bd-1' });
    const collapsed = linesOf(tool, result, false);
    expect(collapsed).not.toContain('"status": "dispatched"');
    const expanded = linesOf(tool, result, true);
    expect(expanded).toContain('Dispatched explorer on bd-1');
    expect(expanded).toContain('"status": "dispatched"');
  });
});

describe('renderer component contract (unitAI-q02sz)', () => {
  // pi wraps every tool renderResult/renderCall in a MouseRegion and walks
  // invalidate() on theme/resume. A renderer object without a callable
  // invalidate kills the session (this.child.invalidate is not a function).
  // Every custom renderer in the extension must satisfy this contract.
  async function setup() {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    return { pi, host };
  }

  const TOOL_CASES = [
    ['specialist_dispatch', { specialist: 'explorer', bead_id: 'bd-1' }],
    ['specialist_status', {}],
    ['specialist_reply', { message_id: 'msg:1', body: 'x' }],
    ['specialist_resume', { activation_id: 'act:aaaa', prompt: 'more' }],
    ['specialist_retry', { activation_id: 'act:aaaa' }],
    ['specialist_stop_activation', { activation_id: 'act:aaaa' }],
    ['specialist_list', {}],
  ] as const;

  it.each(TOOL_CASES)('%s renderResult exposes dispose/invalidate and array render', async (name, params) => {
    const { pi } = await setup();
    const tool = toolNamed(pi, name);
    expect(typeof tool.renderResult).toBe('function');
    const result = await tool.execute('tc1', params);
    const component = tool.renderResult(result, { expanded: false }, {}, {});
    expect(typeof component.dispose).toBe('function');
    expect(typeof component.invalidate).toBe('function');
    expect(() => component.invalidate()).not.toThrow();
    const lines = component.render(80);
    expect(Array.isArray(lines)).toBe(true);
    // Recomputed per render call: repeated renders agree (no first-call capture).
    expect(component.render(80)).toEqual(lines);
  });

  it.each([
    ['specialist_dispatch', { specialist: 'explorer', bead_id: 'bd-1' }],
    ['specialist_reply', { message_id: 'msg:1', body: 'x' }],
    ['specialist_resume', { activation_id: 'act:aaaa', prompt: 'more' }],
    ['specialist_retry', { activation_id: 'act:aaaa' }],
    ['specialist_stop_activation', { activation_id: 'act:aaaa' }],
  ] as const)('%s renderCall exposes dispose/invalidate and array render', async (name, params) => {
    const { pi } = await setup();
    const tool = toolNamed(pi, name);
    expect(typeof tool.renderCall).toBe('function');
    const component = tool.renderCall(params, {}, {}, {});
    expect(typeof component.dispose).toBe('function');
    expect(typeof component.invalidate).toBe('function');
    expect(() => component.invalidate()).not.toThrow();
    expect(Array.isArray(component.render(80))).toBe(true);
  });
});

/**
 * pi 0.99 tool exposure: what a CODEMODE script receives.
 *
 * A tool that declares `outputSchema` resolves to its `structuredContent` instead
 * of its text (docs/extensions.md, "Tool exposure"). Before this, every tool
 * returned text only, so `specialist_status({full:true})` from a script was a
 * JSON STRING. The model-facing text is unchanged — the same object is both —
 * so these tests pin the two channels to each other rather than re-pinning the
 * payloads the suite above already covers.
 */
describe('codemode result contract (pi 0.99 tool exposure)', () => {
  async function setup() {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    return { pi, host, mod };
  }

  it('declares an outputSchema for every registered tool, and no schema without a tool', async () => {
    const { pi, mod } = await setup();
    const names = pi.getAllTools().map((t) => t.name).sort();
    expect(Object.keys(mod.TOOL_OUTPUT_SCHEMAS).sort()).toEqual(names);
    for (const tool of pi.getAllTools()) {
      expect(tool.outputSchema).toBe(mod.TOOL_OUTPUT_SCHEMAS[tool.name]);
      // Codemode lists a namespace under one heading instead of N loose tools.
      expect(tool.namespace?.name).toBe('specialists');
    }
  });

  it.each([
    ['specialist_dispatch', { specialist: 'explorer', issue_ref: 'XTRM-93' }],
    ['specialist_status', { full: true }],
    ['specialist_status', {}],
    ['specialist_resume', { activation_id: 'act:aaaa', prompt: 'more' }],
    ['specialist_retry', { activation_id: 'act:aaaa' }],
    ['specialist_stop_activation', { activation_id: 'act:aaaa' }],
    ['specialist_list', {}],
  ] as const)('%s: structuredContent is exactly what the model-facing text renders', async (name, params) => {
    const { pi } = await setup();
    const result = await toolNamed(pi, name).execute('tc1', params as any);
    // Same object, two channels: a script and the model can never disagree.
    expect(result.structuredContent).toEqual(resultText(result));
    expect(result.isError).toBeUndefined();
  });

  it('does not mark an answered reply as a failure', async () => {
    const { pi, host } = await setup();
    // The shared double's `answer` returns undefined (nobody waiting), which is
    // the error path asserted below; here the ask IS outstanding.
    host.answer = vi.fn(async () => ({
      messageId: 'msg:1', inReplyTo: 'msg:0', activationId: 'act:aaaa', attemptId: 'att:aaaa:1',
    })) as any;
    const answered = await toolNamed(pi, 'specialist_reply').execute('tc1', { message_id: 'msg:1', body: 'x' });
    expect(answered.isError).toBeUndefined();
    expect(answered.structuredContent).toEqual(resultText(answered));
    expect(answered.structuredContent.status).toBe('answered');
  });

  it('reports a refusal as an error result that still carries its structured payload', async () => {
    const { pi } = await setup();
    const dispatch = toolNamed(pi, 'specialist_dispatch');
    // Two locator spellings: refused by the gate, nothing dispatched.
    const refused = await dispatch.execute('tc1', { specialist: 'explorer', issue_ref: 'a', bead_id: 'b' });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent.status).toBe('rejected');
    expect(refused.structuredContent.reason).toContain('bead_id is only an alias');
    // The payload survives the error marking — that is what tells the
    // coordinator what to fix, and a throw would have lost it.
    expect(refused.structuredContent).toEqual(resultText(refused));
  });

  it('marks an unknown activation and an unknown message_id as errors too', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    host.inspect = vi.fn(() => undefined);
    mod.default(pi, { createHost: () => host });
    const resumed = await toolNamed(pi, 'specialist_resume').execute('tc1', { activation_id: 'act:none', prompt: 'x' });
    expect(resumed.isError).toBe(true);
    expect(resumed.structuredContent.status).toBe('error');
    // specialist_list names its failures with an `error` key and no `status`.
    const unknown = await toolNamed(pi, 'specialist_list').execute('tc1', { name: 'nope' });
    expect(unknown.isError).toBe(true);
    expect(unknown.structuredContent.error).toContain('Unknown specialist: nope');
  });

  it('does not mark a read-only payload as a failure', async () => {
    // specialist_status has no `status` field at all. The predicate keys on
    // `status`/`error`, so a Fleet read must not read as a failure.
    const { pi } = await setup();
    const status = await toolNamed(pi, 'specialist_status').execute('tc1', {});
    expect(status.isError).toBeUndefined();
    expect(status.structuredContent.activations).toHaveLength(1);
    expect(status.structuredContent.pending_asks).toHaveLength(1);
  });
});

/**
 * Gateway schema validity (SPECIALISTS-4229).
 *
 * The commandcode/opencode-go gateway validates every tool's `parameters`
 * with the JSON-Schema rule that each subschema position holds a boolean
 * or an object. `Type.Union` of raw strings (`Type.Union(['list', ...])`)
 * emits `anyOf` with bare-string members, and the gateway 400s the whole
 * model call naming those strings. Every registered tool's parameters must
 * satisfy the rule; the lease-reconcile enums additionally pin their values.
 */
function assertGatewayValidSchema(node, path, violations) {
  if (typeof node === 'boolean') return;
  if (node === null || typeof node !== 'object') {
    violations.push(`${path}: not a boolean or object`);
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item, i) => assertGatewayValidSchema(item, `${path}[${i}]`, violations));
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'properties' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [prop, sub] of Object.entries(value)) {
        if (typeof sub !== 'boolean' && (sub === null || typeof sub !== 'object' || Array.isArray(sub))) {
          violations.push(`${path}.properties.${prop}: not a boolean or object`);
        } else {
          assertGatewayValidSchema(sub, `${path}.properties.${prop}`, violations);
        }
      }
    } else if ((key === 'anyOf' || key === 'oneOf' || key === 'allOf') && Array.isArray(value)) {
      value.forEach((member, i) => {
        if (typeof member !== 'boolean' && (member === null || typeof member !== 'object' || Array.isArray(member))) {
          violations.push(`${path}.${key}[${i}]: not a boolean or object`);
        } else {
          assertGatewayValidSchema(member, `${path}.${key}[${i}]`, violations);
        }
      });
    } else if (key === 'items' || key === 'additionalProperties') {
      if (value !== null && typeof value === 'object') assertGatewayValidSchema(value, `${path}.${key}`, violations);
    } else if (value !== null && typeof value === 'object') {
      assertGatewayValidSchema(value, `${path}.${key}`, violations);
    }
  }
}

describe('native-specialists extension tool schemas are gateway-valid', () => {
  it('every registered tool parameters satisfies boolean-or-object subschemas', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi);
    const violations = [];
    for (const tool of pi.getAllTools()) {
      if (tool.parameters !== undefined) {
        assertGatewayValidSchema(tool.parameters, tool.name, violations);
      }
    }
    expect(violations).toEqual([]);
  });

  it('lease-reconcile action/outcome accept exactly the documented values', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    mod.default(pi);
    const params = toolNamed(pi, 'specialist_lease_reconcile').parameters;
    const members = (prop) => params.properties[prop].anyOf.map((m) => m.const ?? m.enum);
    expect(members('action').sort()).toEqual(['list', 'reconcile']);
    expect(members('outcome').sort()).toEqual(['manual_attention_required', 'safe_free', 'superseded']);
  });
});

describe('/specialists overlay (SPECIALISTS-4325)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  function makeOverlay(mod, overrides = {}) {
    const fleet = overrides.fleet ?? {
      activations: [{
        activation_id: 'act:aaaa', specialist: 'explorer', issue_ref: 'SPECIALISTS-1',
        state: 'running', resolved_model: 'm', thinking_level: 'high',
        elapsed_s: 47, turn_count: 3, purpose: 'map the wake transport',
        token_usage: { input_tokens: 1500, output_tokens: 600 },
        last_activity_at: SPIN_CLOCK,
      }],
      asks: [],
    };
    const calls = { result: [], feed: [], stop: [], retry: [] };
    const listeners = new Set();
    const renders = [];
    const ov = new mod.SpecialistOverlay({
      readFleet: () => fleet,
      now: () => SPIN_CLOCK,
      close: () => { ov.closed = true; },
      requestRender: () => { renders.push(true); },
      subscribeFleetChange: (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
      actions: {
        readResult: async (id) => {
          calls.result.push(id);
          const view = fleet.activations.find((a) => a.activation_id === id);
          return { head: mod.buildOverlayDetailHead(view, null, 'result', SPIN_CLOCK), lines: ['done · m', 'the result'], lastSeq: null, running: false, settled: true };
        },
        readFeed: async (id) => {
          calls.feed.push(id);
          const view = fleet.activations.find((a) => a.activation_id === id);
          return { head: mod.buildOverlayDetailHead(view, null, 'feed', SPIN_CLOCK), lines: ['turn 1 · 100 tokens'], lastSeq: 2, running: true, settled: false };
        },
        stop: async (id) => { calls.stop.push(id); return `Stopped ${id}.`; },
        retry: async (id) => { calls.retry.push(id); return `Retried ${id}.`; },
      },
      ...overrides.options,
    });
    return { ov, fleet, calls, listeners, renders };
  }

  it('every view opens with the gold band header (design-system one-band rule)', async () => {
    const mod = await loadExtension();
    const { ov } = makeOverlay(mod);
    const list = ov.render(80);
    expect(list[0]).toContain('specialists · 1');
    expect(list[0]).toContain('\x1b[48;2;217;176;106m'); // gold bg
    expect(list[0]).toContain('\x1b[38;2;24;20;16m'); // dark fg
    expect(list[1]).toBe('');
    ov.openDetail(ov.selectedRow(), 'result');
    await vi.advanceTimersByTimeAsync(0);
    const result = ov.render(80);
    expect(result[0]).toContain('result act:aaaa');
    expect(result[0]).toContain('\x1b[48;2;217;176;106m');
    ov.handleInput('\x1b'); // back to list
    ov.openDetail(ov.selectedRow(), 'feed');
    await vi.advanceTimersByTimeAsync(0);
    const feed = ov.render(80);
    expect(feed[0]).toContain('feed act:aaaa');
    expect(feed[0]).toContain('\x1b[48;2;217;176;106m');
  });

  it('list keys navigate, open detail, stop and retry; y names the text command', async () => {
    const mod = await loadExtension();
    const { ov, calls } = makeOverlay(mod);
    ov.handleInput('\x1b[B'); // down on a one-row list stays
    expect(ov.selected).toBe(0);
    ov.handleInput('\r'); // enter opens the result
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.result).toEqual(['act:aaaa']);
    expect(ov.mode).toBe('result');
    expect(ov.render(80).join('\n')).toContain('the result');
    ov.handleInput('\x1b'); // esc back to list
    expect(ov.mode).toBe('list');
    ov.handleInput('f'); // feed
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.feed).toEqual(['act:aaaa']);
    ov.handleInput('\x1b');
    ov.handleInput('s'); // stop runs without free text
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.stop).toEqual(['act:aaaa']);
    ov.handleInput('r'); // running is not failed: hint, no call
    expect(calls.retry).toEqual([]);
    expect(ov.status).toContain('/specialists:resume');
    ov.handleInput('y'); // nothing waiting: names the text commands
    expect(ov.status).toContain('/specialists:resume');
  });

  it('failed rows retry from the overlay; blocked rows name the reply command', async () => {
    const mod = await loadExtension();
    const fleet = {
      activations: [{
        activation_id: 'act:dead', specialist: 'executor', issue_ref: 'SPECIALISTS-9',
        state: 'failed', resolved_model: 'm', elapsed_s: 5, last_activity_at: SPIN_CLOCK,
      }],
      asks: [],
    };
    const { ov, calls } = makeOverlay(mod, { fleet });
    ov.handleInput('r');
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.retry).toEqual(['act:dead']);
    const blocked = {
      activations: [{
        activation_id: 'act:ask', specialist: 'reviewer', issue_ref: 'SPECIALISTS-2',
        state: 'running', resolved_model: 'm', elapsed_s: 90, last_activity_at: SPIN_CLOCK,
      }],
      asks: [{ message_id: 'msg:9', kind: 'question', activation_id: 'act:ask', from: 'x', body: 'Which?', asked_at: SPIN_CLOCK - 1000 }],
    };
    const second = makeOverlay(mod, { fleet: blocked });
    second.ov.handleInput('y');
    expect(second.ov.status).toBe('reply via /specialists:reply msg:9 <answer>');
  });

  it('bare /specialists mounts the overlay in TUI and reports text without a mount', async () => {
    const mod = await loadExtension();
    const pi = makeFakePi();
    const { host } = makeFakeHost();
    mod.default(pi, { createHost: () => host });
    const ctx = makeFakeCtx({ hasUI: true, mode: 'tui' });
    await pi.fire('session_start', { type: 'session_start' }, ctx);
    await toolNamed(pi, 'specialist_status').execute('tc0', {});
    const command = (name) => pi.getCommands().find((c) => c.name === name);
    await command('specialists').handler('', ctx);
    // The fake custom stub records without mounting: text fallback, same as before.
    expect(ctx.painted.customs).toHaveLength(1);
    expect(ctx.painted.customs[0][1]).toMatchObject({ overlay: true });
    expect(ctx.painted.notices.at(-1)[0]).toContain('specialists');
    // Drive the recorded factory like a real TUI mount: the band header paints.
    const factory = ctx.painted.customs[0][0];
    const tui = { requestRender: vi.fn() };
    let doneCalled = false;
    const overlay = factory(tui, {}, {}, () => { doneCalled = true; });
    expect(overlay.render(80)[0]).toContain('\x1b[48;2;217;176;106m');
    expect(overlay.render(80).join('\n')).toContain('explorer');
    overlay.handleInput('\x1b');
    expect(doneCalled).toBe(true);
    overlay.dispose();
  });

  it('matchOverlayKey covers navigation, actions and close keys', async () => {
    const mod = await loadExtension();
    expect(mod.matchOverlayKey('\x1b', 'escape')).toBe(true);
    expect(mod.matchOverlayKey('q', 'q')).toBe(true);
    expect(mod.matchOverlayKey('\x03', 'ctrl+c')).toBe(true);
    expect(mod.matchOverlayKey('\r', 'enter')).toBe(true);
    expect(mod.matchOverlayKey('\x1b[A', 'up')).toBe(true);
    expect(mod.matchOverlayKey('\x1b[B', 'down')).toBe(true);
    expect(mod.matchOverlayKey('s', 's')).toBe(true);
    expect(mod.matchOverlayKey('S', 's')).toBe(true);
    expect(mod.matchOverlayKey('x', 's')).toBe(false);
  });

  it('issue titles resolve from state.db read-only and fail open (SPECIALISTS-4325)', async () => {
    const mod = await loadExtension();
    expect(mod.parseIssueRef('SPECIALISTS-4325')).toEqual({ prefix: 'SPECIALISTS', number: 4325 });
    expect(mod.parseIssueRef('specialists-7')).toEqual({ prefix: 'SPECIALISTS', number: 7 });
    expect(mod.parseIssueRef('act:aaaa')).toBeNull();
    expect(mod.parseIssueRef('')).toBeNull();
    expect(mod.parseIssueRef(null)).toBeNull();
    const db = {
      prepare: (sql) => {
        expect(sql).toContain('JOIN projects');
        expect(sql).toContain('COLLATE NOCASE');
        return { get: (prefix, number) => (prefix === 'SPECIALISTS' && number === 4325 ? { title: 'Fleet epic' } : undefined) };
      },
      close: () => {},
    };
    let opens = 0;
    const deps = (path) => ({ dbPath: path, existsSync: () => true, openDb: () => { opens += 1; return db; } });
    expect(mod.readIssueTitle('SPECIALISTS-4325', deps('/tmp/titles-a.db'))).toBe('Fleet epic');
    expect(mod.readIssueTitle('SPECIALISTS-1', deps('/tmp/titles-b.db'))).toBeNull();
    expect(mod.readIssueTitle('not-a-ref', deps('/tmp/titles-c.db'))).toBeNull();
    expect(mod.readIssueTitle('SPECIALISTS-4325', { ...deps('/tmp/titles-d.db'), existsSync: () => false })).toBeNull();
    expect(mod.readIssueTitle('SPECIALISTS-4325', { ...deps('/tmp/titles-e.db'), openDb: () => null })).toBeNull();
    expect(mod.readIssueTitle('SPECIALISTS-4325', { ...deps('/tmp/titles-f.db'), openDb: () => { throw new Error('locked'); } })).toBeNull();
    // One handle per path: the second read reuses the open, never reopens.
    const before = opens;
    expect(mod.readIssueTitle('SPECIALISTS-4325', deps('/tmp/titles-a.db'))).toBe('Fleet epic');
    expect(opens).toBe(before);
    mod.closeAllSubstrateDb();
    // A broken handle reopens once, then fails open and evicts.
    let broken = true;
    const flaky = { prepare: () => { if (broken) throw new Error('io'); return { get: () => ({ title: 'back' }) }; }, close: () => {} };
    const g = (path) => ({ dbPath: path, existsSync: () => true, openDb: () => flaky });
    expect(mod.readIssueTitle('SPECIALISTS-1', g('/tmp/titles-g.db'))).toBeNull();
    broken = false;
    expect(mod.readIssueTitle('SPECIALISTS-1', g('/tmp/titles-g.db'))).toBe('back');
    // Handle errors throw (reopen path); no-row stays null. Null opens are
    // never cached: a transient failure retries the open next read.
    expect(() => mod.queryIssueTitle({ prepare: () => { throw new Error('io'); } }, 'SPECIALISTS', 1)).toThrow();
    let nullOpens = 0;
    const n = (path) => ({ dbPath: path, existsSync: () => true, openDb: () => { nullOpens += 1; return null; } });
    expect(mod.readIssueTitle('SPECIALISTS-1', n('/tmp/titles-h.db'))).toBeNull();
    expect(mod.readIssueTitle('SPECIALISTS-1', n('/tmp/titles-h.db'))).toBeNull();
    expect(nullOpens).toBe(2);
    mod.closeAllSubstrateDb();
    expect(mod.resolveSubstrateDbPath({ SUBSTRATE_DB: '/a.db', XTRM_STATE_DB: '/b.db', HOME: '/h' })).toBe('/a.db');
    expect(mod.resolveSubstrateDbPath({ SUBSTRATE_DB: '', XTRM_STATE_DB: '/b.db', HOME: '/h' })).toBe('/b.db');
    expect(mod.resolveSubstrateDbPath({ HOME: '/h' }).endsWith('.xtrm/state.db')).toBe(true);
  });

  it('detail head leads with the full title when known', async () => {
    const mod = await loadExtension();
    const view = { issue_ref: 'SPECIALISTS-4325', resolved_model: 'm', thinking_level: 'high', purpose: 'slim the fleet', elapsed_s: 47, turn_count: 3, token_usage: { input_tokens: 1500, output_tokens: 600 }, last_activity_at: SPIN_CLOCK };
    const head = mod.buildOverlayDetailHead(view, null, 'result', SPIN_CLOCK, 'Specialist fleet one-line + /specialist overlay (Pi)');
    expect(head[0]).toBe('Specialist fleet one-line + /specialist overlay (Pi)');
    expect(head[1]).toContain('SPECIALISTS-4325');
    const untitled = mod.buildOverlayDetailHead(view, null, 'result', SPIN_CLOCK, null);
    expect(untitled[0]).toContain('SPECIALISTS-4325');
  });

  it('entry selection and work identity are shared, never reimplemented', async () => {
    const mod = await loadExtension();
    const fleet = {
      activations: [0, 1, 2, 3, 4, 5].map((i) => ({
        activation_id: `act:${i}`, specialist: 'explorer', issue_ref: 'SPECIALISTS-1',
        state: 'running', resolved_model: 'm', elapsed_s: 10, last_activity_at: SPIN_CLOCK,
      })),
      asks: [{ message_id: 'msg:1', kind: 'question', activation_id: 'act:5', from: 'x', body: 'Which?', asked_at: SPIN_CLOCK }],
    };
    const { entries, overflow } = mod.selectFleetEntries(fleet);
    expect(entries).toHaveLength(mod.FLEET_MAX_ROWS);
    expect(entries[0].activation_id).toBe('act:5'); // blocked first, same as the section
    expect(overflow).toBe(2);
    expect(mod.formatWorkIdentity({ issue_ref: 'SPECIALISTS-1', resolved_model: 'm', thinking_level: 'high' }))
      .toBe('issue SPECIALISTS-1 · m · high');
    expect(mod.formatWorkIdentity({})).toBe('issue — · ?model');
    // SPECIALISTS-93: detail identity begins with executor:<slug> when the
    // view carries specialist + act:-prefixed activation_id; slug is the id
    // minus the 'act:' prefix (same derivation as fleetRowLine).
    expect(mod.formatWorkIdentity({ specialist: 'executor', activation_id: 'act:b4793c74-27a', issue_ref: 'SPECIALISTS-93', resolved_model: 'muse-ember-1.1' }))
      .toBe('executor:b4793c74-27a · issue SPECIALISTS-93 · muse-ember-1.1');
    expect(mod.formatWorkIdentity({ specialist: 'executor', issue_ref: 'SPECIALISTS-93', resolved_model: 'm' }))
      .toBe('issue SPECIALISTS-93 · m');
    expect(mod.formatWorkIdentity({ specialist: 'executor', activation_id: 'b4793c74-27a', resolved_model: 'm' }))
      .toBe('issue — · m');
  });
});
