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

import { NativeActivationHost, type ActivationForensicSink } from '../../../src/activation/native-host.js';
import { provisionFixRoundWorkspace, workspaceIdentityFor } from '../../../src/activation/workspace-lease.js';
import { DispatchRejectedError, type FixRoundPlacement } from '../../../src/activation/types.js';
import { FIX_ROUND_TOOL } from '../../../src/activation/fix-round.js';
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
}

function fakeSession(): FakeSession {
  const listeners: Array<(e: PiAgentSessionEvent) => void> = [];
  const messages: unknown[] = [];
  const session = {
    sessionId: 'pi-sess-fix-round',
    messages,
    isIdle: true,
    prompts: [] as string[],
    async prompt(text: string) {
      session.prompts.push(text);
      listeners.forEach((l) => l({ type: 'agent_start' }));
      messages.push({ role: 'assistant', content: 'done' });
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

function makeSdk(created: CreatedSession[]): PiSdk {
  return {
    createAgentSession: async (options?: Record<string, unknown>) => {
      const session = fakeSession();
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

function newHost(opts: { cwd?: string; placements?: Array<{ issueRef: string; role: string; placement: FixRoundPlacement }>; refuseWith?: string } = {}) {
  const journal: Array<{ ref: string; kind: string; sequence: number; summary: string }> = [];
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
  const forensics = collectingSink();
  const workspace = opts.cwd ?? tempDir('fix-round-ws-');
  const host = new NativeActivationHost({
    loader: { get: async (name: string) => specFor(name) } as never,
    workItems,
    forensics,
    loadSdk: async () => makeSdk(created),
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
  return { host, forensics, journal, inlineContracts, created, state };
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
      `fix-round-withdrawn 1 pr=${PR}`,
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
      `fix-round-withdrawn 1 pr=${PR}`,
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
