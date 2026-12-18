import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  loadPythonKernelFactory,
  resolvePiExtensionsPythonKernelPath,
  type LoadedPythonKernel,
} from '../../../src/pi/python-kernel-extension.js';
import { pythonKernelEnvOverlay } from '../../../src/activation/activation-bash-env.js';
import { tempDir } from '../../utils/temp-dir.js';

/**
 * SPECIALISTS-4487: the host may only trust the env overlay (and drop the
 * dispatch warning) when the loaded kernel build actually honours it. The
 * capability export decides; anything else keeps the visible fallback.
 */
describe('loadPythonKernelFactory capability gate', () => {
  function fakeModule(name: string, body: string): string {
    const dir = tempDir('pykernel-loader-');
    const path = join(dir, name);
    writeFileSync(path, body);
    return path;
  }

  it('reports support only when the module exports the capability const', async () => {
    const capable = fakeModule('capable.mjs', `
      export const PYTHON_KERNEL_ENV_OVERLAY_SUPPORT = true;
      export default function fakeKernelFactory() {}
    `);
    const loaded = await loadPythonKernelFactory(capable);
    expect(loaded?.supportsEnvOverlay).toBe(true);
    expect(typeof loaded?.factory).toBe('function');

    const incapable = fakeModule('incapable.mjs', `
      export default function fakeKernelFactory() {}
    `);
    const incapableLoaded = await loadPythonKernelFactory(incapable);
    expect(incapableLoaded?.supportsEnvOverlay).toBe(false);
    expect(typeof incapableLoaded?.factory).toBe('function');
  });

  it('returns undefined for a missing path or a module without a default factory', async () => {
    expect(await loadPythonKernelFactory('/nonexistent/python-kernel/index.ts')).toBeUndefined();
    const noDefault = fakeModule('no-default.mjs', `export const something = 1;\n`);
    expect(await loadPythonKernelFactory(noDefault)).toBeUndefined();
  });
});

/**
 * Two sessions, two identities (SPECIALISTS-4487 contract validation): each
 * factory instance's kernel subprocess must see only its own holder. Runs
 * only where a capable python-kernel install resolves on this machine.
 */
describe('python-kernel env isolation (real extension)', () => {
  const HOLDER = 'XTRM_TEST_4487_HOLDER';
  const DELETE_ME = 'XTRM_TEST_4487_DELETE_ME';

  async function loadCapable(): Promise<LoadedPythonKernel | undefined> {
    const path = resolvePiExtensionsPythonKernelPath();
    if (!path) return undefined;
    const loaded = await loadPythonKernelFactory(path);
    return loaded?.supportsEnvOverlay ? loaded : undefined;
  }

  it('each session kernel sees only its own identity env', async (ctx) => {
    const loaded = await loadCapable();
    // Skip-gated on a capable install resolving on this machine (dev/core-link
    // hosts run it; plain CI installs skip rather than fail).
    if (!loaded) return ctx.skip();
    const prevHolder = process.env[HOLDER];
    const prevDelete = process.env[DELETE_ME];
    process.env[HOLDER] = 'dispatcher-host';
    process.env[DELETE_ME] = 'host-only';
    const cwd = tempDir('pykernel-isolation-');

    function makeSession(holder: string, sessionId: string) {
      const tools: any[] = [];
      const listeners = new Map<string, Array<(event: any, ctx: any) => Promise<void>>>();
      const pi = {
        registerTool(def: any) { tools.push(def); },
        on(event: string, cb: (event: any, ctx: any) => Promise<void>) {
          listeners.set(event, [...(listeners.get(event) ?? []), cb]);
        },
      };
      const overlay = pythonKernelEnvOverlay(
        { [HOLDER]: holder },
        { unset: [DELETE_ME] },
      );
      loaded!.factory(pi, { envOverlay: overlay });
      const tool = tools[0];
      return {
        async run(code: string) {
          return tool.execute('test-call', { code }, undefined, () => {}, {
            cwd,
            sessionManager: { getSessionId: () => sessionId },
          });
        },
        async shutdown() {
          for (const cb of listeners.get('session_shutdown') ?? []) {
            await cb({}, { sessionManager: { getSessionId: () => sessionId } });
          }
        },
      };
    }

    const a = makeSession('activation-a', 'sess-4487-a');
    const b = makeSession('activation-b', 'sess-4487-b');
    try {
      const code = `(__import__("os").environ.get("${HOLDER}"), __import__("os").environ.get("${DELETE_ME}"))`;
      const [ra, rb] = await Promise.all([a.run(code), b.run(code)]);
      expect(ra.content[0].text).toContain("'activation-a'");
      expect(ra.content[0].text).toContain('None');
      expect(rb.content[0].text).toContain("'activation-b'");
      expect(rb.content[0].text).toContain('None');
      expect(ra.content[0].text).not.toContain('dispatcher-host');
      expect(rb.content[0].text).not.toContain('dispatcher-host');
    } finally {
      await a.shutdown();
      await b.shutdown();
      if (prevHolder === undefined) delete process.env[HOLDER]; else process.env[HOLDER] = prevHolder;
      if (prevDelete === undefined) delete process.env[DELETE_ME]; else process.env[DELETE_ME] = prevDelete;
    }
  });
});
