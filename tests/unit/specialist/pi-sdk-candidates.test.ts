import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PI_SDK_PACKAGE, piSdkCandidates } from '../../../src/activation/pi-sdk.js';
import { resolveGlobalNodeModulesDirs } from '../../../src/pi/session.js';

const FIRST_ROOT = '/fake/bun/lib/node_modules';
const NVM_ROOT = '/fake/nvm/lib/node_modules';
const entryIn = (root: string) => join(root, PI_SDK_PACKAGE, 'dist', 'index.js');

// PI_NPM_GLOBAL_DIR outranks the nvm prefix, so FIRST_ROOT is the first existing root.
const deps = (installedAt: string[]) => ({
  env: { PI_NPM_GLOBAL_DIR: FIRST_ROOT, NPM_CONFIG_PREFIX: '/fake/nvm' },
  home: '/fake/home',
  execPath: '/fake/bun/bin/bun',
  readDir: () => [],
  exists: (path: string) => [FIRST_ROOT, NVM_ROOT, ...installedAt].includes(path),
});

describe('piSdkCandidates', () => {
  it('finds the SDK in a later root when the first existing root does not hold it (SPECIALISTS-4308)', () => {
    expect(piSdkCandidates(deps([entryIn(NVM_ROOT)]))).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(NVM_ROOT)).href,
    ]);
  });

  // xt-managed pi installs live under $PI_MANAGED_INSTALL_ROOT/releases/<version>/node_modules,
  // outside every npm/nvm/bun global root (SPECIALISTS-4548). The running pi IS that install, so
  // its root must outrank the package-manager globals once PI_NPM_GLOBAL_DIR is absent.
  const MANAGED_INSTALL = '/fake/home/.pi/agent/install';
  const MANAGED_ROOT = join(MANAGED_INSTALL, 'releases', '1.10.0', 'node_modules');
  // Where a '../../evil' current-version would escape to if validation were removed.
  const ESCAPED_ROOT = join(MANAGED_INSTALL, 'releases', '../../evil', 'node_modules');

  const managedDeps = (installedAt: string[], extra: { currentVersion?: string; currentVersionUnreadable?: boolean; installRoot?: string; env?: Record<string, string> } = {}) => {
    const installRoot = extra.installRoot ?? MANAGED_INSTALL;
    const managedRoot = join(installRoot, 'releases', '1.10.0', 'node_modules');
    return {
      env: { NPM_CONFIG_PREFIX: '/fake/nvm', ...(extra.env ?? {}) },
      home: '/fake/home',
      execPath: '/fake/bun/bin/bun',
      readFile: (path: string) => {
        if (path === join(installRoot, 'current-version')) {
          if (extra.currentVersionUnreadable) throw new Error(`ENOENT ${path}`);
          return `${extra.currentVersion ?? '1.10.0'}\n`;
        }
        throw new Error(`unexpected readFile ${path}`);
      },
      readDir: () => [],
      exists: (path: string) => [FIRST_ROOT, MANAGED_ROOT, managedRoot, ESCAPED_ROOT, NVM_ROOT, ...installedAt].includes(path),
    };
  };

  it('finds the SDK in the managed current release when no global root holds it (SPECIALISTS-4548)', () => {
    expect(piSdkCandidates(managedDeps([entryIn(MANAGED_ROOT)]))).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(MANAGED_ROOT)).href,
    ]);
  });

  it('skips the managed root entirely for a malformed current-version (SPECIALISTS-4548)', () => {
    const deps = managedDeps([entryIn(ESCAPED_ROOT), entryIn(MANAGED_ROOT)], { currentVersion: '../../evil' });
    expect(piSdkCandidates(deps)).toEqual([PI_SDK_PACKAGE]);
    const roots = resolveGlobalNodeModulesDirs({ ...deps, exists: () => true });
    expect(roots).not.toContain(ESCAPED_ROOT);
    expect(roots).not.toContain(MANAGED_ROOT);
  });

  it('honours PI_MANAGED_INSTALL_ROOT over the default home install root (SPECIALISTS-4548)', () => {
    const customInstall = '/custom/managed-install';
    const customRoot = join(customInstall, 'releases', '1.10.0', 'node_modules');
    const candidates = piSdkCandidates(managedDeps([entryIn(customRoot)], { installRoot: customInstall, env: { PI_MANAGED_INSTALL_ROOT: customInstall } }));
    expect(candidates).toEqual([PI_SDK_PACKAGE, pathToFileURL(entryIn(customRoot)).href]);
  });

  it('skips the managed root when current-version is unreadable, leaving existing roots unchanged (SPECIALISTS-4548)', () => {
    const candidates = piSdkCandidates(managedDeps([entryIn(MANAGED_ROOT), entryIn(NVM_ROOT)], { currentVersionUnreadable: true }));
    expect(candidates).toEqual([PI_SDK_PACKAGE, pathToFileURL(entryIn(NVM_ROOT)).href]);
  });

  it('puts the managed root ahead of NPM_CONFIG_PREFIX when both hold the SDK (SPECIALISTS-4548)', () => {
    const candidates = piSdkCandidates(managedDeps([entryIn(MANAGED_ROOT), entryIn(NVM_ROOT)]));
    expect(candidates).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(MANAGED_ROOT)).href,
      pathToFileURL(entryIn(NVM_ROOT)).href,
    ]);
  });

  it('keeps PI_NPM_GLOBAL_DIR ahead of the managed root (SPECIALISTS-4548)', () => {
    const candidates = piSdkCandidates(managedDeps([entryIn(FIRST_ROOT), entryIn(MANAGED_ROOT)], { env: { PI_NPM_GLOBAL_DIR: FIRST_ROOT } }));
    expect(candidates).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(FIRST_ROOT)).href,
      pathToFileURL(entryIn(MANAGED_ROOT)).href,
    ]);
  });

  it('lists every root that holds the SDK in precedence order', () => {
    const candidates = piSdkCandidates(deps([entryIn(FIRST_ROOT), entryIn(NVM_ROOT)]));
    expect(candidates).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(FIRST_ROOT)).href,
      pathToFileURL(entryIn(NVM_ROOT)).href,
    ]);
  });
});
