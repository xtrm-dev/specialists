import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rm, readFile, mkdir, writeFile, readdir } from 'node:fs/promises';
import { existsSync, lstatSync, readlinkSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { InitOptions } from '../../../src/cli/init.js';
import { tempDir as createTempDir } from '../../utils/temp-dir.js';
async function importInitModule() {
  return import('../../../src/cli/init.js');
}
async function setupXtrmStructure(cwd: string) {
  const { mkdirSync, symlinkSync, existsSync: exists } = await import('node:fs');
  mkdirSync(join(cwd, '.xtrm', 'skills', 'active'), { recursive: true });
  mkdirSync(join(cwd, '.xtrm', 'skills', 'default'), { recursive: true });
  mkdirSync(join(cwd, '.xtrm', 'hooks'), { recursive: true });
  mkdirSync(join(cwd, '.claude'), { recursive: true });
  mkdirSync(join(cwd, '.pi'), { recursive: true });
  if (!exists(join(cwd, '.claude', 'skills'))) {
    symlinkSync(join(cwd, '.xtrm', 'skills', 'active'), join(cwd, '.claude', 'skills'));
  }
  if (!exists(join(cwd, '.pi', 'skills'))) {
    symlinkSync(join(cwd, '.xtrm', 'skills', 'active'), join(cwd, '.pi', 'skills'));
  }
}
async function runInit(cwd: string, opts: InitOptions = {}) {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  delete process.env.SPECIALISTS_TMUX_SESSION;
  delete process.env.SPECIALISTS_JOB_ID;
  delete process.env.PI_SESSION_ID;
  delete process.env.PI_RPC_SOCKET;
  vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  await setupXtrmStructure(cwd);
  const { run } = await importInitModule();
  await run({ noXtrmCheck: true, ...opts });
}
describe('init CLI — run()', () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = createTempDir('specialists-init-test-');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });
  it('creates .specialists/ directory structure', async () => {
    await runInit(tempDir);
    expect(existsSync(join(tempDir, '.specialists'))).toBe(true);
    expect(existsSync(join(tempDir, '.specialists', 'default'))).toBe(true);
    expect(existsSync(join(tempDir, '.specialists', 'user'))).toBe(true);
  });
  it('creates AGENTS.md with Specialists section when file does not exist', async () => {
    await runInit(tempDir);
    const content = await readFile(join(tempDir, 'AGENTS.md'), 'utf-8');
    expect(content).toContain('## Specialists');
    expect(content).toContain('Substrate owns durable work');
    expect(content).toContain('specialist_dispatch(issue_ref=...)');
    expect(content).toContain('settlement/PASS/commit is not Issue Closure');
    expect(content).not.toContain('Create/claim bead issue');
  });
  it('appends Specialists section to existing AGENTS.md without marker', async () => {
    const existing = '# My Project\n\nSome existing content.\n';
    await writeFile(join(tempDir, 'AGENTS.md'), existing, 'utf-8');
    await runInit(tempDir);
    const content = await readFile(join(tempDir, 'AGENTS.md'), 'utf-8');
    expect(content).toContain('# My Project');
    expect(content).toContain('## Specialists');
  });
  it('does not duplicate Specialists section on second run', async () => {
    await runInit(tempDir);
    await runInit(tempDir);
    const content = await readFile(join(tempDir, 'AGENTS.md'), 'utf-8');
    const count = (content.match(/## Specialists/g) ?? []).length;
    expect(count).toBe(1);
  });
  it('refreshes an existing ## Specialists section without duplicating it or touching other content', async () => {
    const existing = '# Project\n\nIntro text.\n\n## Specialists\n\nOld text.\n\n## Other\n\nKeep me.\n';
    await writeFile(join(tempDir, 'AGENTS.md'), existing, 'utf-8');
    await runInit(tempDir);
    const content = await readFile(join(tempDir, 'AGENTS.md'), 'utf-8');
    expect(content).toContain('Intro text.');
    expect(content).toContain('## Other\n\nKeep me.');
    expect((content.match(/## Specialists/g) ?? []).length).toBe(1);
  });
  it('creates project .mcp.json with specialists registration', async () => {
    await runInit(tempDir);
    const content = JSON.parse(await readFile(join(tempDir, '.mcp.json'), 'utf-8'));
    expect(content).toEqual({
      mcpServers: {
        specialists: {
          command: 'specialists',
          args: [],
        },
      },
    });
  });
  it('preserves existing MCP servers when registering specialists', async () => {
    await writeFile(join(tempDir, '.mcp.json'), JSON.stringify({
      mcpServers: {
        other: { command: 'other-server', args: ['--json'] },
      },
    }, null, 2));
    await runInit(tempDir);
    const content = JSON.parse(await readFile(join(tempDir, '.mcp.json'), 'utf-8'));
    expect(content.mcpServers.other).toEqual({ command: 'other-server', args: ['--json'] });
    expect(content.mcpServers.specialists).toEqual({ command: 'specialists', args: [] });
  });
  it('does not rewrite specialists MCP config on second run', async () => {
    await runInit(tempDir);
    const first = await readFile(join(tempDir, '.mcp.json'), 'utf-8');
    await runInit(tempDir);
    const second = await readFile(join(tempDir, '.mcp.json'), 'utf-8');
    expect(second).toBe(first);
  });
  it('does NOT copy canonical specialists without --sync-defaults', async () => {
    await runInit(tempDir);
    const specialistsDir = join(tempDir, '.specialists', 'default');
    const files = await readdir(specialistsDir).catch(() => []);
    const yamlFiles = files.filter(f => f.endsWith('.specialist.json'));
    expect(yamlFiles.length).toBe(0);
  });
  it('copies canonical specialists and mandatory-rules to .specialists/default/ when --sync-defaults (node presets retired, SPECIALISTS-4391)', async () => {
    await runInit(tempDir, { syncDefaults: true });

    const specialistsDir = join(tempDir, '.specialists', 'default');
    const specialistFiles = await readdir(specialistsDir).catch(() => []);
    const yamlFiles = specialistFiles.filter(f => f.endsWith('.specialist.json'));

    const mandatoryRulesDir = join(tempDir, '.specialists', 'default', 'mandatory-rules');
    const mandatoryRuleFiles = await readdir(mandatoryRulesDir).catch(() => []);

    const nodesDir = join(tempDir, '.specialists', 'default', 'nodes');
    const nodeFiles = await readdir(nodesDir).catch(() => []);

    expect(yamlFiles.length).toBeGreaterThan(0);
    expect(yamlFiles).toContain('debugger.specialist.json');
    expect(yamlFiles).toContain('explorer.specialist.json');
    expect(yamlFiles).toContain('overthinker.specialist.json');
    expect(mandatoryRuleFiles).toContain('core-session-boundary.md');
    expect(mandatoryRuleFiles).toContain('git-workflow-safe.md');
    expect(nodeFiles).not.toContain('research.node.json'); // canonical node presets retired (SPECIALISTS-4391)
  });
  it('migrates legacy nested specialists directories to flattened layout', async () => {
    const legacyDefaultDir = join(tempDir, '.specialists', 'default', 'specialists');
    const legacyUserDir = join(tempDir, '.specialists', 'user', 'specialists');
    await mkdir(legacyDefaultDir, { recursive: true });
    await mkdir(legacyUserDir, { recursive: true });
    const legacyDefaultPath = join(legacyDefaultDir, 'legacy-default.specialist.json');
    const legacyUserPath = join(legacyUserDir, 'legacy-user.specialist.json');
    await writeFile(legacyDefaultPath, `specialist:\n  metadata:\n    name: legacy-default\n    version: 1.0.0\n    description: legacy\n    category: test\n  execution:\n    model: test-model\n  prompt:\n    task_template: test\n`);
    await writeFile(legacyUserPath, `specialist:\n  metadata:\n    name: legacy-user\n    version: 1.0.0\n    description: legacy\n    category: test\n  execution:\n    model: test-model\n  prompt:\n    task_template: test\n`);
    // default migration only runs with --sync-defaults; user migration always runs
    await runInit(tempDir, { syncDefaults: true });
    expect(existsSync(join(tempDir, '.specialists', 'default', 'legacy-default.specialist.json'))).toBe(true);
    expect(existsSync(join(tempDir, '.specialists', 'user', 'legacy-user.specialist.json'))).toBe(true);
    expect(existsSync(legacyDefaultPath)).toBe(false);
    expect(existsSync(legacyUserPath)).toBe(false);
  });
  it('re-syncs existing canonical specialist files when --sync-defaults', async () => {
    const specialistsDir = join(tempDir, '.specialists', 'default');
    await mkdir(specialistsDir, { recursive: true });
    const staleContent = `specialist:
  metadata:
    name: debugger
    version: 99.0.0
    description: "Stale debugger"
    category: test
  execution:
    model: test-model
  prompt:
    task_template: "stale"
`;
    await writeFile(join(specialistsDir, 'debugger.specialist.json'), staleContent, 'utf-8');

    await runInit(tempDir, { syncDefaults: true });

    const content = await readFile(join(specialistsDir, 'debugger.specialist.json'), 'utf-8');
    expect(content).not.toContain('99.0.0');
    expect(content).not.toContain('Stale debugger');
    expect(content).toContain('"name": "debugger"');
  });

  it('re-syncs existing canonical mandatory-rules files when --sync-defaults (retired node presets are not re-synced)', async () => {
    const mandatoryRulesDir = join(tempDir, '.specialists', 'default', 'mandatory-rules');
    const nodesDir = join(tempDir, '.specialists', 'default', 'nodes');
    await mkdir(mandatoryRulesDir, { recursive: true });
    await mkdir(nodesDir, { recursive: true });
    await writeFile(join(mandatoryRulesDir, 'core-session-boundary.md'), 'stale rule', 'utf-8');
    await writeFile(join(nodesDir, 'research.node.json'), '{"stale":true}', 'utf-8');

    await runInit(tempDir, { syncDefaults: true });

    const ruleContent = await readFile(join(mandatoryRulesDir, 'core-session-boundary.md'), 'utf-8');
    const nodeContent = await readFile(join(nodesDir, 'research.node.json'), 'utf-8');
    expect(ruleContent).not.toContain('stale rule');
    expect(ruleContent).toContain('core-session-boundary');
    // Canonical node presets were retired (SPECIALISTS-4391): a stale mirror copy is left untouched.
    expect(nodeContent).toContain('"stale":true');
  });
  it('plain init never touches .specialists/default/ even when PI_SESSION_ID is set', async () => {
    const specialistsDir = join(tempDir, '.specialists', 'default');
    await mkdir(specialistsDir, { recursive: true });
    await writeFile(join(specialistsDir, 'custom.specialist.json'), 'custom', 'utf-8');
    process.env.PI_SESSION_ID = 'pi-session-test';
    await runInit(tempDir); // no syncDefaults — always safe
    delete process.env.PI_SESSION_ID;
    const files = await readdir(specialistsDir);
    expect(files).toEqual(['custom.specialist.json']); // no additions
  });
  it('does not install or wire the deprecated specialists hooks (the Substrate plugin owns SessionStart)', async () => {
    await runInit(tempDir);
    expect(existsSync(join(tempDir, '.xtrm', 'hooks', 'specialists'))).toBe(false);
    expect(existsSync(join(tempDir, '.claude', 'hooks', 'specialists-session-start.mjs'))).toBe(false);
    expect(existsSync(join(tempDir, '.claude', 'settings.json'))).toBe(false);
  });
  it('installs skills to .claude/skills/ (project-local for Claude)', async () => {
    await runInit(tempDir);
    const skillsDir = join(tempDir, '.claude', 'skills');
    const dirs = await readdir(skillsDir).catch(() => []);
    
    expect(dirs.length).toBeGreaterThan(0);
    expect(dirs).toContain('using-specialists');
  });
  it('installs skills to .pi/skills/ (project-local for pi)', async () => {
    await runInit(tempDir);
    const skillsDir = join(tempDir, '.pi', 'skills');
    const dirs = await readdir(skillsDir).catch(() => []);
    
    expect(dirs.length).toBeGreaterThan(0);
    expect(dirs).toContain('using-specialists');
  });
  it('prunes retired managed skills during --sync-skills without removing user-owned active content', async () => {
    await setupXtrmStructure(tempDir);
    const defaultRoot = join(tempDir, '.xtrm', 'skills', 'default');
    const activeRoot = join(tempDir, '.xtrm', 'skills', 'active');
    const retiredName = 'using-specialists-v3';
    await mkdir(join(defaultRoot, retiredName));
    await writeFile(join(defaultRoot, retiredName, 'SKILL.md'), 'retired');
    symlinkSync(`../default/${retiredName}`, join(activeRoot, retiredName), 'dir');

    const userOwnedName = 'manual-legacy';
    await mkdir(join(defaultRoot, userOwnedName));
    await writeFile(join(defaultRoot, userOwnedName, 'SKILL.md'), 'retired');
    await mkdir(join(activeRoot, userOwnedName));
    await writeFile(join(activeRoot, userOwnedName, 'SKILL.md'), 'user-owned');

    await runInit(tempDir, { syncSkills: true });

    expect(existsSync(join(defaultRoot, retiredName))).toBe(false);
    expect(existsSync(join(activeRoot, retiredName))).toBe(false);
    expect(existsSync(join(defaultRoot, userOwnedName))).toBe(false);
    expect(await readFile(join(activeRoot, userOwnedName, 'SKILL.md'), 'utf-8')).toBe('user-owned');
    expect(existsSync(join(defaultRoot, 'using-specialists'))).toBe(true);
  });
  it('creates user specialists directory for custom assets', async () => {
    await runInit(tempDir);
    expect(existsSync(join(tempDir, '.specialists', 'user'))).toBe(true);
  });
  it('creates runtime directories (jobs, ready)', async () => {
    await runInit(tempDir);
    expect(existsSync(join(tempDir, '.specialists', 'jobs'))).toBe(true);
    expect(existsSync(join(tempDir, '.specialists', 'ready'))).toBe(true);
  });
  it('adds runtime dirs and observability db artifacts to .gitignore', async () => {
    await runInit(tempDir);
    const gitignore = await readFile(join(tempDir, '.gitignore'), 'utf-8');
    expect(gitignore).toContain('.specialists/jobs/');
    expect(gitignore).toContain('.specialists/ready/');
    expect(gitignore).toContain('.specialists/settlements/');
    expect(gitignore).toContain('.specialists/db/*.db');
    expect(gitignore).toContain('.specialists/db/*.db-wal');
    expect(gitignore).toContain('.specialists/db/*.db-shm');
  });
  it('does not install skills to .specialists/default/skills/ (deprecated location)', async () => {
    await runInit(tempDir);
    // Skills should NOT be in .specialists/default/skills/
    const oldSkillsDir = join(tempDir, '.specialists', 'default', 'skills');
    expect(existsSync(oldSkillsDir)).toBe(false);
  });
  it('does not install hooks to .specialists/default/hooks/ (deprecated location)', async () => {
    await runInit(tempDir);
    // Hooks should NOT be in .specialists/default/hooks/
    const oldHooksDir = join(tempDir, '.specialists', 'default', 'hooks');
    expect(existsSync(oldHooksDir)).toBe(false);
  });
  describe('legacy specialists hook cleanup', () => {
    const settingsPath = () => join(tempDir, '.claude', 'settings.json');
    const hooksDir = () => join(tempDir, '.claude', 'hooks');

    async function writeSettings(settings: unknown, indent: number | string = 2): Promise<string> {
      await mkdir(dirname(settingsPath()), { recursive: true });
      const raw = JSON.stringify(settings, null, indent) + '\n';
      await writeFile(settingsPath(), raw, 'utf-8');
      return raw;
    }

    it('removes dangling specialists-*.mjs symlinks and leaves other hook files alone', async () => {
      await mkdir(hooksDir(), { recursive: true });
      for (const name of ['specialists-complete.mjs', 'specialists-memory-cache-sync.mjs', 'specialists-session-start.mjs']) {
        symlinkSync(join(tempDir, '.xtrm', 'hooks', 'specialists', name), join(hooksDir(), name));
      }
      const userTarget = join(tempDir, 'user-hook.mjs');
      await writeFile(userTarget, '// mine', 'utf-8');
      symlinkSync(userTarget, join(hooksDir(), 'specialists-custom.mjs')); // live, outside .xtrm
      symlinkSync(join(tempDir, 'gone.mjs'), join(hooksDir(), 'other-dangling.mjs')); // not specialists-*
      await writeFile(join(hooksDir(), 'specialists-real-file.mjs'), '// regular file', 'utf-8');

      await runInit(tempDir);

      expect((await readdir(hooksDir())).sort()).toEqual(['other-dangling.mjs', 'specialists-custom.mjs', 'specialists-real-file.mjs']);
      expect(await readFile(join(hooksDir(), 'specialists-real-file.mjs'), 'utf-8')).toBe('// regular file');
    });

    it('drops only settings hook entries that target a missing specialists hook, preserving the rest byte-for-byte', async () => {
      await mkdir(hooksDir(), { recursive: true });
      await writeFile(join(hooksDir(), 'specialists-live.mjs'), '// regular file', 'utf-8');
      const userHooks = {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node .claude/hooks/guard.mjs' }] }],
        SessionStart: [
          { hooks: [{ type: 'command', command: 'node .claude/hooks/specialists-session-start.mjs' }] },
          { hooks: [
            { type: 'command', command: 'node .claude/hooks/specialists-live.mjs' },
            { type: 'command', command: 'node .claude/hooks/specialists-complete.mjs' },
          ] },
        ],
      };
      await writeSettings({ model: 'opus', hooks: userHooks, permissions: { allow: ['Bash(ls)'] } }, '\t');

      await runInit(tempDir);

      const expected = await (async () => {
        const hooks = structuredClone(userHooks) as any;
        hooks.SessionStart = [{ hooks: [{ type: 'command', command: 'node .claude/hooks/specialists-live.mjs' }] }];
        return JSON.stringify({ model: 'opus', hooks, permissions: { allow: ['Bash(ls)'] } }, null, '\t') + '\n';
      })();
      expect(await readFile(settingsPath(), 'utf-8')).toBe(expected);
    });

    it('rewrites non-normalised settings semantically unchanged, keeping indent and hooks key, idempotently', async () => {
      await mkdir(dirname(settingsPath()), { recursive: true });
      const raw = [
        '{',
        '    "env": {"NAME": "caf\\u00e9"},',
        '    "ratio": 1.0,',
        '    "list": [1,2,3],',
        '    "hooks": {',
        '        "Stop": [{"hooks": [{"type": "command", "command": "echo stop"}]}],',
        '        "SessionStart": [{"hooks": [{"type": "command", "command": "node .claude/hooks/specialists-session-start.mjs"}]}]',
        '    }',
        '}',
        '',
      ].join('\n');
      await writeFile(settingsPath(), raw, 'utf-8');

      await runInit(tempDir);

      const first = await readFile(settingsPath(), 'utf-8');
      const expected = JSON.parse(raw);
      delete expected.hooks.SessionStart;
      expect(JSON.parse(first)).toEqual(expected);
      expect(first.startsWith('{\n    "env"')).toBe(true);
      expect(first.endsWith('}\n')).toBe(true);
      expect(first).toContain('"hooks"');

      await runInit(tempDir);
      expect(await readFile(settingsPath(), 'utf-8')).toBe(first);
    });

    it('keeps an emptied hooks key as {} and leaves a settings file without stale entries untouched', async () => {
      await writeSettings({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node .claude/hooks/specialists-session-start.mjs' }] }] }, model: 'opus' });
      await runInit(tempDir);
      expect(JSON.parse(await readFile(settingsPath(), 'utf-8'))).toEqual({ hooks: {}, model: 'opus' });

      const untouched = await writeSettings({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo   done' }] }] } }, 4);
      await runInit(tempDir);
      expect(await readFile(settingsPath(), 'utf-8')).toBe(untouched);
    });
  });
  it('does not attempt memory FTS sync during init (retired)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await runInit(tempDir);
    const output = warnSpy.mock.calls.map(call => String(call[0] ?? '')).join('\n');
    expect(output).not.toContain('memories FTS cache sync failed during init');
  });
});