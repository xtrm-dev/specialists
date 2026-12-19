import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { spawnSync } from 'node:child_process';
import type { SupervisorStatus } from '../../../src/specialist/supervisor.js';
import { tempDir as createTempDir } from '../../utils/temp-dir.js';

const repoRoot = resolve(import.meta.dirname, '../../..');
const hasTmuxBinary = spawnSync('which', ['tmux'], { stdio: 'ignore' }).status === 0;
const hasTmux = (() => {
  if (!hasTmuxBinary) return false;
  const probe = `sp-int-probe-${process.pid}`;
  const create = spawnSync('tmux', ['new-session', '-d', '-s', probe, 'sleep 1'], { stdio: 'ignore' });
  if (create.status !== 0) return false;
  spawnSync('tmux', ['kill-session', '-t', probe], { stdio: 'ignore' });
  return true;
})();

function runCli(args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync('bun', ['run', join(repoRoot, 'src/index.ts'), ...args], {
    cwd,
    encoding: 'utf-8',
    env: { ...env, NO_COLOR: '1' },
  });
}

async function writeSpecialist(tempDir: string, name: string, model = 'invalid/model') {
  // SPECIALISTS-4564: SpecialistLoader scans .specialists/user (user scope) and
  // config/specialists (package) — the old <cwd>/specialists/ root is unscanned.
  await mkdir(join(tempDir, '.specialists', 'user'), { recursive: true });
  await writeFile(
    join(tempDir, '.specialists', 'user', `${name}.specialist.json`),
    JSON.stringify({
      specialist: {
        metadata: {
          name,
          version: '1.0.0',
          description: 'test specialist',
          category: 'test',
        },
        execution: {
          model,
          timeout_ms: 1000,
          permission_required: 'READ_ONLY',
        },
        prompt: {
          task_template: 'Do $prompt',
        },
      },
    }),
  );
}

async function readStatus(cwd: string, jobId: string): Promise<SupervisorStatus> {
  const statusPath = join(cwd, '.specialists', 'jobs', jobId, 'status.json');
  if (existsSync(statusPath)) {
    const raw = await readFile(statusPath, 'utf-8');
    return JSON.parse(raw) as SupervisorStatus;
  }

  const dbPath = join(cwd, '.specialists', 'db', 'observability.db');
  const script = [
    "import { Database } from 'bun:sqlite';",
    `const db = new Database(${JSON.stringify(dbPath)});`,
    `const row = db.query('SELECT status_json FROM specialist_jobs WHERE job_id = ?').get(${JSON.stringify(jobId)});`,
    "if (!row?.status_json) process.exit(2);",
    "console.log(row.status_json);",
  ].join(' ');
  const result = spawnSync('bun', ['-e', script], { encoding: 'utf-8' });
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `status for ${jobId} not found in file or observability DB`);
  }
  return JSON.parse(result.stdout) as SupervisorStatus;
}

async function waitFor<T>(
  producer: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 20_000,
  intervalMs = 200,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T;

  while (Date.now() < deadline) {
    last = await producer();
    if (predicate(last)) return last;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }

  return producer();
}

function tmuxHasSession(sessionName: string): boolean {
  return spawnSync('tmux', ['has-session', '-t', sessionName], { stdio: 'ignore' }).status === 0;
}

describe('integration: specialists run', () => {
  let tempDir: string;

  afterEach(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it('rejects using --prompt and --bead together through the real CLI boundary', async () => {
    tempDir = createTempDir('specialists-int-run-');

    const result = runCli(['run', 'code-review', '--prompt', 'hello', '--bead', 'unitAI-55d'], tempDir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Error: use either --prompt or --issue-ref, not both. (--bead is a compatibility alias.)');
  });

  it('rejects missing prompt, stdin, and bead through the real CLI boundary', async () => {
    tempDir = createTempDir('specialists-int-run-');

    const result = runCli(['run', 'code-review'], tempDir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Error: provide --prompt, pipe stdin, use --issue-ref <id>, or provide --job <id> for bead inference. (--bead is a compatibility alias.)');
  });

  it('fails early when bead lookup cannot be resolved before any pi session starts', async () => {
    tempDir = createTempDir('specialists-int-run-');
    await mkdir(join(tempDir, '.specialists'), { recursive: true });
    await mkdir(join(tempDir, '.specialists', 'user'), { recursive: true });
    await writeFile(
      join(tempDir, '.specialists', 'user', 'code-review.specialist.json'),
      JSON.stringify({
        specialist: {
          metadata: {
            name: 'code-review',
            version: '1.0.0',
            description: 'test specialist',
            category: 'test',
          },
          execution: {
            model: 'gemini',
            timeout_ms: 1000,
            permission_required: 'READ_ONLY',
          },
          prompt: {
            task_template: 'Do $prompt',
          },
        },
      }),
    );

    const result = runCli(['run', 'code-review', '--bead', 'unitAI-missing'], tempDir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unable to read bead 'unitAI-missing' via bd show --json");
  });

  (hasTmux ? it : it.skip)('uses tmux for --background, prints job id, and cleans the tmux session after exit', async () => {
    tempDir = createTempDir('specialists-int-run-bg-tmux-');
    await mkdir(join(tempDir, '.specialists', 'jobs'), { recursive: true });
    await writeSpecialist(tempDir, 'nonexistent');

    const result = runCli(['run', 'nonexistent', '--prompt', 'hello', '--background', '--no-beads', '--no-bead-notes'], tempDir);

    expect(result.status).toBe(0);
    const jobId = result.stdout.trim();
    expect(jobId).toMatch(/^[a-f0-9]{6}$/);

    const statusWithTmux = await waitFor(
      () => readStatus(tempDir, jobId),
      status => typeof status.tmux_session === 'string' && status.tmux_session.length > 0,
      10_000,
    );

    expect(statusWithTmux.tmux_session).toMatch(/^sp-nonexistent-/);
    const tmuxSession = statusWithTmux.tmux_session as string;

    expect(await waitFor(
      async () => tmuxHasSession(tmuxSession),
      exists => exists,
      5_000,
    )).toBe(true);

    await waitFor(
      () => readStatus(tempDir, jobId),
      status => status.status === 'done' || status.status === 'error',
      30_000,
    );

    // SPECIALISTS-4564: under full-suite parallel load the background supervisor can be
    // descheduled between writing terminal status and its finally-block tmux cleanup, so
    // allow the same 30s budget as the terminal-status wait. The assertion still requires
    // eventual cleanup; only the budget (and the test timeout below, 10+5+30+30=75s of
    // sequential waits plus spawn overhead) is widened.
    expect(await waitFor(
      async () => tmuxHasSession(tmuxSession),
      exists => !exists,
      30_000,
    )).toBe(false);
  }, 120_000);

  it('falls back to detached spawn when tmux is unavailable, prints job id, and does not set tmux session', async () => {
    tempDir = createTempDir('specialists-int-run-bg-fallback-');
    await mkdir(join(tempDir, '.specialists', 'jobs'), { recursive: true });
    await writeSpecialist(tempDir, 'fallback-no-tmux');

    const beforeFallbackTmuxSessions = hasTmux
      ? spawnSync('tmux', ['ls'], { encoding: 'utf-8' }).stdout
      : '';

    // SPECIALISTS-4564: simulate "tmux unavailable" with a PATH that symlinks
    // the tools the launch actually needs (bun/git/bash/coreutils) but NOT
    // tmux. Restricting PATH to a single tool directory also stripped readlink/git, so
    // the pi launcher died before the fallback path was ever reached.
    const fakeBin = join(tempDir, 'bin');
    await mkdir(fakeBin, { recursive: true });
    for (const tool of ['bun', 'node', 'npm', 'git', 'bash', 'sh', 'readlink', 'dirname', 'which', 'env', 'cat', 'ls', 'xt']) {
      const located = spawnSync('which', [tool], { encoding: 'utf-8' }).stdout.trim();
      if (located && located !== join(fakeBin, tool)) {
        try { symlinkSync(located, join(fakeBin, tool)); } catch { /* already linked */ }
      }
    }

    const result = runCli(
      ['run', 'fallback-no-tmux', '--prompt', 'hello', '--background', '--no-beads', '--no-bead-notes'],
      tempDir,
      { ...process.env, PATH: fakeBin, SPECIALISTS_TMUX_SESSION: '', SPECIALISTS_JOB_FILE_OUTPUT: 'on' },
    );

    expect(result.status).toBe(0);
    const jobId = result.stdout.trim();
    expect(jobId).toMatch(/^[a-f0-9]{6}$/);

    const status = await waitFor(
      () => readStatus(tempDir, jobId),
      s => s.status === 'starting' || s.status === 'running' || s.status === 'error' || s.status === 'done',
      5_000,
    );

    expect(status.tmux_session).toBeUndefined();

    if (hasTmux) {
      const afterFallbackTmuxSessions = spawnSync('tmux', ['ls'], { encoding: 'utf-8' }).stdout;
      expect(afterFallbackTmuxSessions).not.toContain('sp-fallback-no-tmux-');
      expect(beforeFallbackTmuxSessions).not.toContain('sp-fallback-no-tmux-');
    }
  }, 20_000);
});

// ── poll_specialist removal (z0mq.8) ─────────────────────────────────────────
describe('z0mq.8: poll_specialist removal', () => {
  const repoSrc = resolve(import.meta.dirname, '../../..', 'src');

  it('poll_specialist is not referenced in any source file', async () => {
    const result = spawnSync('grep', ['-r', 'poll_specialist', repoSrc], { encoding: 'utf-8' });
    // grep exits 1 when no matches found — that is the expected outcome
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
  });

  it('use_specialist tool source does not reference poll_specialist', async () => {
    // SPECIALISTS-4564: use_specialist.tool.ts was deleted (#342); scan the
    // surviving tool sources in its directory instead of the deleted file.
    const toolsDir = resolve(repoSrc, 'tools/specialist');
    const files = (await readdir(toolsDir)).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const src = await readFile(join(toolsDir, file), 'utf-8');
      expect(src, file).not.toContain('poll_specialist');
    }
  });
});
