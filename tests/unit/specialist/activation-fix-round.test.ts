import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Same guard as the Phase-1 host test: the native path must never spawn a subprocess. */
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => {
      throw new Error(`native activation must not spawn a subprocess; got spawn(${String(args[0])})`);
    },
  };
});

import { HOST_TOOL_NAMES, NativeActivationHost, type ActivationForensicSink } from '../../../src/activation/native-host.js';
import { provisionFixRoundWorkspace, workspaceIdentityFor } from '../../../src/activation/workspace-lease.js';
import { DispatchRejectedError, type FixRoundPlacement } from '../../../src/activation/types.js';
import { FIX_ROUND_TOOL } from '../../../src/activation/fix-round.js';
import { ASK_TOOL, ESCALATE_TOOL } from '../../../src/activation/ask-tool.js';
import { SpecialistSchema } from '../../../src/specialist/schema.js';
import { testWorkItems } from '../../utils/test-work-items.js';
import { FAKE_AGENT_DIR, FakeResourceLoader } from '../../utils/pi-resource-loader-double.js';
import { tempDir } from '../../utils/temp-dir.js';
import type { PiAgentSessionLike, PiAgentSessionEvent, PiSdk } from '../../../src/activation/pi-sdk.js';

/**
 * SPECIALISTS-4544 — the fix round, through the REAL host.
 *
 * The replay the contract asks for: a PARTIAL reviewer calls `dispatch_fix_round`, the finding
 * entry lands on the PR's Issue, ONE executor starts on the PR branch with a contract naming the
 * entry, and no message goes to the coordinator. Only the Pi SDK, the work boundary and the git
 * worktree are faked; the host, the tool and the round count are real.
 */

const HEAD = 'a'.repeat(40);
const PR = 'xtrm-dev/specialists#610';
const REVIEW = 'https://github.com/xtrm-dev/specialists/pull/610#pullrequestreview-77';

interface FakeSession extends PiAgentSessionLike {
  prompts: string[];
  /** While set, the NEXT turn never settles: a reviewer that is busy, or an executor still working. */
  holdOpen: boolean;
}

/**
 * How sessions created from now on behave. Read when a session is created, so a test flips it
 * after the reviewer exists and the executor (created later) picks it up.
 */
interface Behaviour {
  mode: 'ok' | 'hold' | 'fail';
  /** In `hold` mode a turn settles once this resolves. */
  gate: Promise<void>;
  release: () => void;
}

function newBehaviour(): Behaviour {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { mode: 'ok', gate, release };
}

function fakeSession(behaviour: Pick<Behaviour, 'mode' | 'gate'> = { mode: 'ok', gate: Promise.resolve() }): FakeSession {
  const listeners: Array<(e: PiAgentSessionEvent) => void> = [];
  const messages: unknown[] = [];
  const session = {
    sessionId: 'pi-sess-fix-round',
    messages,
    isIdle: true,
    prompts: [] as string[],
    holdOpen: false,
    async prompt(text: string) {
      session.prompts.push(text);
      listeners.forEach((l) => l({ type: 'agent_start' }));
      if (session.holdOpen) return new Promise<never>(() => {});
      if (behaviour.mode === 'hold') await behaviour.gate;
      if (behaviour.mode === 'fail') {
        messages.push({ role: 'assistant', content: '', stopReason: 'error', errorMessage: 'boom: provider refused' });
      } else {
        messages.push({ role: 'assistant', content: 'done' });
      }
      listeners.forEach((l) => l({ type: 'agent_end', willRetry: false }));
      listeners.forEach((l) => l({ type: 'agent_settled' }));
    },
    async steer() {}, async followUp() {}, async abort() {},
    dispose() {},
    subscribe(l: (e: PiAgentSessionEvent) => void) {
      listeners.push(l);
      return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
    },
    getActiveToolNames: () => ['read'],
    setActiveToolsByName() {},
    async waitForIdle() {},
  };
  return session as unknown as FakeSession;
}

interface CreatedSession {
  session: FakeSession;
  specialist: string;
  customTools: Array<{ name: string; execute: (id: string, args: unknown) => Promise<{ content: Array<{ text: string }> }> }>;
  tools: string[];
}

function makeSdk(created: CreatedSession[], behaviour: Behaviour = newBehaviour()): PiSdk {
  return {
    createAgentSession: async (options?: Record<string, unknown>) => {
      const session = fakeSession({ mode: behaviour.mode, gate: behaviour.gate });
      if (Array.isArray(options?.tools)) session.getActiveToolNames = () => options!.tools as string[];
      created.push({
        session,
        specialist: String((options as { cwd?: string })?.cwd ?? ''),
        customTools: (options?.customTools ?? []) as CreatedSession['customTools'],
        tools: (options?.tools ?? []) as string[],
      });
      return { session };
    },
    DefaultResourceLoader: FakeResourceLoader,
    getAgentDir: () => FAKE_AGENT_DIR,
    ModelRuntime: { create: async () => ({ hasConfiguredAuth: () => true }) },
    resolveModelScopeWithDiagnostics: () => ({
      scopedModels: [{ model: { id: 'test-model', provider: 'testprov' } }],
      diagnostics: [],
    }),
    defineTool: (d: unknown) => d,
    createEditTool: () => ({ name: 'edit', execute: async () => 'edited' }),
    createWriteTool: () => ({ name: 'write', execute: async () => 'written' }),
    createBashTool: () => ({ name: 'bash', execute: async () => 'ran' }),
    createPowerShellTool: () => ({ name: 'powershell', execute: async () => 'ran' }),
  } as unknown as PiSdk;
}

const CONTRACT = [
  'PROBLEM', 'The PR head needs review.', '',
  'SUCCESS', 'A verdict.', '',
  'SCOPE', 'Review the PR.', '',
  'NON_GOALS', 'Does not merge.', '',
  'CONSTRAINTS', 'Read-only.', '',
  'VALIDATION', 'One review.', '',
  'OUTPUT', 'A verdict.', '',
  'SCRUTINY', 'MEDIUM',
].join('\n');

function specFor(name: string) {
  const reviewer = name === 'pr-reviewer';
  return {
    specialist: {
      metadata: { name, version: '0.0.0-test', description: 'test', category: 'quality' },
      execution: {
        model: 'testprov/test-model',
        permission_required: reviewer ? 'READ_ONLY' : 'HIGH',
        response_format: 'markdown',
        output_type: reviewer ? 'review' : 'codegen',
        bare: false,
        ...(reviewer ? { fix_round: { executor: 'executor', max_rounds: 2 } } : {}),
      },
      prompt: { system: `You are the ${name}.`, task_template: 'Do $bead_id' },
    },
  };
}

function collectingSink(): ActivationForensicSink & { names: string[] } {
  const names: string[] = [];
  return { names, emit(e) { names.push(e.name); } };
}

type HostJournalRow = { ref: string; kind: string; sequence: number; summary: string };

function newHost(opts: { journal?: HostJournalRow[]; prBody?: (pr: string) => Promise<string>; cwd?: string; wake?: { intervalMs: number; attempts: number }; placements?: Array<{ issueRef: string; role: string; placement: FixRoundPlacement }>; refuseWith?: string } = {}) {
  // Pass one array to two hosts: they then share nothing but the Substrate Journal, as real hosts do.
  const journal: HostJournalRow[] = opts.journal ?? [];
  const inlineContracts: Array<{ contract: string; opts?: unknown }> = [];
  const created: CreatedSession[] = [];
  const workItems = testWorkItems({ description: CONTRACT });
  (workItems as unknown as Record<string, unknown>).appendSummaryEntry = async (ref: string, kind: string, summary: string) => {
    const sequence = journal.length + 1;
    journal.push({ ref, kind, sequence, summary });
    return { sequence };
  };
  (workItems as unknown as Record<string, unknown>).listEntrySummaries = async (ref: string, kind: string) =>
    journal.filter((entry) => entry.ref === ref && entry.kind === kind).map(({ sequence, summary }) => ({ sequence, summary }));
  // Flipped by a test AFTER the reviewer started: only the parent lookup of a later fix-round
  // dispatch should see the PR Issue as terminal.
  const state = { lifecycle: 'open' };
  const view = workItems.view.bind(workItems);
  workItems.view = ((ref: string) => ({ ...(view(ref) as object), lifecycleState: state.lifecycle })) as typeof workItems.view;
  workItems.inlineCreate = (async (contract: string, inlineOpts?: unknown) => {
    inlineContracts.push({ contract, opts: inlineOpts });
    // A fresh Issue per dispatch, as in production: a key built from it is never seen twice.
    const ref = `ISSUE-EXEC-${inlineContracts.length}`;
    return { ref, issueId: `iss_${ref}`, claimId: 1 };
  }) as typeof workItems.inlineCreate;
  const notes: Array<{ ref: string; kind: string; summary?: string }> = [];
  const summaryCalls: Array<{ ref: string; kind: string; opts: unknown }> = [];
  workItems.journal = (async (ref: string, kind: string, journalOpts?: { summary?: string }) => {
    notes.push({ ref, kind, summary: journalOpts?.summary });
  }) as typeof workItems.journal;
  const listEntries = (workItems as unknown as Record<string, (ref: string, kind: string, o?: unknown) => Promise<unknown>>).listEntrySummaries!;
  (workItems as unknown as Record<string, unknown>).listEntrySummaries = async (ref: string, kind: string, o?: unknown) => {
    summaryCalls.push({ ref, kind, opts: o });
    return listEntries(ref, kind, o);
  };
  const behaviour = newBehaviour();
  const forensics = collectingSink();
  const workspace = opts.cwd ?? tempDir('fix-round-ws-');
  const host = new NativeActivationHost({
    loader: { get: async (name: string) => specFor(name) } as never,
    workItems,
    forensics,
    loadSdk: async () => makeSdk(created, behaviour),
    ...(opts.wake ? { fixRoundWake: opts.wake } : {}),
    // The PR's xtrm marker: the PR belongs to ISSUE-1, whatever Issue a reviewer is dispatched on.
    prBody: opts.prBody ?? (async () => 'PR body\n\n<!-- xtrm issue=ISSUE-1 holder=author run=r -->'),
    cwd: workspace,
    identityEnvRun: () => ({ status: 0, stdout: JSON.stringify({ env: {} }) }),
    provisionWriterWorkspace: workspaceIdentityFor,
    // `cwd` given: the REAL provisioner runs against a real git repository (default dep).
    ...(opts.cwd ? {} : { provisionFixRoundWorkspace: (cwd: string, issueRef: string, role: string, placement: FixRoundPlacement) => {
      if (opts.refuseWith) {
        throw new DispatchRejectedError(opts.refuseWith, { issueRef, workspace: cwd, note: 'refused by the test' });
      }
      opts.placements?.push({ issueRef, role, placement });
      return workspaceIdentityFor(cwd);
    } }),
  });
  return { host, forensics, journal, inlineContracts, created, state, notes, summaryCalls, behaviour };
}

const toolArgs = (overrides: Record<string, unknown> = {}) => ({
  issue_ref: 'ISSUE-1',
  pr: PR,
  review_url: REVIEW,
  head_sha: HEAD,
  branch: 'xt/w9',
  route: 'executor',
  findings: [
    { file: 'src/a.ts', line: 10, text: 'guard missing' },
    { file: 'src/b.ts', line: 3, text: 'wrong signal asserted' },
  ],
  ...overrides,
});

async function startReviewer(h: ReturnType<typeof newHost>) {
  const handle = await h.host.start({ specialist: 'pr-reviewer', issueRef: 'ISSUE-1', requestedByParticipantId: 'coordinator' });
  await handle.result;
  const tool = h.created[0]!.customTools.find((candidate) => candidate.name === FIX_ROUND_TOOL);
  return { handle, tool };
}

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function repoWithPrBranch() {
  const root = tempDir('fix-round-git-');
  const origin = join(root, 'origin.git');
  const clone = join(root, 'repo');
  mkdirSync(origin);
  sh(origin, 'init', '--bare', '-b', 'main');
  sh(root, 'clone', origin, clone);
  sh(clone, 'config', 'user.email', 't@example.com');
  sh(clone, 'config', 'user.name', 't');
  mkdirSync(join(clone, 'src'));
  writeFileSync(join(clone, 'src/a.ts'), 'a\n');
  sh(clone, 'add', '.');
  sh(clone, 'commit', '-m', 'base');
  sh(clone, 'push', 'origin', 'main');
  sh(clone, 'checkout', '-b', 'xt/w9');
  writeFileSync(join(clone, 'src/b.ts'), 'b\n');
  sh(clone, 'add', '.');
  sh(clone, 'commit', '-m', 'pr work');
  sh(clone, 'push', 'origin', 'xt/w9');
  sh(clone, 'checkout', 'main');
  return { clone, head: sh(clone, 'rev-parse', 'xt/w9') };
}

describe('fix round through the host', () => {
  it('gives the reviewer the tool and only that dispatch path', async () => {
    const h = newHost();
    const { tool } = await startReviewer(h);
    expect(tool).toBeDefined();
    expect(h.created[0]!.tools).toContain(FIX_ROUND_TOOL);
    // A definition without `fix_round` gets no tool: an executor does not dispatch.
    const exec = await h.host.start({ specialist: 'executor', issueRef: 'ISSUE-1' });
    await exec.result;
    expect(h.created[1]!.customTools.map((candidate) => candidate.name)).not.toContain(FIX_ROUND_TOOL);
  });

  it('PARTIAL -> finding entry -> one executor on the PR branch, with no ask to the coordinator', async () => {
    const placements: Array<{ issueRef: string; role: string; placement: FixRoundPlacement }> = [];
    const h = newHost({ placements });
    const { tool } = await startReviewer(h);

    const result = await tool!.execute('call-1', toolArgs());
    expect(result.content[0]!.text).toContain('dispatched');

    // One finding entry on the PR's Issue, verbatim.
    expect(h.journal).toHaveLength(2);
    expect(h.journal[1]!.summary).toContain('executor: executor ');
    expect(h.journal[0]).toMatchObject({ ref: 'ISSUE-1', kind: 'finding', sequence: 1 });
    expect(h.journal[0]!.summary).toContain(`review: ${REVIEW}`);
    expect(h.journal[0]!.summary).toContain(`head: ${HEAD}`);
    expect(h.journal[0]!.summary).toContain('1. src/a.ts:10 guard missing');

    // One executor, on the PR branch at the reviewed head, limited to the finding files.
    expect(placements).toHaveLength(1);
    expect(placements[0]!.role).toBe('executor');
    expect(placements[0]!.placement).toEqual({ prIssueRef: 'ISSUE-1', branch: 'xt/w9', head: HEAD, files: ['src/a.ts', 'src/b.ts'] });
    expect(h.inlineContracts).toHaveLength(1);
    // The executor's Issue is a child of the PR's Issue (review F3).
    expect(h.inlineContracts[0]!.opts).toMatchObject({ parentId: 'iss_ISSUE-1' });
    const contract = h.inlineContracts[0]!.contract;
    expect(contract).toContain('ISSUE-1');
    expect(contract).toContain(REVIEW);
    expect(contract).toContain('seq 1');
    expect(contract).toContain(HEAD);

    // No ask or escalation reached the coordinator.
    expect(h.forensics.names).not.toContain('clarification_requested');
    expect(h.forensics.names).not.toContain('escalation_raised');
    expect(h.forensics.names).toContain('fix_round_dispatched');
  });

  it('resumes the reviewer for the delta review when the executor settles, with no message to the lead (review F2)', async () => {
    const h = newHost();
    const { handle, tool } = await startReviewer(h);
    const reviewer = h.created[0]!.session;
    expect(reviewer.prompts).toHaveLength(1);

    await tool!.execute('call-1', toolArgs());
    await vi.waitFor(() => expect(reviewer.prompts).toHaveLength(2), { timeout: 3000 });

    const wake = reviewer.prompts[1]!;
    expect(wake).toContain('delta review');
    expect(wake).toContain(`Previously reviewed head: ${HEAD}`);
    expect(wake).toContain('Fix round: executor');
    expect(wake).toContain('YOUR finding list on Issue ISSUE-1');
    expect(h.forensics.names).toContain('fix_round_reviewer_woken');
    expect(h.host.inspect(handle.activationId)?.activationId).toBe(handle.activationId);
    expect(h.host.list().filter((row) => row.specialist === 'pr-reviewer')).toHaveLength(1);
  });

  it('names the reviewer as the executor\'s dispatcher, so settlement does not push to the lead (review F2)', async () => {
    const h = newHost();
    // The reviewer itself is dispatched BY a coordinator session, which is exactly what the
    // executor used to inherit: its completion push went to that session, not to the reviewer.
    const reviewer = await h.host.start({
      specialist: 'pr-reviewer', issueRef: 'ISSUE-1',
      requestedByParticipantId: 'coordinator', coordinatorSessionId: 'lead-session',
    });
    await reviewer.result;
    const tool = h.created[0]!.customTools.find((candidate) => candidate.name === FIX_ROUND_TOOL)!;
    await tool.execute('call-1', toolArgs());

    const lineageOf = (activationId: string) =>
      (h.host as unknown as { registry: { get(id: string): { lineage: Record<string, string> } | undefined } })
        .registry.get(activationId)?.lineage;
    // Control: the reviewer's own completion still goes to the lead that dispatched it.
    expect(lineageOf(reviewer.activationId)).toMatchObject({ coordinatorParticipantId: 'coordinator', coordinatorSessionId: 'lead-session' });

    const executor = h.host.list().find((row) => row.specialist === 'executor');
    expect(executor).toBeDefined();
    const lineage = lineageOf(executor!.activationId);
    expect(lineage?.coordinatorParticipantId).toBe('specialist::pr-reviewer');
    expect(lineage?.coordinatorSessionId).toBeUndefined();
    expect(Object.values(lineage ?? {})).not.toContain('lead-session');
  });

  it('withdraws the round when the PR Issue is terminal, since the executor Issue cannot be parented under it', async () => {
    const h = newHost();
    const { tool } = await startReviewer(h);
    h.state.lifecycle = 'done';
    const result = await tool!.execute('call-1', toolArgs());
    expect(result.content[0]!.text).toContain('parent_terminal');
    expect(h.inlineContracts).toHaveLength(0);
    expect(h.journal.map((entry) => entry.summary.split('\n')[0])).toEqual([
      `fix-round 1/2 pr=${PR} route=executor`,
      `fix-round-withdrawn 1 pr=${PR} head=${HEAD}`,
    ]);
  });

  it('refuses fixRound on a read-tier specialist (review F5)', async () => {
    const h = newHost();
    const refused = await h.host.start({
      specialist: 'pr-reviewer', issueRef: 'ISSUE-1',
      fixRound: { prIssueRef: 'ISSUE-1', branch: 'xt/w9', head: HEAD, files: ['src/a.ts'] },
    }).then(() => null, (error: unknown) => error);
    expect((refused as DispatchRejectedError).reason).toBe('fix_round_requires_writer');
    // Refused before any session or executor Issue exists, and the refusal is forensic evidence.
    expect(h.created).toHaveLength(0);
    expect(h.inlineContracts).toHaveLength(0);
    expect(h.forensics.names).toContain('activation_rejected');
  });

  it('refuses an executor file outside the findings and starts nothing', async () => {
    const placements: Array<{ issueRef: string; role: string; placement: FixRoundPlacement }> = [];
    const h = newHost({ placements });
    const { tool } = await startReviewer(h);

    const result = await tool!.execute('call-1', toolArgs({ files: ['src/a.ts', 'package.json'] }));
    expect(result.content[0]!.text).toContain('fix_round_file_outside_findings');
    expect(placements).toHaveLength(0);
    expect(h.journal).toHaveLength(0);
    expect(h.inlineContracts).toHaveLength(0);
  });

  it('withdraws the round when the host refuses the executor workspace', async () => {
    const h = newHost({ refuseWith: 'fix_round_head_moved' });
    const { tool } = await startReviewer(h);

    const result = await tool!.execute('call-1', toolArgs());
    expect(result.content[0]!.text).toContain('fix_round_head_moved');
    expect(h.journal.map((entry) => entry.summary.split('\n')[0])).toEqual([
      `fix-round 1/2 pr=${PR} route=executor`,
      `fix-round-withdrawn 1 pr=${PR} head=${HEAD}`,
    ]);
  });

  it('escalates the third round to the coordinator through the ask path', async () => {
    const h = newHost();
    const { handle, tool } = await startReviewer(h);
    const heads = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];

    expect((await tool!.execute('c1', toolArgs({ head_sha: heads[0] }))).content[0]!.text).toContain('dispatched');
    expect((await tool!.execute('c2', toolArgs({ head_sha: heads[1] }))).content[0]!.text).toContain('dispatched');

    // The third call blocks on the coordinator's answer: it is the escalate path, not a refusal.
    const third = tool!.execute('c3', toolArgs({ head_sha: heads[2] }));
    await vi.waitFor(() => expect(h.forensics.names).toContain('escalation_raised'));
    expect(h.host.pendingAsks()).toHaveLength(1);
    expect(h.journal.filter((entry) => entry.summary.startsWith('fix-round '))).toHaveLength(2);
    await h.host.answer(h.host.pendingAsks()[0]!.message.messageId, 'coordinator takes the PR');
    const text = (await third).content[0]!.text;
    expect(text).toContain('fix_round_limit');
    expect(text).toContain('coordinator takes the PR');
  });
});

describe('round cap through the real host, bound to the PR Issue (review rounds 2 and 4)', () => {
  const heads = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40), 'd'.repeat(40)];
  const executors = (h: ReturnType<typeof newHost>) => h.host.list().filter((row) => row.specialist === 'executor').length;

  async function spendTwo(h: ReturnType<typeof newHost>, tool: { execute: (id: string, a: unknown) => Promise<{ content: Array<{ text: string }> }> }) {
    expect((await tool.execute('c1', toolArgs({ head_sha: heads[0] }))).content[0]!.text).toContain('dispatched');
    expect((await tool.execute('c2', toolArgs({ head_sha: heads[1] }))).content[0]!.text).toContain('dispatched');
    expect(executors(h)).toBe(2);
  }

  async function thirdIsEscalated(h: ReturnType<typeof newHost>, tool: { execute: (id: string, a: unknown) => Promise<{ content: Array<{ text: string }> }> }, variation: Record<string, unknown>) {
    const third = tool.execute('c3', toolArgs({ head_sha: heads[2], ...variation }));
    await vi.waitFor(() => expect(h.forensics.names).toContain('escalation_raised'), { timeout: 3000 });
    const before = executors(h);
    await h.host.answer(h.host.pendingAsks()[0]!.message.messageId, 'coordinator takes the PR');
    const text = (await third).content[0]!.text;
    expect(text).toContain('fix_round_limit');
    expect(executors(h)).toBe(before);
  }

  it.each([
    ['another case', { pr: 'XTRM-dev/Specialists#610' }],
    ['a leading zero', { pr: 'xtrm-dev/specialists#0610' }],
    ['a .git suffix', { pr: 'xtrm-dev/specialists.git#610' }],
    ['case, zeros and .git together', { pr: 'XTRM-DEV/specialists.GIT#00610' }],
  ])('a third round with %s of the PR is escalated, not dispatched', async (_label, variation) => {
    const h = newHost();
    const { tool } = await startReviewer(h);
    await spendTwo(h, tool!);
    await thirdIsEscalated(h, tool!, variation);
    expect(h.inlineContracts).toHaveLength(2);
  });

  it.each([
    ['another Issue (a replaced reviewer\'s own task)', { issue_ref: 'CORE-2976' }],
    ['another Issue with another spelling of the PR', { pr: 'XTRM-DEV/specialists#00610', issue_ref: 'CORE-2976' }],
  ])('a round naming %s is refused before anything is counted or written', async (_label, variation) => {
    const h = newHost();
    const { tool } = await startReviewer(h);
    await spendTwo(h, tool!);
    const written = h.journal.length;
    const text = (await tool!.execute('c3', toolArgs({ head_sha: heads[2], ...variation }))).content[0]!.text;
    expect(text).toContain('fix_round_issue_mismatch');
    expect(text).toContain('issue_ref: ISSUE-1');
    expect(executors(h)).toBe(2);
    expect(h.journal).toHaveLength(written);
    expect(h.forensics.names).not.toContain('escalation_raised');
  });

  it('two hosts in two cwds share one count through the PR Issue\'s Journal', async () => {
    const journal: HostJournalRow[] = [];
    const hostA = newHost({ journal });
    const hostB = newHost({ journal });
    expect(hostA.host).not.toBe(hostB.host);
    const a = await startReviewer(hostA);
    await spendTwo(hostA, a.tool!);

    // A replaced reviewer on ANOTHER host, dispatched on its own task Issue.
    const replacement = await hostB.host.start({ specialist: 'pr-reviewer', issueRef: 'CORE-2980', requestedByParticipantId: 'coordinator' });
    await replacement.result;
    const toolB = hostB.created[0]!.customTools.find((candidate) => candidate.name === FIX_ROUND_TOOL)!;

    // Its own task Issue is refused: it is not the PR's Issue.
    const own = (await toolB.execute('b1', toolArgs({ head_sha: heads[2], issue_ref: 'CORE-2980' }))).content[0]!.text;
    expect(own).toContain('fix_round_issue_mismatch');
    // The PR's Issue: the Journal both hosts share already holds two rounds, so the cap is spent.
    await thirdIsEscalated(hostB, toolB, {});
    expect(executors(hostB)).toBe(0);
    expect(executors(hostA)).toBe(2);
    expect(journal.filter((entry) => entry.summary.startsWith('fix-round '))).toHaveLength(2);
  });

  it('refuses a PR with no marker even when the reviewer\'s own review family names the PR (B, N12)', async () => {
    const h = newHost({ prBody: async () => 'a PR body with no marker' });
    // The family key is issue:ISSUE-1 and the reviewer's review PR is this PR: the OLD fallback used both.
    const handle = await h.host.start({
      specialist: 'pr-reviewer', issueRef: 'ISSUE-1', requestedByParticipantId: 'coordinator',
      review: { pr: PR, head: heads[0] },
    });
    await handle.result;
    const tool = h.created[0]!.customTools.find((candidate) => candidate.name === FIX_ROUND_TOOL)!;
    const text = (await tool.execute('f1', toolArgs({ head_sha: heads[0] }))).content[0]!.text;
    expect(text).toContain('fix_round_issue_unresolved');
    expect(text).toContain('no usable');
    expect(executors(h)).toBe(0);
    expect(h.journal).toHaveLength(0);
    // Another PR is no better off: there is no family binding left to be loose about.
    const other = (await tool.execute('f2', toolArgs({ pr: 'xtrm-dev/other#5', review_url: 'https://github.com/xtrm-dev/other/pull/5#pullrequestreview-1', head_sha: heads[1] }))).content[0]!.text;
    expect(other).toContain('fix_round_issue_unresolved');
    expect(executors(h)).toBe(0);
  });

  it('two reviewers on different task Issues cannot split a marker-less PR\'s count (review B probe)', async () => {
    const journal: HostJournalRow[] = [];
    const hostA = newHost({ journal, prBody: async () => 'no marker' });
    const hostB = newHost({ journal, prBody: async () => 'no marker' });
    const a = await startReviewer(hostA);
    const handleB = await hostB.host.start({ specialist: 'pr-reviewer', issueRef: 'ISSUE-2', requestedByParticipantId: 'coordinator', review: { pr: PR, head: heads[0] } });
    await handleB.result;
    const toolB = hostB.created[0]!.customTools.find((candidate) => candidate.name === FIX_ROUND_TOOL)!;
    for (let round = 0; round < 3; round += 1) {
      expect((await a.tool!.execute(`a${round}`, toolArgs({ head_sha: heads[round] }))).content[0]!.text).toContain('fix_round_issue_unresolved');
      expect((await toolB.execute(`b${round}`, toolArgs({ head_sha: heads[round], issue_ref: 'ISSUE-2' }))).content[0]!.text).toContain('fix_round_issue_unresolved');
    }
    expect(executors(hostA) + executors(hostB)).toBe(0);
    expect(journal).toHaveLength(0);
  });

  it('refuses when the PR cannot be read, naming why', async () => {
    const down = newHost({ prBody: async () => { throw new Error('gh: could not resolve host'); } });
    const { tool } = await startReviewer(down);
    const text = (await tool!.execute('n2', toolArgs())).content[0]!.text;
    expect(text).toContain('fix_round_issue_unresolved');
    expect(text).toContain('could not resolve host');
    expect(executors(down)).toBe(0);
  });

  it('reads the marker past a fenced example, as merge-guard does (A)', async () => {
    const body = [
      'How to mark a PR:',
      '```',
      '<!-- xtrm issue=CORE-2528 holder=example run=example -->',
      '```',
      '> <!-- xtrm issue=CORE-2530 holder=quoted run=quoted -->',
      '<!-- xtrm issue=ISSUE-1 holder=author run=r -->',
    ].join('\n');
    const h = newHost({ prBody: async () => body });
    const { tool } = await startReviewer(h);
    const text = (await tool!.execute('m1', toolArgs())).content[0]!.text;
    expect(text).toContain('dispatched');
    expect(h.journal.every((entry) => entry.ref === 'ISSUE-1')).toBe(true);
    // The fenced and quoted Issues are never the PR's Issue.
    expect((await tool!.execute('m2', toolArgs({ issue_ref: 'CORE-2528', head_sha: heads[1] }))).content[0]!.text).toContain('fix_round_issue_mismatch');
  });

  it('refuses a PR whose body names two different Issues, or an unsafe ref (A)', async () => {
    const two = newHost({ prBody: async () => '<!-- xtrm issue=ISSUE-1 -->\n<!-- xtrm issue=ISSUE-2 -->' });
    const first = await startReviewer(two);
    const ambiguous = (await first.tool!.execute('x1', toolArgs())).content[0]!.text;
    expect(ambiguous).toContain('fix_round_issue_unresolved');
    expect(ambiguous).toContain('different Issues (ISSUE-1, ISSUE-2)');

    const unsafe = newHost({ prBody: async () => '<!-- xtrm issue=-rf-1 -->' });
    const second = await startReviewer(unsafe);
    const text = (await second.tool!.execute('x2', toolArgs())).content[0]!.text;
    expect(text).toContain('fix_round_issue_unresolved');
    expect(text).toContain('not a Substrate ref');
    expect(executors(two) + executors(unsafe)).toBe(0);
  });

});

describe('fix-round wake paths (review item 4 and F-D)', () => {
  const FAST = { intervalMs: 10, attempts: 6 };
  const reviewerRow = (h: ReturnType<typeof newHost>) => h.host.list().find((row) => row.specialist === 'pr-reviewer')!;
  const noteText = (h: ReturnType<typeof newHost>) => h.notes.filter((entry) => entry.kind === 'note').map((entry) => entry.summary ?? '').join('\n');

  it('a stopped reviewer gets an undelivered-wake note on the PR Issue, not silence (F-D)', async () => {
    const h = newHost({ wake: FAST });
    const { handle, tool } = await startReviewer(h);
    h.behaviour.mode = 'hold';
    await tool!.execute('call-1', toolArgs());
    await h.host.stop(handle.activationId, 'coordinator stopped the reviewer between rounds');
    h.behaviour.release();
    await vi.waitFor(() => expect(noteText(h)).toContain('fix-round wake undelivered'), { timeout: 3000 });
    const note = noteText(h);
    expect(note).toContain(PR);
    expect(note).toContain('no longer registered');
    expect(note).toContain('executor');
    expect(note).toContain('Coordinator: resume or replace the reviewer');
    expect(h.forensics.names).toContain('fix_round_wake_undelivered');
    expect(h.forensics.names).not.toContain('fix_round_reviewer_woken');
  });

  it('wakes the reviewer with the failure when the executor failed', async () => {
    const h = newHost({ wake: FAST });
    const { tool } = await startReviewer(h);
    const reviewer = h.created[0]!.session;
    h.behaviour.mode = 'fail';
    await tool!.execute('call-1', toolArgs());
    await vi.waitFor(() => expect(reviewer.prompts).toHaveLength(2), { timeout: 3000 });
    const wake = reviewer.prompts[1]!;
    expect(wake).toMatch(/Fix round: executor \S+ ended with status 'failed': its fix may not have landed\./);
    expect(wake).toMatch(/fix (did not land|may not have landed)/);
    expect(wake).not.toContain('settled (completed)');
    expect(wake).toContain('If the head did not move, the fix did not land');
  });

  it('wakes with a plain settled outcome when the executor completed', async () => {
    const h = newHost({ wake: FAST });
    const { tool } = await startReviewer(h);
    const reviewer = h.created[0]!.session;
    await tool!.execute('call-1', toolArgs());
    await vi.waitFor(() => expect(reviewer.prompts).toHaveLength(2), { timeout: 3000 });
    expect(reviewer.prompts[1]).toMatch(/Fix round: executor \S+ settled \(completed\)\./);
  });

  it('does not resume a reviewer that is busy, and reports the exhausted wait instead', async () => {
    const h = newHost({ wake: FAST });
    const { handle, tool } = await startReviewer(h);
    const reviewer = h.created[0]!.session;
    h.behaviour.mode = 'hold';
    await tool!.execute('call-1', toolArgs());
    // The reviewer is mid-turn when the executor settles.
    reviewer.holdOpen = true;
    await h.host.resume(handle.activationId, 'a question that keeps the reviewer busy');
    expect(reviewerRow(h).state).toBe('running');
    h.behaviour.release();
    await vi.waitFor(() => expect(noteText(h)).toContain('fix-round wake undelivered'), { timeout: 3000 });
    expect(noteText(h)).toContain('still busy after 6 checks');
    // Never resumed mid-turn: only the original turn and the busy-making resume reached the session.
    expect(reviewer.prompts).toHaveLength(2);
    expect(h.forensics.names).not.toContain('fix_round_wake_failed');
    expect(h.forensics.names).not.toContain('fix_round_reviewer_woken');
  });

  it('a refused resume writes the failed event, the undelivered event AND the PR Issue note (M26)', async () => {
    const h = newHost({ wake: FAST });
    const { tool } = await startReviewer(h);
    const refusal = new DispatchRejectedError('lease_denied', { note: 'the reviewer workspace is held' });
    vi.spyOn(h.host, 'resume').mockRejectedValue(refusal);
    await tool!.execute('call-1', toolArgs());
    await vi.waitFor(() => expect(noteText(h)).toContain('fix-round wake undelivered'), { timeout: 3000 });
    expect(noteText(h)).toContain('the resume was refused (lease_denied)');
    expect(noteText(h)).toContain(PR);
    expect(h.forensics.names).toContain('fix_round_wake_failed');
    expect(h.forensics.names).toContain('fix_round_wake_undelivered');
    expect(h.forensics.names).not.toContain('fix_round_reviewer_woken');
  });

  it('a refusal that is not a DispatchRejectedError is still reported, as unexpected_error', async () => {
    const h = newHost({ wake: FAST });
    const { tool } = await startReviewer(h);
    vi.spyOn(h.host, 'resume').mockRejectedValue(new Error('boom'));
    await tool!.execute('call-1', toolArgs());
    await vi.waitFor(() => expect(noteText(h)).toContain('fix-round wake undelivered'), { timeout: 3000 });
    expect(noteText(h)).toContain('the resume was refused (unexpected_error)');
  });

  it('reads the finding entries without a limit, so the newest rounds are never hidden', async () => {
    const h = newHost();
    const { tool } = await startReviewer(h);
    await tool!.execute('call-1', toolArgs());
    const reads = h.summaryCalls.filter((call) => call.kind === 'finding');
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((call) => call.opts === undefined)).toBe(true);
  });

  it('keeps every host tool name out of discovery through one list', () => {
    expect([...HOST_TOOL_NAMES].sort()).toEqual([ASK_TOOL, ESCALATE_TOOL, FIX_ROUND_TOOL].sort());
  });
});

describe('fix-round workspace through the real dispatch path (review F6)', () => {
  const executorRows = (h: ReturnType<typeof newHost>) => h.host.list().filter((row) => row.specialist === 'executor');
  const settled = async (h: ReturnType<typeof newHost>, count: number) => {
    await vi.waitFor(() => {
      const rows = executorRows(h);
      expect(rows).toHaveLength(count);
      expect(rows.every((row) => row.state === 'settled')).toBe(true);
    }, { timeout: 5000 });
  };
  const placement = (head: string) => ({ prIssueRef: 'ISSUE-1', branch: 'xt/w9', head, files: ['src/a.ts'] });
  const second = (h: ReturnType<typeof newHost>, head: string) =>
    h.host.start({ specialist: 'executor', contract: CONTRACT, kind: 'task', fixRound: placement(head) });

  it('places the executor on the PR head, reuses that worktree for the next dispatch, and refuses it dirty', async () => {
    const { clone, head } = repoWithPrBranch();
    const h = newHost({ cwd: clone });
    const { tool } = await startReviewer(h);

    // Round through the reviewer's tool: the host provisions the REAL worktree.
    const first = await tool!.execute('call-1', toolArgs({ head_sha: head }));
    expect(first.content[0]!.text).toContain('dispatched');
    await settled(h, 1);
    const firstRow = executorRows(h)[0]!;
    const tree = firstRow.workspace.worktreePath;
    expect(tree).not.toBe(clone);
    expect(sh(tree, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(tree, 'branch', '--show-current')).toBe('');
    expect(firstRow.workspace.branch).toBeUndefined();

    // A later dispatch for the same PR Issue and head gets a NEW executor Issue and the SAME worktree.
    const reused = await second(h, head);
    await reused.result;
    await settled(h, 2);
    expect(reused.issueRef).not.toBe(firstRow.issueRef);
    expect(reused.workspace.worktreePath).toBe(tree);
    expect(h.inlineContracts.map((entry) => (entry.opts as { parentId?: string }).parentId)).toEqual(['iss_ISSUE-1', undefined]);

    // An earlier executor left uncommitted work: the next dispatch is refused and the tree is kept.
    writeFileSync(join(tree, 'src/a.ts'), 'half-done\n');
    const refused = await second(h, head).then(() => null, (error: unknown) => error);
    expect((refused as DispatchRejectedError).reason).toBe('fix_round_workspace_dirty');
    expect(existsSync(join(tree, 'src/a.ts'))).toBe(true);
    expect(sh(tree, 'status', '--porcelain')).toContain('src/a.ts');
  });

  it('never moves a reused tree: an executor that committed and has not pushed keeps its commit (review F-E)', async () => {
    const { clone, head } = repoWithPrBranch();
    const h = newHost({ cwd: clone });
    await startReviewer(h);
    h.behaviour.mode = 'hold';
    const running = await second(h, head);
    const tree = running.workspace.worktreePath;
    // The executor is still working: it holds the lease, and it has committed its fix locally.
    writeFileSync(join(tree, 'src/a.ts'), 'fixed\n');
    sh(tree, 'add', 'src/a.ts');
    sh(tree, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-m', 'the fix, not pushed yet');
    const committed = sh(tree, 'rev-parse', 'HEAD');
    expect(committed).not.toBe(head);

    // A second dispatch for the same head (a drifting caller, or a retry) must not touch that tree.
    const refused = await second(h, head).then(() => null, (error: unknown) => error);
    expect((refused as DispatchRejectedError).reason).toBe('fix_round_workspace_dirty');
    expect(String((refused as DispatchRejectedError).detail.note)).toContain('committed there');
    expect(sh(tree, 'rev-parse', 'HEAD')).toBe(committed);
    expect(sh(tree, 'log', '-1', '--format=%s')).toBe('the fix, not pushed yet');
    h.behaviour.release();
    await running.result;
  });

  it('gives another head its own worktree', async () => {
    const { clone, head } = repoWithPrBranch();
    const h = newHost({ cwd: clone });
    await startReviewer(h);
    const one = await second(h, head);
    await one.result;
    // The branch advances, a new head is reviewed: a different tree, so the old one is not disturbed.
    sh(clone, 'checkout', 'xt/w9');
    writeFileSync(join(clone, 'src/a.ts'), 'a2\n');
    sh(clone, 'commit', '-am', 'author pushed again');
    sh(clone, 'push', 'origin', 'xt/w9');
    const head2 = sh(clone, 'rev-parse', 'xt/w9');
    sh(clone, 'checkout', 'main');
    const two = await second(h, head2);
    await two.result;
    expect(two.workspace.worktreePath).not.toBe(one.workspace.worktreePath);
    expect(sh(two.workspace.worktreePath, 'rev-parse', 'HEAD')).toBe(head2);
  });
});

describe('definition', () => {
  it('accepts the shipped pr-reviewer fix_round section and caps it at 2 rounds', async () => {
    const { readFileSync } = await import('node:fs');
    const shipped = JSON.parse(readFileSync(join(process.cwd(), 'config/specialists/pr-reviewer.specialist.json'), 'utf-8'));
    const parsed = SpecialistSchema.parse(shipped);
    expect(parsed.specialist.execution.fix_round).toEqual({ executor: 'executor', max_rounds: 2 });
    expect(parsed.specialist.execution.permission_required).toBe('LOW');
    expect(parsed.specialist.prompt.system).toContain(FIX_ROUND_TOOL);

    const tooMany = structuredClone(shipped);
    tooMany.specialist.execution.fix_round.max_rounds = 3;
    expect(() => SpecialistSchema.parse(tooMany)).toThrow();
  });
});

describe('provisionFixRoundWorkspace (real git)', () => {
  it('places a detached worktree at the reviewed head, without a branch of its own', () => {
    const { clone, head } = repoWithPrBranch();
    const provisioned = provisionFixRoundWorkspace(clone, 'ISSUE-1', 'executor', { prIssueRef: 'ISSUE-1', branch: 'xt/w9', head, files: ['src/a.ts', 'src/b.ts'] });
    expect(existsSync(join(provisioned.worktreePath, 'src/b.ts'))).toBe(true);
    expect(sh(provisioned.worktreePath, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(provisioned.worktreePath, 'branch', '--show-current')).toBe('');
    // The identity carries no branch: a refused dispatch must not delete the PR's branch.
    expect(provisioned.branch).toBeUndefined();
    expect(provisioned.created).toBe(true);
  });

  it('refuses a file the head does not contain, so a fix round adds no file', () => {
    const { clone, head } = repoWithPrBranch();
    expect(() => provisionFixRoundWorkspace(clone, 'ISSUE-1', 'executor', { prIssueRef: 'ISSUE-1', branch: 'xt/w9', head, files: ['src/new.ts'] }))
      .toThrowError(expect.objectContaining({ reason: 'fix_round_file_missing' }));
  });

  it('refuses when the branch moved past the reviewed head', () => {
    const { clone, head } = repoWithPrBranch();
    sh(clone, 'checkout', 'xt/w9');
    writeFileSync(join(clone, 'src/b.ts'), 'b2\n');
    sh(clone, 'commit', '-am', 'author pushed again');
    sh(clone, 'push', 'origin', 'xt/w9');
    expect(() => provisionFixRoundWorkspace(clone, 'ISSUE-1', 'executor', { prIssueRef: 'ISSUE-1', branch: 'xt/w9', head, files: ['src/b.ts'] }))
      .toThrowError(expect.objectContaining({ reason: 'fix_round_head_moved' }));
  });

  it('refuses to reuse a tree with a local commit, pushed or not, and does not move it (review E)', () => {
    const { clone, head } = repoWithPrBranch();
    const place = (executorIssue: string) =>
      provisionFixRoundWorkspace(clone, executorIssue, 'executor', { prIssueRef: 'ISSUE-1', branch: 'xt/w9', head, files: ['src/b.ts'] });
    const tree = place('ISSUE-EXEC-1').worktreePath;
    writeFileSync(join(tree, 'src/b.ts'), 'fixed\n');
    sh(tree, 'add', 'src/b.ts');
    sh(tree, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-m', 'local fix');
    const committed = sh(tree, 'rev-parse', 'HEAD');

    // Committed, NOT pushed: the tree is clean (`status` is empty) but it is not at the reviewed commit.
    expect(sh(tree, 'status', '--porcelain')).toBe('');
    expect(() => place('ISSUE-EXEC-2')).toThrowError(expect.objectContaining({ reason: 'fix_round_workspace_dirty' }));
    expect(sh(tree, 'rev-parse', 'HEAD')).toBe(committed);

    // Pushed from the tree: still not at the reviewed commit, still refused, still untouched.
    sh(tree, 'push', 'origin', 'HEAD:refs/heads/xt/w9-pushed');
    expect(() => place('ISSUE-EXEC-3')).toThrowError(expect.objectContaining({ reason: 'fix_round_workspace_dirty' }));
    expect(sh(tree, 'rev-parse', 'HEAD')).toBe(committed);
    expect(sh(tree, 'log', '-1', '--format=%s')).toBe('local fix');
  });

  it('keys the worktree on the PR Issue and the head, not on the executor Issue (review F6)', () => {
    const { clone, head } = repoWithPrBranch();
    const place = (executorIssue: string, prIssueRef = 'ISSUE-1', h = head) =>
      provisionFixRoundWorkspace(clone, executorIssue, 'executor', { prIssueRef, branch: 'xt/w9', head: h, files: ['src/b.ts'] });
    const first = place('ISSUE-EXEC-1');
    // Every round auto-creates a new executor Issue; the path must not depend on it.
    const second = place('ISSUE-EXEC-2');
    expect(second.worktreePath).toBe(first.worktreePath);
    expect(second.created).toBe(false);
    // An abbreviated SHA of the same commit keys the same tree.
    expect(place('ISSUE-EXEC-3', 'ISSUE-1', head.slice(0, 9)).worktreePath).toBe(first.worktreePath);
    // Another PR Issue is another tree.
    expect(place('ISSUE-EXEC-4', 'ISSUE-2').worktreePath).not.toBe(first.worktreePath);
    writeFileSync(join(first.worktreePath, 'src/b.ts'), 'half-done\n');
    expect(() => place('ISSUE-EXEC-5'))
      .toThrowError(expect.objectContaining({ reason: 'fix_round_workspace_dirty' }));
  });
});

describe('shipped pr-reviewer prompt agrees with the fix round (review F4)', () => {
  const load = async () => {
    const { readFileSync } = await import('node:fs');
    const shipped = JSON.parse(readFileSync(join(process.cwd(), 'config/specialists/pr-reviewer.specialist.json'), 'utf-8'));
    return { prompt: shipped.specialist.prompt.system as string, description: shipped.specialist.metadata.description as string };
  };

  it('no longer says the coordinator relays each fix, nor that a review is the only write', async () => {
    const { prompt, description } = await load();
    expect(prompt).not.toContain('each new head and each fix after a PARTIAL verdict');
    expect(prompt).not.toContain('Your only write is one formal review');
    expect(description).not.toContain('coordinator ask/escalate only');
  });

  it('names the fix-round writes, the wake paths and the verdict route in the sections that govern them', async () => {
    const { prompt } = await load();
    const keptAlive = prompt.slice(prompt.indexOf('Kept-alive reviewer'));
    expect(keptAlive.slice(0, 900)).toContain('the new head reaches you without the coordinator');
    const writes = prompt.slice(prompt.indexOf('You never edit files'), prompt.indexOf('You never edit files') + 700);
    expect(writes).toContain('dispatch_fix_round');
    expect(writes).toContain('xtmux message-send');
    const step4 = prompt.slice(prompt.indexOf('4. End your turn.'), prompt.indexOf('5. At most 2'));
    expect(step4).toContain('FINAL VERDICT:');
    expect(step4).toContain('specialist_dispatch');
  });
});
