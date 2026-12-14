import { describe, it, expect, vi } from 'vitest';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../utils/temp-dir.js';
import {
  FIX_ROUND_HARD_MAX,
  FIX_ROUND_TOOL,
  canonicalPr,
  createFileRoundStore,
  createFixRoundTools,
  type RecordedRound,
  buildFixRoundContract,
  countFixRounds,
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

function harness(opts: { maxRounds?: number; failDispatch?: Error; store?: boolean; delay?: boolean } = {}) {
  const journal: Array<{ sequence: number; summary: string; ref?: string }> = [];
  const stored = new Map<string, RecordedRound[]>();
  const dispatched: Array<Parameters<FixRoundToolContext['dispatchExecutor']>[0]> = [];
  const escalations: string[] = [];
  const events: string[] = [];
  const ctx: FixRoundToolContext = {
    executor: 'executor',
    maxRounds: opts.maxRounds ?? 2,
    self: 'specialist::pr-reviewer',
    activationId: 'act:review',
    ...(opts.store === false ? {} : {
      rounds: {
        load: async (pr: string) => (stored.get(pr) ?? []).map((row) => ({ ...row })),
        save: async (pr: string, rounds: readonly RecordedRound[]) => { stored.set(pr, rounds.map((row) => ({ ...row }))); },
      },
    }),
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
  return { ctx, journal, dispatched, escalations, events, stored };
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
    expect(h.journal.at(-1)!.summary).toMatch(/^fix-round-withdrawn 1 pr=/);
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
  const spend = async (h: ReturnType<typeof harness>) => {
    await runFixRound(h.ctx, args({ head_sha: HEAD }));
    await runFixRound(h.ctx, args({ head_sha: HEAD_2 }));
    expect(h.dispatched).toHaveLength(2);
  };

  it('canonicalises the PR: case and leading zeros are one PR', () => {
    expect(canonicalPr('XTRM-dev/Specialists#0610')).toBe('xtrm-dev/specialists#610');
    expect(canonicalPr('a/b#0')).toBeUndefined();
    expect(canonicalPr('a/b#x')).toBeUndefined();
    const result = validateFixRoundArgs(args({ pr: 'XTRM-dev/Specialists#0610' }));
    expect(result.ok && result.value.pr).toBe('xtrm-dev/specialists#610');
  });

  it.each(['XTRM-dev/specialists#610', 'xtrm-dev/specialists#0610', 'xtrm-DEV/Specialists#00610'])(
    'spells of the same PR (%s) do not start the count again',
    async (spelling) => {
      const h = harness();
      await spend(h);
      const third = await runFixRound(h.ctx, args({ pr: spelling, head_sha: 'c'.repeat(40) }));
      expect(third.ok).toBe(false);
      expect(third.text).toContain('fix_round_limit');
      expect(h.dispatched).toHaveLength(2);
      expect(h.escalations).toHaveLength(1);
    },
  );

  it('a replaced reviewer that names its own task Issue reads the same per-PR count', async () => {
    const h = harness();
    await spend(h);
    // The Journal of the OTHER Issue is empty; only the per-PR record can know about the two rounds.
    const third = await runFixRound(h.ctx, args({ issue_ref: 'CORE-2976', head_sha: 'c'.repeat(40) }));
    expect(third.ok).toBe(false);
    expect(third.text).toContain('fix_round_limit');
    expect(h.dispatched).toHaveLength(2);
    expect(h.journal.filter((entry) => entry.ref === 'CORE-2976')).toHaveLength(0);
  });

  it('a head routed under one Issue is not routed again under another', async () => {
    const h = harness();
    await runFixRound(h.ctx, args());
    const again = await runFixRound(h.ctx, args({ issue_ref: 'CORE-2976' }));
    expect(again.ok).toBe(false);
    expect(again.text).toContain('fix_round_head_already_routed');
    expect(h.dispatched).toHaveLength(1);
  });

  it('keeps the per-PR record in step with a withdrawn round', async () => {
    const failure = Object.assign(new Error('refused'), { reason: 'fix_round_head_moved' });
    const h = harness({ failDispatch: failure });
    await runFixRound(h.ctx, args());
    expect(h.stored.get('xtrm-dev/specialists#610') ?? []).toHaveLength(0);
  });

  it('fails closed when the per-PR record cannot be read or written', async () => {
    const broken = harness();
    broken.ctx.rounds = { load: async () => { throw new Error('disk full'); }, save: async () => {} };
    const unread = await runFixRound(broken.ctx, args());
    expect(unread.text).toContain('fix_round_count_unavailable');
    expect(broken.dispatched).toHaveLength(0);

    const unwritable = harness();
    unwritable.ctx.rounds = { load: async () => [], save: async () => { throw new Error('read-only'); } };
    const unsaved = await runFixRound(unwritable.ctx, args());
    expect(unsaved.ok).toBe(false);
    expect(unsaved.text).toContain('fix_round_count_unavailable');
    expect(unwritable.dispatched).toHaveLength(0);
    expect(unwritable.journal.at(-1)!.summary).toMatch(/^fix-round-withdrawn 1 pr=/);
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

describe('createFileRoundStore', () => {
  const dir = () => tempDir('fix-rounds-');

  it('round-trips rounds keyed on the canonical PR and reads an absent PR as none', async () => {
    const root = dir();
    const store = createFileRoundStore(join(root, 'nested'));
    expect(await store.load(PR)).toEqual([]);
    await store.save(PR, [{ round: 1, route: 'author', head: HEAD }]);
    expect(await store.load(PR)).toEqual([{ round: 1, route: 'author', head: HEAD }]);
    expect(await store.load('xtrm-dev/specialists#611')).toEqual([]);
    expect(readdirSync(join(root, 'nested'))).toEqual(['xtrm-dev__specialists__610.json']);
  });

  it('refuses a malformed record instead of reading it as zero rounds', async () => {
    const root = dir();
    const store = createFileRoundStore(root);
    writeFileSync(join(root, 'xtrm-dev__specialists__610.json'), '{"rounds":"nope"}');
    await expect(store.load(PR)).rejects.toThrow(/malformed/);
    writeFileSync(join(root, 'xtrm-dev__specialists__610.json'), 'not json');
    await expect(store.load(PR)).rejects.toThrow();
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
    expect(withdrawn).toMatch(/^fix-round-withdrawn 1 pr=/);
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
