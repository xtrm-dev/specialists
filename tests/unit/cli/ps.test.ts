import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir as createTempDir } from '../../utils/temp-dir.js';

const mockSqlite = {
  listStatuses: vi.fn(() => []),
  listEpicRuns: vi.fn(() => []),
  readEpicRun: vi.fn(() => null),
  listEpicChains: vi.fn(() => []),
  readEvents: vi.fn(() => []),
  readForensicEvents: vi.fn(() => []),
  listNativeActivationIds: vi.fn(() => []),
  readForensicEventsForActivations: vi.fn(() => []),
  readLatestToolEvent: vi.fn(() => null),
  appendEvent: vi.fn(),
  upsertStatus: vi.fn(),
  upsertStatusWithEvent: vi.fn(),
  close: vi.fn(),
};

const mockProcessHealth = vi.fn(() => ({
  status: 'WARN',
  statusReasons: ['orphan process count 1 > 0'],
  memAvailableBytes: 1024 * 1024 * 1024,
  totalRssBytes: 256 * 1024 * 1024,
  totalCpuPct: 12.5,
  specialistCount: 2,
  doltCount: 1,
  serenaLspCount: 1,
  orphanCount: 1,
  thresholdPct: 25,
  warnPct: 70,
  refusePct: 85,
  warnLimitBytes: 700 * 1024 * 1024,
  refuseLimitBytes: 850 * 1024 * 1024,
  specialistProcesses: [{ pid: 1, ppid: 1, kind: 'specialist', role: 'specialist', cmdline: 'specialists', cwd: '/x', rssBytes: 64 * 1024 * 1024, cpuPct: 5.5, ageSeconds: 60, worktree: '/x' }],
  doltProcesses: [{ pid: 2, ppid: 1, kind: 'dolt', role: 'dolt', cmdline: 'dolt sql-server', cwd: '/x', rssBytes: 128 * 1024 * 1024, cpuPct: 2.5, ageSeconds: 60, worktree: '/x' }],
  serenaWorkspaces: [{ workspace: '/x', count: 1, rssBytes: 32 * 1024 * 1024, processes: [{ pid: 3, ppid: 1, kind: 'serena-lsp', role: 'serena-lsp', cmdline: 'serena language-server', cwd: '/x', rssBytes: 32 * 1024 * 1024, cpuPct: 1, ageSeconds: 60, worktree: '/x' }] }],
  orphanProcesses: [{ pid: 4, ppid: 1, kind: 'orphan', role: 'orphan', cmdline: 'gitnexus mcp', cwd: '/x', rssBytes: 16 * 1024 * 1024, cpuPct: 0.5, ageSeconds: 60, worktree: '/x', reason: 'gitnexus-orphan' }],
}));

vi.mock('../../../src/specialist/observability-sqlite.js', () => ({
  createObservabilitySqliteClient: () => mockSqlite,
}));
vi.mock('../../../src/specialist/process-health.js', () => ({
  collectProcessHealth: () => mockProcessHealth(),
}));

function stripAnsi(input: string): string {
  return input.replace(/\x1b\[[0-9;]*m/g, '');
}

function createJob(
  rootDir: string,
  jobId: string,
  overrides: Record<string, unknown> = {},
): void {
  const jobDir = join(rootDir, '.specialists', 'jobs', jobId);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(
    join(jobDir, 'status.json'),
    JSON.stringify({
      id: jobId,
      specialist: 'executor',
      status: 'running',
      model: 'anthropic/claude-sonnet-4-6',
      backend: 'anthropic',
      elapsed_s: 60,
      started_at_ms: Date.now() - 60_000,
      pid: process.pid, // current PID = alive
      metrics: { turns: 3, tool_calls: 5 },
      ...overrides,
    }),
    'utf-8',
  );
}

describe('ps CLI — run()', () => {
  const TEST_TIMEOUT_MS = 20_000;
  const originalArgv = process.argv;
  const originalCwd = process.cwd();
  let tempDir = '';

  beforeEach(() => {
    tempDir = createTempDir('specialists-ps-');
    process.chdir(tempDir);
    // Ensure .specialists/jobs exists
    mkdirSync(join(tempDir, '.specialists', 'jobs'), { recursive: true });
    mockSqlite.listStatuses.mockReturnValue([]);
    mockSqlite.listEpicRuns.mockReturnValue([]);
    mockSqlite.readEpicRun.mockReturnValue(null);
    mockSqlite.listEpicChains.mockReturnValue([]);
    mockSqlite.readEvents.mockReturnValue([]);
    mockSqlite.readForensicEvents.mockReset();
    mockSqlite.readForensicEvents.mockReturnValue([]);
    mockSqlite.listNativeActivationIds.mockReset();
    mockSqlite.listNativeActivationIds.mockReturnValue([]);
    mockSqlite.readForensicEventsForActivations.mockReset();
    mockSqlite.readForensicEventsForActivations.mockReturnValue([]);
    mockSqlite.readLatestToolEvent.mockReturnValue(null);
    mockSqlite.appendEvent.mockClear();
    mockSqlite.upsertStatus.mockClear();
    mockSqlite.upsertStatusWithEvent.mockClear();
    mockProcessHealth.mockClear();
  });

  afterEach(() => {
    process.argv = originalArgv;
    process.chdir(originalCwd);
    rmSync(tempDir, { recursive: true, force: true });
    vi.resetModules();
    vi.restoreAllMocks();
  });


  it('rejects unknown ps flags and points --ps to clean', async () => {
    process.argv = ['node', 'specialists', 'ps', '--ps'];
    const { run } = await import('../../../src/cli/ps.js');
    await expect(run()).rejects.toThrow('Unknown ps option: --ps. Did you mean `sp clean --ps`?');
  }, TEST_TIMEOUT_MS);

  it('completes without throwing when no jobs exist', async () => {
    process.argv = ['node', 'specialists', 'ps'];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { run } = await import('../../../src/cli/ps.js');
    await expect(run()).resolves.toBeUndefined();
  }, TEST_TIMEOUT_MS);

  it('shows empty summary when no jobs exist', async () => {
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    // unitAI-ugw4s: stats line now uses TUI's `renderStatsLine` format
    // ("jobs N/M  running R waiting W"). Assert the new substrings.
    expect(clean).toMatch(/jobs 0\/0/);
    expect(clean).toContain('running 0');
    expect(clean).toContain('waiting 0');
  }, TEST_TIMEOUT_MS);

  it('queries native activations by act: identity with newest-first order (MEDIUM 3)', async () => {
    // XTRM-93 N3 (unitAI-kmbb9): the call site moved from the row-capped
    // readForensicEvents({jobIdPrefix:'act:'}) query to the activation-first
    // listNativeActivationIds + readForensicEventsForActivations selection.
    // The N2B binding is preserved in the new shape: identity-based, never
    // the retired event_family='activation' vocabulary.
    const t0 = Date.now() - 60_000;
    const forensicRow = (seq: number, family: string, name: string, at: number, body: Record<string, unknown>) => ({
      id: seq,
      job_id: 'act:cli-bind-1',
      seq,
      t: at,
      schema_version: 'xtrm.forensic.v1',
      event_family: family,
      event_name: name,
      participant_kind: 'specialist',
      participant_role: 'executor',
      participant_id: 'specialist::executor',
      attempt_id: 'att:cli-bind-1:1',
      redaction_status: 'clean',
      event_json: JSON.stringify({
        schema_version: 'xtrm.forensic.v1',
        t_unix_ms: at,
        event_family: family,
        event_name: name,
        resource: { service_namespace: 'xtrm', service_name: 'specialists', service_component: 'runtime', participant_kind: 'specialist', participant_role: 'executor' },
        correlation: { participant_id: 'specialist::executor', job_id: 'act:cli-bind-1', attempt_id: 'att:cli-bind-1:1', pi_session_id: 'pi-cli-1', session_id: 'pi-cli-1' },
        body,
        redaction: { status: 'clean' },
      }),
    });
    const rows = [
      forensicRow(1, 'job', 'job.started', t0, {}),
      forensicRow(2, 'job', 'job.status_changed', t0 + 1000, { legacy_timeline_event: { t: t0 + 1000, type: 'status_change', status: 'waiting', previous_status: 'running' } }),
    ];
    mockSqlite.listNativeActivationIds.mockImplementation(() => ['act:cli-bind-1']);
    mockSqlite.readForensicEventsForActivations.mockImplementation(() => rows);
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    expect(mockSqlite.listNativeActivationIds).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 20 }),
    );
    expect(mockSqlite.readForensicEventsForActivations).toHaveBeenCalledWith(
      ['act:cli-bind-1'],
      expect.anything(),
    );
    const families = mockSqlite.readForensicEvents.mock.calls.map((call) => (call[0] as { eventFamily?: string }).eventFamily);
    expect(families).not.toContain('activation');
    expect(mockSqlite.readForensicEvents).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventFamily: 'activation' }),
    );
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('act:cli-bind-1');
    expect(clean).toContain('waiting');
    expect(clean).not.toMatch(/act:cli-bind-1[^\n]*settled/);
    expect(clean).toContain('in window');
  }, TEST_TIMEOUT_MS);

  it('shows compact system health block with process counts by default', async () => {
    createJob(tempDir, 'aaa111', { pid: process.pid });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('System health');
    expect(clean).toContain('WARN');
    expect(clean).toContain('specialists=2 dolt=1 serena-lsp=1 orphans=1');
    expect(clean).toContain('alerts=orphan process count 1 > 0');
    expect(clean).not.toContain('Dolt sql-server');
    expect(clean).not.toContain('Serena LSP');
  }, TEST_TIMEOUT_MS);

  it('--health shows detailed process tables', async () => {
    createJob(tempDir, 'aaa111', { pid: process.pid });
    process.argv = ['node', 'specialists', 'ps', '--health'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('System health');
    expect(clean).toContain('Dolt sql-server');
    expect(clean).toContain('Serena LSP');
    expect(clean).toContain('Specialists');
    expect(clean).toContain('Orphans');
  }, TEST_TIMEOUT_MS);

  it('shows running job with alive PID', async () => {
    createJob(tempDir, 'aaa111', {
      specialist: 'explorer',
      status: 'running',
      pid: process.pid, // current process = alive
    });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('aaa111');
    expect(clean).toContain('explorer');
    expect(clean).toContain('running 1');
  }, TEST_TIMEOUT_MS);

  it('surfaces dead active jobs in default output as actionable problems', async () => {
    createJob(tempDir, 'dead01', {
      status: 'running',
      pid: 99999999, // very unlikely to be alive
    });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('dead01');
    expect(clean).toContain('dead');
    expect(clean).toMatch(/jobs 1\/1/);
    expect(mockSqlite.appendEvent).toHaveBeenCalledWith(
      'dead01',
      'executor',
      undefined,
      expect.objectContaining({
        source: 'status-load',
        data: expect.objectContaining({ event: 'dead_job_detected', job_id: 'dead01' }),
      }),
    );
  }, TEST_TIMEOUT_MS);

  it('--all includes dead jobs with dead label', async () => {
    createJob(tempDir, 'dead02', {
      status: 'waiting',
      pid: 99999999,
    });
    process.argv = ['node', 'specialists', 'ps', '--all'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('dead02');
    expect(clean).toContain('dead');
  }, TEST_TIMEOUT_MS);

  it('--all includes terminal jobs (done/error)', async () => {
    createJob(tempDir, 'done01', { status: 'done' });
    createJob(tempDir, 'err01', { status: 'error', error: 'crashed' });
    process.argv = ['node', 'specialists', 'ps', '--all'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('done01');
    expect(clean).toContain('err01');
  }, TEST_TIMEOUT_MS);

  it('shows unresolved terminal problem jobs by default but hides successful done history', async () => {
    createJob(tempDir, 'done02', { status: 'done' });
    createJob(tempDir, 'err02', { status: 'error', error: 'crashed' });
    createJob(tempDir, 'cancel02', { status: 'cancelled' });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).not.toContain('done02');
    expect(clean).toContain('err02');
    expect(clean).toContain('cancel02');
  }, TEST_TIMEOUT_MS);

  it('--include-terminal includes terminal history without --all', async () => {
    createJob(tempDir, 'done03', { status: 'done' });
    process.argv = ['node', 'specialists', 'ps', '--include-terminal'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('done03');
  }, TEST_TIMEOUT_MS);

  it('hides ps-cleaned terminal jobs unless include-cleaned is passed', async () => {
    createJob(tempDir, 'err-clean', { status: 'error', ps_hidden_at: Date.now(), ps_hidden_reason: 'sp clean --ps' });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).not.toContain('err-clean');
    expect(clean).toMatch(/jobs 0\/0/);
  }, TEST_TIMEOUT_MS);

  it('--include-cleaned shows ps-cleaned terminal jobs', async () => {
    createJob(tempDir, 'done-clean', { status: 'done', ps_hidden_at: Date.now(), ps_hidden_reason: 'sp clean --ps' });
    process.argv = ['node', 'specialists', 'ps', '--include-cleaned'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    // TUI's id column is 8 chars wide (COLUMNS.id.width). 'done-clean'
    // truncates to 'done-cle' in the themed row — assert the truncated
    // form so we know the row landed.
    expect(clean).toContain('done-cle');
  }, TEST_TIMEOUT_MS);

  it('--active hides unresolved terminal problem jobs', async () => {
    createJob(tempDir, 'err-active', { status: 'error' });
    process.argv = ['node', 'specialists', 'ps', '--active'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).not.toContain('err-active');
    expect(clean).toMatch(/jobs 0\/0/);
  }, TEST_TIMEOUT_MS);

  it('--json outputs valid JSON with trees array', async () => {
    createJob(tempDir, 'json01', { pid: process.pid });
    process.argv = ['node', 'specialists', 'ps', '--json'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const raw = output.join('\n');
    const parsed = JSON.parse(raw);
    expect(parsed).toHaveProperty('trees');
    expect(parsed).toHaveProperty('process_health');
    expect(Array.isArray(parsed.trees)).toBe(true);
  }, TEST_TIMEOUT_MS);

  it('ignores malformed DB status rows without hiding valid jobs', async () => {
    mockSqlite.listStatuses.mockReturnValue([
      { status: 'running', started_at_ms: Date.now() - 40_000, pid: process.pid },
      {
        id: 'db-good',
        specialist: 'explorer',
        status: 'running',
        started_at_ms: Date.now() - 30_000,
        elapsed_s: 30,
        pid: process.pid,
      },
    ]);

    process.argv = ['node', 'specialists', 'ps', '--all', '--json'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();

    const parsed = JSON.parse(output.join('\n'));
    expect(parsed.flat).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'db-good', status: 'running' }),
    ]));
  }, TEST_TIMEOUT_MS);

  it('shows DB-backed running jobs in default and JSON ps output', async () => {
    const startedAtMs = Date.now() - 30_000;
    mockSqlite.listStatuses.mockReturnValue([
      {
        id: 'db-run1',
        specialist: 'explorer',
        status: 'running',
        model: 'anthropic/claude-sonnet-4-6',
        backend: 'anthropic',
        started_at_ms: startedAtMs,
        elapsed_s: 30,
        pid: process.pid,
      },
    ]);

    process.argv = ['node', 'specialists', 'ps'];
    const humanOutput: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      humanOutput.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    expect(stripAnsi(humanOutput.join('\n'))).toContain('db-run1');

    vi.restoreAllMocks();
    const jsonOutput: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      jsonOutput.push(args.map(String).join(' '));
    });
    process.argv = ['node', 'specialists', 'ps', '--json'];
    await run();
    const parsed = JSON.parse(jsonOutput.join('\n'));
    expect(parsed.flat).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'db-run1', status: 'running', is_dead: false }),
    ]));
  }, TEST_TIMEOUT_MS);

  it('ps --json carries additive completed_at/terminal_reason on terminal jobs only (SPECIALISTS-1870)', async () => {
    const completedAtMs = 1_735_000_000_000;
    mockSqlite.listStatuses.mockReturnValue([
      {
        id: 'db-done1',
        specialist: 'executor',
        status: 'done',
        started_at_ms: completedAtMs - 60_000,
        completed_at_ms: completedAtMs,
        last_event_at_ms: completedAtMs,
        elapsed_s: 60,
        pid: process.pid,
        metrics: { exit_reason: 'agent_end' },
      },
      {
        id: 'db-wait1',
        specialist: 'executor',
        status: 'waiting',
        started_at_ms: completedAtMs - 30_000,
        last_event_at_ms: completedAtMs,
        elapsed_s: 30,
        pid: process.pid,
      },
    ]);

    process.argv = ['node', 'specialists', 'ps', '--all', '--json'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();

    const parsed = JSON.parse(output.join('\n'));
    const done = parsed.flat.find((j: any) => j.id === 'db-done1');
    const waiting = parsed.flat.find((j: any) => j.id === 'db-wait1');
    expect(done).toMatchObject({
      completed_at: new Date(completedAtMs).toISOString(),
      terminal_reason: 'agent_end',
    });
    expect(waiting).toMatchObject({ completed_at: null, terminal_reason: null });
  }, TEST_TIMEOUT_MS);

  it('reconciles stale active DB rows when terminal run_complete exists', async () => {
    const startedAtMs = Date.now() - 120_000;
    const completeAtMs = Date.now() - 1_000;
    mockSqlite.listStatuses.mockReturnValue([
      {
        id: 'stale-complete',
        specialist: 'executor',
        status: 'running',
        model: 'anthropic/claude-sonnet-4-6',
        backend: 'anthropic',
        started_at_ms: startedAtMs,
        last_event_at_ms: startedAtMs + 1_000,
        elapsed_s: 10,
        pid: process.pid,
      },
    ]);
    mockSqlite.readEvents.mockReturnValue([
      { t: startedAtMs, type: 'run_start', specialist: 'executor' },
      {
        t: completeAtMs,
        type: 'run_complete',
        status: 'COMPLETE',
        elapsed_s: 119,
        model: 'anthropic/claude-sonnet-4-6',
        backend: 'anthropic',
        token_usage: { total_tokens: 42, usage_source: 'provider_usage' },
      },
    ]);

    process.argv = ['node', 'specialists', 'ps', 'stale-complete', '--json'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();

    const payload = JSON.parse(output.join('\n'));
    expect(payload.job.status).toBe('done');
    expect(payload.job.elapsed_s).toBe(119);
    expect(payload.job.metrics.token_usage.total_tokens).toBe(42);
    expect(mockSqlite.upsertStatusWithEvent).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'stale-complete', status: 'done', last_event_at_ms: completeAtMs }),
      expect.objectContaining({
        source: 'status-load',
        data: expect.objectContaining({ event: 'status_reconciled', next_status: 'done' }),
      }),
    );
  }, TEST_TIMEOUT_MS);

  it('sorts waiting jobs before running jobs', async () => {
    createJob(tempDir, 'run01', {
      status: 'running',
      pid: process.pid,
      started_at_ms: Date.now() - 120_000,
    });
    createJob(tempDir, 'wait01', {
      status: 'waiting',
      pid: process.pid,
      started_at_ms: Date.now() - 60_000,
    });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    const waitPos = clean.indexOf('wait01');
    const runPos = clean.indexOf('run01');
    expect(waitPos).toBeGreaterThan(-1);
    expect(runPos).toBeGreaterThan(-1);
    expect(waitPos).toBeLessThan(runPos);
  }, TEST_TIMEOUT_MS);

  it('shows context_pct when available', async () => {
    createJob(tempDir, 'ctx01', {
      pid: process.pid,
      context_pct: 54.2,
      context_health: 'MONITOR',
      startup_payload_json: JSON.stringify({ totals: { bytes: 12288, tokens: 3400 } }),
    });
    writeFileSync(join(tempDir, '.specialists', 'jobs', 'ctx01', 'status.json'), JSON.stringify({
      id: 'ctx01',
      specialist: 'explorer',
      status: 'running',
      model: 'anthropic/claude-sonnet-4-6',
      backend: 'anthropic',
      elapsed_s: 60,
      started_at_ms: Date.now() + 60_000,
      pid: process.pid,
      metrics: { turns: 3, tool_calls: 5 },
      context_pct: 54.2,
      context_health: 'MONITOR',
      startup_payload_json: JSON.stringify({ totals: { bytes: 12288, tokens: 3400 } }),
    }), 'utf-8');
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('54');
    expect(clean).toContain('12.0kb');
    expect(clean).toContain('3400');
  }, TEST_TIMEOUT_MS);

  it('groups jobs by worktree_owner_job_id', async () => {
    const wt = join(tempDir, 'wt-test');
    mkdirSync(wt, { recursive: true });
    createJob(tempDir, 'owner1', {
      pid: process.pid,
      worktree_path: wt,
      worktree_owner_job_id: 'owner1',
      branch: 'feature/test',
    });
    createJob(tempDir, 'child1', {
      pid: process.pid,
      worktree_path: wt,
      worktree_owner_job_id: 'owner1',
      reused_from_job_id: 'owner1',
    });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    // Both should appear
    expect(clean).toContain('owner1');
    expect(clean).toContain('child1');
    // Should be in same worktree section
    expect(clean).toContain('feature/test');
  }, TEST_TIMEOUT_MS);

  it('--include-terminal shows abandoned epic even after chain job purge', async () => {
    mockSqlite.listEpicRuns.mockReturnValue([
      { epic_id: 'epic-orphan', status: 'abandoned', status_json: '{}', updated_at_ms: Date.now() },
    ]);
    mockSqlite.readEpicRun.mockReturnValue({ epic_id: 'epic-orphan', status: 'abandoned', status_json: '{}', updated_at_ms: Date.now() });
    mockSqlite.listEpicChains.mockReturnValue([
      { chain_id: 'chain-a', epic_id: 'epic-orphan', chain_root_bead_id: 'bead-a', chain_root_job_id: 'job-a', updated_at_ms: Date.now() },
      { chain_id: 'chain-b', epic_id: 'epic-orphan', chain_root_bead_id: 'bead-b', chain_root_job_id: 'job-b', updated_at_ms: Date.now() },
    ]);
    process.argv = ['node', 'specialists', 'ps', '--include-terminal'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('EPIC epic-orphan');
    expect(clean).toContain('abandoned');
    expect(clean).toContain('chain-a');
    expect(clean).toContain('chain-b');
    expect(clean).toContain('no retained jobs');
  }, TEST_TIMEOUT_MS);

  it('shows derived epic pass label instead of persisted uppercase state', async () => {
    mockSqlite.listEpicRuns.mockReturnValue([
      { epic_id: 'epic-pass', status: 'open', status_json: '{}', updated_at_ms: Date.now() },
    ]);
    mockSqlite.readEpicRun.mockReturnValue({ epic_id: 'epic-pass', status: 'open', status_json: '{}', updated_at_ms: Date.now() });
    mockSqlite.listEpicChains.mockReturnValue([
      { chain_id: 'chain-pass', epic_id: 'epic-pass', chain_root_bead_id: 'bead-pass', chain_root_job_id: 'job-pass', updated_at_ms: Date.now() },
    ]);
    createJob(tempDir, 'job-pass', { pid: process.pid, epic_id: 'epic-pass', status: 'waiting', chain_kind: 'chain', chain_id: 'chain-pass' });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('EPIC epic-pass');
    expect(clean).toContain('pass');
    expect(clean).not.toContain('OPEN');
  }, TEST_TIMEOUT_MS);
  it('falls back to persisted events for inspect JSON when status row is absent', async () => {
    const now = Date.now();
    const readEvents = vi.fn(() => [
      {
        t: now,
        type: 'run_start',
        specialist: 'smoke-echo',
        startup_snapshot: { job_id: 'job-events-only', specialist_name: 'smoke-echo' },
      },
      {
        t: now + 10,
        type: 'token_usage',
        token_usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, usage_source: 'provider_usage' },
        source: 'agent_end',
      },
      {
        t: now + 20,
        type: 'run_complete',
        status: 'COMPLETE',
        elapsed_s: 1,
        model: 'nano-gpt/test-model',
        backend: 'nano-gpt',
        token_usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, usage_source: 'provider_usage' },
      },
    ]);
    mockSqlite.readEvents = readEvents;

    process.argv = ['node', 'specialists', 'ps', 'job-events-only', '--json'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });

    const { run } = await import('../../../src/cli/ps.js');
    await run();

    const payload = JSON.parse(output.join('\n')) as {
      job: {
        id: string;
        status: string;
        specialist: string;
        model: string;
        backend: string;
        recovered_from_events: boolean;
        metrics: { token_usage?: { total_tokens?: number; usage_source?: string } };
      };
    };

    expect(payload.job.id).toBe('job-events-only');
    expect(payload.job.status).toBe('done');
    expect(payload.job.specialist).toBe('smoke-echo');
    expect(payload.job.model).toBe('nano-gpt/test-model');
    expect(payload.job.backend).toBe('nano-gpt');
    expect(payload.job.recovered_from_events).toBe(true);
    expect(payload.job.metrics.token_usage?.total_tokens).toBe(15);
    expect(payload.job.metrics.token_usage?.usage_source).toBe('provider_usage');
    expect(readEvents).toHaveBeenCalledWith('job-events-only');
  }, TEST_TIMEOUT_MS);

  it('shows drift badge for conflicted job', async () => {
    createJob(tempDir, 'drift01', {
      pid: process.pid,
      status: 'running',
      pr_classification: 'conflicted',
    });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('drift01');
    expect(clean).toContain('[drift:conflicted]');
  }, TEST_TIMEOUT_MS);

  it('suppresses drift badge when classification is clean', async () => {
    createJob(tempDir, 'drift02', {
      pid: process.pid,
      status: 'running',
      pr_classification: 'clean',
    });
    process.argv = ['node', 'specialists', 'ps'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('drift02');
    expect(clean).not.toContain('[drift:clean]');
  }, TEST_TIMEOUT_MS);

  it('--needs-attention filters to actionable jobs only', async () => {
    createJob(tempDir, 'attention01', {
      pid: process.pid,
      status: 'running',
      pr_classification: 'needs-rebase',
    });
    createJob(tempDir, 'attention02', {
      pid: process.pid,
      status: 'running',
      pr_classification: 'clean',
    });
    createJob(tempDir, 'attention03', {
      pid: process.pid,
      status: 'running',
    });
    process.argv = ['node', 'specialists', 'ps', '--needs-attention'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const clean = stripAnsi(output.join('\n'));
    expect(clean).toContain('[drift:needs-rebase]');
    expect(clean).not.toContain('attention02');
    expect(clean).not.toContain('attention03');
  }, TEST_TIMEOUT_MS);

  it('--json includes attention_reasons array', async () => {
    createJob(tempDir, 'json-drift', {
      pid: process.pid,
      status: 'running',
      pr_classification: 'needs-rebase',
    });
    process.argv = ['node', 'specialists', 'ps', '--json'];
    const output: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
    const { run } = await import('../../../src/cli/ps.js');
    await run();
    const parsed = JSON.parse(output.join('\n'));
    const job = parsed.flat.find((j: Record<string, unknown>) => j.id === 'json-drift');
    expect(job).toBeDefined();
    expect(Array.isArray(job.attention_reasons)).toBe(true);
    expect(job.attention_reasons).toContain('pr_drift:needs-rebase');
  }, TEST_TIMEOUT_MS);

});
