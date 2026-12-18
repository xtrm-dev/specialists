import { mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import {
  GLOBAL_USER_CONFIG_DOC,
  buildGlobalUserConfigTemplate,
  buildSpecialistOverrideTemplate,
  mergeGlobalUserConfig,
  readValidatedGlobalUserConfig,
  validateGlobalUserConfig,
  writeGlobalUserConfig,
  type GlobalUserConfigPath,
} from '../../../src/specialist/global-config.js';
import { tempDir } from '../../utils/temp-dir.js';

describe('global specialist override config', () => {
  it('buildGlobalUserConfigTemplate includes upgrade-note doc sentinel', () => {
    expect(buildGlobalUserConfigTemplate(['demo'])._doc).toBe(GLOBAL_USER_CONFIG_DOC);
  });

  it('buildSpecialistOverrideTemplate includes nested execution and prompt defaults', () => {
    expect(buildSpecialistOverrideTemplate()).toEqual({
      execution: {
        model: null,
        fallback_model: null,
        fallback_models: null,
        timeout_ms: null,
        stall_timeout_ms: null,
        interactive: null,
        thinking_level: null,
        lease_waiver: null,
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

  it('validates pre-extension user.json without nested execution or prompt keys', () => {
    const existing = {
      demo: {
        execution: {
          model: 'global/glm-5.1',
          fallback_model: null,
          timeout_ms: null,
          stall_timeout_ms: null,
          thinking_level: null,
          max_retries: null,
        },
        beads_write_notes: false,
        skills: { paths: [] },
      },
    };

    expect(validateGlobalUserConfig(JSON.stringify(existing))).toEqual({ valid: true, errors: [] });
  });

  it('mergeGlobalUserConfig backfills an entry whose definition is not resolvable here', () => {
    // The file is shared across machines, so a name this machine cannot resolve is not "removed":
    // it is an entry with no definition here. Leaving it short made every sp edit --global write
    // fail the whole-file validation (SPECIALISTS-4448).
    const existing = { 'frontend-auditor': { execution: { timeout_ms: 900_000 } } };
    const result = mergeGlobalUserConfig(existing, buildGlobalUserConfigTemplate(['demo']));

    expect(result.notInstalledHere).toEqual(['frontend-auditor']);
    expect(result.removed).toEqual([]);
    const merged = result.config['frontend-auditor'] as Record<string, unknown>;
    const execution = merged.execution as Record<string, unknown>;
    // Every template field is present, and the one value the operator set survives.
    expect(execution.timeout_ms).toBe(900_000);
    expect(Object.keys(execution).sort()).toEqual(Object.keys(buildSpecialistOverrideTemplate().execution).sort());
    // SPECIALISTS-4400: the legacy key is no longer seeded; absence validates.
    expect(merged.beads_write_notes).toBeUndefined();
    expect(merged.skills).toEqual({ paths: [] });
    expect(validateGlobalUserConfig(JSON.stringify(result.config)).valid).toBe(true);
  });

  it('mergeGlobalUserConfig keeps the reserved route block verbatim and never backfills it', () => {
    const existing = { claude_bridge: { enabled: true, specialists: ['demo'] } };
    const result = mergeGlobalUserConfig(existing, buildGlobalUserConfigTemplate(['demo']));
    expect(result.config.claude_bridge).toEqual({ enabled: true, specialists: ['demo'] });
    expect(result.notInstalledHere).toEqual([]);
  });

  it('mergeGlobalUserConfig extends pre-extension user.json without clobbering values', () => {
    const existing = {
      demo: {
        execution: {
          model: 'global/glm-5.1',
          fallback_model: null,
          timeout_ms: null,
          stall_timeout_ms: null,
          thinking_level: null,
          max_retries: null,
          extensions: {
            'npm:@jaggerxtrm/pi-service-knowledge@1.0.0': true,
          },
        },
        beads_write_notes: false,
        skills: { paths: ['/custom'] },
      },
    };
    const template = { demo: buildSpecialistOverrideTemplate() };

    const result = mergeGlobalUserConfig(existing, template);

    expect(result.config.demo).toEqual({
      execution: {
        model: 'global/glm-5.1',
        fallback_model: null,
        fallback_models: null,
        timeout_ms: null,
        stall_timeout_ms: null,
        interactive: null,
        thinking_level: null,
        lease_waiver: null,
        max_retries: null,
        prompt_limit_bytes: null,
        stdout_limit_bytes: null,
        extensions: {
          'npm:@jaggerxtrm/pi-service-knowledge@1.0.0': true,
          gitnexus: null,
        },
      },
      prompt: {
        system_prompt_mode: null,
      },
      stall_detection: {
        waiting_auto_close_ms: null,
      },
      beads_write_notes: false,
      notes_mode: null,
      output_file: null,
      skills: { paths: ['/custom'] },
      mandatory_rules: {
        template_sets: null,
      },
    });
    expect(result.extended).toEqual(['demo']);
  });

  it('validateGlobalUserConfig accepts _doc plus normal specialist entries', () => {
    const valid = {
      _doc: GLOBAL_USER_CONFIG_DOC,
      executor: buildSpecialistOverrideTemplate(),
    };

    expect(validateGlobalUserConfig(JSON.stringify(valid))).toEqual({ valid: true, errors: [] });
  });

  it('validateGlobalUserConfig accepts arbitrary underscore-prefixed metadata keys', () => {
    const valid = {
      _doc: GLOBAL_USER_CONFIG_DOC,
      _comment: 'operator note',
      _phase4: { owner: 'unitAI-gp7nq.5' },
      executor: buildSpecialistOverrideTemplate(),
    };

    expect(validateGlobalUserConfig(JSON.stringify(valid))).toEqual({ valid: true, errors: [] });
  });

  it('mergeGlobalUserConfig ignores underscore-prefixed metadata when computing removed specialists', () => {
    const result = mergeGlobalUserConfig(
      {
        _doc: GLOBAL_USER_CONFIG_DOC,
        _comment: 'operator note',
        executor: buildSpecialistOverrideTemplate(),
      },
      { executor: buildSpecialistOverrideTemplate() },
    );

    expect(result.config._doc).toBe(GLOBAL_USER_CONFIG_DOC);
    expect((result.config as Record<string, unknown>)._comment).toBeUndefined();
    expect(result.removed).toEqual([]);
  });

  it('mergeGlobalUserConfig preserves _doc and excludes it from removed specialists', () => {
    const result = mergeGlobalUserConfig(
      {
        _doc: GLOBAL_USER_CONFIG_DOC,
        executor: buildSpecialistOverrideTemplate(),
      },
      { executor: buildSpecialistOverrideTemplate() },
    );

    expect(result.config._doc).toBe(GLOBAL_USER_CONFIG_DOC);
    expect(result.removed).toEqual([]);
  });

  it('mergeGlobalUserConfig adds _doc to existing configs without clobbering values', () => {
    const result = mergeGlobalUserConfig(
      { executor: buildSpecialistOverrideTemplate() },
      { executor: buildSpecialistOverrideTemplate() },
    );

    expect(result.config._doc).toBe(GLOBAL_USER_CONFIG_DOC);
    expect(result.removed).toEqual([]);
  });

  it('validateGlobalUserConfig accepts top-level notes_mode and output_file', () => {
    const valid = {
      demo: {
        execution: {
          model: 'global/glm-5.1',
          fallback_model: null,
          timeout_ms: null,
          stall_timeout_ms: null,
          thinking_level: null,
          max_retries: null,
        },
        beads_write_notes: false,
        skills: { paths: [] },
        notes_mode: 'final-only',
        output_file: '/tmp/x.md',
      },
    };

    expect(validateGlobalUserConfig(JSON.stringify(valid))).toEqual({ valid: true, errors: [] });
  });

  it('validateGlobalUserConfig accepts mandatory_rules.template_sets null, [], and kebab arrays', () => {
    for (const value of [null, [], ['git-workflow-safe'], ['git-workflow-safe', 'code-quality-defaults']]) {
      const valid = {
        demo: {
          ...buildSpecialistOverrideTemplate(),
          mandatory_rules: { template_sets: value },
        },
      };
      expect(validateGlobalUserConfig(JSON.stringify(valid))).toEqual({ valid: true, errors: [] });
    }
  });

  it('validateGlobalUserConfig rejects non-kebab-case template_sets ids with path', () => {
    const invalid = {
      demo: {
        ...buildSpecialistOverrideTemplate(),
        mandatory_rules: { template_sets: ['Bad_Id'] },
      },
    };
    const result = validateGlobalUserConfig(JSON.stringify(invalid));
    expect(result.valid).toBe(false);
    expect(result.errors.some(error => error.path.startsWith('demo.mandatory_rules.template_sets'))).toBe(true);
  });

  it('validateGlobalUserConfig rejects mandatory_rules.inline_rules and disable_default_globals globally', () => {
    for (const badRules of [
      { template_sets: null, inline_rules: [{ id: 'x', text: 'y' }] },
      { template_sets: null, disable_default_globals: true },
      { template_sets: null, bogus: 'nope' },
    ]) {
      const invalid = {
        demo: {
          ...buildSpecialistOverrideTemplate(),
          mandatory_rules: badRules,
        },
      };
      const result = validateGlobalUserConfig(JSON.stringify(invalid));
      expect(result.valid).toBe(false);
      expect(result.errors.some(error => error.path.startsWith('demo.mandatory_rules.'))).toBe(true);
    }
  });

  it('validateGlobalUserConfig accepts execution.interactive and stall_detection.waiting_auto_close_ms', () => {
    const valid = {
      demo: {
        execution: {
          model: 'global/glm-5.1',
          fallback_model: null,
          timeout_ms: null,
          stall_timeout_ms: null,
          interactive: true,
          thinking_level: null,
          max_retries: null,
        },
        stall_detection: {
          waiting_auto_close_ms: 3600000,
        },
        beads_write_notes: false,
        skills: { paths: [] },
      },
    };

    expect(validateGlobalUserConfig(JSON.stringify(valid))).toEqual({ valid: true, errors: [] });
  });

  it('validateGlobalUserConfig rejects unknown prompt sub-keys with path', () => {
    const invalid = {
      demo: {
        ...buildSpecialistOverrideTemplate(),
        prompt: { system_prompt_mode: null, bogus: 'nope' },
      },
    };

    const result = validateGlobalUserConfig(JSON.stringify(invalid));

    expect(result.valid).toBe(false);
    expect(result.errors.some(error => error.path === 'demo.prompt.bogus')).toBe(true);
  });

  it('validateGlobalUserConfig accepts arbitrary execution.extensions source keys', () => {
    const valid = {
      demo: {
        ...buildSpecialistOverrideTemplate(),
        execution: {
          ...buildSpecialistOverrideTemplate().execution,
          extensions: {
            serena: null,
            gitnexus: null,
            'npm:@jaggerxtrm/pi-service-knowledge@1.0.0': true,
            './local-extension': false,
          },
        },
      },
    };

    expect(validateGlobalUserConfig(JSON.stringify(valid))).toEqual({ valid: true, errors: [] });
  });

  it('validates the complete global overrides guide example', () => {
    const markdown = readFileSync('docs/overrides-guide.md', 'utf8');
    const match = markdown.match(
      /## Complete example \(validates against `GlobalUserConfigSchema`\)[\s\S]*?```json\n([\s\S]*?)\n```/,
    );

    expect(match).not.toBeNull();

    const example = match?.[1] ?? '';
    expect(validateGlobalUserConfig(example)).toEqual({ valid: true, errors: [] });
  });
});

describe('readValidatedGlobalUserConfig — shared fail-safe read (unitAI-klo6k)', () => {
  let dir: string;

  beforeEach(() => {
    dir = tempDir('sp-global-validated-');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function locationFor(name: string): GlobalUserConfigPath {
    return { path: join(dir, name), source: 'xdg', exists: false };
  }

  it('returns config for a valid global file', () => {
    const location = locationFor('user.json');
    const valid = { demo: buildSpecialistOverrideTemplate() };
    writeGlobalUserConfig(location, valid);
    location.exists = true;

    const result = readValidatedGlobalUserConfig(location);
    expect(result.config?.demo).toBeDefined();
    expect(result.invalidReason).toBeNull();
  });

  it('returns null config with reason for broken JSON instead of throwing', () => {
    const location = locationFor('user.json');
    writeFileSync(location.path, '{ broken json', 'utf-8');
    location.exists = true;

    const result = readValidatedGlobalUserConfig(location);
    expect(result.config).toBeNull();
    expect(result.invalidReason).toContain('failed validation');
    expect(result.invalidReason).toContain('JSON');
  });

  it('returns null config with reason for schema-invalid content (blocked/sparse)', () => {
    const location = locationFor('user.json');
    writeFileSync(location.path, JSON.stringify({ demo: { mandatory_rules: { template_sets: ['Bad_Id'] } } }), 'utf-8');
    location.exists = true;

    const result = readValidatedGlobalUserConfig(location);
    expect(result.config).toBeNull();
    expect(result.invalidReason).toContain('failed validation');
    expect(result.invalidReason).toContain('template_sets');
  });

  it('returns absent state when the file does not exist', () => {
    const result = readValidatedGlobalUserConfig(locationFor('missing.json'));
    expect(result.config).toBeNull();
    expect(result.invalidReason).toBeNull();
  });
});

describe('writeGlobalUserConfig — atomic-write semantics (unitAI-ctb4u.17)', () => {
  let dir: string;

  beforeEach(() => {
    dir = tempDir('sp-global-config-');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function locationFor(name: string): GlobalUserConfigPath {
    return { path: join(dir, name), source: 'xdg', exists: false };
  }

  it('persists the JSON payload with trailing newline (default success path)', () => {
    const location = locationFor('user.json');
    writeGlobalUserConfig(location, { demo: buildSpecialistOverrideTemplate() });
    const raw = readFileSync(location.path, 'utf-8');
    expect(raw.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(Object.keys(parsed)).toContain('demo');
  });

  it('overwrites an existing file atomically with no .tmp file left behind', () => {
    const location = locationFor('user.json');
    writeFileSync(location.path, '{"demo":{"execution":{"model":"old/model"}}}\n', 'utf-8');
    writeGlobalUserConfig(location, { demo: buildSpecialistOverrideTemplate() });
    const after = JSON.parse(readFileSync(location.path, 'utf-8')) as Record<string, { execution: { model: unknown } }>;
    expect(after.demo!.execution.model).toBeNull();
    const leakedTmps = readdirSync(dir).filter((name) => name.startsWith('user.json.tmp.'));
    expect(leakedTmps).toEqual([]);
  });

  it('preserves prior dest if rename fails after successful tmp-write (regression: no partial overwrite)', () => {
    // Place a directory at location.path so renameSync(tmpFile, location.path)
    // throws EISDIR — exercises the post-tmp-success / pre-dest-replaced
    // failure window. The pre-fix path would have left dest in an
    // indeterminate state; the atomic path preserves dest + cleans up tmp.
    const dirLocation = locationFor('dir-as-dest');
    mkdirSync(dirLocation.path);
    writeFileSync(join(dirLocation.path, 'sentinel.txt'), 'preserved\n', 'utf-8');
    expect(() => writeGlobalUserConfig(dirLocation, { demo: buildSpecialistOverrideTemplate() })).toThrow();
    // Sentinel file inside the dir survived: rename never clobbered it.
    expect(readFileSync(join(dirLocation.path, 'sentinel.txt'), 'utf-8')).toBe('preserved\n');
    // No leaked tmp file in the parent dir (cleanup ran in catch).
    const leakedTmps = readdirSync(dir).filter((name) => name.startsWith('dir-as-dest.tmp.'));
    expect(leakedTmps).toEqual([]);
  });
});

describe('beads_write_notes optionality (SPECIALISTS-4400)', () => {
  const fullExecution = {
    model: 'anthropic/claude-opus-4-6',
    fallback_model: null,
    fallback_models: null,
    timeout_ms: null,
    stall_timeout_ms: null,
    thinking_level: null,
    max_retries: null,
  };
  const incompleteNames = [
    'frontend-auditor', 'frontend-brandkit', 'frontend-designer', 'frontend-image-coder',
    'frontend-imagegen-mobile', 'frontend-imagegen-web', 'frontend-redesigner', 'frontend-stitch',
    'mcp-audit', 'pr-reviewer', 'sre-change-forensics', 'sre-coordinator',
    'sre-host-forensics', 'sre-observability-forensics',
  ];

  it('an entry omitting beads_write_notes validates, and one carrying it still does', () => {
    const omitted = { demo: { execution: fullExecution, skills: { paths: [] } } };
    expect(validateGlobalUserConfig(JSON.stringify(omitted))).toEqual({ valid: true, errors: [] });
    const carried = { demo: { execution: fullExecution, beads_write_notes: null, skills: { paths: [] } } };
    expect(validateGlobalUserConfig(JSON.stringify(carried))).toEqual({ valid: true, errors: [] });
    const carriedFalse = { demo: { execution: fullExecution, beads_write_notes: false, skills: { paths: [] } } };
    expect(validateGlobalUserConfig(JSON.stringify(carriedFalse))).toEqual({ valid: true, errors: [] });
  });

  it('the 14 incomplete-shaped entries now fail only on the five remaining required fields', () => {
    const doc = Object.fromEntries(incompleteNames.map(name => [name, {
      execution: { model: 'm', fallback_model: null, fallback_models: null, extensions: {} },
    }]));
    const result = validateGlobalUserConfig(JSON.stringify(doc));
    expect(result.valid).toBe(false);
    const paths = result.errors.map(e => e.path);
    // The legacy key is gone from the failure surface entirely...
    expect(paths.some(path => path.includes('beads_write_notes'))).toBe(false);
    // ...and every remaining error is one of the five measured fields, on all 14 entries.
    const leaves = new Set(paths.map(path => path.split('.').slice(1).join('.')));
    expect([...leaves].sort()).toEqual([
      'execution.max_retries',
      'execution.stall_timeout_ms',
      'execution.thinking_level',
      'execution.timeout_ms',
      'skills',
    ]);
    for (const name of incompleteNames) {
      expect(paths.filter(path => path.startsWith(`${name}.`))).toHaveLength(5);
    }
  });

  it('the template no longer seeds the legacy key', () => {
    expect('beads_write_notes' in buildSpecialistOverrideTemplate()).toBe(false);
  });
});
