// SPECIALISTS-129: resolved-config read surface (builder seam).
// Fixture layers: real package canonical (repo config/specialists) + temp
// global user.json + temp repo-user overlay. HOME/XDG pinned per-test.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SpecialistLoader } from '../../../src/specialist/loader.js';
import { buildCatalogView, buildResolvedConfigView, RESOLVED_CONFIG_SCHEMA, RESOLVED_CONFIG_VERSION } from '../../../src/cli/resolved-config.js';
import { tempDir as createTempDir } from '../../utils/temp-dir.js';

describe('resolved-config builder (SPECIALISTS-129)', () => {
  let cwd: string;
  let home: string;
  let xdg: string;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    cwd = createTempDir('resolved-config-cwd-');
    home = createTempDir('resolved-config-home-');
    xdg = createTempDir('resolved-config-xdg-');
    savedEnv = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = xdg;

    // Repo-user layer: SPARSE override (only the changed field) — a full copy
    // would shadow the global layer for every allowed field (merge order:
    // package → global → home → repo user).
    const userDir = join(cwd, '.specialists', 'user');
    mkdirSync(userDir, { recursive: true });
    writeFileSync(join(userDir, 'executor.specialist.json'), JSON.stringify({
      specialist: { metadata: { name: 'executor' }, execution: { model: 'user/model-x' } },
    }, null, 2));

    // Global layer: sparse override entry.
    const globalDir = join(xdg, 'specialists');
    mkdirSync(globalDir, { recursive: true });
    writeFileSync(join(globalDir, 'user.json'), JSON.stringify({
      executor: { execution: { thinking_level: 'high' } },
    }));
  });

  afterEach(() => {
    process.env.HOME = savedEnv.HOME;
    process.env.XDG_CONFIG_HOME = savedEnv.XDG_CONFIG_HOME;
  });

  it('emits the versioned envelope with per-layer provenance', async () => {
    const loader = new SpecialistLoader({ projectDir: cwd, homeDir: home });
    const view = await buildResolvedConfigView(loader, 'executor');
    expect(view).not.toBeNull();
    expect(view!.schema).toBe(RESOLVED_CONFIG_SCHEMA);
    expect(view!.version).toBe(RESOLVED_CONFIG_VERSION);
    expect(view!.kind).toBe('resolved');
    expect(view!.name).toBe('executor');
    expect(view!.resolved.execution.model).toBe('user/model-x');

    const byPath = new Map(view!.fields.map((f) => [f.path, f]));
    const model = byPath.get('execution.model');
    expect(model).toMatchObject({ value: 'user/model-x', sourceLayer: 'user', inherited: false });

    const thinking = byPath.get('execution.thinking_level');
    expect(thinking).toMatchObject({ value: 'high', sourceLayer: 'global' });

    const timeout = byPath.get('execution.timeout_ms');
    expect(timeout).toMatchObject({ sourceLayer: 'package', inherited: true });

    const system = byPath.get('prompt.system');
    expect(system?.blockedByLayer?.global).toBeTruthy();
    expect(system?.blockedByLayer?.user).toBeTruthy();
  });

  it('returns null for an unknown specialist', async () => {
    const loader = new SpecialistLoader({ projectDir: cwd, homeDir: home });
    expect(await buildResolvedConfigView(loader, 'no-such-specialist-129')).toBeNull();
  });

  it('builds the catalog envelope from summaries', () => {
    const catalog = buildCatalogView([
      { name: 'executor', scope: 'package', source: 'package-live', permission_required: 'HIGH', model: 'm1' },
      { name: 'explorer', scope: 'user', source: 'user', permission_required: 'READ_ONLY', model: '' },
    ] as never);
    expect(catalog).toEqual({
      schema: RESOLVED_CONFIG_SCHEMA,
      version: RESOLVED_CONFIG_VERSION,
      kind: 'catalog',
      specialists: [
        { name: 'executor', scope: 'package', source: 'package-live', permission_required: 'HIGH', model: 'm1' },
        { name: 'explorer', scope: 'user', source: 'user', permission_required: 'READ_ONLY', model: null },
      ],
    });
  });
});
