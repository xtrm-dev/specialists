import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// Regression: #594 renamed the mandatory rule `gitnexus-required` → `code-graph-impact`
// and updated every specialist reference, but missed the CLI's own help examples in
// src/cli/list-rules.ts, src/cli/list.ts and src/cli/help.ts. The rule resolved fine, so
// nothing failed — `sp list-rules --help` simply printed a `--rule <name>` that no longer
// existed, and an operator copying the example got an error.
//
// The invariant: every `--rule <name>` example the CLI prints must name a rule file that
// exists in config/mandatory-rules/. Asserted against the real help output and the real
// directory, so a rename that misses a string fails here rather than in the field.

const RULES_DIR = join(process.cwd(), 'config', 'mandatory-rules');

function rulesOnDisk(): Set<string> {
  return new Set(
    readdirSync(RULES_DIR)
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .map((f) => f.replace(/\.md$/, '')),
  );
}

function cliHelp(args: string[]): string {
  // spawnSync via execFileSync: the CLI writes the help block to stdout and exits 0.
  return execFileSync('bun', [join(process.cwd(), 'dist', 'index.js'), ...args], {
    encoding: 'utf-8',
  });
}

/** Every `--rule <id>` example in the given text, excluding the placeholder form. */
function ruleExamples(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/--rule\s+([A-Za-z0-9][A-Za-z0-9_-]*)/g)) {
    out.add(m[1]!);
  }
  return [...out];
}

describe('CLI help names rules that exist on disk', () => {
  it('the rules directory is non-empty, so a passing assertion means something', () => {
    expect(rulesOnDisk().size).toBeGreaterThan(10);
  });

  it('list-rules --help cites only real rule files', () => {
    const onDisk = rulesOnDisk();
    const cited = ruleExamples(cliHelp(['list-rules', '--help']));
    expect(cited.length).toBeGreaterThan(0);
    for (const id of cited) {
      expect(onDisk, `list-rules --help cites --rule ${id}, which is not in config/mandatory-rules/`).toContain(id);
    }
  });

  it('top-level --help cites only real rule files', () => {
    const onDisk = rulesOnDisk();
    const cited = ruleExamples(cliHelp(['--help']));
    // Non-vacuity: top-level help carries at least one --rule example today, and the loop
    // below asserts nothing if that ever becomes zero. Assert the floor explicitly, as the
    // list-rules case does, so a future edit that drops the example fails here rather than
    // turning this case vacuously green.
    expect(cited.length).toBeGreaterThan(0);
    for (const id of cited) {
      expect(onDisk, `--help cites --rule ${id}, which is not in config/mandatory-rules/`).toContain(id);
    }
  });

  it('the retired rule name appears nowhere in the help surface', () => {
    const help = `${cliHelp(['--help'])}\n${cliHelp(['list-rules', '--help'])}`;
    // #594 renamed it; the old name must not survive in any user-facing example.
    expect(help).not.toContain('gitnexus-required');
  });
});
