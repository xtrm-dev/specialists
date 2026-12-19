import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { buildSpecialistOverrideTemplate } from '../../../src/specialist/global-config.js';
import { tempDir } from '../../utils/temp-dir.js';

/**
 * SPECIALISTS-4401 completeness contract, exercised through the real CLI in a
 * disposable HOME: machine-readable envelope on stdout (never conditional on
 * success), leaf-path missing/required manifests derived from the schema,
 * strict unknown keys vs specialist passthrough keys.
 */
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CLI_ENTRY = join(REPO_ROOT, 'src', 'index.ts');

function runValidate(home: string, args: string[]) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home };
  delete env.XDG_CONFIG_HOME;
  delete env.PI_NPM_GLOBAL_DIR;
  const res = spawnSync(process.execPath, [CLI_ENTRY, 'validate', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env,
    timeout: 120_000,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function writeUserJson(home: string, doc: Record<string, unknown>): string {
  const dir = join(home, '.config', 'specialists');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'user.json');
  writeFileSync(path, JSON.stringify(doc, null, 2));
  return path;
}

const incompleteEntry = {
  execution: { model: 'm1', fallback_model: null, fallback_models: null, extensions: {} },
  rogue_field: true,
};

describe('validate completeness (SPECIALISTS-4401)', () => {
  it('--layer override --all --json: golden envelope, five missing leaves, unknown key, exit 1', () => {
    const home = tempDir('validate-completeness-');
    const complete = buildSpecialistOverrideTemplate();
    const userPath = writeUserJson(home, {
      _doc: 'fixture',
      claude_bridge: { enabled: false },
      alpha: complete,
      'pr-reviewer': incompleteEntry,
    });

    const { status, stdout } = runValidate(home, ['--layer', 'override', '--all', '--json']);
    expect(status).toBe(1);
    // stdout purity: no ANSI, exactly one JSON document.
    expect(stdout).not.toContain('\x1b');
    const doc = JSON.parse(stdout);
    expect(doc.schema).toBe('xtrm.specialists.completeness.v1');
    expect(doc.ok).toBe(false);
    expect(doc.valid).toBe(false);
    expect(doc.file).toBe(realpathSync(userPath));
    expect(doc.source).toBe('global/override');
    expect(doc.entries).toHaveLength(2);

    const alpha = doc.entries.find((e: any) => e.name === 'alpha');
    expect(alpha).toMatchObject({ layer: 'override', valid: true, missing: [], unknown: [], passthrough: [] });
    expect(alpha.file).toBe(realpathSync(userPath));

    const reviewer = doc.entries.find((e: any) => e.name === 'pr-reviewer');
    expect(reviewer.valid).toBe(false);
    expect([...reviewer.missing].sort()).toEqual([
      'execution.max_retries',
      'execution.stall_timeout_ms',
      'execution.thinking_level',
      'execution.timeout_ms',
      'skills.paths',
    ]);
    // Required manifest: 7 leaves post-4400, derived from the schema.
    expect(reviewer.required).toHaveLength(7);
    expect(reviewer.required).toContain('skills.paths');
    expect(reviewer.required).not.toContain('beads_write_notes');
    expect(reviewer.unknown).toEqual(['rogue_field']);
    expect(reviewer.passthrough).toEqual([]);
  });


  // Round-2 regression pins (seq-10 finding 1): a missing, malformed, or
  // existing-but-empty override file must never read as a valid empty layer.
  it('--all on a missing override file: ok=false with a file error, exit 1', () => {
    const home = tempDir('validate-completeness-missing-');
    const { status, stdout } = runValidate(home, ['--all', '--layer', 'override', '--json']);
    expect(status).toBe(1);
    expect(stdout).not.toContain('\x1b');
    const doc = JSON.parse(stdout);
    expect(doc.schema).toBe('xtrm.specialists.completeness.v1');
    expect(doc.ok).toBe(false);
    expect(doc.entries).toEqual([]);
    expect(doc.errors).toHaveLength(1);
    expect(doc.errors[0].path).toBe('file');
    expect(doc.file).toBe(join(home, '.config', 'specialists', 'user.json'));
  });

  it('--all on a malformed override file: ok=false with a file error, exit 1', () => {
    const home = tempDir('validate-completeness-malformed-');
    const path = join(home, '.config', 'specialists', 'user.json');
    mkdirSync(join(home, '.config', 'specialists'), { recursive: true });
    writeFileSync(path, '{not json');
    const { status, stdout } = runValidate(home, ['--all', '--layer', 'override', '--json']);
    expect(status).toBe(1);
    const doc = JSON.parse(stdout);
    expect(doc.ok).toBe(false);
    expect(doc.entries).toEqual([]);
    expect(doc.errors[0].path).toBe('file');
  });

  it('--all on an existing-but-empty override file: ok=false (empty layer is not valid), exit 1', () => {
    const home = tempDir('validate-completeness-empty-');
    writeUserJson(home, {});
    const { status, stdout } = runValidate(home, ['--all', '--layer', 'override', '--json']);
    expect(status).toBe(1);
    const doc = JSON.parse(stdout);
    expect(doc.ok).toBe(false);
    expect(doc.entries).toEqual([]);
    expect(doc.errors[0].path).toBe('file');
    expect(doc.errors[0].message).toContain('No specialist entries');
  });

  it('exit 0 with the same envelope when the whole layer is valid', () => {
    const home = tempDir('validate-completeness-ok-');
    writeUserJson(home, { alpha: buildSpecialistOverrideTemplate() });
    const { status, stdout } = runValidate(home, ['--layer', 'override', '--all', '--json']);
    expect(status).toBe(0);
    const doc = JSON.parse(stdout);
    expect(doc.ok).toBe(true);
    expect(doc.entries).toHaveLength(1);
    expect(doc.entries[0].valid).toBe(true);
  });

  it('single-entry override mode keeps legacy keys and additively carries the envelope', () => {
    const home = tempDir('validate-completeness-one-');
    writeUserJson(home, { 'pr-reviewer': incompleteEntry });
    const { status, stdout } = runValidate(home, ['pr-reviewer', '--layer', 'override', '--json']);
    expect(status).toBe(1);
    const doc = JSON.parse(stdout);
    expect(doc.schema).toBe('xtrm.specialists.completeness.v1');
    expect(doc.valid).toBe(false);
    expect(doc.errors.length).toBeGreaterThan(0);
    expect(doc.entries).toHaveLength(1);
    expect(doc.entries[0].name).toBe('pr-reviewer');

    const missing = runValidate(home, ['nope', '--layer', 'override', '--json']);
    expect(missing.status).toBe(1);
    const missingDoc = JSON.parse(missing.stdout);
    expect(missingDoc.ok).toBe(false);
    expect(missingDoc.entries).toEqual([]);
  });

  it('--layer specialist: extra keys land in passthrough, never unknown; JSON emitted on failure too', () => {
    const home = tempDir('validate-completeness-spec-');
    const specPath = join(home, 'demo.specialist.json');
    writeFileSync(specPath, JSON.stringify({
      surprise_top_level: true,
      specialist: {
        metadata: { name: 'demo', version: '1.0.0', description: 'demo', category: 'test' },
        execution: { model: 'anthropic/model', permission_required: 'READ_ONLY', interactive: false, requires_worktree: false },
        prompt: { task_template: 'Do $prompt' },
        another_surprise: 1,
      },
    }));

    const okRun = runValidate(home, [specPath, '--layer', 'specialist', '--json']);
    expect(okRun.status).toBe(0);
    const okDoc = JSON.parse(okRun.stdout);
    expect(okDoc.schema).toBe('xtrm.specialists.completeness.v1');
    expect(okDoc.entries).toHaveLength(1);
    expect(okDoc.entries[0].layer).toBe('specialist');
    expect(okDoc.entries[0].file).toBe(realpathSync(specPath));
    expect(okDoc.entries[0].valid).toBe(true);
    expect(okDoc.entries[0].unknown).toEqual([]);
    expect(okDoc.entries[0].passthrough).toContain('surprise_top_level');
    expect(okDoc.entries[0].passthrough).toContain('specialist.another_surprise');
    expect(okDoc.entries[0].required.length).toBeGreaterThan(0);

    // Failure still emits the envelope on stdout (never only on success).
    writeFileSync(specPath, JSON.stringify({ specialist: { metadata: { version: '1.0.0' } } }));
    const badRun = runValidate(home, [specPath, '--layer', 'specialist', '--json']);
    expect(badRun.status).toBe(1);
    const badDoc = JSON.parse(badRun.stdout);
    expect(badDoc.ok).toBe(false);
    expect(badDoc.entries[0].valid).toBe(false);
    expect(badDoc.entries[0].missing.length).toBeGreaterThan(0);
  });

  it('disposable-HOME write path: completing one entry from the report unblocks scalar, null-reset, and array writes', () => {
    const home = tempDir('validate-completeness-repair-');
    const userPath = writeUserJson(home, {
      solo: { execution: { model: 'm1', fallback_model: null, fallback_models: null, extensions: {} } },
    });
    // Complete exactly the leaves the report names (null = inherit, [] = no skill paths).
    const before = runValidate(home, ['solo', '--layer', 'override', '--json']);
    expect(before.status).toBe(1);
    const missing = JSON.parse(before.stdout).entries[0].missing as string[];
    expect(missing).toContain('skills.paths');
    const doc = JSON.parse(require('node:fs').readFileSync(userPath, 'utf8')) as any;
    doc.solo.execution.timeout_ms = null;
    doc.solo.execution.stall_timeout_ms = null;
    doc.solo.execution.thinking_level = null;
    doc.solo.execution.max_retries = null;
    doc.solo.skills = { paths: [] };
    writeFileSync(userPath, JSON.stringify(doc, null, 2));

    const env: Record<string, string | undefined> = { ...process.env, HOME: home };
    delete env.XDG_CONFIG_HOME;
    const edit = (args: string[]) => spawnSync(process.execPath, [CLI_ENTRY, 'edit', ...args], { cwd: REPO_ROOT, encoding: 'utf8', env, timeout: 120_000 });
    // Scalar set.
    expect(edit(['--global', '--set', 'solo.execution.model', 'anthropic/claude-opus-4-6']).status).toBe(0);
    // Null reset.
    expect(edit(['--global', '--set', 'solo.execution.timeout_ms', 'null']).status).toBe(0);
    // Whole-array set.
    expect(edit(['--global', '--set', 'solo.execution.fallback_models', '["anthropic/claude-sonnet-4-6"]']).status).toBe(0);
    const after = runValidate(home, ['solo', '--layer', 'override', '--json']);
    expect(after.status).toBe(0);
    expect(JSON.parse(after.stdout).entries[0].valid).toBe(true);
  });
});
