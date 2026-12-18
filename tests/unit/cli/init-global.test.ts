// tests/unit/cli/init-global.test.ts
// Covers `sp init --global` (src/cli/init.ts runGlobal) and the shared
// global-config helpers (src/specialist/global-config.ts) that C1/C3 import.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { join } from 'node:path';
import { tempDir } from '../../utils/temp-dir.js';
import {
  buildGlobalUserConfigTemplate,
  buildSpecialistOverrideTemplate,
  getGlobalUserConfigPath,
  mergeGlobalUserConfig,
  validateGlobalUserConfig,
  GlobalSpecialistOverrideSchema,
} from '../../../src/specialist/global-config.js';

async function importInit() {
  return import('../../../src/cli/init.js');
}

function withHome(home: string) {
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;
}

describe('getGlobalUserConfigPath — resolution order', () => {
  let tempHome: string;
  beforeEach(() => {
    tempHome = tempDir('sp-global-path-');
    withHome(tempHome);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses XDG_CONFIG_HOME when set (source: xdg)', () => {
    const xdg = join(tempHome, 'xdg');
    process.env.XDG_CONFIG_HOME = xdg;
    const result = getGlobalUserConfigPath();
    expect(result.source).toBe('xdg');
    expect(result.path).toBe(join(xdg, 'specialists', 'user.json'));
    expect(result.exists).toBe(false);
  });

  it('defaults to ~/.config/specialists/user.json (source: config-home) when absent', () => {
    const result = getGlobalUserConfigPath();
    expect(result.source).toBe('config-home');
    expect(result.path).toBe(join(tempHome, '.config', 'specialists', 'user.json'));
    expect(result.exists).toBe(false);
  });

  it('reports exists=true when config-home file is present', async () => {
    const cfgPath = join(tempHome, '.config', 'specialists', 'user.json');
    await mkdir(dirname(cfgPath), { recursive: true });
    await writeFile(cfgPath, JSON.stringify({}, null, 2), 'utf-8');
    const result = getGlobalUserConfigPath();
    expect(result.source).toBe('config-home');
    expect(result.exists).toBe(true);
  });

  it('falls back to legacy ~/.specialists/user.json (read-only) when only that exists', async () => {
    const legacyPath = join(tempHome, '.specialists', 'user.json');
    await mkdir(dirname(legacyPath), { recursive: true });
    await writeFile(legacyPath, JSON.stringify({}, null, 2), 'utf-8');
    const result = getGlobalUserConfigPath();
    expect(result.source).toBe('legacy');
    expect(result.path).toBe(legacyPath);
    expect(result.exists).toBe(true);
  });
});

describe('override template + schema', () => {
  it('buildSpecialistOverrideTemplate produces all override fields defaulted to inherit', () => {
    const template = buildSpecialistOverrideTemplate();
    expect(template).toEqual({
      execution: {
        model: null,
        fallback_model: null,
        fallback_models: null,
        timeout_ms: null,
        stall_timeout_ms: null,
        interactive: null,
        lease_waiver: null,
        thinking_level: null,
        max_retries: null,
        prompt_limit_bytes: null,
        stdout_limit_bytes: null,
        extensions: {
          gitnexus: null,
        },
      },
      prompt: {
        system_prompt_mode: null,
      },
      stall_detection: {
        waiting_auto_close_ms: null,
      },
      notes_mode: null,
      output_file: null,
      skills: { paths: [] },
      mandatory_rules: {
        template_sets: null,
      },
    });
  });

  it('template validates against GlobalSpecialistOverrideSchema', () => {
    const template = buildSpecialistOverrideTemplate();
    const result = GlobalSpecialistOverrideSchema.safeParse(template);
    expect(result.success).toBe(true);
  });

  it('buildGlobalUserConfigTemplate keys every name', () => {
    const template = buildGlobalUserConfigTemplate(['executor', 'debugger', 'explorer']);
    expect(Object.keys(template).sort()).toEqual(['_doc', 'debugger', 'executor', 'explorer']);
    expect(template.executor.execution.model).toBeNull();
  });

  it('schema rejects unknown override fields (strict)', () => {
    const result = GlobalSpecialistOverrideSchema.safeParse({
      execution: buildSpecialistOverrideTemplate().execution,
      beads_write_notes: null,
      skills: { paths: [] },
      rogue_field: true,
    });
    expect(result.success).toBe(false);
  });

  it('schema accepts mandatory_rules.template_sets null, [], and kebab-case arrays', () => {
    for (const value of [null, [], ['git-workflow-safe'], ['git-workflow-safe', 'per-turn-handoff-schema']]) {
      const result = GlobalSpecialistOverrideSchema.safeParse({
        ...buildSpecialistOverrideTemplate(),
        mandatory_rules: { template_sets: value },
      });
      expect(result.success).toBe(true);
    }
  });

  it('schema rejects non-kebab-case template_sets ids', () => {
    const result = GlobalSpecialistOverrideSchema.safeParse({
      ...buildSpecialistOverrideTemplate(),
      mandatory_rules: { template_sets: ['Not-Kebab', 'underscore_set'] },
    });
    expect(result.success).toBe(false);
  });

  it('schema rejects mandatory_rules.inline_rules / disable_default_globals at the global layer', () => {
    for (const bad of [
      { mandatory_rules: { template_sets: null, inline_rules: [{ id: 'x', text: 'y' }] } },
      { mandatory_rules: { template_sets: null, disable_default_globals: true } },
      { mandatory_rules: { template_sets: null, bogus: 'nope' } },
    ]) {
      const result = GlobalSpecialistOverrideSchema.safeParse({
        ...buildSpecialistOverrideTemplate(),
        ...bad,
      });
      expect(result.success).toBe(false);
    }
  });
});

describe('mergeGlobalUserConfig — idempotent merge', () => {
  const template = () => buildGlobalUserConfigTemplate(['executor', 'debugger']);

  it('seeds all specialists on first run (empty existing)', () => {
    const result = mergeGlobalUserConfig({}, template());
    expect(result.added.sort()).toEqual(['debugger', 'executor']);
    expect(result.extended).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(Object.keys(result.config).sort()).toEqual(['_doc', 'debugger', 'executor']);
  });

  it('preserves user-filled values on re-run', () => {
    const first = mergeGlobalUserConfig({}, template()).config;
    expect(mergeGlobalUserConfig(first, template()).backfilled).toEqual([]);
    first.executor.execution.model = 'anthropic/claude-opus-4-6';
    first.executor.beads_write_notes = false;

    const second = mergeGlobalUserConfig(first, template());
    expect(second.extended.sort()).toEqual(['debugger', 'executor']);
    expect(second.added).toEqual([]);
    expect(second.config.executor.execution.model).toBe('anthropic/claude-opus-4-6');
    expect(second.config.executor.beads_write_notes).toBe(false);
  });

  it('fills missing override fields without clobbering existing ones', () => {
    const partial = {
      executor: {
        execution: { model: 'anthropic/claude-opus-4-6' }, // missing most fields
      },
    };
    const result = mergeGlobalUserConfig(partial, template());
    // SPECIALISTS-4401: the merge reports which existing entries it backfilled.
    expect(result.backfilled).toEqual(['executor']);
    expect(result.config.executor.execution.model).toBe('anthropic/claude-opus-4-6');
    expect(result.config.executor.execution.fallback_model).toBeNull();
    expect(result.config.executor.execution.timeout_ms).toBeNull();
    // SPECIALISTS-4400: legacy key no longer seeded into filled entries.
    expect(result.config.executor.beads_write_notes).toBeUndefined();
    expect(result.config.executor.skills.paths).toEqual([]);
  });

  it('reports a nested-only repair in backfilled (missing execution leaves, skills present)', () => {
    // SPECIALISTS-4401 finding 5 (round 2): detection must catch repairs that
    // only fill nested leaves, not just missing top-level keys.
    const partial = {
      executor: {
        execution: {
          model: 'anthropic/claude-opus-4-6',
          fallback_model: null,
          fallback_models: null,
          stall_timeout_ms: null,
          thinking_level: null,
          extensions: {},
          // timeout_ms and max_retries intentionally absent (nested-only gap)
        },
        skills: { paths: ['x'] },
      },
    };
    const result = mergeGlobalUserConfig(partial, template());
    expect(result.backfilled).toEqual(['executor']);
    expect(result.config.executor.execution.model).toBe('anthropic/claude-opus-4-6');
    expect(result.config.executor.execution.timeout_ms).toBeNull();
    expect(result.config.executor.execution.max_retries).toBeNull();
    expect(result.config.executor.skills.paths).toEqual(['x']);
  });

  it('keeps a specialist the template no longer lists, backfilled and reported as not installed', () => {
    // Was `removed: ['debugger']`. A name with no loaded definition is not "removed" — the file is
    // shared across machines, and leaving the entry short made every later write fail validation
    // (SPECIALISTS-4448). It stays, in the full template shape, reported as not installed here.
    const first = mergeGlobalUserConfig({}, template()).config;
    const shrunkenTemplate = buildGlobalUserConfigTemplate(['executor']); // debugger not resolvable
    const result = mergeGlobalUserConfig(first, shrunkenTemplate);
    expect(result.notInstalledHere).toEqual(['debugger']);
    expect(result.removed).toEqual([]);
    expect(result.config.debugger).toBeDefined();
    expect(Object.keys(result.config.debugger.execution).sort())
      .toEqual(Object.keys(buildSpecialistOverrideTemplate().execution).sort());
  });

  it('appends newly-shipped specialists to an existing file', () => {
    const first = mergeGlobalUserConfig({}, buildGlobalUserConfigTemplate(['executor'])).config;
    const grownTemplate = buildGlobalUserConfigTemplate(['executor', 'debugger', 'explorer']);
    const result = mergeGlobalUserConfig(first, grownTemplate);
    expect(result.added.sort()).toEqual(['debugger', 'explorer']);
    expect(result.config.executor.execution.model).toBeNull();
  });
});

describe('validateGlobalUserConfig', () => {
  it('accepts a valid full config', () => {
    const valid = JSON.stringify(buildGlobalUserConfigTemplate(['executor']));
    const result = validateGlobalUserConfig(valid);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('rejects invalid JSON', () => {
    const result = validateGlobalUserConfig('{ not json');
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.path).toBe('json');
  });

  it('rejects wrong-typed override values', () => {
    const bad = JSON.stringify({
      executor: {
        execution: { model: 123 }, // number instead of string|null
        beads_write_notes: null,
        skills: { paths: [] },
      },
    });
    const result = validateGlobalUserConfig(bad);
    expect(result.valid).toBe(false);
  });
});

describe('init CLI — runGlobal() end-to-end', () => {
  let tempHome: string;
  let originalHome: string | undefined;

  beforeEach(async () => {
    tempHome = tempDir('sp-init-global-');
    originalHome = process.env.HOME;
    withHome(tempHome);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    process.env.HOME = originalHome;
    delete process.env.XDG_CONFIG_HOME;
    vi.restoreAllMocks();
    vi.resetModules();
    await rm(tempHome, { recursive: true, force: true });
  });

  it('generates ~/.config/specialists/user.json on a clean HOME', async () => {
    const { run } = await importInit();
    await run({ global: true });

    const location = getGlobalUserConfigPath();
    expect(existsSync(location.path)).toBe(true);
    expect(location.source).toBe('config-home');

    const content = await readFile(location.path, 'utf-8');
    const parsed = JSON.parse(content);
    expect(Object.keys(parsed).length).toBeGreaterThan(0);
    expect(parsed.executor).toBeDefined();
    expect(parsed.debugger).toBeDefined();
  });

  it('seeds every specialist with the full override template', async () => {
    const { run } = await importInit();
    await run({ global: true });

    const location = getGlobalUserConfigPath();
    const parsed = JSON.parse(await readFile(location.path, 'utf-8'));
    expect(parsed.executor).toEqual(buildSpecialistOverrideTemplate());
  });

  it('produces a file that validates against the global schema', async () => {
    const { run } = await importInit();
    await run({ global: true });

    const location = getGlobalUserConfigPath();
    const content = await readFile(location.path, 'utf-8');
    expect(validateGlobalUserConfig(content).valid).toBe(true);
  });

  it('is idempotent: re-run preserves user-filled values', async () => {
    const { run } = await importInit();
    await run({ global: true });

    const location = getGlobalUserConfigPath();
    let parsed = JSON.parse(await readFile(location.path, 'utf-8'));
    parsed.executor.execution.model = 'anthropic/claude-opus-4-6';
    parsed.executor.beads_write_notes = false;
    await writeFile(location.path, JSON.stringify(parsed, null, 2), 'utf-8');

    await run({ global: true });

    parsed = JSON.parse(await readFile(location.path, 'utf-8'));
    expect(parsed.executor.execution.model).toBe('anthropic/claude-opus-4-6');
    expect(parsed.executor.beads_write_notes).toBe(false);
    // other fields still defaulted
    expect(parsed.executor.execution.timeout_ms).toBeNull();
  });
});
