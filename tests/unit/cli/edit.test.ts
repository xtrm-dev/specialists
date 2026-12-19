// tests/unit/cli/edit.test.ts
// Tests the parseArgs logic in edit.ts by shimming process.exit + process.argv.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { tempDir as createTempDir } from '../../utils/temp-dir.js';

// ── helpers ────────────────────────────────────────────────────────────────────

// parseArgs in edit.ts calls process.exit(1) on errors.
// Capture those as thrown Error objects.
function captureExit(fn: () => void): string {
  let exitCode = '';
  const spy = vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
    exitCode = String(code ?? 0);
    throw new Error(`process.exit(${code})`);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    fn();
  } catch (_) { /* expected */ } finally {
    spy.mockRestore();
  }
  return exitCode;
}

// ── parseArgs tests (via process.argv shim) ────────────────────────────────────

async function importEdit() {
  const mod = await import('../../../src/cli/edit.js');
  return mod;
}

describe('edit CLI — parseArgs error paths (via process.exit mock)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('exits 1 when no name given', async () => {
    process.argv = ['node', 'specialists', 'edit', '--model', 'haiku'];
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
      throw new Error(`exit:${code}`);
    });
    const { run } = await import('../../../src/cli/edit.js');
    await expect(run()).rejects.toThrow('exit:1');
    exitSpy.mockRestore();
  });

  it('exits 1 for unknown field', async () => {
    process.argv = ['node', 'specialists', 'edit', 'my-spec', '--not-a-field', 'val'];
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
      throw new Error(`exit:${code}`);
    });
    const { run } = await import('../../../src/cli/edit.js');
    await expect(run()).rejects.toThrow('exit:1');
    exitSpy.mockRestore();
  });
});

// ── Full run() integration: apply YAML changes in temp dir ─────────────────────

const MINIMAL_YAML = JSON.stringify({
  specialist: {
    metadata: {
      name: 'test-spec',
      version: '1.0.0',
      description: 'Original description',
      category: 'test',
      tags: [],
    },
    execution: {
      model: 'anthropic/claude-sonnet-4-6',
      fallback_model: 'anthropic/claude-haiku-4-5-20251001',
      permission_required: 'LOW',
      timeout_ms: 60000,
      interactive: false,
    },
    prompt: {
      task_template: 'Do $prompt',
    },
  },
}, null, 2);

describe('edit CLI — run() YAML mutations', () => {
  let tempDir: string;
  let specPath: string;

  beforeEach(async () => {
    tempDir = createTempDir('specialists-edit-test-');
    // SPECIALISTS-4563: loader scan roots are .specialists/user (user scope) and
    // config/specialists (package) — the old <cwd>/specialists/ root is unscanned.
    const specialistsDir = join(tempDir, '.specialists', 'user');
    await mkdir(specialistsDir, { recursive: true });
    specPath = join(specialistsDir, 'test-spec.specialist.json');
    await writeFile(specPath, MINIMAL_YAML, 'utf-8');

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.resetModules();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('updates model field in YAML', async () => {
    process.argv = ['node', 'specialists', 'edit', 'test-spec', '--model', 'anthropic/claude-haiku-4-5-20251001'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();
    const userPath = join(tempDir, '.specialists', 'user', 'test-spec.specialist.json');
    const content = await readFile(userPath, 'utf-8');
    expect(content).toContain('claude-haiku-4-5-20251001');
  });

  it('updates description field in YAML', async () => {
    process.argv = ['node', 'specialists', 'edit', 'test-spec', '--description', 'Updated description'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();
    const userPath = join(tempDir, '.specialists', 'user', 'test-spec.specialist.json');
    const content = await readFile(userPath, 'utf-8');
    expect(content).toContain('Updated description');
  });

  it('updates timeout to numeric value', async () => {
    process.argv = ['node', 'specialists', 'edit', 'test-spec', '--timeout', '120000'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();
    const userPath = join(tempDir, '.specialists', 'user', 'test-spec.specialist.json');
    const content = await readFile(userPath, 'utf-8');
    expect(content).toContain('120000');
  });

  it('updates tags as array from comma-separated string', async () => {
    process.argv = ['node', 'specialists', 'edit', 'test-spec', '--tags', 'review,analysis'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();
    const userPath = join(tempDir, '.specialists', 'user', 'test-spec.specialist.json');
    const content = await readFile(userPath, 'utf-8');
    expect(content).toContain('review');
    expect(content).toContain('analysis');
  });

  it('dry-run does not write to file', async () => {
    process.argv = ['node', 'specialists', 'edit', 'test-spec', '--model', 'new-model', '--dry-run'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();
    const userPath = join(tempDir, '.specialists', 'user', 'test-spec.specialist.json');
    const content = await readFile(userPath, 'utf-8');
    expect(content).toContain('claude-sonnet-4-6');
    expect(content).not.toContain('new-model');
  });

  it('forks default specialist into user layer before edit', async () => {
    const defaultDir = join(tempDir, 'config', 'specialists');
    await mkdir(defaultDir, { recursive: true });
    const defaultPath = join(defaultDir, 'base.specialist.json');
    await writeFile(defaultPath, JSON.stringify({ specialist: { metadata: { name: 'base', version: '1.0.0', description: 'Base', category: 'test' }, execution: { model: 'anthropic/claude-sonnet-4-6', permission_required: 'LOW', interactive: false }, prompt: { task_template: 'Do $prompt' } } }, null, 2), 'utf-8');

    process.argv = ['node', 'specialists', 'edit', 'child', '--fork-from', 'base', '--model', 'anthropic/claude-haiku-4-5-20251001'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();

    const userPath = join(tempDir, '.specialists', 'user', 'child.specialist.json');
    const content = await readFile(userPath, 'utf-8');
    expect(content).toContain('claude-haiku-4-5-20251001');
    expect(content).toContain('"name": "child"');
  });

  it('fork --dry-run writes no file (SPECIALISTS-2319)', async () => {
    const defaultDir = join(tempDir, 'config', 'specialists');
    await mkdir(defaultDir, { recursive: true });
    const defaultPath = join(defaultDir, 'base.specialist.json');
    await writeFile(defaultPath, JSON.stringify({ specialist: { metadata: { name: 'base', version: '1.0.0', description: 'Base', category: 'test' }, execution: { model: 'anthropic/claude-sonnet-4-6', permission_required: 'LOW', interactive: false }, prompt: { task_template: 'Do $prompt' } } }, null, 2), 'utf-8');

    process.argv = ['node', 'specialists', 'edit', 'child', '--fork-from', 'base', '--model', 'anthropic/claude-haiku-4-5-20251001', '--dry-run'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();

    const userPath = join(tempDir, '.specialists', 'user', 'child.specialist.json');
    await expect(readFile(userPath, 'utf-8')).rejects.toThrow();
  });

  it('standalone fork (no dot-path) creates user copy (SPECIALISTS-2319)', async () => {
    const defaultDir = join(tempDir, 'config', 'specialists');
    await mkdir(defaultDir, { recursive: true });
    const defaultPath = join(defaultDir, 'base.specialist.json');
    await writeFile(defaultPath, JSON.stringify({ specialist: { metadata: { name: 'base', version: '1.0.0', description: 'Base', category: 'test' }, execution: { model: 'anthropic/claude-sonnet-4-6', permission_required: 'LOW', interactive: false }, prompt: { task_template: 'Do $prompt' } } }, null, 2), 'utf-8');

    process.argv = ['node', 'specialists', 'edit', 'child', '--fork-from', 'base'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();

    const userPath = join(tempDir, '.specialists', 'user', 'child.specialist.json');
    const content = await readFile(userPath, 'utf-8');
    expect(content).toContain('"name": "child"');
    expect(content).toContain('claude-sonnet-4-6');
  });

  it('standalone fork --dry-run writes no file (SPECIALISTS-2319)', async () => {
    const defaultDir = join(tempDir, 'config', 'specialists');
    await mkdir(defaultDir, { recursive: true });
    const defaultPath = join(defaultDir, 'base.specialist.json');
    await writeFile(defaultPath, JSON.stringify({ specialist: { metadata: { name: 'base', version: '1.0.0', description: 'Base', category: 'test' }, execution: { model: 'anthropic/claude-sonnet-4-6', permission_required: 'LOW', interactive: false }, prompt: { task_template: 'Do $prompt' } } }, null, 2), 'utf-8');

    process.argv = ['node', 'specialists', 'edit', 'child', '--fork-from', 'base', '--dry-run'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const { run } = await import('../../../src/cli/edit.js');
    await run();

    const userPath = join(tempDir, '.specialists', 'user', 'child.specialist.json');
    await expect(readFile(userPath, 'utf-8')).rejects.toThrow();
  });


  it('exits 1 for non-numeric timeout', async () => {
    process.argv = ['node', 'specialists', 'edit', 'test-spec', '--timeout', 'not-a-number'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
      throw new Error(`exit:${code}`);
    });
    const { run } = await import('../../../src/cli/edit.js');
    await expect(run()).rejects.toThrow('exit:1');
    exitSpy.mockRestore();
  });

  it('exits 1 for invalid permission value', async () => {
    process.argv = ['node', 'specialists', 'edit', 'test-spec', '--permission', 'ADMIN'];
    vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
      throw new Error(`exit:${code}`);
    });
    const { run } = await import('../../../src/cli/edit.js');
    await expect(run()).rejects.toThrow('exit:1');
    exitSpy.mockRestore();
  });
});
