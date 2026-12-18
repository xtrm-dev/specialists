import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PI_SDK_PACKAGE, piSdkCandidates } from '../../../src/activation/pi-sdk.js';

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

const MANAGED_INSTALL = '/fake/pi-install';
const MANAGED_ROOT = join(MANAGED_INSTALL, 'releases', '1.10.0', 'node_modules');
const HOME_MANAGED_ROOT = join('/fake/home', '.pi', 'agent', 'install', 'releases', '2.0.0', 'node_modules');

// SPECIALISTS-4548: the xt-managed pi install root, behind the explicit env
// overrides and ahead of the interpreter/package-manager globals.
const managedDeps = (opts: { version?: string; installRoot?: string; installedAt?: string[]; throwRead?: boolean } = {}) => ({
  env: {
    PI_NPM_GLOBAL_DIR: FIRST_ROOT,
    NPM_CONFIG_PREFIX: '/fake/nvm',
    ...(opts.installRoot === undefined ? {} : { PI_MANAGED_INSTALL_ROOT: opts.installRoot }),
  },
  home: '/fake/home',
  execPath: '/fake/bun/bin/bun',
  readDir: () => [],
  readFile: (path: string) => {
    if (opts.throwRead) throw new Error('ENOENT');
    if (!path.endsWith(join('install', 'current-version'))) throw new Error(`unexpected read: ${path}`);
    return opts.version ?? '1.10.0\n';
  },
  exists: (path: string) => [FIRST_ROOT, NVM_ROOT, MANAGED_ROOT, HOME_MANAGED_ROOT, ...(opts.installedAt ?? [])].includes(path),
});

describe('piSdkCandidates', () => {
  it('finds the SDK in a later root when the first existing root does not hold it (SPECIALISTS-4308)', () => {
    expect(piSdkCandidates(deps([entryIn(NVM_ROOT)]))).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(NVM_ROOT)).href,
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

  it('finds the SDK under the xt-managed pi install via PI_MANAGED_INSTALL_ROOT (SPECIALISTS-4548)', () => {
    expect(piSdkCandidates(managedDeps({ installRoot: MANAGED_INSTALL, installedAt: [entryIn(MANAGED_ROOT)] }))).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(MANAGED_ROOT)).href,
    ]);
  });

  it('ranks the managed root after the explicit env overrides, before interpreter globals', () => {
    const candidates = piSdkCandidates(managedDeps({
      installRoot: MANAGED_INSTALL,
      installedAt: [entryIn(FIRST_ROOT), entryIn(MANAGED_ROOT), entryIn(NVM_ROOT)],
    }));
    expect(candidates).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(FIRST_ROOT)).href,
      pathToFileURL(entryIn(NVM_ROOT)).href,
      pathToFileURL(entryIn(MANAGED_ROOT)).href,
    ]);
  });

  it('falls back to ~/.pi/agent/install when PI_MANAGED_INSTALL_ROOT is unset', () => {
    expect(piSdkCandidates(managedDeps({ version: '2.0.0', installedAt: [entryIn(HOME_MANAGED_ROOT)] }))).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(HOME_MANAGED_ROOT)).href,
    ]);
  });

  it.each(['', '   ', '..', '../1.10.0', '1.10.0/../../etc', '/abs/path', '1.10', 'v1.10.0'])(
    'skips the managed root for a malformed current-version %j, never throws',
    (version) => {
      const candidates = piSdkCandidates(managedDeps({
        installRoot: MANAGED_INSTALL,
        version,
        installedAt: [entryIn(MANAGED_ROOT), entryIn(NVM_ROOT)],
      }));
      expect(candidates).toEqual([PI_SDK_PACKAGE, pathToFileURL(entryIn(NVM_ROOT)).href]);
    },
  );

  it('skips the managed root when current-version is unreadable', () => {
    const candidates = piSdkCandidates(managedDeps({
      installRoot: MANAGED_INSTALL,
      throwRead: true,
      installedAt: [entryIn(NVM_ROOT)],
    }));
    expect(candidates).toEqual([PI_SDK_PACKAGE, pathToFileURL(entryIn(NVM_ROOT)).href]);
  });

  it('leaves candidates unchanged when no managed install exists on the box', () => {
    // readFile default (real fs) against the fake home/install paths ENOENTs;
    // the managed root must not appear and existing roots are untouched.
    expect(piSdkCandidates(deps([entryIn(NVM_ROOT)]))).toEqual([
      PI_SDK_PACKAGE,
      pathToFileURL(entryIn(NVM_ROOT)).href,
    ]);
  });
});
