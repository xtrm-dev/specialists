import { afterAll, beforeAll, expect, test } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../utils/temp-dir.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const transcriptDir = tempDir('sp-chat-smoke-');
// Chat children inherit TMPDIR; bun writes runner-owned scratch (jiti cache)
// there. Point it inside transcriptDir so the CORE-2612 run-TMPDIR guard
// never counts a lingering child's writes, and afterAll removes them.
const chatTmpDir = join(transcriptDir, 'tmp');
mkdirSync(chatTmpDir, { recursive: true });

// SPECIALISTS-4567: hermetic beads store, loud prerequisites. The suite
// drives the real bd CLI and a real chat launch (needs pi provider auth):
// both were ambient machine state (a beads DB initialized in the repo
// root, a populated auth.json), so every test died in setup wherever that
// state was absent. Init a temp BEADS_DIR once per suite. Missing bd,
// failed init, or unusable auth throw in beforeAll — the suite stays
// quarantined (vitest.config.ts) until the lane provisions bd+auth, and
// there it must fail loudly, never ctx.skip() green (PR #632 finding 1).
let hermeticBeadsParent: string | undefined;
let prevBeadsDir: string | undefined;

// Mirror pi/product agent-dir resolution (src/pi/session.ts): blank or
// relative PI_CODING_AGENT_DIR means ~/.pi/agent, `~` expands to home.
// tests/setup/isolate-observability.ts relocates it to a per-file temp
// dir, so the agent dir the chat child actually reads is NOT the home one.
function resolvePiAgentDir(): string {
  const fallback = join(homedir(), '.pi', 'agent');
  const configured = process.env.PI_CODING_AGENT_DIR?.trim();
  if (!configured) return fallback;
  if (configured === '~') return homedir();
  if (configured.startsWith('~/')) return join(homedir(), configured.slice(2));
  return isAbsolute(configured) ? configured : fallback;
}

function hasUsableAuth(authPath: string): boolean {
  if (!existsSync(authPath)) return false;
  try {
    const parsed = JSON.parse(readFileSync(authPath, 'utf-8')) as Record<string, unknown>;
    return Object.values(parsed).some((entry) => {
      if (typeof entry !== 'object' || entry === null) return false;
      const credential = (entry as { key?: unknown; access?: unknown }).key ?? (entry as { access?: unknown }).access;
      return typeof credential === 'string' && credential.trim().length > 0;
    });
  } catch {
    return false;
  }
}

// Seed the suite-isolated agent dir from the operator's real auth.json,
// then validate the file the chat child will actually read.
function seedAndValidateEffectiveAuth(): void {
  const realAuthPath = join(homedir(), '.pi', 'agent', 'auth.json');
  const effectiveAuthPath = join(resolvePiAgentDir(), 'auth.json');
  if (resolve(effectiveAuthPath) !== resolve(realAuthPath) && existsSync(realAuthPath)) {
    mkdirSync(dirname(effectiveAuthPath), { recursive: true });
    copyFileSync(realAuthPath, effectiveAuthPath);
  }
  if (!hasUsableAuth(effectiveAuthPath)) {
    throw new Error(
      `sp-chat smoke: no usable pi provider auth at ${effectiveAuthPath} ` +
      `(PI_CODING_AGENT_DIR-resolved; real agent dir ${join(homedir(), '.pi', 'agent')}). ` +
      'Provision bd + pi auth in the running lane; suite stays quarantined until then (SPECIALISTS-4567).',
    );
  }
}

beforeAll(() => {
  prevBeadsDir = process.env.BEADS_DIR;
  const bdVersion = spawnSync('bd', ['--version'], { encoding: 'utf-8' });
  if (bdVersion.status !== 0) {
    throw new Error(`sp-chat smoke: bd CLI unavailable (${bdVersion.stderr ?? bdVersion.stdout ?? 'spawn failed'}). Provision bd in the running lane (SPECIALISTS-4567).`);
  }
  seedAndValidateEffectiveAuth();
  hermeticBeadsParent = tempDir('sp-chat-beads-');
  const beadsDir = join(hermeticBeadsParent, '.beads');
  const init = spawnSync('bd', ['init', '--quiet'], { cwd: hermeticBeadsParent, encoding: 'utf-8', env: { ...process.env, BEADS_DIR: beadsDir } });
  if (init.status !== 0) {
    throw new Error(`sp-chat smoke: bd init failed in ${hermeticBeadsParent}: ${init.stderr ?? init.stdout ?? 'no output'}`);
  }
  process.env.BEADS_DIR = beadsDir;
});
const createdBeads = new Set<string>();
const createdJobs = new Set<string>();

afterAll(() => {
  // Cleanup loops below run against the hermetic BEADS_DIR; restore the
  // previous env only after them (PR #632 finding 2).
  for (const jobId of createdJobs) {
    try {
      spawnSync('bun', ['run', join(repoRoot, 'src/index.ts'), 'stop', jobId], {
        cwd: repoRoot,
        stdio: 'ignore',
        env: { ...process.env, NO_COLOR: '1' },
      });
    } catch {}
  }
  for (const beadId of createdBeads) {
    try {
      spawnSync('bd', ['close', beadId, '-r', 'smoke cleanup'], {
        cwd: repoRoot,
        stdio: 'ignore',
        env: { ...process.env, NO_COLOR: '1' },
      });
    } catch {}
  }
  try {
    rmSync(transcriptDir, { recursive: true, force: true });
  } catch {}
  // Explicit removal: do not rely on tempDir's imported afterAll sweep or
  // its registration order (PR #632 finding 5).
  if (hermeticBeadsParent !== undefined) {
    try {
      rmSync(hermeticBeadsParent, { recursive: true, force: true });
    } catch {}
    hermeticBeadsParent = undefined;
  }
  if (prevBeadsDir === undefined) delete process.env.BEADS_DIR;
  else process.env.BEADS_DIR = prevBeadsDir;
}, 30000);

function runCli(args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('bun', ['run', join(repoRoot, 'src/index.ts'), ...args], {
      cwd: repoRoot,
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', rejectRun);
    child.once('close', (status) => resolveRun({ status: status ?? 1, stdout, stderr }));
  });
}

function createBead(title: string): string {
  const result = spawnSync('bd', ['create', title, '-t', 'task', '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  expect(result.status).toBe(0);
  const parsed = JSON.parse(result.stdout.trim()) as { id?: string } | Array<{ id?: string }>;
  const beadId = Array.isArray(parsed) ? parsed[0]?.id : parsed.id;
  if (!beadId) throw new Error(`bd create returned no bead id: ${result.stdout}`);
  createdBeads.add(beadId);
  return beadId;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

function signalSessionGroup(session: ChildProcess, signal: NodeJS.Signals): void {
  if (session.pid !== undefined) {
    try {
      process.kill(-session.pid, signal);
      return;
    } catch {}
  }
  try {
    session.kill(signal);
  } catch {}
}

// Await the script session; on timeout SIGKILL its whole process group
// (script + bun grandchild) and await close, so no lingering chat child
// keeps writing after the test (PR #632 finding 3).
async function awaitSessionExit(session: ChildProcess, closed: Promise<number>): Promise<number> {
  const first = await Promise.race([closed, wait(8000).then(() => null)]);
  if (first !== null) return first;
  signalSessionGroup(session, 'SIGKILL');
  return (await Promise.race([closed, wait(2000).then(() => null)])) ?? 124;
}

function readTranscript(path: string): string {
  return readFileSync(path, 'utf8');
}

function extractJobId(text: string, beadId: string): string | null {
  const beadMarker = `"bead_id":"${beadId}"`;
  const beadIndex = text.indexOf(beadMarker);
  if (beadIndex < 0) return null;
  const jobMatch = text.slice(Math.max(0, beadIndex - 2000), beadIndex + 2000).match(/"job_id":"([^"]+)"/);
  return jobMatch?.[1] ?? null;
}

function findJobIdForBead(beadId: string): string | null {
  const result = spawnSync('bun', ['run', join(repoRoot, 'src/index.ts'), 'ps', '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  expect(result.status).toBe(0);
  const jobId = extractJobId(result.stdout, beadId);
  if (jobId) createdJobs.add(jobId);
  return jobId;
}

function rememberOpenBeadsByTitle(title: string): void {
  const result = spawnSync('bd', ['list', '--status=open', '--json', '--limit', '0'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  if (result.status !== 0) return;
  const rows = JSON.parse(result.stdout || '[]') as Array<{ id?: string; title?: string }>;
  for (const row of rows) {
    if (row.id && row.title === title) createdBeads.add(row.id);
  }
}

async function runChatSmoke(options: { beadId: string; preload?: string }): Promise<{ exitCode: number; output: string; transcript: string }> {
  const transcriptPath = join(transcriptDir, `sp-chat-${Date.now()}-${Math.random().toString(16).slice(2)}.log`);
  const command = [
    'bun',
    ...(options.preload ? ['--preload', options.preload] : []),
    join(repoRoot, 'src/index.ts'),
    'chat',
    'reviewer',
    '--bead',
    options.beadId,
  ].join(' ');

  const session = spawn('script', ['-qfec', command, transcriptPath], {
    cwd: repoRoot,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', TERM: 'xterm-256color', TMPDIR: chatTmpDir, TMP: chatTmpDir, TEMP: chatTmpDir },
  });

  let combined = '';
  session.stdout.setEncoding('utf8');
  session.stderr.setEncoding('utf8');
  session.stdout.on('data', (chunk) => {
    combined += chunk;
  });
  session.stderr.on('data', (chunk) => {
    combined += chunk;
  });
  const closed = new Promise<number>((resolveExit) => {
    session.once('close', (code) => resolveExit(code ?? 1));
  });

  await wait(1500);
  session.stdin.write('hello from smoke\n');
  await wait(1000);
  session.stdin.write('/notes hello\n');
  await wait(1000);
  session.stdin.write('\u0003');
  session.kill('SIGINT');

  const exitCode = await awaitSessionExit(session, closed);
  const transcript = readTranscript(transcriptPath);
  return { exitCode, output: `${combined}\n${transcript}`, transcript };
}

async function runChatSmokeWithoutBead(prompt: string): Promise<{ exitCode: number; output: string; transcript: string }> {
  const transcriptPath = join(transcriptDir, `sp-chat-ephemeral-${Date.now()}-${Math.random().toString(16).slice(2)}.log`);
  const command = [
    'bun',
    join(repoRoot, 'src/index.ts'),
    'chat',
    'reviewer',
    '--prompt',
    prompt,
  ].join(' ');

  const session = spawn('script', ['-qfec', command, transcriptPath], {
    cwd: repoRoot,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', TERM: 'xterm-256color', TMPDIR: chatTmpDir, TMP: chatTmpDir, TEMP: chatTmpDir },
  });

  let combined = '';
  session.stdout.setEncoding('utf8');
  session.stderr.setEncoding('utf8');
  session.stdout.on('data', (chunk) => {
    combined += chunk;
  });
  session.stderr.on('data', (chunk) => {
    combined += chunk;
  });
  const closed = new Promise<number>((resolveExit) => {
    session.once('close', (code) => resolveExit(code ?? 1));
  });

  await wait(1500);
  session.stdin.write('hello from smoke\n');
  await wait(1000);
  session.stdin.write('\u0003');
  session.kill('SIGINT');

  const exitCode = await awaitSessionExit(session, closed);
  const transcript = readTranscript(transcriptPath);
  const output = `${combined}\n${transcript}`;
  const ephemeralMatch = output.match(/ephemeral bead .*?\((unitAI-[^)]+)\)/);
  if (ephemeralMatch?.[1]) createdBeads.add(ephemeralMatch[1]);
  rememberOpenBeadsByTitle(prompt.slice(0, 60));
  return { exitCode, output, transcript };
}

test('sp chat reviewer smoke', async () => {
  const beadId = createBead(`unitAI-smoke-${Date.now()}`);
  const result = await runChatSmoke({ beadId });

  expect(result.exitCode).toBe(0);
  expect(result.output).toContain(beadId);
  expect(result.output).not.toContain('chat: launching reviewer');
  expect(result.output).not.toContain('stderr:');
  expect(result.output).not.toContain('assistant:');
  expect(result.output).not.toContain('Running reviewer');
  expect(result.output).not.toContain('[job started:');
  expect(result.output).toMatch(/> (?:\x1b_pi:c\x07)?\x1b\[7m/);
  expect(result.output).toMatch(/\x1b\[\?2026[hl]|\x1b\[\?25[hl]/);

  const bead = spawnSync('bd', ['show', beadId], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  expect(bead.status).toBe(0);
}, 30000);

test('sp chat reviewer smoke without bead', async () => {
  const prompt = 'test prompt for ephemeral bead';
  const expectedTitle = prompt.slice(0, 60);
  const result = await runChatSmokeWithoutBead(prompt);

  expect(result.exitCode).toBe(0);
  expect(result.output).toContain(expectedTitle);
  expect(result.output).not.toContain('chat: ephemeral bead');
}, 30000);

test('sp chat cleanup still fires on induced TUI crash', async () => {
  const beadId = createBead(`unitAI-smoke-crash-${Date.now()}`);
  const preloadPath = join(transcriptDir, 'chat-crash.preload.ts');
  writeFileSync(preloadPath, `
import { ChatStatus } from ${JSON.stringify(join(repoRoot, 'src/cli/chat/status.js'))};
const original = ChatStatus.prototype.render;
ChatStatus.prototype.render = function renderCrash(width: number): string {
  if (width > 0) throw new Error('intentional smoke crash');
  return original.call(this, width);
};
`);

  const result = await runChatSmoke({ beadId, preload: preloadPath });
  expect([0, 1]).toContain(result.exitCode);

  const bead = spawnSync('bd', ['show', beadId], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  expect(bead.status).toBe(0);
}, 30000);
