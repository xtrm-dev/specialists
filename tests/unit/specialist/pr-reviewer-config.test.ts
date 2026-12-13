import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseSpecialist } from '../../../src/specialist/schema.js';
import { tempDir } from '../../utils/temp-dir.js';

async function loadPrReviewer() {
  return parseSpecialist(readFileSync('config/specialists/pr-reviewer.specialist.json', 'utf8'));
}

describe('pr-reviewer package specialist', () => {
  it('is schema-valid, read-tier, and carries no machine-specific paths or model', async () => {
    const spec = await loadPrReviewer();
    const system = spec.specialist.prompt.system ?? '';

    expect(spec.specialist.metadata.name).toBe('pr-reviewer');
    expect(spec.specialist.execution.permission_required).toBe('LOW');
    expect(spec.specialist.execution.model ?? null).toBeNull();
    expect(system).not.toMatch(/\/home\/\w+/);
    expect(JSON.stringify(spec)).not.toMatch(/\/home\/\w+/);
  });

  it('runs the ocr preflight and the ledger check before the verdict, never the LLM lane', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';

    expect(system).toContain('ocr-preflight.mjs preflight');
    expect(system).toContain('ocr-preflight.mjs check');
    expect(system).toContain('must exit 0 before you emit the verdict');
    expect(system).toContain('Never run `ocr review` or `ocr scan`');
  });

  it('tells the model which background tools exist and that no delegate tools do', async () => {
    const spec = await loadPrReviewer();
    const system = spec.specialist.prompt.system ?? '';

    expect(system).toContain('If only `BashBackground`, `Monitor` and `BackgroundStop` are exposed, there are no delegate, attested-run or fusion tools');
  });

  it('posts exactly one formal review pinned to the head, and never merges or edits', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';

    expect(system).toContain('gh pr review <pr> --repo <owner/repo> --comment');
    expect(system).toContain("resolves `<sha12>` against the PR");
    expect(system).toContain('Review by pr-reviewer (<model>) at head <sha12>');
    expect(system).toContain('One review per reviewed head');
    expect(system).not.toContain('Post one comment per reviewed head.');
    expect(system).not.toContain('Never run `gh pr review`');
  });

  it('binds each verdict to exactly one gh pr review flag', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';

    // The prompt is the only place that decides which flag carries which verdict,
    // and the shim refuses a flag that disagrees with the body. One assertion over
    // the post instruction binds the three pairs in order: a swap
    // (--approve for PARTIAL, --comment for PASS), a substitution (--reject) or a
    // dropped binding changes this mapping.
    const start = system.indexOf('Then post with exactly one verdict flag:');
    const end = system.indexOf('The shim prints the review', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const post = system.slice(start, end);

    const bindings = [...post.matchAll(/(--comment|--approve|--request-changes)[^,]*?for (PASS|PARTIAL|FAIL)/g)]
      .map((match) => [match[1], match[2]]);
    expect(bindings).toEqual([
      ['--comment', 'PARTIAL'],
      ['--approve', 'PASS'],
      ['--request-changes', 'FAIL'],
    ]);
  });

  it('says the review is one formal GitHub review, not a review comment', async () => {
    const task = (await loadPrReviewer()).specialist.prompt.task_template;

    expect(task).toContain('formal GitHub review');
    expect(task).not.toContain('review comment');
  });

  it('emits one verdict format with the PASS, PARTIAL or FAIL enum', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';

    expect(system.match(/## Required output format/g)).toHaveLength(1);
    expect(system).not.toContain('## Compliance Verdict');
    expect(system).toContain('- Verdict: PASS | PARTIAL | FAIL');
    expect(system).toContain('## OCR Preflight');
  });

  it('puts CI status first and reproduces every red check on the merge ref', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';

    expect(system).toContain('CI status is mandatory and comes before you read code');
    expect(system).toContain('reproduce it on the merge ref before you claim anything passes');
    expect(system).toContain('A run on the PR head alone does not clear a red check');
    expect(system).toContain('A required check that is red and unexplained prevents PASS.');
    expect(system).toContain('- Verdict: PASS | PARTIAL | FAIL (exactly one of these three words');
  });

  it('caps targeted test runs at 4 GB virtual and keeps mutation runs at 2 GB', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';

    expect(system).toContain('targeted Python tests `(ulimit -v 4000000; timeout 120 ...)`');
    expect(system).toContain('mutation runs keep `(ulimit -v 2000000; timeout 120 ...)`, one mutant at a time');
  });

  it('leaves the header and the body lint to the review tool, and keeps the marker rule', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';

    expect(system).toContain('never work around a refusal');
    expect(system).toContain('do NOT write any hidden marker');
    expect(system).not.toContain('mmd-review');
  });

  it('loads the pr-reviewer-only rule set and leaves the shared one to the job reviewer', async () => {
    const pr = await loadPrReviewer();
    expect(pr.specialist.mandatory_rules?.template_sets).toContain('pr-reviewer-verdict-format');
    const shared = readFileSync('config/mandatory-rules/pr-reviewer-verdict-format.md', 'utf8');
    expect(shared).toContain('pr-reviewer');
    // The shared rule the job reviewer also loads must not carry PR-only text.
    const sharedReviewer = readFileSync('config/mandatory-rules/reviewer-verdict-format.md', 'utf8');
    expect(sharedReviewer).not.toContain('gh pr review');
    expect(sharedReviewer).not.toContain('PR Review Verdict');
  });

  it('leaves line 1 and the body lint to the review tool (CORE-2907)', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';
    // The prompt no longer carries the shell lint or tells the model to type line 1.
    expect(system).not.toContain('f=<body file>;');
    expect(system).not.toContain('grep -Ec');
    expect(system).not.toContain('Lint the body before you post');
    expect(system).toContain('Do NOT write line 1');
    // The reviewer still names the head it read: the tool pins the review to it.
    expect(system).toContain('--comment --head <sha> --body-file <body file>');
    expect(system).toContain('The tool lints the body when it posts');
  });

  it('refuses to post outside the reviewer role instead of working around the shim', async () => {
    const system = (await loadPrReviewer()).specialist.prompt.system ?? '';
    expect(system).toContain('the launch sets `XTRM_ROLE=reviewer`');
    expect(system).toContain('do not work around it with `gh api` or `gh pr comment`');
  });
});
