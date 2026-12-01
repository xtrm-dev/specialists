// tests/unit/pi/session.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolve, join } from 'node:path';
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { mapSpecialistBackend, getProviderArgs } from '../../../src/pi/backendMap.js';

// ── Mock node:child_process before importing session ──────────────────────────
vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
  execFileSync: vi.fn(),
}));
import { execFileSync, spawn } from 'node:child_process';
import { PiAgentSession, StallTimeoutError, applyExtensionToolPolicyGate, deduplicateExtensionSources, resolveCuratedExtensionPaths, resolveExecutionExtensionSelection, resolveRuntimeToolContract, validateWriteToolPathAgainstBoundary } from '../../../src/pi/session.js';
import { __resetPiExtensionsPythonKernelPathCacheForTest } from '../../../src/pi/python-kernel-extension.js';
import { catalogVersion } from '../../utils/catalog-pin.js';
import { getExtensionToolPolicyExtensionPath, NATIVE_TOOLS_ENV_KEY } from '../../../src/pi/extension-tool-policy-extension.js';
import { SESSION_STATS_TIMEOUT_MS } from '../../../src/specialist/session-metrics-contract.js';
import { tempDir } from '../../utils/temp-dir.js';

const mockSpawn = spawn as ReturnType<typeof vi.fn>;
const mockExecFileSync = execFileSync as ReturnType<typeof vi.fn>;

// ── backendMap tests (pre-existing) ──────────────────────────────────────────
describe('backendMap', () => {
  it('maps gemini to google-gemini-cli', () => {
    expect(mapSpecialistBackend('gemini')).toBe('google-gemini-cli');
    expect(mapSpecialistBackend('google')).toBe('google-gemini-cli');
  });
  it('maps qwen to openai', () => {
    expect(mapSpecialistBackend('qwen')).toBe('openai');
  });
  it('maps claude/anthropic to anthropic', () => {
    expect(mapSpecialistBackend('claude')).toBe('anthropic');
    expect(mapSpecialistBackend('anthropic')).toBe('anthropic');
  });
  it('passes through unknown backends', () => {
    expect(mapSpecialistBackend('groq')).toBe('groq');
    expect(mapSpecialistBackend('openrouter')).toBe('openrouter');
  });
  it('returns --api-key args for qwen', () => {
    const args = getProviderArgs('qwen');
    expect(args).toContain('--api-key');
  });
  it('returns empty args for gemini', () => {
    expect(getProviderArgs('gemini')).toHaveLength(0);
  });
});

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Build a fresh fake ChildProcess and wire it up to mockSpawn. */
function makeFakeProc() {
  const stdoutHandlers: Record<string, Function> = {};
  const stderrHandlers: Record<string, Function> = {};
  const procHandlers: Record<string, Function> = {};

  // SPECIALISTS-120: the session now captures Pi's terminal session stats from
  // `waitForDone()`, so an RPC command is sent on that path. The fake answers it by default —
  // with a well-formed, empty snapshot — so tests that only care about the run boundary are
  // not silently waiting out the bounded settlement timeout. A test that exercises the failure
  // path sets `sessionStatsResponder = null` to make Pi stay silent.
  const fake = {
    proc: undefined as any,
    stdin: undefined as any,
    stdout: undefined as any,
    stderr: undefined as any,
    stdoutHandlers,
    stderrHandlers,
    procHandlers,
    sessionStatsResponder: (() => ({
      sessionId: 'sess-fake',
      userMessages: 1,
      assistantMessages: 1,
      totalMessages: 2,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    })) as null | (() => Record<string, unknown>),
  };

  const stdin = {
    write: vi.fn().mockImplementation((data: any, cb?: any) => {
      cb?.();
      try {
        const command = JSON.parse(String(data));
        if (command?.type === 'get_session_stats' && fake.sessionStatsResponder) {
          stdoutHandlers['data']?.(Buffer.from(JSON.stringify({
            id: command.id,
            type: 'response',
            command: 'get_session_stats',
            success: true,
            data: fake.sessionStatsResponder(),
          }) + '\n'));
        }
      } catch {
        // Non-JSON writes are not RPC commands.
      }
      return true;
    }),
    end: vi.fn(),
    writable: true,
  };

  const stdout = {
    on: vi.fn().mockImplementation((evt: string, h: Function) => {
      stdoutHandlers[evt] = h;
    }),
  };

  const stderr = {
    on: vi.fn().mockImplementation((evt: string, h: Function) => {
      stderrHandlers[evt] = h;
    }),
  };

  const proc = {
    stdin,
    stdout,
    stderr,
    on: vi.fn().mockImplementation((evt: string, h: Function) => {
      procHandlers[evt] = h;
    }),
    kill: vi.fn(),
  };

  mockSpawn.mockReturnValue(proc);

  fake.proc = proc;
  fake.stdin = stdin;
  fake.stdout = stdout;
  fake.stderr = stderr;
  return fake;
}

// ── Protocol event injection helper ──────────────────────────────────────────

/** Emit a single NDJSON line into the session as if pi wrote it to stdout. */
function emitLine(fake: ReturnType<typeof makeFakeProc>, obj: object) {
  fake.stdoutHandlers['data']?.(Buffer.from(JSON.stringify(obj) + '\n'));
}

function getToolsArg(args: readonly string[]): string | undefined {
  const toolsIdx = args.indexOf('--tools');
  return toolsIdx >= 0 ? args[toolsIdx + 1] : undefined;
}

// Exact-toolset assertions in this file predate the phase-1 permission guard
// (SPECIALISTS-4285) and must not float with the ambient environment: pin the
// flag off file-wide. The guard's own describe block below manages the flag
// itself with nested save/restore, which composes with this outer pin.
let savedPermissionGuardFlag: string | undefined;
beforeEach(() => {
  savedPermissionGuardFlag = process.env.SPECIALISTS_PERMISSION_GUARD;
  process.env.SPECIALISTS_PERMISSION_GUARD = '0';
});
afterEach(() => {
  if (savedPermissionGuardFlag === undefined) delete process.env.SPECIALISTS_PERMISSION_GUARD;
  else process.env.SPECIALISTS_PERMISSION_GUARD = savedPermissionGuardFlag;
});

async function withNpmGlobal<T>(setup: (npmGlobalDir: string) => void, run: (npmGlobalDir: string) => Promise<T>): Promise<T> {
  const npmGlobalDir = tempDir('pi-npm-global-');
  const prevGlobalDir = process.env.PI_NPM_GLOBAL_DIR;
  try {
    setup(npmGlobalDir);
    process.env.PI_NPM_GLOBAL_DIR = npmGlobalDir;
    return await run(npmGlobalDir);
  } finally {
    if (prevGlobalDir === undefined) delete process.env.PI_NPM_GLOBAL_DIR;
    else process.env.PI_NPM_GLOBAL_DIR = prevGlobalDir;
    rmSync(npmGlobalDir, { recursive: true, force: true });
  }
}

/** These fixtures install a MATCHING pi-gitnexus so the extension resolves healthy. */
const GITNEXUS_CATALOG_VERSION = catalogVersion('gitnexus');

async function withGitnexusInstall<T>(version: string, run: (npmGlobalDir: string) => Promise<T>): Promise<T> {
  return withNpmGlobal(npmGlobalDir => {
    mkdirSync(join(npmGlobalDir, 'pi-gitnexus'), { recursive: true });
    writeFileSync(join(npmGlobalDir, 'pi-gitnexus', 'package.json'), JSON.stringify({ name: 'pi-gitnexus', version }));
  }, run);
}

async function withPiExtensionPaths<T>(paths: readonly string[], run: () => Promise<T>): Promise<T> {
  const createdPaths = paths.filter((path) => !existsSync(path));
  try {
    for (const path of createdPaths) mkdirSync(path, { recursive: true });
    return await run();
  } finally {
    for (const path of createdPaths) rmSync(path, { recursive: true, force: true });
  }
}


// ── RPC protocol parsing tests ────────────────────────────────────────────────

describe('resolveExecutionExtensionSelection', () => {
  it('preserves source order, filters legacy keys, and disables offline for remote sources', () => {
    expect(resolveExecutionExtensionSelection({
      serena: false,
      gitnexus: false,
      'npm:@jaggerxtrm/pi-service-knowledge@1.0.0': true,
      './local-extension': true,
      'https://example.test/ext': true,
      disabled: false,
    })).toEqual({
      excludeExtensions: ['pi-gitnexus'],
      extensionSources: ['npm:@jaggerxtrm/pi-service-knowledge@1.0.0', './local-extension', 'https://example.test/ext'],
      offline: false,
    });
  });

  it('keeps offline when only local sources are enabled', () => {
    expect(resolveExecutionExtensionSelection({ './local-extension': true })).toEqual({
      excludeExtensions: [],
      extensionSources: ['./local-extension'],
      offline: true,
    });
  });
});

describe('validateWriteToolPathAgainstBoundary', () => {
  const boundary = '/tmp/worktrees/elhl';

  it('rejects absolute path outside boundary for edit/write/multiEdit/notebookEdit', () => {
    const outsidePath = '/tmp/main-repo/src/file.ts';
    const expectedError = `Path '${outsidePath}' is outside worktree boundary ('${resolve(boundary)}'). Use a relative path or a path within the worktree.`;

    for (const tool of ['edit', 'write', 'multiEdit']) {
      expect(validateWriteToolPathAgainstBoundary(tool, { path: outsidePath }, boundary)).toBe(expectedError);
    }

    expect(validateWriteToolPathAgainstBoundary('notebookEdit', { file_path: outsidePath }, boundary)).toBe(expectedError);
  });

  it('allows absolute path inside boundary for edit/write/multiEdit/notebookEdit', () => {
    const insidePath = `${resolve(boundary)}/src/file.ts`;

    for (const tool of ['edit', 'write', 'multiEdit']) {
      expect(validateWriteToolPathAgainstBoundary(tool, { path: insidePath }, boundary)).toBeUndefined();
    }

    expect(validateWriteToolPathAgainstBoundary('notebookEdit', { file_path: insidePath }, boundary)).toBeUndefined();
  });

  it('allows relative paths for edit/write/multiEdit/notebookEdit', () => {
    for (const tool of ['edit', 'write', 'multiEdit']) {
      expect(validateWriteToolPathAgainstBoundary(tool, { path: 'src/file.ts' }, boundary)).toBeUndefined();
    }

    expect(validateWriteToolPathAgainstBoundary('notebookEdit', { file_path: 'notes/example.ipynb' }, boundary)).toBeUndefined();
  });

  it('allows all paths when worktreeBoundary is undefined (backward compatibility)', () => {
    expect(validateWriteToolPathAgainstBoundary('edit', { path: '/tmp/main-repo/src/file.ts' }, undefined)).toBeUndefined();
    expect(validateWriteToolPathAgainstBoundary('write', { path: '/tmp/main-repo/src/file.ts' }, undefined)).toBeUndefined();
    expect(validateWriteToolPathAgainstBoundary('multiEdit', { path: '/tmp/main-repo/src/file.ts' }, undefined)).toBeUndefined();
    expect(validateWriteToolPathAgainstBoundary('notebookEdit', { file_path: '/tmp/main-repo/notebooks/nb.ipynb' }, undefined)).toBeUndefined();
  });
});

describe('_handleEvent — RPC protocol parsing', () => {
  let fake: ReturnType<typeof makeFakeProc>;

  beforeEach(() => {
    vi.clearAllMocks();
    fake = makeFakeProc();
  });

  it('thinking_delta nested in message_update calls onThinking', async () => {
    const onThinking = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onThinking });
    await session.start();

    emitLine(fake, {
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm...' },
    });

    expect(onThinking).toHaveBeenCalledOnce();
    expect(onThinking).toHaveBeenCalledWith('hmm...');
  });

  it('top-level thinking_delta does NOT call onThinking', async () => {
    const onThinking = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onThinking });
    await session.start();

    emitLine(fake, { type: 'thinking_delta', delta: 'should be ignored' });

    expect(onThinking).not.toHaveBeenCalled();
  });

  it('thinking_start nested in message_update fires onEvent("thinking")', async () => {
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onEvent });
    await session.start();

    emitLine(fake, {
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_start' },
    });

    expect(onEvent).toHaveBeenCalledWith('thinking', { charCount: 0 });
  });

  it('toolcall_start nested in message_update calls onToolStart and onEvent("toolcall")', async () => {
    const onToolStart = vi.fn();
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onToolStart, onEvent });
    await session.start();

    emitLine(fake, {
      type: 'message_update',
      assistantMessageEvent: { type: 'toolcall_start', name: 'bash' },
    });

    expect(onToolStart).toHaveBeenCalledOnce();
    expect(onToolStart).toHaveBeenCalledWith('bash');
    expect(onEvent).toHaveBeenCalledWith('toolcall');
  });

  it('top-level toolcall_start does NOT call onToolStart or onEvent("toolcall")', async () => {
    const onToolStart = vi.fn();
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onToolStart, onEvent });
    await session.start();

    emitLine(fake, { type: 'toolcall_start', name: 'bash' });

    expect(onToolStart).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalledWith('toolcall');
  });

  it('agent_end fires onEvent("agent_end"), not onEvent("done")', async () => {
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onEvent });
    await session.start();

    emitLine(fake, { type: 'agent_end', messages: [] });

    expect(onEvent).toHaveBeenCalledWith('agent_end');
    expect(onEvent).not.toHaveBeenCalledWith('done');
  });

  it('assistantMessageEvent.done fires onEvent("message_done")', async () => {
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onEvent });
    await session.start();

    emitLine(fake, {
      type: 'message_update',
      assistantMessageEvent: { type: 'done', stopReason: 'stop' },
    });

    expect(onEvent).toHaveBeenCalledWith('message_done');
  });

  it('assistantMessageEvent.done emits finish_reason metric', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    emitLine(fake, {
      type: 'message_update',
      assistantMessageEvent: { type: 'done', stopReason: 'length' },
    });

    expect(onMetric).toHaveBeenCalledWith({
      type: 'finish_reason',
      finish_reason: 'length',
      source: 'message_done',
    });
  });

  it('assistantMessageEvent.error emits api_error metric', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    emitLine(fake, {
      type: 'message_update',
      assistantMessageEvent: { type: 'error', error: 'You have hit your ChatGPT usage limit' },
    });

    expect(onMetric).toHaveBeenCalledWith({
      type: 'api_error',
      source: 'rpc',
      errorMessage: 'You have hit your ChatGPT usage limit',
    });
  });

  it('stderr api errors emit api_error metric at agent_end', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    fake.stderrHandlers['data']?.(Buffer.from('You have hit your ChatGPT usage limit\n'));

    emitLine(fake, { type: 'agent_end', messages: [] });

    expect(onMetric).toHaveBeenCalledWith({
      type: 'api_error',
      source: 'stderr',
      errorMessage: 'You have hit your ChatGPT usage limit',
    });
  });

  it('text_delta nested in message_update calls onToken and onEvent("text")', async () => {
    const onToken = vi.fn();
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onToken, onEvent });
    await session.start();

    emitLine(fake, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'hello' },
    });

    expect(onToken).toHaveBeenCalledWith('hello');
    expect(onEvent).toHaveBeenCalledWith('text', { charCount: 5, content: 'hello' });
  });

  it('message_end assistant forwards full message text content', async () => {
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onEvent });
    await session.start();

    emitLine(fake, {
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'First line\n' },
          { type: 'text', text: 'Second line' },
          { type: 'toolCall', text: 'ignored' },
        ],
      },
    });

    expect(onEvent).toHaveBeenCalledWith('message_end_assistant', {
      content: 'First line\nSecond line',
      charCount: 22,
    });
  });

  it('agent_end forwards last assistant text content', async () => {
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onEvent });
    await session.start();

    emitLine(fake, {
      type: 'agent_end',
      messages: [
        { role: 'assistant', content: [{ type: 'text', text: 'final answer' }] },
      ],
    });

    expect(onEvent).toHaveBeenCalledWith('agent_end', {
      content: 'final answer',
      charCount: 12,
    });
  });

  it('tool_execution_end passes undefined resultRaw when result is not an object', async () => {
    const onToolEnd = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onToolEnd });
    await session.start();

    emitLine(fake, {
      type: 'tool_execution_end',
      toolName: 'bash',
      isError: false,
      result: 'plain text result',
    });

    expect(onToolEnd).toHaveBeenCalledWith('bash', false, undefined, undefined, undefined);
  });
});

// ── PiAgentSession behaviour tests ───────────────────────────────────────────
describe('PiAgentSession', () => {
  let fake: ReturnType<typeof makeFakeProc>;
  // The resolver's hard-deny of native fs tools is gated on probeExtensionHealth(),
  // which looks for globally installed pi-gitnexus. Without a stub global dir
  // these tests pass on a developer box and fail on a clean CI runner. Pin the
  // probe to a fixture so the outcome does not depend on what the machine
  // happens to have installed. pi-serena-tools is also materialized so the
  // negative assertions below prove it is ignored even when installed.
  let npmGlobalDir: string;
  let prevGlobalDir: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    fake = makeFakeProc();
    npmGlobalDir = tempDir('pi-npm-global-installed-');
    for (const pkg of ['pi-gitnexus', 'pi-serena-tools']) {
      mkdirSync(join(npmGlobalDir, pkg), { recursive: true });
      writeFileSync(join(npmGlobalDir, pkg, 'package.json'), JSON.stringify({ name: pkg, version: '0.0.0' }));
    }
    prevGlobalDir = process.env.PI_NPM_GLOBAL_DIR;
    process.env.PI_NPM_GLOBAL_DIR = npmGlobalDir;
  });

  afterEach(() => {
    if (prevGlobalDir === undefined) delete process.env.PI_NPM_GLOBAL_DIR;
    else process.env.PI_NPM_GLOBAL_DIR = prevGlobalDir;
    rmSync(npmGlobalDir, { recursive: true, force: true });
  });

  it('pins spawn cwd to an absolute current working directory by default', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const spawnOptions = mockSpawn.mock.calls[0][2] as { cwd?: string };
    expect(spawnOptions.cwd).toBe(resolve(process.cwd()));
  });

  it('resolves provided relative cwd to an absolute path at spawn time', async () => {
    const session = await PiAgentSession.create({ model: 'gemini', cwd: '.' });
    await session.start();

    const spawnOptions = mockSpawn.mock.calls[0][2] as { cwd?: string };
    expect(spawnOptions.cwd).toBe(resolve('.'));
  });


  it('deletes inherited dispatcher keys the launched identity does not supply (SPECIALISTS-4503)', async () => {
    const saved = {
      XTRM_DISPATCHER_PARTICIPANT: process.env.XTRM_DISPATCHER_PARTICIPANT,
      XTRM_DISPATCHER_NAME: process.env.XTRM_DISPATCHER_NAME,
      XTRM_DISPATCHER_ADDRESS: process.env.XTRM_DISPATCHER_ADDRESS,
    };
    process.env.XTRM_DISPATCHER_PARTICIPANT = 'sp-grandparent';
    process.env.XTRM_DISPATCHER_NAME = 'grand';
    process.env.XTRM_DISPATCHER_ADDRESS = 'uds:/grandparent.sock';
    try {
      const session = await PiAgentSession.create({
        model: 'gemini',
        env: { XTRM_DISPATCHER_PARTICIPANT: 'sp-a-1' },
        envUnset: ['XTRM_DISPATCHER_NAME', 'XTRM_DISPATCHER_ADDRESS'],
      });
      await session.start();

      const spawnOptions = mockSpawn.mock.calls[0][2] as { env?: NodeJS.ProcessEnv };
      expect(spawnOptions.env?.XTRM_DISPATCHER_PARTICIPANT).toBe('sp-a-1');
      expect(spawnOptions.env).not.toHaveProperty('XTRM_DISPATCHER_NAME');
      expect(spawnOptions.env).not.toHaveProperty('XTRM_DISPATCHER_ADDRESS');
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('never spawns serena-pool or injects SERENA_MCP_PORT, even when the pool module is installed', async () => {
    const npmGlobalDir = tempDir('pi-npm-global-');
    const serenaPoolPath = join(npmGlobalDir, '@jaggerxtrm', 'pi-extensions', 'extensions', 'serena-pool', 'index.ts');
    const prevGlobalDir = process.env.PI_NPM_GLOBAL_DIR;
    // Isolate from operator environments that already carry a foreign pool port:
    // env passthrough is by design, the session itself must never set the port.
    const prevSerenaPort = process.env.SERENA_MCP_PORT;
    delete process.env.SERENA_MCP_PORT;
    try {
      mkdirSync(join(npmGlobalDir, '@jaggerxtrm', 'pi-extensions', 'extensions', 'serena-pool'), { recursive: true });
      writeFileSync(serenaPoolPath, 'export async function ensureSerenaForRoot() { return 41234; }');
      process.env.PI_NPM_GLOBAL_DIR = npmGlobalDir;

      const session = await PiAgentSession.create({
        model: 'gemini',
        cwd: '/tmp/project',
        env: { SERENA_TEST_ENV: 'visible-to-hook' },
      });
      await session.start();

      // No helper subprocess is spawned for Serena and no port is injected.
      expect(mockExecFileSync).not.toHaveBeenCalled();
      const spawnOptions = mockSpawn.mock.calls[0][2] as { env?: NodeJS.ProcessEnv };
      expect(spawnOptions.env).not.toHaveProperty('SERENA_MCP_PORT');
      // Caller-provided env still flows through untouched.
      expect(spawnOptions.env).toEqual(expect.objectContaining({ SERENA_TEST_ENV: 'visible-to-hook' }));
    } finally {
      if (prevGlobalDir === undefined) delete process.env.PI_NPM_GLOBAL_DIR;
      else process.env.PI_NPM_GLOBAL_DIR = prevGlobalDir;
      if (prevSerenaPort === undefined) delete process.env.SERENA_MCP_PORT;
      else process.env.SERENA_MCP_PORT = prevSerenaPort;
      rmSync(npmGlobalDir, { recursive: true, force: true });
    }
  });

  it('starts package runner RPC sessions with Pi isolation flags', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const args: string[] = mockSpawn.mock.calls[0][1];
    expect(args).toEqual(expect.arrayContaining([
      '--offline',
      '--no-context-files',
      '--no-prompt-templates',
      '--no-themes',
    ]));
    expect(args.indexOf('--offline')).toBeGreaterThan(args.indexOf('--no-session'));
    expect(args.indexOf('--no-context-files')).toBeGreaterThan(args.indexOf('--offline'));
    expect(args.indexOf('--no-prompt-templates')).toBeGreaterThan(args.indexOf('--no-context-files'));
    expect(args.indexOf('--no-themes')).toBeGreaterThan(args.indexOf('--no-prompt-templates'));
  });

  it('omits retired service-skills injection even when directory exists', async () => {
    const homeDir = homedir();
    await withPiExtensionPaths([
      join(homeDir, '.pi', 'agent', 'extensions', 'quality-gates'),
      join(homeDir, '.pi', 'agent', 'extensions', 'service-skills'),
      join(homeDir, '.pi', 'agent', 'extensions', 'caveman'),
    ], async () => {
      const session = await PiAgentSession.create({
        model: 'gemini',
        permissionLevel: 'MEDIUM',
        extensionSources: ['npm:@jaggerxtrm/pi-service-knowledge@1.0.0', './local-extension'],
        offline: false,
      });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      expect(args).not.toContain('--offline');
      const extensionPairs = args
        .map((arg, index) => (arg === '-e' ? args[index + 1] : null))
        .filter((value): value is string => Boolean(value));
      expect(extensionPairs).toContain(join(homeDir, '.pi', 'agent', 'extensions', 'quality-gates'));
      expect(extensionPairs).toContain(join(homeDir, '.pi', 'agent', 'extensions', 'caveman'));
      expect(extensionPairs).not.toContain(join(homeDir, '.pi', 'agent', 'extensions', 'service-skills'));
      expect(extensionPairs).toEqual(expect.arrayContaining([
        'npm:@jaggerxtrm/pi-service-knowledge@1.0.0',
        './local-extension',
      ]));
    });
  });

  it('keeps package runner system prompt appended instead of replacing Pi system prompt', async () => {
    const session = await PiAgentSession.create({ model: 'gemini', systemPrompt: 'specialist instructions' });
    await session.start();

    const args: string[] = mockSpawn.mock.calls.find(([, callArgs]) => (callArgs as string[]).includes('--append-system-prompt'))?.[1] as string[];
    expect(args).toBeDefined();
    expect(args).toContain('--append-system-prompt');
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe('specialist instructions');
    expect(args).not.toContain('--system-prompt');
  });

  it('uses --system-prompt when package runner systemPromptMode is replace', async () => {
    const session = await PiAgentSession.create({
      model: 'gemini',
      systemPrompt: 'specialist instructions',
      systemPromptMode: 'replace',
    });
    await session.start();

    const args: string[] = mockSpawn.mock.calls.find(([, callArgs]) => (callArgs as string[]).includes('--system-prompt'))?.[1] as string[];
    expect(args).toBeDefined();
    expect(args).toContain('--system-prompt');
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('specialist instructions');
    expect(args).not.toContain('--append-system-prompt');
  });

  it('prompt() does NOT close stdin', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();
    const promptP = session.prompt('do the thing');
    emitLine(fake, { type: 'response', id: 1, success: true });
    await promptP;
    expect(fake.stdin.end).not.toHaveBeenCalled();
  });

  it('waitForDone(100) rejects with timeout error when agent_end never fires', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();
    await expect(session.waitForDone(100)).rejects.toThrow(/timed out after 100ms/i);
  });

  it('stall timeout kills stalled session and rejects with StallTimeoutError', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({ model: 'gemini', stallTimeoutMs: 50 });
      await session.start();
      const promptP = session.prompt('do work');
      emitLine(fake, { type: 'response', id: 1, success: true });
      await promptP;

      const done = session.waitForDone().catch((err) => err);
      await vi.advanceTimersByTimeAsync(60);

      const err = await done;
      expect(err).toBeInstanceOf(StallTimeoutError);
      expect(fake.proc.kill).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stall timeout resets when activity arrives', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({ model: 'gemini', stallTimeoutMs: 50 });
      await session.start();
      const promptP = session.prompt('do work');
      emitLine(fake, { type: 'response', id: 1, success: true });
      await promptP;

      await vi.advanceTimersByTimeAsync(40);
      emitLine(fake, { type: 'turn_start' });
      await vi.advanceTimersByTimeAsync(40);
      expect(fake.proc.kill).not.toHaveBeenCalled();

      emitLine(fake, { type: 'agent_end', messages: [] });
      await expect(session.waitForDone()).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('extends stall timeout for bash test commands', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({
        model: 'gemini',
        stallTimeoutMs: 50,
        testCommandStallTimeoutMs: 200,
      });
      await session.start();
      const promptP = session.prompt('run tests');
      emitLine(fake, { type: 'response', id: 1, success: true });
      await promptP;

      emitLine(fake, {
        type: 'tool_execution_start',
        toolName: 'bash',
        toolCallId: 'tool-1',
        args: { command: 'bun --bun vitest run tests/unit/cli/run.test.ts' },
      });

      await vi.advanceTimersByTimeAsync(60);
      expect(fake.proc.kill).not.toHaveBeenCalled();

      const done = session.waitForDone().catch((err) => err);
      await vi.advanceTimersByTimeAsync(150);
      const err = await done;
      expect(err).toBeInstanceOf(StallTimeoutError);
      expect(fake.proc.kill).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores base stall timeout after bash test command ends', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({
        model: 'gemini',
        stallTimeoutMs: 50,
        testCommandStallTimeoutMs: 200,
      });
      await session.start();
      const promptP = session.prompt('run tests');
      emitLine(fake, { type: 'response', id: 1, success: true });
      await promptP;

      emitLine(fake, {
        type: 'tool_execution_start',
        toolName: 'bash',
        toolCallId: 'tool-1',
        args: { command: 'npm test -- --runInBand' },
      });
      await vi.advanceTimersByTimeAsync(40);
      emitLine(fake, {
        type: 'tool_execution_end',
        toolName: 'bash',
        toolCallId: 'tool-1',
        isError: false,
        result: { content: [] },
      });

      const done = session.waitForDone().catch((err) => err);
      await vi.advanceTimersByTimeAsync(60);
      const err = await done;
      expect(err).toBeInstanceOf(StallTimeoutError);
      expect(fake.proc.kill).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('close clears stall watchdog timer', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({ model: 'gemini', stallTimeoutMs: 50 });
      await session.start();
      const promptP = session.prompt('do work');
      emitLine(fake, { type: 'response', id: 1, success: true });
      await promptP;

      const closePromise = session.close();
      fake.procHandlers['close']?.(0);
      await closePromise;

      await vi.advanceTimersByTimeAsync(100);
      expect(fake.proc.kill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('close() calls stdin.end() and resolves when process exits', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const closePromise = session.close();

    // stdin.end() must be called synchronously when close() runs
    expect(fake.stdin.end).toHaveBeenCalled();

    // Simulate the OS closing the process (code 0)
    fake.procHandlers['close']?.(0);

    // close() should now resolve (no throw)
    await expect(closePromise).resolves.toBeUndefined();
  });

  it('resolver is default-on and LOW parity keeps native read', async () => {
    await withGitnexusInstall(GITNEXUS_CATALOG_VERSION, async () => {
      const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'LOW' });
      await session.start();

      const resolvedTools = getToolsArg(mockSpawn.mock.calls[0][1] as string[]);
      expect(resolvedTools).toBeDefined();
      // GitNexus MCP retired 2026-12-01: the catalog grants nothing, so a healthy
      // extension contributes no tools even though the package is installed.
      expect(resolvedTools).not.toContain('gitnexus_query');
      expect(resolvedTools).toContain('bash');
      expect(resolvedTools).not.toMatch(/serena/i);
      const resolvedToolNames = resolvedTools.split(',');
      expect(resolvedToolNames).toContain('read');
      expect(resolvedToolNames).not.toContain('grep');
      expect(resolvedToolNames).not.toContain('find');
      expect(resolvedToolNames).not.toContain('ls');
    });
  });

  it('emits resolved --tools before injecting the (installed, now tool-less) GitNexus extension', async () => {
    await withGitnexusInstall(GITNEXUS_CATALOG_VERSION, async npmGlobalDir => {
      const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'LOW' });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      const toolsIndex = args.indexOf('--tools');
      const extensionIndex = args.indexOf(join(npmGlobalDir, 'pi-gitnexus'));
      expect(toolsIndex).toBeGreaterThan(-1);
      expect(extensionIndex).toBeGreaterThan(toolsIndex);
      // The catalog grants no gitnexus tools since the 2026-12-01 retirement; the package
      // path is still injected (the extension may register its own tools) but --tools no
      // longer names any.
      expect(getToolsArg(args)?.split(',')).toEqual(expect.arrayContaining(['read', 'bash']));
      expect(getToolsArg(args)).not.toContain('gitnexus_');
    });
  });

  it('loads exact GitNexus packagePath from available resolved tool contract', async () => {
    await withNpmGlobal(npmGlobalDir => {
      mkdirSync(join(npmGlobalDir, 'pi-gitnexus'), { recursive: true });
      writeFileSync(join(npmGlobalDir, 'pi-gitnexus', 'package.json'), JSON.stringify({ name: 'pi-gitnexus', version: GITNEXUS_CATALOG_VERSION }));
      mkdirSync(join(npmGlobalDir, 'contract-gitnexus'), { recursive: true });
      writeFileSync(join(npmGlobalDir, 'contract-gitnexus', 'package.json'), JSON.stringify({ name: 'contract-gitnexus', version: GITNEXUS_CATALOG_VERSION }));
    }, async npmGlobalDir => {
      const contractPackagePath = join(npmGlobalDir, 'contract-gitnexus');
      const session = await PiAgentSession.create({
        model: 'gemini',
        resolvedToolContract: {
          effectiveTier: 'LOW',
          toolsFlag: 'read,bash,gitnexus_query',
          toolsList: ['read', 'bash', 'gitnexus_query'],
          nativeTools: ['read', 'bash'],
          extensionTools: ['gitnexus_query'],
          deniedNativeTools: [],
          deniedNativesMode: 'soft',
          preferenceSignals: [],
          downgradeReasons: [],
          warnings: [],
          extensions: {
            gitnexus: {
              status: 'available',
              packageName: 'contract-gitnexus',
              packagePath: contractPackagePath,
              activeTools: ['gitnexus_query'],
            },
          },
        },
      });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      expect(args).toContain(contractPackagePath);
      expect(args).not.toContain(join(npmGlobalDir, 'pi-gitnexus'));
      expect(getToolsArg(args)).toBe('read,bash,gitnexus_query');
    });
  });

  it('resolveRuntimeToolContract reports healthy extension state and exact --tools contract', async () => {
    await withGitnexusInstall(GITNEXUS_CATALOG_VERSION, async () => {
      const contract = resolveRuntimeToolContract({ level: 'READ_ONLY' });
      // Extension state is still reported (the package is installed and healthy) but the
      // retired catalog contributes no tools.
      expect(contract?.toolsFlag.split(',')).not.toContain('gitnexus_query');
      expect(contract?.toolsFlag.split(',')).not.toContain('gitnexus_context');
      expect(contract?.toolsFlag.split(',')).not.toContain('grep');
      expect(contract?.extensions.gitnexus?.status).toBe('available');
    });
  });

  it('resolveRuntimeToolContract reports disabled special case for bare-style opt-out', async () => {
    await withGitnexusInstall(GITNEXUS_CATALOG_VERSION, async () => {
      const contract = resolveRuntimeToolContract({ level: 'READ_ONLY', excludeExtensions: ['pi-gitnexus'] });
      expect(contract?.toolsFlag).toBe('read,grep,find,ls,codemode');
      expect(contract?.extensions.gitnexus?.status).toBe('disabled');
      expect(contract?.downgradeReasons).toEqual(['restored native fallback for grep,find,ls due to disabled']);
    });
  });

  describe('extension tool exposure (unitAI-34pyf)', () => {
    /** Hermetic local extension source dir (no catalog involvement). */
    function makeExtensionDir(): { dir: string; cleanup: () => void } {
      const dir = tempDir('pi-ext-src-');
      writeFileSync(join(dir, 'index.mjs'), 'export default function () {}\n');
      return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
    }

    it('keeps the strict --tools allowlist when no extension source is enabled', () => {
      const contract = resolveRuntimeToolContract({ level: 'READ_ONLY' });
      expect(contract?.exposedExtensionSources).toEqual([]);
      expect(contract?.toolsFlag?.split(',')).toEqual(expect.arrayContaining(['read', 'grep', 'find', 'ls']));
    });

    it('lists exposed sources and preserves granted natives in the contract', () => {
      const { dir, cleanup } = makeExtensionDir();
      try {
        const contract = resolveRuntimeToolContract({ level: 'READ_ONLY', extensionSources: [dir] });
        expect(contract?.exposedExtensionSources).toEqual([dir]);
        // Native allowlist unchanged: read,grep,find,ls stay the granted set, plus the
        // builtin codemode tool (gitnexus not installed here, so hard deny cannot strip search).
        expect(contract?.nativeTools).toEqual(['read', 'grep', 'find', 'ls', 'codemode']);
      } finally {
        cleanup();
      }
    });

    it('emits the policy gate (--no-builtin-tools + policy -e last + bounded env) at spawn', async () => {
      const { dir, cleanup } = makeExtensionDir();
      try {
        const session = await PiAgentSession.create({
          model: 'gemini',
          permissionLevel: 'MEDIUM',
          extensionSources: [dir],
        });
        await session.start();
        const args: string[] = mockSpawn.mock.calls[0][1];
        // Strict allowlist is NOT passed (it would suppress extension tools);
        // the policy gate replaces it for sourced sessions.
        expect(args.indexOf('--tools')).toBe(-1);
        expect(args).toContain('--no-builtin-tools');
        const policyPath = getExtensionToolPolicyExtensionPath();
        expect(policyPath).toBeTruthy();
        expect(args[args.length - 1]).toBe(policyPath); // policy -e pair is LAST
        expect(args[args.length - 2]).toBe('-e');
        expect(args).toContain(dir); // configured source still -e'd
        // Bounded env channel carries exactly the granted natives.
        const spawnOptions = mockSpawn.mock.calls[0][2];
        expect(spawnOptions.env[NATIVE_TOOLS_ENV_KEY]).toBe('read,grep,find,ls,bash,edit,codemode');
      } finally {
        cleanup();
      }
    });

    it('passes hard-denied search tools out of the native allowlist channel', async () => {
      await withGitnexusInstall(GITNEXUS_CATALOG_VERSION, async () => {
        const { dir, cleanup } = makeExtensionDir();
        try {
          const session = await PiAgentSession.create({
            model: 'gemini',
            permissionLevel: 'READ_ONLY',
            extensionSources: [dir],
          });
          await session.start();
          const spawnOptions = mockSpawn.mock.calls[0][2];
          expect(spawnOptions.env[NATIVE_TOOLS_ENV_KEY]).toBe('read,codemode');
          const args: string[] = mockSpawn.mock.calls[0][1];
          expect(args).toContain('--no-builtin-tools');
          expect(args.indexOf('--tools')).toBe(-1);
        } finally {
          cleanup();
        }
      });
    });

    // SPECIALISTS-4260: the resource fence passes --no-extensions, which also disables
    // built-in extensions, so a builtin tool the contract grants never registers unless its
    // extension is re-added. Without this the codemode skill was declared and loaded while
    // the tool behind it could never activate, making the role prompts naming it inert.
    it('loads builtin:codemode when the contract grants the codemode tool', async () => {
      const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'READ_ONLY' });
      await session.start();
      const args: string[] = mockSpawn.mock.calls[0][1];
      const flagIndex = args.indexOf('builtin:codemode');
      expect(flagIndex).toBeGreaterThan(-1);
      expect(args[flagIndex - 1]).toBe('-e');
      expect(getToolsArg(args)?.split(',')).toContain('codemode');
    });

    it('routes the granted codemode extension through the curated list the native loader uses', () => {
      // The native activation builds its resource loader from resolveCuratedExtensionPaths, so a
      // granted builtin tool must appear here or the loader never loads the extension that
      // registers it — the allowlist cannot conjure a tool that was never loaded.
      const granted = resolveRuntimeToolContract({ level: 'READ_ONLY' });
      const curated = resolveCuratedExtensionPaths({ permissionLevel: 'READ_ONLY', resolvedToolContract: granted });
      expect(curated.all).toContain('builtin:codemode');
    });

    it('does not load builtin:codemode when the resolved contract withholds it', async () => {
      // No tier withholds codemode any more — READ_ONLY, LOW, MEDIUM and HIGH all grant it,
      // because a codemode cell can only reach the session's already-active tools. The gate
      // that still matters is the CONTRACT: a curated set built from a contract without
      // codemode must not push the builtin path, and therefore must not load it.
      const curated = resolveCuratedExtensionPaths({
        permissionLevel: 'LOW',
        resolvedToolContract: {
          nativeTools: ['read', 'bash'],
          extensions: { gitnexus: { status: 'disabled' } },
        } as unknown as NonNullable<ReturnType<typeof resolveRuntimeToolContract>>,
      });
      expect(curated.all).not.toContain('builtin:codemode');
    });

    it('forwards malformed sources as -e so Pi surfaces the load failure', async () => {
      const session = await PiAgentSession.create({
        model: 'gemini',
        permissionLevel: 'READ_ONLY',
        extensionSources: ['/nonexistent/missing-extension'],
      });
      await session.start();
      const args: string[] = mockSpawn.mock.calls[0][1];
      expect(args).toContain('/nonexistent/missing-extension');
      // The policy extension still loads after it; the session fails loudly
      // when Pi reports "Failed to load extension" for the bad source.
      const policyPath = getExtensionToolPolicyExtensionPath();
      expect(args[args.length - 1]).toBe(policyPath);
    });

    it('aborts launch when the policy artifact is missing and sources are exposed (hard fail)', async () => {
      // Simulate a broken installation: the bundled policy extension is
      // unresolvable. Launch must abort — never warn-and-continue with
      // --no-builtin-tools and no policy (which would leave extension tools
      // active without the granted native gate).
      vi.resetModules();
      vi.doMock('../../../src/pi/extension-tool-policy-extension.js', () => ({
        getExtensionToolPolicyExtensionPath: () => null,
        NATIVE_TOOLS_ENV_KEY: 'PI_SPECIALIST_ALLOWED_NATIVE_TOOLS',
      }));
      try {
        const { PiAgentSession: ReloadedSession } = await import('../../../src/pi/session.js');
        const session = await ReloadedSession.create({
          model: 'gemini',
          permissionLevel: 'READ_ONLY',
          extensionSources: ['/tmp/extension-source'],
        });
        await expect(session.start()).rejects.toThrow(/policy extension not found/);
        // No spawn is ever attempted for the broken gate.
        expect(mockSpawn).not.toHaveBeenCalled();
      } finally {
        vi.doUnmock('../../../src/pi/extension-tool-policy-extension.js');
        vi.resetModules();
      }
    });
  });

  it('suppresses GitNexus with unhealthy package metadata before --tools emission', async () => {
    await withNpmGlobal(npmGlobalDir => {
      mkdirSync(join(npmGlobalDir, 'pi-gitnexus'), { recursive: true });
      writeFileSync(join(npmGlobalDir, 'pi-gitnexus', 'package.json'), JSON.stringify({ name: 'pi-gitnexus' }));
    }, async npmGlobalDir => {
      const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'LOW' });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      expect(getToolsArg(args)?.split(',')).toEqual(['read', 'grep', 'find', 'ls', 'bash', 'codemode']);
      expect(args).not.toContain(join(npmGlobalDir, 'pi-gitnexus'));
    });
  });

  it('resolver LOW path keeps native read and grants no retired GitNexus tools, no Serena', async () => {
    await withGitnexusInstall(GITNEXUS_CATALOG_VERSION, async () => {
      const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'LOW' });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      const toolsIdx = args.indexOf('--tools');
      expect(toolsIdx).toBeGreaterThan(-1);
      const tools = args[toolsIdx + 1].split(',');
      expect(tools).toEqual(expect.arrayContaining(['read', 'bash']));
      expect(tools).not.toContain('grep');
      expect(tools).not.toContain('find');
      expect(tools).not.toContain('ls');
      // Retired catalog: no gitnexus tools resolve even with the package installed.
      expect(tools).not.toContain('gitnexus_query');
      expect(tools).not.toContain('gitnexus_impact');
      for (const tool of tools) {
        expect(tool).not.toMatch(/serena/i);
      }
      expect(tools).not.toContain('find_symbol');
      expect(tools).not.toContain('read_file');
      expect(tools).not.toContain('execute_shell_command');
      expect(tools).not.toContain('write');
    });
  });

  it("resolver READ_ONLY path honors explorer override and keeps native read", async () => {
    await withGitnexusInstall(GITNEXUS_CATALOG_VERSION, async () => {
      const session = await PiAgentSession.create({
        model: 'gemini',
        permissionLevel: 'READ_ONLY',
        specialistName: 'explorer',
        specialistPermissions: {
          READ_ONLY: {
            denied_natives_when_extension: ['grep', 'find', 'ls'],
            denied_natives_mode: 'hard',
          },
        },
      });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      const toolsIdx = args.indexOf('--tools');
      expect(toolsIdx).toBeGreaterThan(-1);
      const tools = args[toolsIdx + 1].split(',');
      // Retired catalog: the extension grants nothing, so only native tools remain.
      expect(tools).not.toContain('gitnexus_query');
      expect(tools).toContain('read');
      expect(tools).not.toContain('grep');
      expect(tools).not.toContain('find');
      expect(tools).not.toContain('ls');
      expect(tools).not.toContain('find_file');
      expect(tools).not.toContain('search_for_pattern');
    });
  });

  it("mapPermissionToTools('HIGH') includes built-in write and native read, with no retired GitNexus tools and no Serena", async () => {
    await withGitnexusInstall(GITNEXUS_CATALOG_VERSION, async () => {
      const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'HIGH' });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      const toolsIdx = args.indexOf('--tools');
      expect(toolsIdx).toBeGreaterThan(-1);
      const tools = args[toolsIdx + 1].split(',');
      expect(tools).toEqual(expect.arrayContaining(['read', 'bash', 'edit', 'write']));
      expect(tools).not.toContain('grep');
      expect(tools).not.toContain('find');
      expect(tools).not.toContain('ls');
      // Retired catalog: no gitnexus tool of any tier resolves, mutating or not.
      for (const retired of ['gitnexus_query', 'gitnexus_rename', 'gitnexus_cypher']) {
        expect(tools).not.toContain(retired);
      }
      for (const tool of tools) {
        expect(tool).not.toMatch(/serena/i);
      }
      expect(tools).not.toContain('read_file');
      expect(tools).not.toContain('create_text_file');
      expect(tools).not.toContain('execute_shell_command');
    });
  });

  it('skips GitNexus when runtime contract is missing even if package is installed', async () => {
    const npmGlobalDir = tempDir('pi-npm-global-');
    const prevGlobalDir = process.env.PI_NPM_GLOBAL_DIR;
    try {
      mkdirSync(join(npmGlobalDir, 'pi-gitnexus'), { recursive: true });
      writeFileSync(join(npmGlobalDir, 'pi-gitnexus', 'package.json'), JSON.stringify({ name: 'pi-gitnexus', version: GITNEXUS_CATALOG_VERSION }));
      mkdirSync(join(npmGlobalDir, 'pi-serena-tools'), { recursive: true });
      process.env.PI_NPM_GLOBAL_DIR = npmGlobalDir;

      const session = await PiAgentSession.create({ model: 'gemini' });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      expect(args).not.toContain(join(npmGlobalDir, 'pi-gitnexus'));
      expect(args).not.toContain(join(npmGlobalDir, 'pi-serena-tools'));
      expect(args.join(' ')).not.toMatch(/serena/i);
      expect(getToolsArg(args)).toBeUndefined();
    } finally {
      if (prevGlobalDir === undefined) delete process.env.PI_NPM_GLOBAL_DIR;
      else process.env.PI_NPM_GLOBAL_DIR = prevGlobalDir;
      rmSync(npmGlobalDir, { recursive: true, force: true });
    }
  });

  it('skips excluded npm extensions', async () => {
    const npmGlobalDir = tempDir('pi-npm-global-');
    const prevGlobalDir = process.env.PI_NPM_GLOBAL_DIR;
    try {
      mkdirSync(join(npmGlobalDir, 'pi-gitnexus'), { recursive: true });
      writeFileSync(join(npmGlobalDir, 'pi-gitnexus', 'package.json'), JSON.stringify({ name: 'pi-gitnexus', version: GITNEXUS_CATALOG_VERSION }));
      mkdirSync(join(npmGlobalDir, 'pi-serena-tools'), { recursive: true });
      process.env.PI_NPM_GLOBAL_DIR = npmGlobalDir;

      const session = await PiAgentSession.create({
        model: 'gemini',
        permissionLevel: 'LOW',
        // Legacy opt-out names remain accepted in the option; they simply have
        // no Serena extension to exclude anymore.
        excludeExtensions: ['pi-serena-tools', 'pi-gitnexus'],
      });
      await session.start();

      const args: string[] = mockSpawn.mock.calls[0][1];
      expect(args).not.toContain(join(npmGlobalDir, 'pi-gitnexus'));
      expect(args).not.toContain(join(npmGlobalDir, 'pi-serena-tools'));
      expect(args.join(' ')).not.toMatch(/serena/i);
      const tools = getToolsArg(args)?.split(',') ?? [];
      expect(tools).toEqual(expect.arrayContaining(['read', 'grep', 'find', 'ls', 'bash']));
      expect(tools).not.toContain('gitnexus_query');
    } finally {
      if (prevGlobalDir === undefined) delete process.env.PI_NPM_GLOBAL_DIR;
      else process.env.PI_NPM_GLOBAL_DIR = prevGlobalDir;
      rmSync(npmGlobalDir, { recursive: true, force: true });
    }
  });

  it('restores native fallbacks and suppresses GitNexus tools on catalog mismatch before --tools emission', async () => {
    const npmGlobalDir = tempDir('pi-npm-global-');
    const prevGlobalDir = process.env.PI_NPM_GLOBAL_DIR;
    try {
      mkdirSync(join(npmGlobalDir, 'pi-gitnexus'), { recursive: true });
      writeFileSync(join(npmGlobalDir, 'pi-gitnexus', 'package.json'), JSON.stringify({ name: 'pi-gitnexus', version: '9.9.9' }));
      process.env.PI_NPM_GLOBAL_DIR = npmGlobalDir;

      const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'LOW' });
      await session.start();

      const tools = getToolsArg(mockSpawn.mock.calls[0][1] as string[])?.split(',') ?? [];
      expect(tools).toEqual(expect.arrayContaining(['read', 'grep', 'find', 'ls', 'bash']));
      expect(tools).not.toContain('gitnexus_query');
    } finally {
      if (prevGlobalDir === undefined) delete process.env.PI_NPM_GLOBAL_DIR;
      else process.env.PI_NPM_GLOBAL_DIR = prevGlobalDir;
      rmSync(npmGlobalDir, { recursive: true, force: true });
    }
  });
});

// ── ID-mapped concurrent RPC dispatch tests ───────────────────────────────────
describe('sendCommand — concurrent dispatch', () => {
  let fake: ReturnType<typeof makeFakeProc>;

  beforeEach(() => {
    vi.clearAllMocks();
    fake = makeFakeProc();
  });

  it('concurrent sendCommand calls each get a unique id and resolve independently', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    // Start two prompts concurrently (they won't complete until we emit responses)
    const p1 = session.prompt('first task');
    const p2 = session.prompt('second task');

    // Responses arrive out of order — id=2 resolves before id=1
    emitLine(fake, { type: 'response', id: 2, success: true });
    emitLine(fake, { type: 'response', id: 1, success: true });

    await Promise.all([p1, p2]);

    // Both writes contain their respective id fields
    const writes = fake.stdin.write.mock.calls.map((c: any[]) => JSON.parse(c[0]));
    const ids = writes.map((w: any) => w.id);
    expect(ids).toContain(1);
    expect(ids).toContain(2);
  });

  it('prompt() throws when response.success === false', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const p = session.prompt('bad task');
    emitLine(fake, { type: 'response', id: 1, success: false, error: 'already streaming' });

    await expect(p).rejects.toThrow('already streaming');
  });

  it('steer() throws when response.success === false', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const p = session.steer('redirect');
    emitLine(fake, { type: 'response', id: 1, success: false, error: 'steer rejected' });

    await expect(p).rejects.toThrow('steer rejected');
  });

  it('sendCommand rejects with timeout error when no response arrives', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({ model: 'gemini' });
      await session.start();

      const p = session.prompt('task').catch((e) => e);
      await vi.advanceTimersByTimeAsync(11_000);
      await vi.runOnlyPendingTimersAsync();
      const err = await p;
      expect(err.message).toMatch(/RPC timeout/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects pending RPC immediately when child exits before responding (unitAI-u5xjk)', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({ model: 'gemini' });
      await session.start();

      // Cold npm:/git: source resolution failure shape: the child exits with
      // the actionable npm error on stderr before answering command id=1.
      const p = session.prompt('task').catch((e) => e);
      fake.stderrHandlers['data']?.(Buffer.from('npm error: failed to resolve npm:pi-ast-grep\n'));
      fake.procHandlers['close']?.(1);

      // Fail-fast: rejected on child close, not after the 30s command timer.
      await vi.advanceTimersByTimeAsync(100);
      const err = await p;
      expect(err.message).toMatch(/pi process exited with code 1 before responding to RPC command/);
      expect(err.message).toContain('npm error: failed to resolve npm:pi-ast-grep');
    } finally {
      vi.useRealTimers();
    }
  });

  it('kill() rejects all pending RPC requests', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const p = session.prompt('task').catch((e) => e);
    session.kill();
    const err = await p;
    expect(err.message).toMatch(/killed/i);
  });

  it('stderr is accumulated and accessible via getStderr()', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    fake.stderrHandlers['data']?.(Buffer.from('warning: something\n'));
    fake.stderrHandlers['data']?.(Buffer.from('error: details\n'));

    expect(session.getStderr()).toBe('warning: something\nerror: details\n');
  });

  it('getStderr() returns empty string when no stderr emitted', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();
    expect(session.getStderr()).toBe('');
  });

  it('captures token usage metrics from agent_end payloads', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    emitLine(fake, {
      type: 'agent_end',
      usage: {
        input_tokens: 10,
        output_tokens: 15,
        total_tokens: 25,
      },
      messages: [],
    });

    const metrics = session.getMetrics();
    expect(metrics.token_usage?.total_tokens).toBe(25);
    expect(metrics.token_usage?.input_tokens).toBe(10);
    expect(metrics.token_usage?.output_tokens).toBe(15);
  });

  it('captures token usage from assistant message usage format in turn_end and agent_end', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    emitLine(fake, {
      type: 'turn_end',
      message: {
        role: 'assistant',
        usage: {
          input: 21,
          output: 13,
          cacheRead: 5,
          cacheWrite: 2,
          reasoning_tokens: 7,
          tool_tokens: 3,
        },
      },
    });

    emitLine(fake, {
      type: 'agent_end',
      messages: [{ role: 'assistant', content: [], usage: { input: 30, output: 20 } }],
    });

    const metrics = session.getMetrics();
    expect(metrics.token_usage?.input_tokens).toBe(30);
    expect(metrics.token_usage?.output_tokens).toBe(20);
    expect(metrics.token_usage?.cache_read_tokens).toBe(5);
    expect(metrics.token_usage?.cache_creation_tokens).toBe(2);
    expect(metrics.token_usage?.total_tokens).toBe(50);
    expect(metrics.token_usage?.reasoning_tokens).toBe(7);
    expect(metrics.token_usage?.tool_tokens).toBe(3);
    expect(metrics.token_usage?.usage_source).toBe('provider_usage');
  });

  // ── SPECIALISTS-120: verbatim usage + settlement session stats ───────────────

  it('persists a provider Usage verbatim on message_end, including cacheWrite1h and cost', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    // Anthropic-shaped usage: `cacheWrite1h` and the cost breakdown exist only on some providers.
    emitLine(fake, {
      type: 'message_end',
      message: {
        role: 'assistant',
        usage: {
          input: 100,
          output: 50,
          cacheRead: 1000,
          cacheWrite: 2000,
          cacheWrite1h: 1500,
          reasoning: 30,
          totalTokens: 3150,
          cost: { input: 0.001, output: 0.002, cacheRead: 0.003, cacheWrite: 0.004, total: 0.01 },
        },
      },
    });

    const usageEvent = onMetric.mock.calls.map((c: any[]) => c[0]).find((e: any) => e?.type === 'token_usage');
    expect(usageEvent, 'a token_usage metric event must be emitted for the message').toBeDefined();
    expect(usageEvent.token_usage.usage_source).toBe('provider_usage');
    expect(usageEvent.token_usage.cache_write_1h_tokens).toBe(1500);
    expect(usageEvent.token_usage.cost).toEqual({ input: 0.001, output: 0.002, cacheRead: 0.003, cacheWrite: 0.004, total: 0.01 });
    expect(usageEvent.token_usage.pi_usage).toMatchObject({ cacheWrite1h: 1500, totalTokens: 3150 });
  });

  it('labels usage unknown, not provider_usage, when the event carries no usage field', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    // Bare counters on the event record, no `usage` object: nothing here is a provider report.
    emitLine(fake, { type: 'agent_end', input_tokens: 11, output_tokens: 4, messages: [] });

    const usageEvent = onMetric.mock.calls.map((c: any[]) => c[0]).find((e: any) => e?.type === 'token_usage');
    expect(usageEvent?.token_usage.usage_source).toBe('unknown');
  });

  it('records compaction estimatedTokensAfter and the summarization usage (Pi 0.85.1 spelling)', async () => {
    const onMetric = vi.fn();
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric, onEvent });
    await session.start();

    emitLine(fake, {
      type: 'compaction_end',
      reason: 'threshold',
      aborted: false,
      willRetry: false,
      result: {
        summary: 'summary text',
        firstKeptEntryId: 'entry-7',
        tokensBefore: 150000,
        estimatedTokensAfter: 32000,
        usage: { input: 32000, output: 1200, cacheRead: 0, cacheWrite: 0, totalTokens: 33200, cost: { total: 0.02 } },
      },
    });

    const compactionMetric = onMetric.mock.calls.map((c: any[]) => c[0]).find((e: any) => e?.type === 'compaction');
    expect(compactionMetric?.phase).toBe('end');
    expect(compactionMetric?.tokensBefore).toBe(150000);
    expect(compactionMetric?.estimatedTokensAfter).toBe(32000);
    expect(compactionMetric?.token_usage?.total_tokens).toBe(33200);
    // The internal vocabulary is preserved for existing readers.
    expect(onEvent.mock.calls.map((c: any[]) => c[0])).toContain('auto_compaction_end');
  });

  it('captureSessionStats records Pi session totals and reconciles them against summed usage', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    emitLine(fake, {
      type: 'message_end',
      message: {
        role: 'assistant',
        usage: { input: 2142, output: 16, cacheRead: 0, cacheWrite: 0, reasoning: 12, totalTokens: 2158, cost: { total: 0.00016465 } },
      },
    });
    // The harness answers get_session_stats with the same numbers Pi reported per message.
    fake.sessionStatsResponder = () => ({
      sessionId: 'sess-live',
      userMessages: 1,
      assistantMessages: 1,
      totalMessages: 2,
      tokens: { input: 2142, output: 16, cacheRead: 0, cacheWrite: 0, total: 2158 },
      cost: 0.00016465,
      contextUsage: { tokens: 2158, contextWindow: 1000000, percent: 0.2158 },
    });

    await expect(session.captureSessionStats()).resolves.toBeUndefined();

    const statsEvent = onMetric.mock.calls.map((c: any[]) => c[0]).find((e: any) => e?.type === 'session_stats');
    expect(statsEvent?.session_stats?.tokens?.total).toBe(2158);
    expect(statsEvent?.session_stats?.contextUsage?.percent).toBe(0.2158);

    const metrics = session.getMetrics();
    expect(metrics.session_stats?.cost).toBe(0.00016465);
    expect(metrics.reconciliation?.reconciled).toBe(true);
    expect(metrics.reconciliation?.fields.total).toEqual({ summed: 2158, session_stats: 2158, delta: 0 });
  });

  it('captureSessionStats records a failure event on timeout and never throws', async () => {
    const onMetric = vi.fn();
    // Pi stays silent: the RPC command is written but never answered.
    fake.sessionStatsResponder = null;
    const session = await PiAgentSession.create({ model: 'gemini', onMetric, sessionStatsTimeoutMs: 30 });
    await session.start();

    await expect(session.captureSessionStats()).resolves.toBeUndefined();

    const failure = onMetric.mock.calls.map((c: any[]) => c[0]).find((e: any) => e?.type === 'session_stats_error');
    expect(failure, 'a session_stats_error event must be emitted').toBeDefined();
    expect(failure.errorMessage).toMatch(/timeout/i);
    expect(failure.timeoutMs).toBe(30);
    expect(session.getMetrics().session_stats_error).toMatch(/timeout/i);
    expect(session.getMetrics().session_stats).toBeUndefined();
  });

  it('captureSessionStats is idempotent: repeated callers share one snapshot per turn', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    await session.captureSessionStats();
    await session.captureSessionStats();
    await session.captureSessionStats();
    expect(onMetric.mock.calls.map((c: any[]) => c[0]).filter((e: any) => e?.type === 'session_stats')).toHaveLength(1);
  });

  it('waitForDone captures the settlement snapshot, so every caller of the boundary is covered', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    const promptP = session.prompt('do work');
    emitLine(fake, { type: 'response', id: 1, success: true });
    await promptP;
    emitLine(fake, { type: 'agent_end', messages: [] });

    // No explicit capture call anywhere: the run boundary itself must ask Pi for its totals.
    // This is what keeps the terminal snapshot for script-class runs, which only ever call
    // waitForDone() (legacy `sp` script jobs).
    await expect(session.waitForDone()).resolves.toBeUndefined();

    const statsEvent = onMetric.mock.calls.map((c: any[]) => c[0]).find((e: any) => e?.type === 'session_stats');
    expect(statsEvent, 'waitForDone() must capture the terminal session stats').toBeDefined();
    expect(statsEvent.session_stats?.sessionId).toBe('sess-fake');
    expect(session.getMetrics().session_stats?.sessionId).toBe('sess-fake');
  });

  // SPECIALISTS-120 validation 4, through the boundary: the settlement capture is bounded by
  // the session's own bound, so a Pi that never answers get_session_stats costs the run that
  // wait and nothing more — the run still settles, and the failure is explicit, not a run
  // that silently looks like it had no session totals.
  it('a silent Pi cannot hang settlement: waitForDone resolves with an explicit session_stats_error', async () => {
    const onMetric = vi.fn();
    // Pi stays silent: the get_session_stats RPC is written but never answered.
    fake.sessionStatsResponder = null;
    const session = await PiAgentSession.create({ model: 'gemini', onMetric, sessionStatsTimeoutMs: 30 });
    await session.start();

    const promptP = session.prompt('do work');
    emitLine(fake, { type: 'response', id: 1, success: true });
    await promptP;
    emitLine(fake, { type: 'agent_end', messages: [] });

    // The wait is the INJECTED bound (30ms), not the 5s default: settlement must cost the
    // bound and nothing more, so this stays provable even if the shared constant is raised.
    const started = Date.now();
    await expect(session.waitForDone()).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(SESSION_STATS_TIMEOUT_MS);

    const failure = onMetric.mock.calls.map((c: any[]) => c[0]).find((e: any) => e?.type === 'session_stats_error');
    expect(failure, 'the settlement failure must be an explicit event, not silence').toBeDefined();
    expect(failure.source).toBe('settlement');
    expect(failure.timeoutMs).toBe(30);
    expect(failure.errorMessage).toMatch(/timeout/i);
    expect(session.getMetrics().session_stats_error).toMatch(/timeout/i);
    expect(session.getMetrics().session_stats).toBeUndefined();
  });

  it('waitForDone that times out does not capture: a killed run has no session to ask', async () => {
    const onMetric = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onMetric });
    await session.start();

    // agent_end never fires, so the boundary rejects and the capture is skipped.
    await expect(session.waitForDone(20)).rejects.toThrow(/timed out after 20ms/i);

    const metricTypes = onMetric.mock.calls.map((c: any[]) => c[0]?.type);
    expect(metricTypes).not.toContain('session_stats');
    expect(metricTypes).not.toContain('session_stats_error');
    expect(session.getMetrics().session_stats).toBeUndefined();
  });

  it('auto_compaction_start and auto_compaction_end both fire onEvent("auto_compaction")', async () => {
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onEvent });
    await session.start();

    emitLine(fake, { type: 'auto_compaction_start' });
    emitLine(fake, { type: 'auto_compaction_end' });

    const calls = onEvent.mock.calls.map((c: any[]) => c[0]);
    expect(calls.filter((t: string) => t === 'auto_compaction_start')).toHaveLength(1);
    expect(calls.filter((t: string) => t === 'auto_compaction_end')).toHaveLength(1);
  });

  it('auto_retry_start and auto_retry_end both fire onEvent("auto_retry")', async () => {
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onEvent });
    await session.start();

    emitLine(fake, { type: 'auto_retry_start' });
    emitLine(fake, { type: 'auto_retry_end' });

    const calls = onEvent.mock.calls.map((c: any[]) => c[0]);
    expect(calls.filter((t: string) => t === 'auto_retry_start')).toHaveLength(1);
    expect(calls.filter((t: string) => t === 'auto_retry_end')).toHaveLength(1);
  });
});

// ── ID dispatch edge cases ─────────────────────────────────────────────────────
describe('sendCommand — ID dispatch edge cases', () => {
  let fake: ReturnType<typeof makeFakeProc>;

  beforeEach(() => {
    vi.clearAllMocks();
    fake = makeFakeProc();
  });

  it('response with unknown ID is ignored — no crash', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    // No pending request with id=999 — must not throw
    expect(() => {
      emitLine(fake, { type: 'response', id: 999, success: true });
    }).not.toThrow();
  });

  it('steer() resolves when pi responds with success=true', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const p = session.steer('redirect please');
    emitLine(fake, { type: 'response', id: 1, success: true });

    await expect(p).resolves.toBeUndefined();
  });

  it('non-timed-out concurrent request resolves despite sibling timeout', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({ model: 'gemini' });
      await session.start();

      // p1 will time out (id=1), p2 resolves before the timeout
      const p1 = session.prompt('first').catch((e) => e);
      const p2 = session.prompt('second');

      // Respond to p2 immediately — it should be done before the timeout fires
      emitLine(fake, { type: 'response', id: 2, success: true });
      await expect(p2).resolves.toBeUndefined();

      // Advance past the 10s default timeout — only p1 should have timed out
      await vi.advanceTimersByTimeAsync(11_000);
      await vi.runOnlyPendingTimersAsync();
      const err1 = await p1;
      expect(err1.message).toMatch(/RPC timeout/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('timed-out request is cleaned from the pending map (late response causes no crash)', async () => {
    vi.useFakeTimers();
    try {
      const session = await PiAgentSession.create({ model: 'gemini' });
      await session.start();

      const p = session.prompt('task').catch((e) => e);
      await vi.advanceTimersByTimeAsync(11_000);
      await vi.runOnlyPendingTimersAsync();
      await p; // request has already rejected

      // Emit a response for the now-deleted entry — must not crash or double-resolve
      expect(() => {
        emitLine(fake, { type: 'response', id: 1, success: true });
      }).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('malformed JSONL line is silently skipped — no crash', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    expect(() => {
      fake.stdoutHandlers['data']?.(Buffer.from('not valid json\n'));
    }).not.toThrow();
  });

  it('unknown event type is silently ignored — no crash', async () => {
    const onEvent = vi.fn();
    const session = await PiAgentSession.create({ model: 'gemini', onEvent });
    await session.start();

    expect(() => {
      emitLine(fake, { type: 'completely_unknown_event_xyz', payload: 42 });
    }).not.toThrow();

    // onEvent must not have been called with the unknown type
    expect(onEvent).not.toHaveBeenCalledWith('completely_unknown_event_xyz');
  });
});

// ── permission-guard CLI surface (SPECIALISTS-4285) ─────────────────────────
describe('permission-guard CLI surface', () => {
  let previous: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    makeFakeProc();
    previous = process.env.SPECIALISTS_PERMISSION_GUARD;
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.SPECIALISTS_PERMISSION_GUARD;
    else process.env.SPECIALISTS_PERMISSION_GUARD = previous;
  });

  function extensionPaths(args: string[]): string[] {
    return args
      .map((arg, index) => (arg === '-e' ? args[index + 1] : null))
      .filter((value): value is string => Boolean(value));
  }

  it('loads the guard -e with the tier channel for READ_ONLY when the flag is on', async () => {
    process.env.SPECIALISTS_PERMISSION_GUARD = '1';
    const { getPermissionGuardExtensionPath } = await import('../../../src/pi/permission-guard-extension.js');
    const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'READ_ONLY' });
    await session.start();
    const args: string[] = mockSpawn.mock.calls[0][1];
    expect(extensionPaths(args)).toContain(getPermissionGuardExtensionPath());
    const spawnOptions = mockSpawn.mock.calls[0][2];
    expect(spawnOptions.env.PI_SPECIALIST_PERMISSION_TIER).toBe('READ_ONLY');
    const toolsIdx = args.indexOf('--tools');
    if (toolsIdx !== -1) expect(args[toolsIdx + 1].split(',')).toContain('bash');
  });

  it('loads the guard and grants bash for READ_ONLY with the variable unset (SPECIALISTS-4290 default-on)', async () => {
    delete process.env.SPECIALISTS_PERMISSION_GUARD;
    const { getPermissionGuardExtensionPath } = await import('../../../src/pi/permission-guard-extension.js');
    const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'READ_ONLY' });
    await session.start();
    const args: string[] = mockSpawn.mock.calls[0][1];
    expect(extensionPaths(args)).toContain(getPermissionGuardExtensionPath());
    expect(mockSpawn.mock.calls[0][2].env.PI_SPECIALIST_PERMISSION_TIER).toBe('READ_ONLY');
    const toolsIdx = args.indexOf('--tools');
    expect(toolsIdx).not.toBe(-1);
    expect(args[toolsIdx + 1].split(',')).toContain('bash');
  });

  it('loads nothing extra when opted out (byte-for-byte unchanged)', async () => {
    // The spawn env inherits process.env, so an ambient tier variable (a specialist
    // session running this suite sets it) would satisfy the assertion below without the
    // guard doing anything. Clear it to test the opted-out path itself.
    delete process.env.PI_SPECIALIST_PERMISSION_TIER;
    process.env.SPECIALISTS_PERMISSION_GUARD = '0';
    const { getPermissionGuardExtensionPath } = await import('../../../src/pi/permission-guard-extension.js');
    const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'READ_ONLY' });
    await session.start();
    const args: string[] = mockSpawn.mock.calls[0][1];
    expect(extensionPaths(args)).not.toContain(getPermissionGuardExtensionPath());
    const spawnOptions = mockSpawn.mock.calls[0][2];
    expect(spawnOptions.env?.PI_SPECIALIST_PERMISSION_TIER).toBeUndefined();
  });

  it('never loads the guard for non-READ_ONLY tiers even with the flag on', async () => {
    process.env.SPECIALISTS_PERMISSION_GUARD = '1';
    const { getPermissionGuardExtensionPath } = await import('../../../src/pi/permission-guard-extension.js');
    const session = await PiAgentSession.create({ model: 'gemini', permissionLevel: 'LOW' });
    await session.start();
    const args: string[] = mockSpawn.mock.calls[0][1];
    expect(extensionPaths(args)).not.toContain(getPermissionGuardExtensionPath());
  });
});

// ── kill() behaviour ──────────────────────────────────────────────────────────
describe('kill()', () => {
  let fake: ReturnType<typeof makeFakeProc>;

  beforeEach(() => {
    vi.clearAllMocks();
    fake = makeFakeProc();
  });

  it('sends {type:"abort"} to stdin before calling proc.kill()', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const callOrder: string[] = [];
    fake.stdin.write.mockImplementation((_data: any, cb?: any) => {
      callOrder.push('write');
      cb?.();
      return true;
    });
    fake.proc.kill.mockImplementation(() => { callOrder.push('kill'); });

    session.kill();

    expect(callOrder).toEqual(['write', 'kill']);
    const writtenPayload = JSON.parse(fake.stdin.write.mock.calls[0][0]);
    expect(writtenPayload).toMatchObject({ type: 'abort' });
  });

  it('is idempotent — second call is a no-op', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    session.kill();
    expect(() => session.kill()).not.toThrow();
    // proc.kill should only have been called once
    expect(fake.proc.kill).toHaveBeenCalledOnce();
  });

  it('kill() completes even when stdin write throws', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    fake.stdin.write.mockImplementation(() => { throw new Error('pipe broken'); });

    expect(() => session.kill()).not.toThrow();
    expect(fake.proc.kill).toHaveBeenCalledOnce();
  });

  it('process close while requests are pending — pending requests are rejected by kill()', async () => {
    const session = await PiAgentSession.create({ model: 'gemini' });
    await session.start();

    const p = session.prompt('task').catch((e) => e);

    // Simulate the process dying abruptly via kill()
    session.kill();

    const err = await p;
    expect(err.message).toMatch(/killed/i);
  });
});

// ── python-kernel double-load dedup (unitAI-il2io) ────────────────────────────
describe('deduplicateExtensionSources (unitAI-il2io)', () => {
  it('drops a directory-form duplicate of the managed python-kernel file copy', () => {
    const dir = tempDir('py-kernel-dir-');
    try {
      const extDir = join(dir, 'extensions', 'python-kernel');
      mkdirSync(extDir, { recursive: true });
      const indexFile = join(extDir, 'index.ts');
      writeFileSync(indexFile, 'export default function () {}\n');
      const { kept, dropped } = deduplicateExtensionSources([indexFile], [extDir]);
      expect(kept).toEqual([]);
      expect(dropped).toEqual([{ dropped: extDir, keptAs: indexFile }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops exact duplicate strings and keeps distinct plus remote sources', () => {
    const { kept, dropped } = deduplicateExtensionSources(
      ['/ext/managed'],
      ['/ext/managed', '/ext/other', 'npm:@scope/pkg@1.0.0', 'npm:@scope/pkg@1.0.0'],
    );
    expect(kept).toEqual(['/ext/other', 'npm:@scope/pkg@1.0.0']);
    expect(dropped.map((d) => d.dropped)).toEqual(['/ext/managed', 'npm:@scope/pkg@1.0.0']);
  });

  it('drops a symlinked dev-checkout duplicate of the managed copy', () => {
    const dir = tempDir('py-kernel-link-');
    try {
      const managedDir = join(dir, 'managed', 'extensions', 'python-kernel');
      mkdirSync(managedDir, { recursive: true });
      const managedIndex = join(managedDir, 'index.ts');
      writeFileSync(managedIndex, 'export default function () {}\n');
      const devLink = join(dir, 'dev-python-kernel');
      symlinkSync(managedDir, devLink);
      const { kept, dropped } = deduplicateExtensionSources([managedIndex], [devLink]);
      expect(kept).toEqual([]);
      expect(dropped).toEqual([{ dropped: devLink, keptAs: managedIndex }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('start() forwards the managed python-kernel once and logs the dropped dev copy', async () => {
    vi.clearAllMocks();
    const npmGlobalDir = tempDir('pi-npm-global-pykernel-');
    const prevGlobalDir = process.env.PI_NPM_GLOBAL_DIR;
    const fake = makeFakeProc();
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true as unknown as boolean);
    try {
      const managedDir = join(npmGlobalDir, '@jaggerxtrm', 'pi-extensions', 'extensions', 'python-kernel');
      mkdirSync(managedDir, { recursive: true });
      const managedIndex = join(managedDir, 'index.ts');
      writeFileSync(managedIndex, 'export default function () {}\n');
      const devDir = tempDir('py-kernel-dev-');
      try {
        const devExtDir = join(devDir, 'python-kernel');
        mkdirSync(devExtDir, { recursive: true });
        writeFileSync(join(devExtDir, 'index.ts'), 'export default function () {}\n');
        // Distinct dev copy (different inode): same tool, different path.
        // Unit-level identity differs here; the spawn-level assertion below
        // covers the same-file/symlink case via a linked dev path.
        const linkedDev = join(devDir, 'linked-python-kernel');
        symlinkSync(managedDir, linkedDev);

        process.env.PI_NPM_GLOBAL_DIR = npmGlobalDir;
        __resetPiExtensionsPythonKernelPathCacheForTest();

        const session = await PiAgentSession.create({
          model: 'gemini',
          permissionLevel: 'MEDIUM',
          extensionSources: [linkedDev, 'npm:@jaggerxtrm/pi-service-knowledge@1.0.0'],
        });
        await session.start();

        const args: string[] = mockSpawn.mock.calls[0][1];
        const extensionPairs = args
          .map((arg, index) => (arg === '-e' ? args[index + 1] : null))
          .filter((value): value is string => Boolean(value));
        expect(extensionPairs).toContain(managedIndex);
        expect(extensionPairs).not.toContain(linkedDev);
        expect(extensionPairs).toContain('npm:@jaggerxtrm/pi-service-knowledge@1.0.0');
        const logged = stderrSpy.mock.calls.map((call) => String(call[0])).join('');
        expect(logged).toContain('DEDUP');
        expect(logged).toContain(linkedDev);
        expect(logged).toContain(managedIndex);
        expect(fake).toBeDefined();
      } finally {
        rmSync(devDir, { recursive: true, force: true });
      }
    } finally {
      stderrSpy.mockRestore();
      __resetPiExtensionsPythonKernelPathCacheForTest();
      if (prevGlobalDir === undefined) delete process.env.PI_NPM_GLOBAL_DIR;
      else process.env.PI_NPM_GLOBAL_DIR = prevGlobalDir;
      rmSync(npmGlobalDir, { recursive: true, force: true });
    }
  });
});
