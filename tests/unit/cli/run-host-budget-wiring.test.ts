// CORE-2920 review of specialists#605: `sp run` is a launch path, and the gate must be wired into
// run() itself, not just exist as a helper. Each test below fails when one wire is cut:
//   - the gate call in run()                      -> "refuses before any session starts"
//   - the `--host-budget-override` argv parse     -> "forwards --host-budget-override"
//   - the child marker on the --background child  -> "marks the --background child" (tmux and the
//     detached-spawn fallback used when tmux is absent)
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual };
});
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual };
});

const gate = vi.hoisted(() => vi.fn());
vi.mock('../../../src/activation/host-budget.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/activation/host-budget.js')>()),
  createXtHostBudgetGate: () => gate,
}));

import * as tmuxUtils from '../../../src/cli/tmux-utils.js';
import { SpecialistLoader } from '../../../src/specialist/loader.js';
import { Supervisor } from '../../../src/specialist/supervisor.js';
import { HOST_BUDGET_CHECKED_ENV, run } from '../../../src/cli/run.js';

describe('sp run is gated inside run()', () => {
  const originalArgv = process.argv;
  const savedMarker = process.env[HOST_BUDGET_CHECKED_ENV];
  let supervised: ReturnType<typeof vi.spyOn>;
  let stderr: string[];

  beforeEach(() => {
    gate.mockReset();
    delete process.env[HOST_BUDGET_CHECKED_ENV];
    supervised = vi.spyOn(Supervisor.prototype, 'run').mockResolvedValue('job-test');
    vi.spyOn(Supervisor.prototype, 'readStatus').mockReturnValue({
      id: 'job-test', specialist: 'code-review', status: 'done', started_at_ms: 0, last_event_at_ms: 1000,
      backend: 'google-gemini-cli', model: 'gemini',
    } as never);
    vi.spyOn(SpecialistLoader.prototype, 'get').mockResolvedValue({
      specialist: {
        metadata: { name: 'code-review', version: '1.0.0' },
        execution: { model: 'gemini', timeout_ms: 5000, mode: 'tool', permission_required: 'READ_ONLY' },
        prompt: { task_template: 'Do $prompt' },
      },
    } as never);
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    stderr = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { stderr.push(String(chunk)); return true; }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit:${code}`); }) as never);
  });

  afterEach(() => {
    process.argv = originalArgv;
    if (savedMarker === undefined) delete process.env[HOST_BUDGET_CHECKED_ENV];
    else process.env[HOST_BUDGET_CHECKED_ENV] = savedMarker;
    vi.restoreAllMocks();
  });

  it('refuses before any session starts when the gate refuses', async () => {
    gate.mockResolvedValue({ action: 'refuse', reasons: ['load'], message: 'Host budget refuses sp run code-review:\n  - load' });
    process.argv = ['node', '/repo/src/index.ts', 'run', 'code-review', '--prompt', 'hello'];
    await expect(run()).rejects.toThrow('exit:1');
    expect(stderr.join('')).toContain('Host budget refuses sp run code-review');
    expect(gate).toHaveBeenCalledTimes(1);
    expect(supervised).not.toHaveBeenCalled();
  });

  /** Drive a --background launch to its tmux hand-off and return what the child was given. */
  async function backgroundLaunch(extraArgs: string[]): Promise<{ command: string; env: Record<string, string> }> {
    process.argv = ['node', '/repo/src/index.ts', 'run', 'code-review', '--prompt', 'hello', '--background', ...extraArgs];
    vi.spyOn(tmuxUtils, 'isTmuxAvailable').mockReturnValue(true);
    const createTmuxSessionSpy = vi.spyOn(tmuxUtils, 'createTmuxSession').mockImplementation(() => {});
    vi.spyOn(childProcess, 'spawnSync').mockImplementation(((cmd: string) => {
      if (cmd === 'xtmux') return { status: 1, stdout: '', stderr: '', error: undefined };
      throw new Error(`unexpected spawnSync: ${cmd}`);
    }) as never);
    let latestReads = 0;
    vi.spyOn(fs, 'readFileSync').mockImplementation((path: unknown) => {
      if (String(path).endsWith('/.specialists/jobs/latest')) {
        latestReads += 1;
        return latestReads === 1 ? 'old-job' : 'job-from-tmux';
      }
      throw new Error('unexpected path');
    });
    await expect(run()).rejects.toThrow('exit:0');
    const call = createTmuxSessionSpy.mock.calls[0] as unknown as [string, string, string, Record<string, string>];
    return { command: call[2], env: call[3] };
  }

  it('forwards --host-budget-override to the gate, and a pass lets the launch continue', async () => {
    gate.mockResolvedValue({ action: 'proceed', overridden: true, note: 'overridden' });
    await backgroundLaunch(['--host-budget-override', 'operator: urgent']);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(gate.mock.calls[0][0]).toMatchObject({ subject: 'sp run code-review', override: 'operator: urgent' });
  });

  it('without the flag the gate sees no override', async () => {
    gate.mockResolvedValue({ action: 'proceed', overridden: false });
    await backgroundLaunch([]);
    expect(gate.mock.calls[0][0].override).toBeUndefined();
  });

  it('gates the --background parent once and marks the child so it does not gate again', async () => {
    gate.mockResolvedValue({ action: 'proceed', overridden: false });
    const { command, env } = await backgroundLaunch(['--host-budget-override', 'operator: urgent']);
    expect(gate).toHaveBeenCalledTimes(1);
    // The marker is on the child's own command line ...
    expect(command).toContain(`${HOST_BUDGET_CHECKED_ENV}=1 `);
    // ... and NOT in the tmux session env, which every later window of that session would inherit.
    expect(env).not.toHaveProperty(HOST_BUDGET_CHECKED_ENV);
  });

  it('marks the detached child too when tmux is absent (the spawn fallback), without touching the parent env', async () => {
    gate.mockResolvedValue({ action: 'proceed', overridden: false });
    process.argv = ['node', '/repo/src/index.ts', 'run', 'code-review', '--prompt', 'hello', '--background', '--host-budget-override', 'operator: urgent'];
    vi.spyOn(tmuxUtils, 'isTmuxAvailable').mockReturnValue(false);
    const createTmux = vi.spyOn(tmuxUtils, 'createTmuxSession').mockImplementation(() => {});
    vi.spyOn(childProcess, 'spawnSync').mockImplementation(((cmd: string) => {
      if (cmd === 'xtmux') return { status: 1, stdout: '', stderr: '', error: undefined };
      throw new Error(`unexpected spawnSync: ${cmd}`);
    }) as never);
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), pid: 4242, unref: () => {} });
    const spawned = vi.spyOn(childProcess, 'spawn').mockReturnValue(child as never);
    let latestReads = 0;
    vi.spyOn(fs, 'readFileSync').mockImplementation((path: unknown) => {
      if (String(path).endsWith('/.specialists/jobs/latest')) {
        latestReads += 1;
        return latestReads === 1 ? 'old-job' : 'job-from-child';
      }
      throw new Error('unexpected path');
    });
    await expect(run()).rejects.toThrow('exit:0');
    expect(createTmux).not.toHaveBeenCalled();
    expect(gate).toHaveBeenCalledTimes(1);
    const [, childArgs, options] = spawned.mock.calls[0] as unknown as [string, string[], { env: Record<string, string> }];
    expect(options.env[HOST_BUDGET_CHECKED_ENV]).toBe('1');
    // The child is re-invoked with the override too, so it can only skip, not re-gate: the marker is what stops it.
    expect(childArgs).toContain('--host-budget-override');
    // The marker is for the child only: the parent's own environment is untouched.
    expect(process.env[HOST_BUDGET_CHECKED_ENV]).toBeUndefined();
  });

  it('the --background parent is not launched at all when the gate refuses', async () => {
    gate.mockResolvedValue({ action: 'refuse', reasons: ['load'], message: 'refused' });
    process.argv = ['node', '/repo/src/index.ts', 'run', 'code-review', '--prompt', 'hello', '--background'];
    const created = vi.spyOn(tmuxUtils, 'createTmuxSession').mockImplementation(() => {});
    await expect(run()).rejects.toThrow('exit:1');
    expect(created).not.toHaveBeenCalled();
  });

  it('a child that carries the marker skips the gate, says so, and consumes the marker', async () => {
    process.env[HOST_BUDGET_CHECKED_ENV] = '1';
    process.argv = ['node', '/repo/src/index.ts', 'run', 'code-review', '--prompt', 'hello'];
    await run().catch(() => undefined);
    expect(gate).not.toHaveBeenCalled();
    expect(stderr.join('')).toContain('was gated by its --background parent');
    expect(process.env[HOST_BUDGET_CHECKED_ENV]).toBeUndefined();
  });
});
