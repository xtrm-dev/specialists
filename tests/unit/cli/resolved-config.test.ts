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

  it('attributes fields to the home layer (SPECIALISTS-129 review round 1)', async () => {
    const homeUserDir = join(home, '.specialists', 'user');
    mkdirSync(homeUserDir, { recursive: true });
    writeFileSync(join(homeUserDir, 'executor.specialist.json'), JSON.stringify({
      specialist: { metadata: { name: 'executor' }, execution: { timeout_ms: 999000 } },
    }, null, 2));

    const loader = new SpecialistLoader({ projectDir: cwd, homeDir: home });
    const view = await buildResolvedConfigView(loader, 'executor');
    const timeout = view!.fields.find((f) => f.path === 'execution.timeout_ms');
    expect(timeout).toMatchObject({ value: 999000, sourceLayer: 'home', inherited: false });
  });

  it('null user override inherits: pre-block true still attributes claude_bridge to the block (SPECIALISTS-129 review round 2)', async () => {
    // Home layer sets claude_bridge=true; repo user layer sets null (= inherit
    // in the loader merge, so true survives); unlisted block then forces
    // false. Provenance must name the block, skipping the null leaf.
    const homeUserDir = join(home, '.specialists', 'user');
    mkdirSync(homeUserDir, { recursive: true });
    writeFileSync(join(homeUserDir, 'executor.specialist.json'), JSON.stringify({
      specialist: { metadata: { name: 'executor' }, execution: { claude_bridge: true } },
    }, null, 2));
    const repoUserPath = join(cwd, '.specialists', 'user', 'executor.specialist.json');
    writeFileSync(repoUserPath, JSON.stringify({
      specialist: { metadata: { name: 'executor' }, execution: { claude_bridge: null } },
    }, null, 2));
    writeFileSync(join(xdg, 'specialists', 'user.json'), JSON.stringify({
      executor: { execution: { thinking_level: 'high' } },
      claude_bridge: { enabled: true, specialists: ['someone-else'], default_model: 'claude-bridge/block-model' },
    }));

    const loader = new SpecialistLoader({ projectDir: cwd, homeDir: home });
    const view = await buildResolvedConfigView(loader, 'executor');
    const bridge = view!.fields.find((f) => f.path === 'execution.claude_bridge');
    expect(bridge).toMatchObject({ value: false, sourceLayer: 'claude-bridge-block' });
  });


  it('null overrides never claim provenance: package null stays package+inherited (SPECIALISTS-129 review round 3)', async () => {
    // Canonical executor model is null; user/global layers carry explicit
    // null (= inherit in the loader merge). The row must attribute the
    // package base, not the null-writing override layers.
    writeFileSync(join(cwd, '.specialists', 'user', 'executor.specialist.json'), JSON.stringify({
      specialist: { metadata: { name: 'executor' }, execution: { model: null } },
    }, null, 2));
    writeFileSync(join(xdg, 'specialists', 'user.json'), JSON.stringify({
      executor: { execution: { model: null, thinking_level: 'high' } },
    }));

    const loader = new SpecialistLoader({ projectDir: cwd, homeDir: home });
    const view = await buildResolvedConfigView(loader, 'executor');
    const model = view!.fields.find((f) => f.path === 'execution.model');
    expect(model).toMatchObject({ value: null, sourceLayer: 'package', inherited: true });
  });

  it('does not attribute model to the claude-bridge block when unlisted (SPECIALISTS-129 review round 1)', async () => {
    // Block present and enabled, but executor is NOT listed: the loader never
    // overwrites model, so provenance must stay with the winning layer.
    writeFileSync(join(xdg, 'specialists', 'user.json'), JSON.stringify({
      executor: { execution: { thinking_level: 'high' } },
      claude_bridge: { enabled: true, specialists: ['someone-else'], default_model: 'claude-bridge/block-model' },
    }));
    const loader = new SpecialistLoader({ projectDir: cwd, homeDir: home });
    const view = await buildResolvedConfigView(loader, 'executor');
    const byPath = new Map(view!.fields.map((f) => [f.path, f]));
    expect(byPath.get('execution.model')).toMatchObject({ value: 'user/model-x', sourceLayer: 'user' });
    expect(byPath.get('execution.claude_bridge')?.sourceLayer).not.toBe('claude-bridge-block');
  });

  it('attributes model+claude_bridge to the block when listed (SPECIALISTS-129 review round 1)', async () => {
    writeFileSync(join(xdg, 'specialists', 'user.json'), JSON.stringify({
      executor: { execution: { thinking_level: 'high' } },
      claude_bridge: { enabled: true, specialists: ['executor'], default_model: 'claude-bridge/block-model' },
    }));
    const loader = new SpecialistLoader({ projectDir: cwd, homeDir: home });
    const view = await buildResolvedConfigView(loader, 'executor');
    const byPath = new Map(view!.fields.map((f) => [f.path, f]));
    expect(byPath.get('execution.model')).toMatchObject({ value: 'claude-bridge/block-model', sourceLayer: 'claude-bridge-block' });
    expect(byPath.get('execution.claude_bridge')).toMatchObject({ value: true, sourceLayer: 'claude-bridge-block' });
  });

  it('reads deprecated YAML user layers for provenance (SPECIALISTS-129 review round 1)', async () => {
    const yamlCwd = createTempDir('resolved-config-yaml-');
    const yamlUserDir = join(yamlCwd, '.specialists', 'user');
    mkdirSync(yamlUserDir, { recursive: true });
    writeFileSync(join(yamlUserDir, 'executor.specialist.yaml'), [
      'specialist:',
      '  metadata:',
      '    name: executor',
      '  execution:',
      '    model: yaml/model-y',
      '',
    ].join('\n'));
    const loader = new SpecialistLoader({ projectDir: yamlCwd, homeDir: home });
    const view = await buildResolvedConfigView(loader, 'executor');
    const model = view!.fields.find((f) => f.path === 'execution.model');
    expect(model).toMatchObject({ value: 'yaml/model-y', sourceLayer: 'user' });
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
