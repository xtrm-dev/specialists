import { describe, it, expect, vi } from 'vitest';
import {
  FIX_ROUND_HARD_MAX,
  FIX_ROUND_TOOL,
  canonicalPr,
  parsePrMarkerIssues,
  resolvePrMarkerIssue,
  createFixRoundTools,
  buildFixRoundContract,
  countFixRounds,
  parseFixRounds,
  isRepoRelativePath,
  renderFindingEntry,
  runFixRound,
  validateFixRoundArgs,
  type FixRoundToolContext,
} from '../../../src/activation/fix-round.js';
import { extractSections, validateContractText } from '../../../src/activation/contract-sections.js';

/**
 * SPECIALISTS-4544. The round logic is exercised against an in-memory journal: what the
 * reviewer's tool WRITES (one finding entry), what it STARTS (one scoped executor) and what it
 * REFUSES (a file outside the findings, a third round) are the contract's three validations.
 */

const HEAD = 'a'.repeat(40);
const HEAD_2 = 'b'.repeat(40);
const PR = 'xtrm-dev/specialists#610';
const REVIEW = 'https://github.com/xtrm-dev/specialists/pull/610#pullrequestreview-77';

function args(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    issue_ref: 'SPECIALISTS-9',
    pr: PR,
    review_url: REVIEW,
    head_sha: HEAD,
    branch: 'xt/w9',
    route: 'executor',
    findings: [
      { file: 'src/a.ts', line: 10, text: 'guard missing' },
      { file: 'src/b.ts', line: 3, text: 'wrong signal asserted' },
      { file: 'src/a.ts', line: 44, text: 'second defect in a' },
    ],
    ...overrides,
  };
}

type JournalRow = { sequence: number; summary: string; ref?: string };

/**
 * One host. Pass the same `journal` to two harnesses to model two hosts in two cwds: they share
 * nothing but the Substrate Journal, which is exactly what the real hosts share.
 */
function harness(opts: { maxRounds?: number; failDispatch?: Error; delay?: boolean; journal?: JournalRow[]; prIssue?: string | null } = {}) {
  const journal: JournalRow[] = opts.journal ?? [];
  const prIssue = opts.prIssue === undefined ? 'SPECIALISTS-9' : opts.prIssue;
  const dispatched: Array<Parameters<FixRoundToolContext['dispatchExecutor']>[0]> = [];
  const escalations: string[] = [];
  const events: string[] = [];
  const ctx: FixRoundToolContext = {
    executor: 'executor',
    maxRounds: opts.maxRounds ?? 2,
    self: 'specialist::pr-reviewer',
    activationId: 'act:review',
    resolvePrIssue: async () => prIssue ?? undefined,
    sameIssue: async (left, right) => left === right,
    // Per Issue, like the real Journal: a caller that names another Issue reads an empty list.
    listFindings: async (ref: string) => journal.filter((entry) => entry.ref === ref),
    appendFinding: async (ref, summary) => {
      if (opts.delay) await new Promise((resolve) => setTimeout(resolve, 2));
      const sequence = journal.length + 1;
      journal.push({ sequence, summary, ref });
      return { sequence };
    },
    dispatchExecutor: async (input) => {
      if (opts.delay) await new Promise((resolve) => setTimeout(resolve, 2));
      if (opts.failDispatch) throw opts.failDispatch;
      dispatched.push(input);
      return { activationId: `act:exec-${dispatched.length}`, issueRef: `SPECIALISTS-1${dispatched.length}` };
    },
    escalate: async (body) => {
      escalations.push(body);
      return 'coordinator: take it from here';
    },
    emit: (name) => { events.push(name); },
  };
  return { ctx, journal, dispatched, escalations, events };
}

describe('validateFixRoundArgs', () => {
  it('derives the executor files from the findings, deduplicated', () => {
    const result = validateFixRoundArgs(args());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.files).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('refuses a files entry that no finding names', () => {
    const result = validateFixRoundArgs(args({ files: ['src/a.ts', 'src/unrelated.ts'] }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.refusal.reason).toBe('fix_round_file_outside_findings');
      expect(result.refusal.note).toContain('src/unrelated.ts');
    }
  });

  it('lets files narrow the set', () => {
    const result = validateFixRoundArgs(args({ files: ['src/b.ts'] }));
    expect(result.ok && result.value.files).toEqual(['src/b.ts']);
  });

  it.each([
    ['an absolute path', '/etc/passwd'],
    ['a parent segment', 'src/../../x.ts'],
    ['a backslash', 'src\\a.ts'],
    ['whitespace', 'src/a b.ts'],
    ['an empty segment', 'src//a.ts'],
  ])('refuses a finding file with %s', (_label, file) => {
    const result = validateFixRoundArgs(args({ findings: [{ file, line: 1, text: 'x' }] }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.refusal.reason).toBe('fix_round_file_invalid');
  });

  it.each(['main', 'master', 'stable', '-delete', 'a..b', 'x y', ''])('refuses branch %j', (branch) => {
    const result = validateFixRoundArgs(args({ branch }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.refusal.reason).toBe('fix_round_branch_invalid');
  });

  it('needs a holder for the author route and a hex head', () => {
    const noHolder = validateFixRoundArgs(args({ route: 'author' }));
    expect(!noHolder.ok && noHolder.refusal.reason).toBe('fix_round_author_required');
    const badHead = validateFixRoundArgs(args({ head_sha: 'not-a-sha' }));
    expect(!badHead.ok && badHead.refusal.reason).toBe('fix_round_head_invalid');
    const badRoute = validateFixRoundArgs(args({ route: 'lead' }));
    expect(!badRoute.ok && badRoute.refusal.reason).toBe('fix_round_route_invalid');
  });

  it('refuses a finding list that is empty or malformed', () => {
    expect(validateFixRoundArgs(args({ findings: [] })).ok).toBe(false);
    expect(validateFixRoundArgs(args({ findings: [{ file: 'a.ts', line: 0, text: 'x' }] })).ok).toBe(false);
    expect(validateFixRoundArgs(args({ findings: [{ file: 'a.ts', line: 2, text: '' }] })).ok).toBe(false);
  });

  it('isRepoRelativePath accepts ordinary paths', () => {
    expect(isRepoRelativePath('src/activation/fix-round.ts')).toBe(true);
    expect(isRepoRelativePath('./a.ts')).toBe(false);
  });
});

describe('runFixRound — executor route', () => {
  it('writes ONE finding entry, then dispatches one executor limited to the finding files', async () => {
    const h = harness();
    const outcome = await runFixRound(h.ctx, args());

    expect(outcome.ok).toBe(true);
    // The finding entry, then the record of which executor holds the round (review F3).
    expect(h.journal).toHaveLength(2);
    const entry = h.journal[0]!.summary;
    expect(h.journal[1]!.summary).toBe(
      `fix-round-dispatched 1 pr=${PR}\nexecutor: executor act:exec-1\nexecutor issue: SPECIALISTS-11\nfinding entry: seq 1`,
    );
    expect(h.dispatched[0]!.issueRef).toBe('SPECIALISTS-9');
    // The entry carries the review URL, the head SHA and numbered file:line findings, verbatim.
    expect(entry).toContain(`review: ${REVIEW}`);
    expect(entry).toContain(`head: ${HEAD}`);
    expect(entry).toContain('1. src/a.ts:10 guard missing');
    expect(entry).toContain('2. src/b.ts:3 wrong signal asserted');
    expect(entry).toContain('3. src/a.ts:44 second defect in a');

    expect(h.dispatched).toHaveLength(1);
    const call = h.dispatched[0]!;
    expect(call.executor).toBe('executor');
    expect(call.branch).toBe('xt/w9');
    expect(call.head).toBe(HEAD);
    expect(call.files).toEqual(['src/a.ts', 'src/b.ts']);

    // The contract names the Issue, the review, the entry's sequence and the head.
    expect(call.contract).toContain('SPECIALISTS-9');
    expect(call.contract).toContain(REVIEW);
    expect(call.contract).toContain('seq 1');
    expect(call.contract).toContain(HEAD);
    expect(call.contract).toContain('git push origin HEAD:xt/w9');
    expect(validateContractText(call.contract).ok).toBe(true);
    expect(h.events).toEqual(['fix_round_recorded', 'fix_round_dispatched']);
    expect(outcome.text).toContain('Do not approve in this pass');
    // The coordinator is not messaged for a round.
    expect(h.escalations).toHaveLength(0);
  });

  it('SCOPE of the rendered contract lists exactly the finding files and no other', () => {
    const contract = buildFixRoundContract({
      issueRef: 'SPECIALISTS-9', pr: PR, round: 1, maxRounds: 2, reviewUrl: REVIEW,
      findingSeq: 4, head: HEAD, branch: 'xt/w9', files: ['src/a.ts', 'src/b.ts'],
    });
    const scope = extractSections(contract).get('SCOPE') ?? '';
    expect(scope.split('\n').map((line) => line.trim())).toEqual(['• src/a.ts', '• src/b.ts']);
    expect(extractSections(contract).get('NON_GOALS')).toContain('Adding, renaming or deleting any file');
  });

  it('refuses a file outside the findings before writing or dispatching anything', async () => {
    const h = harness();
    const outcome = await runFixRound(h.ctx, args({ files: ['src/a.ts', 'package.json'] }));
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_file_outside_findings');
    expect(h.journal).toHaveLength(0);
    expect(h.dispatched).toHaveLength(0);
  });

  it('withdraws the round when the executor cannot start, so the refusal does not burn it', async () => {
    const failure = Object.assign(new Error('src/missing.ts does not exist at the head'), { reason: 'fix_round_file_missing' });
    const h = harness({ failDispatch: failure });
    const outcome = await runFixRound(h.ctx, args());
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_file_missing');
    expect(countFixRounds(h.journal, PR)).toBe(0);
    expect(h.journal.at(-1)!.summary).toMatch(/^fix-round-withdrawn 1 pr=\S+ head=[0-9a-f]{40}\n/);
  });
});

describe('runFixRound — author route', () => {
  it('records the round and returns a pointer, with no executor', async () => {
    const h = harness();
    const outcome = await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9' }));
    expect(outcome.ok).toBe(true);
    expect(h.dispatched).toHaveLength(0);
    expect(h.journal).toHaveLength(1);
    expect(h.journal[0]!.summary.split('\n')[0]).toBe(`fix-round 1/2 pr=${PR} route=author author=w9`);
    // The pointer tells the author how to hand the new head to the reviewer without the lead.
    expect(outcome.text).toContain('specialist_dispatch(specialist: pr-reviewer, issue_ref: SPECIALISTS-9');
    expect(outcome.text).toContain('journal entry seq 1');
    expect(outcome.text).toContain('holder w9');
    // The pointer must not retell the findings.
    expect(outcome.text).not.toContain('guard missing');
  });

  it('moves a dead author round to the executor as a second, counted round', async () => {
    const h = harness();
    await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9' }));
    const moved = await runFixRound(h.ctx, args({ route: 'executor' }));
    expect(moved.ok).toBe(true);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.contract).toContain('Fix round 2/2');
    expect(countFixRounds(h.journal, PR)).toBe(2);
  });

  it('refuses to route the same head twice to the same route', async () => {
    const h = harness();
    await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9' }));
    const again = await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9' }));
    expect(again.ok).toBe(false);
    expect(again.text).toContain('fix_round_head_already_routed');
    expect(h.journal).toHaveLength(1);
  });
});

describe('runFixRound — a reroute is a round (review F1)', () => {
  it('counts the reroute toward the cap, so an author round cannot fan out into executors', async () => {
    const h = harness();
    await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9' }));
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await runFixRound(h.ctx, args({ route: 'executor' })));
    // One executor; every later call at the same head is refused.
    expect(results.map((r) => r.ok)).toEqual([true, false, false, false]);
    expect(h.dispatched).toHaveLength(1);
    expect(results[1]!.text).toContain('fix_round_head_already_routed');
    // The author round and the reroute are two rounds: the cap is spent.
    expect(countFixRounds(h.journal, PR)).toBe(2);
  });

  it('refuses a new head after author + reroute, because the two rounds already spent the cap', async () => {
    const h = harness();
    await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9' }));
    await runFixRound(h.ctx, args({ route: 'executor' }));
    const next = await runFixRound(h.ctx, args({ route: 'executor', head_sha: HEAD_2 }));
    expect(next.ok).toBe(false);
    expect(next.text).toContain('fix_round_limit');
    expect(h.escalations).toHaveLength(1);
    expect(h.dispatched).toHaveLength(1);
  });

  it('stops a reroute at the cap: author round at each head, then a reroute is refused', async () => {
    const h = harness();
    await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9', head_sha: HEAD }));
    await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9', head_sha: HEAD_2 }));
    const reroute = await runFixRound(h.ctx, args({ route: 'executor', head_sha: HEAD_2 }));
    expect(reroute.ok).toBe(false);
    expect(reroute.text).toContain('fix_round_limit');
    expect(h.dispatched).toHaveLength(0);
    expect(countFixRounds(h.journal, PR)).toBe(2);
  });

  it('treats an abbreviated SHA of the routed head as the same head', async () => {
    const h = harness();
    await runFixRound(h.ctx, args({ route: 'executor' }));
    const again = await runFixRound(h.ctx, args({ route: 'executor', head_sha: HEAD.slice(0, 12) }));
    expect(again.ok).toBe(false);
    expect(h.dispatched).toHaveLength(1);
  });

  it('withdraws a failed reroute, so the executor can be retried and only one round stays spent', async () => {
    const failure = Object.assign(new Error('workspace refused'), { reason: 'fix_round_head_moved' });
    const h = harness();
    await runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9' }));
    const real = h.ctx.dispatchExecutor;
    h.ctx.dispatchExecutor = async () => { throw failure; };
    const failed = await runFixRound(h.ctx, args({ route: 'executor' }));
    expect(failed.ok).toBe(false);
    expect(countFixRounds(h.journal, PR)).toBe(1);
    h.ctx.dispatchExecutor = real;
    const retried = await runFixRound(h.ctx, args({ route: 'executor' }));
    expect(retried.ok).toBe(true);
    expect(h.dispatched).toHaveLength(1);
    expect(countFixRounds(h.journal, PR)).toBe(2);
  });

  it('parses an author round and its same-head executor round as two rounds', () => {
    const entry = (round: number, route: string) => ({
      summary: renderFindingEntry({
        round, maxRounds: 2, route: route as 'author' | 'executor', pr: PR, branch: 'xt/w9',
        reviewUrl: REVIEW, head: HEAD, findings: [{ file: 'a.ts', line: 1, text: 'x' }],
      }),
    });
    expect(countFixRounds([entry(1, 'author'), entry(2, 'executor')], PR)).toBe(2);
  });
});

describe('runFixRound — the Journal write (review F7)', () => {
  it('returns a structured refusal when the finding entry cannot be written', async () => {
    const h = harness();
    h.ctx.appendFinding = async () => { throw new Error('summary exceeds 20000 characters'); };
    const outcome = await runFixRound(h.ctx, args());
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_entry_unavailable');
    expect(h.dispatched).toHaveLength(0);
  });

  it('refuses a finding list too long for one Journal entry before writing anything', async () => {
    const h = harness();
    const findings = Array.from({ length: 30 }, (_, i) => ({ file: `src/f${i}.ts`.padEnd(280, 'x') + '.ts', line: i + 1, text: 'y'.repeat(600) }));
    const outcome = await runFixRound(h.ctx, args({ findings }));
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_findings_too_long');
    expect(h.journal).toHaveLength(0);
  });
});

describe('runFixRound — the round count cannot be varied by the caller (review F-A)', () => {
  const NEW_HEAD = 'c'.repeat(40);
  const spend = async (h: ReturnType<typeof harness>) => {
    await runFixRound(h.ctx, args({ head_sha: HEAD }));
    await runFixRound(h.ctx, args({ head_sha: HEAD_2 }));
    expect(h.dispatched).toHaveLength(2);
  };

  it('canonicalises the PR: case, leading zeros, a .git suffix and a trailing dot', () => {
    expect(canonicalPr('XTRM-dev/Specialists#0610')).toBe('xtrm-dev/specialists#610');
    expect(canonicalPr('xtrm-dev/specialists.git#607')).toBe('xtrm-dev/specialists#607');
    expect(canonicalPr('XTRM-dev/Specialists.GIT#0607')).toBe('xtrm-dev/specialists#607');
    expect(canonicalPr(' xtrm-dev/specialists#607 ')).toBe('xtrm-dev/specialists#607');
    // Not repository names: refused, never normalised into one.
    expect(canonicalPr('xtrm-dev/specialists.#607')).toBeUndefined();
    expect(canonicalPr('xtrm-dev./specialists#607')).toBeUndefined();
    expect(canonicalPr('xtrm-dev/..#607')).toBeUndefined();
    expect(canonicalPr('xtrm-dev/.git#607')).toBeUndefined();
    expect(canonicalPr('a/b#0')).toBeUndefined();
    expect(canonicalPr('a/b#x')).toBeUndefined();
    const result = validateFixRoundArgs(args({ pr: 'XTRM-dev/Specialists#0610' }));
    expect(result.ok && result.value.pr).toBe('xtrm-dev/specialists#610');
  });

  it('refuses a PR whose repository name ends in a dot', () => {
    const result = validateFixRoundArgs(args({ pr: 'xtrm-dev/specialists.#610' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.refusal.reason).toBe('fix_round_pr_invalid');
  });

  it.each(['XTRM-dev/specialists#610', 'xtrm-dev/specialists#0610', 'xtrm-DEV/Specialists#00610', 'xtrm-dev/specialists.git#610'])(
    'spellings of the same PR (%s) do not start the count again',
    async (spelling) => {
      const h = harness();
      await spend(h);
      const third = await runFixRound(h.ctx, args({ pr: spelling, head_sha: NEW_HEAD }));
      expect(third.ok).toBe(false);
      expect(third.text).toContain('fix_round_limit');
      expect(h.dispatched).toHaveLength(2);
      expect(h.escalations).toHaveLength(1);
    },
  );

  it('refuses an issue_ref that is not the PR\'s Issue, writes nothing and names the right one', async () => {
    const h = harness();
    const outcome = await runFixRound(h.ctx, args({ issue_ref: 'CORE-2976' }));
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_issue_mismatch');
    expect(outcome.text).toContain('issue_ref: SPECIALISTS-9');
    expect(outcome.details).toMatchObject({ refused: 'fix_round_issue_mismatch', prIssue: 'SPECIALISTS-9' });
    expect(h.journal).toHaveLength(0);
    expect(h.dispatched).toHaveLength(0);
  });

  it('a replaced reviewer that names its own task Issue cannot restart the count', async () => {
    const h = harness();
    await spend(h);
    for (const issue_ref of ['CORE-2976', 'CORE-2977', 'CORE-2980']) {
      const again = await runFixRound(h.ctx, args({ issue_ref, head_sha: NEW_HEAD }));
      expect(again.text).toContain('fix_round_issue_mismatch');
    }
    expect(h.dispatched).toHaveLength(2);
    expect(h.journal.filter((entry) => entry.ref !== 'SPECIALISTS-9')).toHaveLength(0);
  });

  it('two hosts in two cwds share ONE count, because the count is the PR Issue\'s Journal', async () => {
    const journal: JournalRow[] = [];
    const hostA = harness({ journal });
    const hostB = harness({ journal }); // another cwd, another process: nothing shared but the Journal
    await spend(hostA);

    // Host B, the right Issue: the cap is already spent.
    const third = await runFixRound(hostB.ctx, args({ head_sha: NEW_HEAD }));
    expect(third.ok).toBe(false);
    expect(third.text).toContain('fix_round_limit');
    // Host B, another Issue, with another spelling of the PR: refused before any count is read.
    const other = await runFixRound(hostB.ctx, args({ issue_ref: 'CORE-2976', pr: 'XTRM-dev/specialists#0610', head_sha: NEW_HEAD }));
    expect(other.text).toContain('fix_round_issue_mismatch');
    // Host B, a head host A already routed: refused as routed.
    const same = await runFixRound(hostB.ctx, args({ head_sha: HEAD_2 }));
    expect(same.ok).toBe(false);
    expect(hostB.dispatched).toHaveLength(0);
    expect(hostA.dispatched).toHaveLength(2);
    expect(journal.filter((entry) => entry.summary.startsWith('fix-round '))).toHaveLength(2);
  });

  it('refuses when the PR names no Issue, or its Issue cannot be determined', async () => {
    const none = harness({ prIssue: null });
    const unnamed = await runFixRound(none.ctx, args());
    expect(unnamed.text).toContain('fix_round_issue_unresolved');
    expect(unnamed.text).toContain('no usable `issue=`');
    expect(none.journal).toHaveLength(0);

    const broken = harness();
    broken.ctx.resolvePrIssue = async () => { throw new Error('gh: HTTP 502'); };
    const failed = await runFixRound(broken.ctx, args());
    expect(failed.text).toContain('fix_round_issue_unresolved');
    expect(failed.text).toContain('gh: HTTP 502');
    expect(broken.dispatched).toHaveLength(0);

    const unresolvable = harness();
    unresolvable.ctx.sameIssue = async () => { throw new Error('no such Issue'); };
    expect((await runFixRound(unresolvable.ctx, args())).text).toContain('fix_round_issue_unresolved');
  });

  describe('the PR marker is read the way merge-guard reads it (review A)', () => {
    const REAL = '<!-- xtrm issue=SPECIALISTS-4544 holder=s4544 run=abc -->';
    const issue = (body: string) => resolvePrMarkerIssue(body);

    it('reads a plain marker, with or without the space after the comment opener', () => {
      expect(issue(`body\n\n${REAL}`)).toEqual({ kind: 'issue', ref: 'SPECIALISTS-4544' });
      expect(issue('<!--xtrm holder=x issue=CORE-2905 run=y-->')).toEqual({ kind: 'issue', ref: 'CORE-2905' });
    });

    it('ignores comments that are not xtrm markers, and markers with no issue=', () => {
      expect(issue('<!-- agent=x issue=CORE-1 -->')).toEqual({ kind: 'none' });
      expect(issue('<!-- see xtrm-tools run=9 issue=CORE-1 -->')).toEqual({ kind: 'none' });
      expect(issue('<!-- xtrm holder=x -->')).toEqual({ kind: 'none' });
      expect(issue('no marker here')).toEqual({ kind: 'none' });
      expect(issue('')).toEqual({ kind: 'none' });
    });

    it('skips a marker inside a fenced code block, whatever the fence', () => {
      const example = '<!-- xtrm issue=CORE-2528 holder=x run=y -->';
      for (const fence of ['```', '~~~', '   ```md']) {
        expect(issue(`${fence}\n${example}\n${fence.trim().slice(0, 3)}\n\n${REAL}`)).toEqual({ kind: 'issue', ref: 'SPECIALISTS-4544' });
      }
      // A 4-backtick block that contains a 3-backtick line does not leak its content.
      expect(issue(`\`\`\`\`\n\`\`\`\n${example}\n\`\`\`\n\`\`\`\`\n${REAL}`)).toEqual({ kind: 'issue', ref: 'SPECIALISTS-4544' });
      // A ~~~ line cannot close a ``` block.
      expect(issue(`\`\`\`\n~~~\n${example}\n\`\`\`\n${REAL}`)).toEqual({ kind: 'issue', ref: 'SPECIALISTS-4544' });
      expect(parsePrMarkerIssues(`\`\`\`\n${example}\n\`\`\``)).toEqual([]);
    });

    it('skips a marker on a quote line', () => {
      expect(issue(`> <!-- xtrm issue=CORE-2528 holder=x run=y -->\n\n${REAL}`)).toEqual({ kind: 'issue', ref: 'SPECIALISTS-4544' });
      expect(issue('  > <!-- xtrm issue=CORE-2528 -->')).toEqual({ kind: 'none' });
    });

    // The last marker wins in merge-guard, and so here; because two DIFFERENT Issues are refused first,
    // "last" and "first" can only differ for markers that name one Issue, so the visible rule is this one.
    it('accepts the same Issue declared more than once (a body that was appended to)', () => {
      expect(issue(`<!-- xtrm issue=SPECIALISTS-4544 holder=a run=1 -->\n\n<!-- xtrm issue=SPECIALISTS-4544 holder=b run=2 -->`))
        .toEqual({ kind: 'issue', ref: 'SPECIALISTS-4544' });
    });

    it('treats two markers naming different Issues as a contradiction, naming none', () => {
      expect(issue('<!-- xtrm issue=CORE-1 -->\n<!-- xtrm issue=CORE-2 -->')).toEqual({ kind: 'ambiguous', refs: ['CORE-1', 'CORE-2'] });
    });

    it('refuses a ref that is not a Substrate ref, since it is text on its way to sb', () => {
      for (const ref of ['core-1', '-rf-1', 'CORE-', 'CORE-1;ls', 'CORE_1']) {
        expect(issue(`<!-- xtrm issue=${ref} -->`)).toEqual({ kind: 'unsafe', ref });
      }
    });

    it('reads a CRLF body, as the GitHub web editor writes it', () => {
      expect(issue(`\`\`\`\r\n<!-- xtrm issue=CORE-2528 -->\r\n\`\`\`\r\n${REAL}\r\n`)).toEqual({ kind: 'issue', ref: 'SPECIALISTS-4544' });
    });
  });

  it('names the record that failed when the count cannot be read', async () => {
    const h = harness();
    h.ctx.listFindings = async () => { throw new Error('EACCES: state.db'); };
    const outcome = await runFixRound(h.ctx, args());
    expect(outcome.text).toContain('fix_round_count_unavailable');
    expect(outcome.text).toContain('Journal of SPECIALISTS-9');
    expect(outcome.text).toContain('the Issue of xtrm-dev/specialists#610');
    expect(outcome.text).toContain('EACCES: state.db');
    expect(h.dispatched).toHaveLength(0);
  });

  it('a head routed by one host is not routed again by another', async () => {
    const journal: JournalRow[] = [];
    const hostA = harness({ journal });
    const hostB = harness({ journal });
    await runFixRound(hostA.ctx, args());
    const again = await runFixRound(hostB.ctx, args());
    expect(again.ok).toBe(false);
    expect(again.text).toContain('fix_round_head_already_routed');
    expect(hostB.dispatched).toHaveLength(0);
  });

  it('counts entries written under another spelling of the PR, and withdraws them the same way', () => {
    const entries = [
      { summary: 'fix-round 1/2 pr=XTRM-dev/Specialists#0610 route=author author=w9\nhead: ' + HEAD },
      { summary: 'fix-round 2/2 pr=xtrm-dev/specialists#610 route=executor\nhead: ' + HEAD_2 },
      { summary: 'fix-round-withdrawn 2 pr=XTRM-DEV/specialists#00610\nwhy' },
    ];
    expect(countFixRounds(entries, PR)).toBe(1);
    expect(countFixRounds(entries.slice(0, 2), PR)).toBe(2);
  });

  it('refuses a review URL that belongs to another PR', () => {
    for (const review_url of [
      'https://github.com/xtrm-dev/specialists/pull/611#pullrequestreview-1',
      'https://github.com/xtrm-dev/specialists/pull/6100',
      'https://github.com/other/specialists/pull/610',
    ]) {
      const result = validateFixRoundArgs(args({ review_url }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.refusal.reason).toBe('fix_round_review_url_mismatch');
    }
    expect(validateFixRoundArgs(args({ review_url: 'https://github.com/XTRM-dev/Specialists/pull/610#pullrequestreview-77' })).ok).toBe(true);
  });
});

describe('runFixRound — another host appends first (cross-process, review round 4)', () => {
  /** A competing host writes its round between this host's read and its append. */
  const competing = (h: ReturnType<typeof harness>, summaries: string[]) => {
    const append = h.ctx.appendFinding;
    let fired = false;
    h.ctx.appendFinding = async (ref, summary) => {
      if (!fired && summary.startsWith('fix-round ')) {
        fired = true;
        for (const text of summaries) await append(ref, text);
      }
      return append(ref, summary);
    };
  };
  const round = (n: number, route: string, head: string) =>
    `fix-round ${n}/2 pr=${PR} route=${route}\nhead: ${head}`;

  it('the later append loses a race for the same head: withdrawn, nothing dispatched', async () => {
    const h = harness();
    competing(h, [round(1, 'executor', HEAD)]);
    const outcome = await runFixRound(h.ctx, args());
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_raced');
    expect(h.dispatched).toHaveLength(0);
    expect(h.journal.at(-1)!.summary).toMatch(/^fix-round-withdrawn 1 pr=\S+ head=[0-9a-f]{40}\n/);
    // The competing host's round is the one that stands.
    expect(countFixRounds(h.journal.filter((entry) => entry.ref === 'SPECIALISTS-9'), PR)).toBe(1);
  });

  it('the later append loses a race for the last round of the cap', async () => {
    const h = harness();
    competing(h, [round(1, 'executor', HEAD), round(2, 'executor', HEAD_2)]);
    const outcome = await runFixRound(h.ctx, args({ head_sha: 'c'.repeat(40) }));
    expect(outcome.text).toContain('fix_round_raced');
    expect(h.dispatched).toHaveLength(0);
  });

  it('wins when the competing entry came AFTER its own (lower sequence decides)', async () => {
    const h = harness();
    const append = h.ctx.appendFinding;
    h.ctx.appendFinding = async (ref, summary) => {
      const result = await append(ref, summary);
      if (summary.startsWith('fix-round ')) await append(ref, round(1, 'executor', HEAD));
      return result;
    };
    const outcome = await runFixRound(h.ctx, args());
    expect(outcome.ok).toBe(true);
    expect(h.dispatched).toHaveLength(1);
  });

  it('withdraws and refuses when the Journal cannot be re-read after the append', async () => {
    const h = harness();
    let reads = 0;
    const list = h.ctx.listFindings;
    h.ctx.listFindings = async (ref) => {
      reads += 1;
      if (reads > 1) throw new Error('database is locked');
      return list(ref);
    };
    const outcome = await runFixRound(h.ctx, args());
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_count_unavailable');
    expect(outcome.text).toContain('re-read after the append');
    expect(h.dispatched).toHaveLength(0);
    expect(h.journal.at(-1)!.summary).toMatch(/^fix-round-withdrawn 1 pr=\S+ head=[0-9a-f]{40}\n/);
  });

  it('a withdrawal names the round AND its head, so it removes its own entry and not a racing host\'s (review D)', async () => {
    const failure = Object.assign(new Error('workspace refused'), { reason: 'fix_round_head_moved' });
    // Host A (HEAD) appends round 1 first. Host B (HEAD_2) appends ITS round 1 right after, having seen
    // an empty Journal too. A's dispatch then fails and A withdraws: it must remove A's entry, not B's.
    const h = harness({ failDispatch: failure });
    const append = h.ctx.appendFinding;
    h.ctx.appendFinding = async (ref, summary) => {
      const result = await append(ref, summary);
      if (summary.startsWith('fix-round ')) await append(ref, round(1, 'executor', HEAD_2));
      return result;
    };
    const outcome = await runFixRound(h.ctx, args({ head_sha: HEAD }));
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_head_moved');
    expect(h.journal.at(-1)!.summary).toMatch(new RegExp(`^fix-round-withdrawn 1 pr=${PR} head=${HEAD}\\n`));
    // B's round and its routed head still stand.
    const standing = parseFixRounds(h.journal.filter((entry) => entry.ref === 'SPECIALISTS-9'), PR);
    expect(standing.map((entry) => entry.head)).toEqual([HEAD_2]);
    const again = await runFixRound(harness({ journal: h.journal }).ctx, args({ head_sha: HEAD_2 }));
    expect(again.text).toContain('fix_round_head_already_routed');
  });

  it('parses a withdrawal by head and round, and an older one by number alone', () => {
    const open = (n: number, head: string) => ({ summary: round(n, 'executor', head) });
    const both = [open(1, HEAD), open(1, HEAD_2)];
    expect(countFixRounds([...both, { summary: `fix-round-withdrawn 1 pr=${PR} head=${HEAD_2}\nwhy` }], PR)).toBe(1);
    const standing = parseFixRounds([...both, { summary: `fix-round-withdrawn 1 pr=${PR} head=${HEAD_2}\nwhy` }], PR);
    expect(standing.map((entry) => entry.head)).toEqual([HEAD]);
    // The other head's withdrawal removes the other entry.
    expect(parseFixRounds([...both, { summary: `fix-round-withdrawn 1 pr=${PR} head=${HEAD}\nwhy` }], PR).map((entry) => entry.head)).toEqual([HEAD_2]);
    // An abbreviated head names the same commit.
    expect(parseFixRounds([...both, { summary: `fix-round-withdrawn 1 pr=${PR} head=${HEAD_2.slice(0, 9)}\nwhy` }], PR).map((entry) => entry.head)).toEqual([HEAD]);
    // A withdrawal for a head that has no round 1 removes nothing.
    expect(countFixRounds([...both, { summary: `fix-round-withdrawn 1 pr=${PR} head=${'c'.repeat(40)}\nwhy` }], PR)).toBe(2);
    // Before the head was recorded, a withdrawal matched the newest round with that number.
    expect(parseFixRounds([...both, { summary: `fix-round-withdrawn 1 pr=${PR}\nwhy` }], PR).map((entry) => entry.head)).toEqual([HEAD]);
  });
});

describe('runFixRound — one decision at a time per PR (review F-B)', () => {
  it('two parallel same-head executor calls dispatch exactly one executor', async () => {
    const h = harness({ delay: true });
    const results = await Promise.all([runFixRound(h.ctx, args()), runFixRound(h.ctx, args())]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(h.dispatched).toHaveLength(1);
    expect(countFixRounds(h.journal, PR)).toBe(1);
  });

  it('two parallel author calls burn one round, not two', async () => {
    const h = harness({ delay: true });
    const call = () => runFixRound(h.ctx, args({ route: 'author', author_holder: 'w9' }));
    const results = await Promise.all([call(), call()]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(countFixRounds(h.journal, PR)).toBe(1);
  });

  it('serialises across spellings of the PR, since the lock key is the canonical one', async () => {
    const h = harness({ delay: true });
    const results = await Promise.all([
      runFixRound(h.ctx, args()),
      runFixRound(h.ctx, args({ pr: 'XTRM-dev/specialists#0610' })),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(h.dispatched).toHaveLength(1);
  });

  it('does not hold the lock while the coordinator is asked', async () => {
    const h = harness();
    await runFixRound(h.ctx, args({ head_sha: HEAD }));
    await runFixRound(h.ctx, args({ head_sha: HEAD_2 }));
    let answer!: (text: string) => void;
    h.ctx.escalate = (body) => {
      h.escalations.push(body);
      // Only the first ask waits for a human; the rest are answered at once.
      return h.escalations.length === 1 ? new Promise<string>((resolve) => { answer = resolve; }) : Promise.resolve('already escalated');
    };
    const waiting = runFixRound(h.ctx, args({ head_sha: 'c'.repeat(40) }));
    await vi.waitFor(() => expect(h.escalations).toHaveLength(1));
    // Another call for the same PR is decided while the first still waits for a human.
    const other = await runFixRound(h.ctx, args({ head_sha: 'd'.repeat(40) }));
    expect(other.text).toContain('fix_round_limit');
    answer('coordinator takes it');
    expect((await waiting).text).toContain('coordinator takes it');
  });

  it('declares the tool sequential, because Pi runs a message\'s tool calls in parallel by default', () => {
    const h = harness();
    const tools = createFixRoundTools({ defineTool: (definition: unknown) => definition } as never, h.ctx) as Array<{ name: string; executionMode?: string }>;
    expect(tools[0]).toMatchObject({ name: FIX_ROUND_TOOL, executionMode: 'sequential' });
  });
});

describe('runFixRound — Journal summary cap (review F7)', () => {
  const JOURNAL_SUMMARY_MAX = 20_000; // Substrate src/domain/journal.ts
  const findings = (count: number, textLength: number) =>
    Array.from({ length: count }, (_, i) => ({ file: `src/f${i}.ts`, line: i + 1, text: 'y'.repeat(textLength) }));

  it('writes an entry near the cap and never one above Substrate\'s JOURNAL_SUMMARY_MAX', async () => {
    // 30 findings of 580 characters is about 18 000 characters of text: over the cap we allow.
    const h = harness();
    const refused = await runFixRound(h.ctx, args({ findings: findings(30, 590) }));
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain('fix_round_findings_too_long');
    expect(h.journal).toHaveLength(0);

    // 30 x 500 characters is large but inside the cap: written, and under the Journal limit.
    const written = await runFixRound(h.ctx, args({ findings: findings(30, 500) }));
    expect(written.ok).toBe(true);
    expect(h.journal[0]!.summary.length).toBeLessThan(JOURNAL_SUMMARY_MAX);
    expect(h.journal[0]!.summary.length).toBeGreaterThan(15_000);
  });

  it('bounds the withdraw note so a long host error cannot make the withdraw itself fail', async () => {
    const failure = Object.assign(new Error('x'.repeat(50_000)), { reason: 'fix_round_head_moved' });
    const h = harness({ failDispatch: failure });
    await runFixRound(h.ctx, args());
    const withdrawn = h.journal.at(-1)!.summary;
    expect(withdrawn).toMatch(/^fix-round-withdrawn 1 pr=\S+ head=[0-9a-f]{40}\n/);
    expect(withdrawn.length).toBeLessThan(JOURNAL_SUMMARY_MAX);
    expect(countFixRounds(h.journal, PR)).toBe(0);
  });

  it('a Journal that refuses the entry yields a structured refusal and starts nothing', async () => {
    const h = harness();
    h.ctx.appendFinding = async () => { throw new Error('journal summary exceeds 20000 characters'); };
    const outcome = await runFixRound(h.ctx, args());
    expect(outcome).toMatchObject({ ok: false, details: { refused: 'fix_round_entry_unavailable' } });
    expect(outcome.text).toContain('Escalate this blocker to the coordinator');
    expect(h.dispatched).toHaveLength(0);
    expect(h.events).toContain('fix_round_refused');
  });
});

describe('runFixRound — round limit', () => {
  it('escalates to the coordinator on the third request and starts nothing', async () => {
    const h = harness();
    expect((await runFixRound(h.ctx, args({ head_sha: HEAD }))).ok).toBe(true);
    expect((await runFixRound(h.ctx, args({ head_sha: HEAD_2 }))).ok).toBe(true);
    expect(countFixRounds(h.journal, PR)).toBe(2);

    const third = await runFixRound(h.ctx, args({ head_sha: 'c'.repeat(40) }));
    expect(third.ok).toBe(false);
    expect(third.text).toContain('fix_round_limit');
    expect(third.text).toContain('coordinator: take it from here');
    expect(h.dispatched).toHaveLength(2);
    expect(h.escalations).toHaveLength(1);
    expect(h.escalations[0]).toContain(PR);
    expect(h.escalations[0]).toContain('SPECIALISTS-9');
    // No third finding entry was written.
    expect(countFixRounds(h.journal, PR)).toBe(2);
  });

  it('counts per PR: another PR on the same Issue has its own rounds', async () => {
    const h = harness();
    await runFixRound(h.ctx, args({ head_sha: HEAD }));
    await runFixRound(h.ctx, args({ head_sha: HEAD_2 }));
    const other = await runFixRound(h.ctx, args({ pr: 'xtrm-dev/specialists#611', review_url: REVIEW.replace('/610', '/611') }));
    expect(other.ok).toBe(true);
  });

  it('never exceeds the hard cap, whatever the definition asks for', async () => {
    const h = harness({ maxRounds: 9 });
    await runFixRound(h.ctx, args({ head_sha: HEAD }));
    await runFixRound(h.ctx, args({ head_sha: HEAD_2 }));
    const third = await runFixRound(h.ctx, args({ head_sha: 'c'.repeat(40) }));
    expect(third.ok).toBe(false);
    expect(FIX_ROUND_HARD_MAX).toBe(2);
  });

  it('fails closed when the Journal cannot be read', async () => {
    const h = harness();
    h.ctx.listFindings = async () => { throw new Error('journal unavailable'); };
    const outcome = await runFixRound(h.ctx, args());
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toContain('fix_round_count_unavailable');
    expect(h.dispatched).toHaveLength(0);
    expect(h.journal).toHaveLength(0);
  });
});
