import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  callControl,
  controlHostForPid,
  listControlHosts,
} from '../../../src/activation/control/client.js';
import {
  controlDir,
  handleControlRequest,
  procStartOf,
  reapStaleControlFiles,
  startControlServer,
  type ControlServerHandle,
  type ControlTarget,
} from '../../../src/activation/control/server.js';
import type { ActivationSnapshot } from '../../../src/activation/types.js';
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
const dirs: string[] = [];

function tempControlDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'specialists-control-'));
  dirs.push(dir);
  return dir;
}

async function start(recorded: Recorded, activation?: ActivationSnapshot) {
  const dir = tempControlDir();
  const handle = await startControlServer({ target: fakeTarget(recorded, activation), dir });
  handles.push(handle);
  return { dir, handle };
}

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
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
    const unknown = await handleControlRequest(target, { v: 1, op: 'destroy' as never });
    expect(unknown).toMatchObject({ ok: false, error: { code: 'unknown_op' } });
    const version = await handleControlRequest(target, { v: 99 as never, op: 'ping' });
    expect(version).toMatchObject({ ok: false, error: { code: 'unsupported_version' } });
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
