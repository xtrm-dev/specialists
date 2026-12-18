import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFileDiagnosticsSink,
  installRuntimeDiagnosticsFileSink,
  resetRuntimeDiagnosticsSink,
  runtimeDebug,
  runtimeDiagnosticsSinkPath,
  runtimeWarn,
  setRuntimeDiagnosticsSink,
} from '../../../src/utils/runtime-diagnostics.js';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../utils/temp-dir.js';

describe('runtime diagnostics sink', () => {
  afterEach(() => {
    resetRuntimeDiagnosticsSink();
    delete process.env.DEBUG;
    vi.restoreAllMocks();
  });

  it('writes to stderr by default, so CLI behaviour is unchanged', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    runtimeWarn('model-chain', 'plural fallback_models wins');

    expect(write).toHaveBeenCalledWith('[WARN] [model-chain] plural fallback_models wins\n');
  });

  it('routes a warning to the installed sink and never to stdio', () => {
    const lines: string[] = [];
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    setRuntimeDiagnosticsSink((line) => lines.push(line));

    runtimeWarn('workspace-lease', 'no "origin" remote');

    expect(lines).toEqual(['[WARN] [workspace-lease] no "origin" remote']);
    expect(write).not.toHaveBeenCalled();
  });

  it('discards warnings when the sink is null', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    setRuntimeDiagnosticsSink(null);

    runtimeWarn('beads', 'bd CLI not found');

    expect(write).not.toHaveBeenCalled();
  });

  it('keeps debug lines behind DEBUG', () => {
    const lines: string[] = [];
    setRuntimeDiagnosticsSink((line) => lines.push(line));

    runtimeDebug('model-chain', 'gated');
    expect(lines).toEqual([]);

    process.env.DEBUG = '1';
    runtimeDebug('model-chain', 'gated');
    expect(lines).toEqual(['[DEBUG] [model-chain] gated']);
  });

  it('appends to the canonical file sink, creating the directory', () => {
    const root = tempDir('runtime-diagnostics-');
    try {
      const path = runtimeDiagnosticsSinkPath(root);
      const sink = createFileDiagnosticsSink(path);

      sink('[WARN] [x] first');
      sink('[WARN] [x] second');

      const written = readFileSync(path, 'utf8');
      expect(written).toContain('[WARN] [x] first');
      expect(written).toContain('[WARN] [x] second');
      expect(written.trim().split('\n')).toHaveLength(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('installRuntimeDiagnosticsFileSink redirects to the canonical file, once per path', () => {
    const root = tempDir('runtime-diagnostics-install-');
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const path = installRuntimeDiagnosticsFileSink(root);
      expect(path).toBe(runtimeDiagnosticsSinkPath(root));

      runtimeWarn('loader', 'shadowed field');
      // Same path again: a no-op re-install, not a second sink identity.
      installRuntimeDiagnosticsFileSink(root);
      runtimeWarn('loader', 'shadowed again');

      expect(write).not.toHaveBeenCalled();
      const written = readFileSync(path, 'utf8');
      expect(written).toContain('[WARN] [loader] shadowed field');
      expect(written).toContain('[WARN] [loader] shadowed again');

      // Reset restores the stderr default AND clears the install guard, so a
      // later in-process install in the same process takes effect again.
      resetRuntimeDiagnosticsSink();
      installRuntimeDiagnosticsFileSink(root);
      runtimeWarn('loader', 'after reset');
      expect(write).not.toHaveBeenCalled();
      expect(readFileSync(path, 'utf8')).toContain('[WARN] [loader] after reset');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('never throws when the sink path is unwritable', () => {
    const root = tempDir('runtime-diagnostics-bad-');
    try {
      const file = join(root, 'not-a-directory');
      writeFileSync(file, 'x');
      const sink = createFileDiagnosticsSink(join(file, 'nested', 'runtime-diagnostics.log'));

      expect(() => sink('[WARN] [x] swallowed')).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
