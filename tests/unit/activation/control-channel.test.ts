import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tempDir } from '../../utils/temp-dir.js';

import {
  callControl,
  controlHostForPid,
  listControlHosts,
} from '../../../src/activation/control/client.js';
import {
  controlDir,
  DISPATCH_REASON_CODES,
  dispatchReasonCode,
  handleControlRequest,
  procStartOf,
  reapStaleControlFiles,
  startControlServer,
  type ControlServerHandle,
  type ControlTarget,
} from '../../../src/activation/control/server.js';
import type { ActivationSnapshot } from '../../../src/activation/types.js';
import { DispatchRejectedError } from '../../../src/activation/types.js';
import { DISPATCH_REFUSAL_REASONS } from '../../../src/activation/rejection.js';
import type { PendingAsk } from '../../../src/activation/interaction.js';

/**
 * The channel's own contract: which verb reaches which host method, what a refusal looks
 * like, and that the socket never outlives its host process. No activation is started —
 * the target is a fake, because the thing under test is the channel, not the runtime.
 */

const ACTIVATION = 'act:1a2b3c4d-5e6f' as ActivationSnapshot['activationId'];

function snapshot(overrides: Partial<ActivationSnapshot> = {}): ActivationSnapshot {
  return {
    activationId: ACTIVATION,
    participantId: 'specialist::executor',
    attemptId: 'att:1',
    specialist: 'executor',
    issueId: 'iss_1',
    issueRef: 'XTRM-1062',
    issueRevision: 2,
    contractHash: 'hash',
    executionBindingId: 'exb_1',
    state: 'running',
    access: 'write',
    workspace: { repositoryRoot: '/repo', worktreePath: '/repo/.xtrm/worktrees/repo-sp-executor-xtrm-1062' },
    resolvedModel: 'claude-sonnet-4',
    modelOverride: false,
    thinkingOverride: false,
    turnCount: 3,
    tokenUsage: { input_tokens: 1200, output_tokens: 300, cache_creation_tokens: 40, cache_read_tokens: 900 },
    startedAt: 1_000,
    lastActivityAt: 2_000,
    ...overrides,
  } as ActivationSnapshot;
}

interface Recorded {
  stopped: Array<{ id: string; reason?: string }>;
  resumed: Array<{ id: string; prompt: string }>;
  retried: Array<{ id: string; opts?: { modelOverride?: string; prompt?: string } }>;
  answered: Array<{ messageId: string; body: string }>;
}

function fakeTarget(recorded: Recorded, activation: ActivationSnapshot = snapshot()): ControlTarget {
  const rows = [activation];
  return {
    list: () => rows,
    inspect: (id) => (id === activation.activationId ? activation : undefined),
    pendingAsks: () =>
      [
        {
          message: {
            messageId: 'msg:9',
            kind: 'question',
            from: 'specialist::executor',
            to: 'coordinator',
            activationId: activation.activationId,
            attemptId: activation.attemptId,
            body: 'Which branch?',
            createdAt: 1_500,
          },
          delivery: 'pending',
          askedAt: 1_500,
        },
      ] as unknown as PendingAsk[],
    stop: async (id, reason) => {
      recorded.stopped.push({ id, ...(reason !== undefined ? { reason } : {}) });
      return { cancelledAskIds: ['msg:9'], abortTimedOut: false };
    },
    resume: async (id, prompt) => {
      recorded.resumed.push({ id, prompt });
      return {};
    },
    retry: async (id, opts) => {
      recorded.retried.push({ id, ...(opts !== undefined ? { opts } : {}) });
      return {};
    },
    answer: async (messageId, body) => {
      recorded.answered.push({ messageId, body });
      return { messageId };
    },
  } as ControlTarget;
}

const handles: ControlServerHandle[] = [];

function tempControlDir(): string {
  return tempDir('specialists-control-');
}

async function startWithTarget(target: ControlTarget) {
  const dir = tempControlDir();
  const handle = await startControlServer({ target, dir });
  handles.push(handle);
  return { dir, handle };
}

async function start(recorded: Recorded, activation?: ActivationSnapshot) {
  return startWithTarget(fakeTarget(recorded, activation));
}

/** Write one raw request and collect the reply, for cases the typed client cannot express. */
function sendRaw(path: string, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(path, () => socket.write(payload));
    let text = '';
    socket.on('data', (chunk: Buffer) => { text += chunk.toString('utf8'); });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
}

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close();
});

describe('control channel — verbs', () => {
  it('answers status with the runtime vocabulary, never the internal snapshot names', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { handle } = await start(recorded);
    const response = await callControl(handle.path, { op: 'status' });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const data = response.data as { activations: Array<Record<string, unknown>>; asks: Array<Record<string, unknown>> };
    expect(data.activations).toHaveLength(1);
    expect(data.activations[0]).toMatchObject({
      activation_id: ACTIVATION,
      specialist: 'executor',
      state: 'running',
      issue_ref: 'XTRM-1062',
      attempt_id: 'att:1',
      worktree: '/repo/.xtrm/worktrees/repo-sp-executor-xtrm-1062',
      turn_count: 3,
      token_usage: { input_tokens: 1200, output_tokens: 300, cache_creation_tokens: 40, cache_read_tokens: 900 },
    });
    expect(data.asks[0]).toMatchObject({ message_id: 'msg:9', kind: 'question', body: 'Which branch?' });
  });

  it('routes stop, resume, retry and reply to the host methods', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { handle } = await start(recorded);

    const stopped = await callControl(handle.path, { op: 'stop', activation_id: ACTIVATION, reason: 'operator' });
    expect(stopped.ok).toBe(true);
    if (stopped.ok) expect(stopped.data).toEqual({ activation_id: ACTIVATION, cancelled_asks: ['msg:9'], abort_timed_out: false });

    expect((await callControl(handle.path, { op: 'resume', activation_id: ACTIVATION, prompt: 'carry on' })).ok).toBe(true);
    expect((await callControl(handle.path, { op: 'retry', activation_id: ACTIVATION, model_override: 'claude-opus-4' })).ok).toBe(true);
    expect((await callControl(handle.path, { op: 'reply', message_id: 'msg:9', body: 'main' })).ok).toBe(true);

    expect(recorded.stopped).toEqual([{ id: ACTIVATION, reason: 'operator' }]);
    expect(recorded.resumed).toEqual([{ id: ACTIVATION, prompt: 'carry on' }]);
    expect(recorded.retried).toEqual([{ id: ACTIVATION, opts: { modelOverride: 'claude-opus-4', prompt: undefined } }]);
    expect(recorded.answered).toEqual([{ messageId: 'msg:9', body: 'main' }]);
  });

  it('refuses a malformed request without touching the host', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { handle } = await start(recorded);
    expect((await callControl(handle.path, { op: 'resume', activation_id: ACTIVATION })).ok).toBe(false);
    expect((await callControl(handle.path, { op: 'stop' })).ok).toBe(false);
    expect((await callControl(handle.path, { op: 'reply', message_id: 'msg:9' })).ok).toBe(false);
    expect(recorded.resumed).toEqual([]);
    expect(recorded.stopped).toEqual([]);
  });

  it('answers not_found for an activation this host does not know', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { handle } = await start(recorded);
    const response = await callControl(handle.path, { op: 'stop', activation_id: 'act:00000000-0000' });
    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.error.code).toBe('not_found');
  });

  it('refuses an unknown op and an unsupported version', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const target = fakeTarget(recorded);
    // The contract has five codes; an op outside the verb set is a bad request, not a code of
    // its own, so a caller's exit-code mapping stays total.
    const unknown = await handleControlRequest(target, { v: 1, op: 'destroy' as never });
    expect(unknown).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    const version = await handleControlRequest(target, { v: 99 as never, op: 'ping' });
    expect(version).toMatchObject({ ok: false, error: { code: 'unsupported_version' } });
  });

  it('refuses a request whose envelope is not the declared shape', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { handle } = await start(recorded);
    // A string version would pass a bare `v !== 1` check by accident on some inputs; the
    // envelope is validated before any handler sees it.
    const badVersion = JSON.parse(await sendRaw(handle.path, JSON.stringify({ v: '1', op: 'status' }) + '\n'));
    expect(badVersion).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    const nonStringOp = JSON.parse(await sendRaw(handle.path, JSON.stringify({ v: 1, op: 5 }) + '\n'));
    expect(nonStringOp).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    // Every verb calls `.trim()` on its optional fields outside its own try. A wrong-typed
    // field used to reject the request promise unobserved — the host died and the peer got
    // no reply. It is refused at the envelope now, before a handler or a mutation sees it.
    for (const bad of [
      { v: 1, op: 'resume', activation_id: 123, prompt: 'x' },
      { v: 1, op: 'reply', message_id: 'msg:9', body: 5 },
      { v: 1, op: 'stop', activation_id: ACTIVATION, reason: 7 },
      { v: 1, op: 'retry', activation_id: ACTIVATION, model_override: false },
    ]) {
      const refused = JSON.parse(await sendRaw(handle.path, JSON.stringify(bad) + '\n'));
      expect(refused).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    }
    expect(recorded.resumed).toEqual([]);
    expect(recorded.stopped).toEqual([]);
  });

  // The control-reachable refusals, with the throw sites on record and the code the operator
  // should see. This table is the operator-facing subset, not the totality claim: the
  // canonical anchor is DISPATCH_REFUSAL_REASONS in src/activation/rejection.ts, and
  // DISPATCH_REASON_CODES is a Record over that union, so the compiler refuses a build when a
  // reason has no code. The scan below closes the other half — every reason literal at a
  // throw site belongs to the union — so this file cannot rot into a hand-curated guess.
  //
  // Four review rounds got here by hand-curation and each one missed a throw form
  // (`refusal()` in workspace-lease.ts, the found-a-holder and lost-publish-race lease
  // sites, then `reject()` in native-host.ts). Remaining blind spots, kept where the next
  // reader reads: the scan knows three wrapper names, so a fourth wrapper or an alias is
  // invisible; dynamic rethrows (constructor call with a variable at
  // src/activation/native-host.ts:1473 and :2042, `reject(error.reason, …)` at :1719) are
  // invisible but carry reasons the union already holds; a reason built outside
  // src/activation/ is invisible. The union and the Record are the defence; the scan is the
  // drift alarm.

  const DISPATCH_REFUSALS: Array<[reason: string, code: string, sites: string[]]> = [
    ['unknown_activation', 'not_found', ['native-host.ts:3798', 'native-host.ts:4362', 'native-host.ts:4419']],
    ['not_resumable', 'invalid_state', ['native-host.ts:3805', 'native-host.ts:4422']],
    ['not_steerable', 'invalid_state', ['native-host.ts:4371']],
    ['workspace_held_by_another_writer', 'invalid_state', ['workspace-lease.ts:555', 'workspace-lease.ts:586']],
    ['workspace_lease_uncertain', 'invalid_state', ['workspace-lease.ts:561', 'workspace-lease.ts:623']],
    ['workspace_lease_not_held_by_caller', 'invalid_state', ['workspace-lease.ts:631']],
    ['model_unavailable', 'bad_request', [
      'native-host.ts:2558',
      'native-host.ts:2581',
      'native-host.ts:2600',
      'native-host.ts:2634',
      'native-host.ts:3840',
    ]],
    ['claude_bridge_route_model_mismatch', 'bad_request', ['native-host.ts:3825']],
    ['workspace_isolation_unavailable', 'internal', ['workspace-lease.ts:212']],
    ['tool_contract_unsatisfied', 'internal', ['native-host.ts:2520']],
    ['system_prompt_not_applied', 'internal', ['native-host.ts:2660']],
  ];

  it('classifies the host’s structured dispatch refusals by what the request can fix', async () => {
    for (const [reason, code] of DISPATCH_REFUSALS) {
      const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
      const target = fakeTarget(recorded);
      target.resume = async () => {
        throw new DispatchRejectedError(reason, { activationId: ACTIVATION });
      };
      const { handle } = await startWithTarget(target);
      const response = await callControl(handle.path, { op: 'resume', activation_id: ACTIVATION, prompt: 'again' });
      expect({ reason, ok: response.ok }).toEqual({ reason, ok: false });
      if (!response.ok) {
        expect({ reason, code: response.error.code }).toEqual({ reason, code });
        expect(response.error.message).toContain(reason);
      }
      void handle;
    }
    // An unknown reason is a host fault, never a refusal that blames the caller's envelope.
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const target = fakeTarget(recorded);
    target.resume = async () => {
      throw new DispatchRejectedError('a_reason_no_throw_site_uses', { activationId: ACTIVATION });
    };
    const { handle } = await startWithTarget(target);
    const unknown = await callControl(handle.path, { op: 'resume', activation_id: ACTIVATION, prompt: 'again' });
    expect(unknown).toMatchObject({ ok: false, error: { code: 'internal' } });
    void handle;
  });

  it('keeps the canonical union, the code map and every throw-site literal in agreement', () => {
    const activationSrc = fileURLToPath(new URL('../../../src/activation/', import.meta.url));
    const thrown = new Map<string, string[]>();
    for (const entry of readdirSync(activationSrc, { recursive: true }) as string[]) {
      if (!entry.endsWith('.ts')) continue;
      const text = readFileSync(join(activationSrc, entry), 'utf8');
      // Three forms: the constructor, workspace-lease.ts's `refusal()` wrapper, and
      // native-host.ts's `reject()` wrapper (41 call sites). A two-form scan let a live
      // reason hide while every table row passed.
      for (const match of text.matchAll(/(?:new DispatchRejectedError|refusal|reject)\(\s*'([^']+)'/g)) {
        const line = text.slice(0, match.index).split('\n').length;
        const sites = thrown.get(match[1]) ?? [];
        sites.push(`${entry}:${line}`);
        thrown.set(match[1], sites);
      }
    }
    // Guard the guard: an empty or shrunken scan would make the agreement below vacuous.
    expect(thrown.size).toBeGreaterThan(30);

    const union: ReadonlySet<string> = new Set(DISPATCH_REFUSAL_REASONS);
    for (const [reason, sites] of thrown) {
      // A literal outside the union is the defect class four rounds chased: the operator
      // would be told the host failed, not what the request must change.
      expect({ reason, inUnion: union.has(reason) }).toEqual({ reason, inUnion: true });
      expect({ reason, code: dispatchReasonCode(reason) }).toEqual({
        reason,
        code: DISPATCH_REASON_CODES[reason as keyof typeof DISPATCH_REASON_CODES],
      });
    }
    // Both directions: a union member with no throw site is dead weight the map still pays for.
    for (const reason of union) expect({ reason, thrown: thrown.has(reason) }).toEqual({ reason, thrown: true });
    // The compiler proves this Record is total; this catches a cast or an edit that dodges it.
    expect(Object.keys(DISPATCH_REASON_CODES).sort()).toEqual([...union].sort());

    // The control-reachable subset keeps its exact throw sites on record.
    for (const [reason, expected, sites] of DISPATCH_REFUSALS) {
      expect({ reason, code: dispatchReasonCode(reason) }).toEqual({ reason, code: expected });
      expect(thrown.has(reason)).toBe(true);
      for (const site of sites) {
        const [file, lineText] = site.split(':');
        const line = readFileSync(join(activationSrc, file), 'utf8').split('\n')[Number(lineText) - 1] ?? '';
        const namesReason = line.includes(`DispatchRejectedError('${reason}'`)
          || line.includes(`refusal('${reason}'`)
          || line.includes(`reject('${reason}'`);
        expect({ site, namesReason }).toEqual({ site, namesReason: true });
      }
    }
  });

  it('answers status while a mutation runs and queues the next mutation behind it', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    let entered!: () => void;
    const running = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const target = fakeTarget(recorded);
    const stop = target.stop;
    target.stop = async (id, reason) => {
      entered();
      await gate;
      return stop(id, reason);
    };
    const { handle } = await startWithTarget(target);

    const stopping = callControl(handle.path, { op: 'stop', activation_id: ACTIVATION, reason: 'operator' });
    await running;
    // Reads are not serialized: status must answer while the stop is still in flight.
    expect((await callControl(handle.path, { op: 'status' })).ok).toBe(true);
    const replying = callControl(handle.path, { op: 'reply', message_id: 'msg:9', body: 'main' });
    await new Promise((resolve) => setTimeout(resolve, 25));
    // The second mutation queues behind the first instead of racing it.
    expect(recorded.answered).toEqual([]);
    release();
    expect((await stopping).ok).toBe(true);
    expect((await replying).ok).toBe(true);
    expect(recorded.answered).toEqual([{ messageId: 'msg:9', body: 'main' }]);
  });
});

describe('control channel — discovery and lifetime', () => {
  it('advertises itself with pid and proc_start, and a client finds it', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { dir, handle } = await start(recorded);
    expect(handle.meta.pid).toBe(process.pid);
    expect(handle.meta.proc_start).toBe(procStartOf(process.pid));
    const hosts = listControlHosts(dir);
    expect(hosts).toHaveLength(1);
    expect(hosts[0]?.live).toBe(true);
    expect(controlHostForPid(process.pid, dir)?.socket).toBe(handle.path);
  });

  it('unlinks its socket and record on close', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const dir = tempControlDir();
    const handle = await startControlServer({ target: fakeTarget(recorded), dir });
    expect(existsSync(handle.path)).toBe(true);
    await handle.close();
    expect(existsSync(handle.path)).toBe(false);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('keeps its directory at 0700 and its socket at 0600', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { dir, handle } = await start(recorded);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(handle.path).mode & 0o777).toBe(0o600);
  });

  it('keeps a live foreign host pair whose record cannot be read, and touches nothing else', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { dir, handle } = await start(recorded);
    // The test runner's parent is alive and foreign to this process: the case where the old
    // reaper unlinked a live host's socket because its <pid>.json was truncated. Both halves
    // matter — the unreadable foreign pair survives, AND the reaper's own live pair is not
    // collateral, which a rule that merely stops after any live PID could still get wrong.
    const foreign = process.ppid;
    writeFileSync(join(dir, `${foreign}.json`), '{ not json');
    writeFileSync(join(dir, `${foreign}.sock`), '');
    const removed = reapStaleControlFiles(dir);
    expect(removed).toEqual([]);
    expect(existsSync(join(dir, `${foreign}.json`))).toBe(true);
    expect(existsSync(join(dir, `${foreign}.sock`))).toBe(true);
    expect(existsSync(join(dir, `${process.pid}.json`))).toBe(true);
    expect(existsSync(handle.path)).toBe(true);
  });

  it('reaps records of dead pids and leaves a live one alone', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { dir, handle } = await start(recorded);
    // A pid that cannot be alive: 2^22 is above the default pid_max on this host, and the
    // check is "proc_start unreadable ⇒ stale" only for files it wrote.
    const dead = 4_194_303;
    writeFileSync(join(dir, `${dead}.json`), JSON.stringify({ v: 1, pid: dead, proc_start: 1, socket: join(dir, `${dead}.sock`) }));
    writeFileSync(join(dir, `${dead}.sock`), '');
    const removed = reapStaleControlFiles(dir);
    expect(removed.some((file) => file.endsWith(`${dead}.sock`))).toBe(true);
    expect(existsSync(handle.path)).toBe(true);
    expect(existsSync(join(dir, `${process.pid}.json`))).toBe(true);
    expect(readFileSync(join(dir, `${process.pid}.json`), 'utf8')).toContain('"proc_start"');
  });

  it('defaults the directory to the state dir, with an env override', () => {
    expect(controlDir({ SPECIALISTS_CONTROL_DIR: '/tmp/x' })).toBe('/tmp/x');
    expect(controlDir({ XDG_STATE_HOME: '/tmp/state' })).toBe('/tmp/state/specialists/control');
  });
});

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Run the real CLI in a child so the exit code is the thing under test, not a mock. Async,
 * not spawnSync: the host under test lives in THIS process, so a blocking wait would starve
 * the event loop and the host could never answer its own child.
 */
function runControlCli(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['src/index.ts', 'control', ...args], { cwd: REPO_ROOT });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

describe('control CLI and transport failures', () => {
  it('marks an unreachable socket as a transport failure, not a host refusal', async () => {
    const response = await callControl(join(tempControlDir(), 'dead.sock'), { op: 'ping' }, 500);
    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.error.transport).toBe(true);
  });

  it('exits 2 when the socket is dead', async () => {
    const result = await runControlCli(['stop', ACTIVATION, '--socket', join(tempControlDir(), 'dead.sock')]);
    expect(result.status).toBe(2);
  });

  it('exits 0 when the host accepts, and 1 when the host refuses', async () => {
    const recorded = { stopped: [], resumed: [], retried: [], answered: [] };
    const { handle } = await start(recorded);
    const accepted = await runControlCli(['stop', ACTIVATION, '--socket', handle.path, '--reason', 'test']);
    expect(accepted.status).toBe(0);
    const refused = await runControlCli(['stop', 'act:00000000-0000', '--socket', handle.path]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('not_found');
  });

  it('removes its socket and record when the host exits without close()', () => {
    const dir = tempControlDir();
    const script = join(tempControlDir(), 'host.ts');
    writeFileSync(
      script,
      [
        `import { startControlServer } from ${JSON.stringify(join(REPO_ROOT, 'src/activation/control/server.ts'))};`,
        'const target = {',
        '  list: () => [],',
        '  inspect: () => undefined,',
        '  pendingAsks: () => [],',
        '  stop: async () => ({ cancelledAskIds: [], abortTimedOut: false }),',
        "  resume: async () => ({}), retry: async () => ({}), answer: async () => ({})",
        '};',
        `await startControlServer({ target, dir: ${JSON.stringify(dir)} });`,
        'process.exit(0);',
        '',
      ].join('\n'),
    );
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 30_000 });
    expect(result.status).toBe(0);
    // The exit hook unlinks both files; only the script (written elsewhere) is not in dir.
    expect(readdirSync(dir)).toHaveLength(0);
  });
});
