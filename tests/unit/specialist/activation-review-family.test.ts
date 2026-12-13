import { describe, it, expect, vi } from 'vitest';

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
import { DispatchRejectedError } from '../../../src/activation/types.js';
import { createSpecialistDispatchTool } from '../../../src/tools/specialist/activation.tool.js';
import { testWorkItems } from '../../utils/test-work-items.js';
import { FAKE_AGENT_DIR, FakeResourceLoader } from '../../utils/pi-resource-loader-double.js';
import { tempDir } from '../../utils/temp-dir.js';
import type { PiAgentSessionLike, PiAgentSessionEvent, PiSdk } from '../../../src/activation/pi-sdk.js';

/**
 * SPECIALISTS-4545 — one reviewer per PR family.
 *
 * The rule is enforced at dispatch: a `pr-reviewer` dispatch that names a head for a family
 * resumes the reader that already holds it, instead of starting a cold reviewer that re-reads
 * the whole PR. These tests drive the REAL host through that decision; only the Pi SDK, the work
 * boundary and the identity lookup are faked.
 *
 * The fixture spec is a synthetic `pr-reviewer` with READ_ONLY and NO lease waiver: the family
 * decision keys on the Specialist NAME and the activation record, and worktree isolation is a
 * separate concern with its own test (SPECIALISTS-4310). Using the shipped definition here would
 * add a git worktree to every case without exercising a line of family logic.
 */

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const HEAD_C = 'c'.repeat(40);
const PR = 'xtrm-dev/specialists#602';

interface FakeSession extends PiAgentSessionLike {
  disposed: boolean;
  prompts: string[];
  activeTools: string[];
  failNext: boolean;
  holdOpen: boolean;
}

/**
 * A reviewer turn that settles immediately, or fails on demand, or never returns while
 * `holdOpen` is set (a live reviewer the next dispatch must NOT duplicate).
 */
function fakeSession(): FakeSession {
  const listeners: Array<(e: PiAgentSessionEvent) => void> = [];
  const messages: unknown[] = [];
  const session: FakeSession = {
    sessionId: 'pi-sess-review-family',
    messages,
    isIdle: true,
    disposed: false,
    prompts: [],
    failNext: false,
    holdOpen: false,
    activeTools: ['read', 'grep'],
    async prompt(text: string) {
      session.prompts.push(text);
      listeners.forEach(l => l({ type: 'agent_start' }));
      if (session.holdOpen) return new Promise<never>(() => {});
      if (session.failNext) {
        messages.push({ role: 'assistant', content: '', stopReason: 'error', errorMessage: 'boom: provider refused' });
      } else {
        messages.push({ role: 'assistant', content: 'APPROVED — verdict posted at the dispatched head' });
      }
      listeners.forEach(l => l({ type: 'agent_end', willRetry: false }));
      listeners.forEach(l => l({ type: 'agent_settled' }));
    },
    async steer() {}, async followUp() {}, async abort() {},
    dispose() { session.disposed = true; },
    subscribe(l: (e: PiAgentSessionEvent) => void) {
      listeners.push(l);
      return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
    },
    getActiveToolNames: () => session.activeTools,
    setActiveToolsByName(names: string[]) { session.activeTools = names; },
    async waitForIdle() {},
  };
  return session as unknown as FakeSession;
}

function makeSdk(session: PiAgentSessionLike): PiSdk {
  return {
    createAgentSession: async (options?: Record<string, unknown>) => {
      // Model pi's hard filter: the session exposes exactly the tools it was named, so the
      // post-load verification passes for the same reason it does in production.
      if (Array.isArray(options?.tools)) session.getActiveToolNames = () => options!.tools as string[];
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

const REVIEW_CONTRACT = [
  'PROBLEM', 'The PR head moved and needs a delta review.', '',
  'SUCCESS', 'A verdict at the new head.', '',
  'SCOPE', 'Review the PR delta.', '',
  'NON_GOALS', 'Does not merge.', '',
  'CONSTRAINTS', 'Read-only on repos.', '',
  'VALIDATION', 'One formal review at the head.', '',
  'OUTPUT', 'A verdict.', '',
  'SCRUTINY', 'MEDIUM — review only.',
].join('\n');

function loaderFor(spec: Record<string, unknown>) {
  return { get: async () => spec } as never;
}

function prReviewerSpec() {
  return {
    specialist: {
      metadata: { name: 'pr-reviewer', version: '0.0.0-test', description: 'test reviewer', category: 'quality' },
      execution: {
        model: 'testprov/test-model',
        permission_required: 'READ_ONLY',
        response_format: 'markdown',
        output_type: 'review',
        bare: false,
      },
      prompt: { system: 'You are the reviewer.', task_template: 'Review $bead_id' },
    },
  };
}

interface JournalCall {
  ref: string;
  kind: string;
  opts?: Record<string, unknown>;
}

function collectingSink(): ActivationForensicSink & { names: string[]; events: Array<Record<string, unknown>> } {
  const names: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  return {
    names, events,
    emit(e) { names.push(e.name); events.push(e as unknown as Record<string, unknown>); },
  };
}

/**
 * One host per test. `journaled` records every work-boundary journal write so the `fresh`
 * decision can be asserted as durable evidence, not as an emitted counter.
 */
function newHost(session: FakeSession, opts: { journaled?: JournalCall[] } = {}) {
  const journaled = opts.journaled ?? [];
  const workItems = testWorkItems({ description: REVIEW_CONTRACT });
  workItems.journal = (async (ref: string, kind: string, journalOpts?: unknown) => {
    journaled.push({ ref, kind, opts: journalOpts as Record<string, unknown> | undefined });
  }) as typeof workItems.journal;
  const forensics = collectingSink();
  const host = new NativeActivationHost({
    loader: loaderFor(prReviewerSpec()),
    workItems,
    forensics,
    loadSdk: async () => makeSdk(session),
    cwd: tempDir('review-family-ws-'),
    identityEnvRun: () => ({ status: 0, stdout: JSON.stringify({ env: {} }) }),
  });
  return { host, forensics, journaled, workItems };
}

function dispatch(host: NativeActivationHost, extra: Record<string, unknown> = {}) {
  return host.start({
    specialist: 'pr-reviewer',
    issueRef: 'ISSUE-1',
    ...extra,
  });
}

describe('PR-review family — one reviewer per family', () => {
  it('two dispatches for the same PR at different heads reuse one activation id', async () => {
    const session = fakeSession();
    const { host, forensics } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;
    expect(first.review?.mode).toBe('started');
    expect(first.review?.familyKey).toBe('issue:ISSUE-1');
    expect(host.inspect(first.activationId)?.state).toBe('settled');

    const second = await dispatch(host, { review: { pr: PR, head: HEAD_B } });

    // The contract's validation: one activation, a new attempt, the same reviewer.
    expect(second.activationId).toBe(first.activationId);
    expect(second.attemptId).not.toBe(first.attemptId);
    expect(second.review?.mode).toBe('resumed');
    expect(second.review?.previousHead).toBe(HEAD_A);
    expect(second.review?.head).toBe(HEAD_B);
    expect(host.list()).toHaveLength(1);

    // The prompt is a delta instruction naming both heads, not a cold re-dispatch.
    const delta = session.prompts.at(-1) ?? '';
    expect(delta).toContain('delta review');
    expect(delta).toContain(HEAD_A);
    expect(delta).toContain(HEAD_B);
    expect(delta).toContain(`git diff ${HEAD_A}..${HEAD_B}`);

    // The recorded head advances only once the resume is admitted.
    expect(host.inspect(first.activationId)?.reviewHead).toBe(HEAD_B);
    expect(host.inspect(first.activationId)?.reviewFamilyKey).toBe('issue:ISSUE-1');
    expect(host.inspect(first.activationId)?.reviewPr).toBe(PR);
    expect(forensics.names).toContain('reviewer_family_resumed');

    await second.result;
    expect(host.inspect(first.activationId)?.state).toBe('settled');
  });

  it('resumes the same reviewer for every successive head (HIGH review finding: leak)', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;
    const second = await dispatch(host, { review: { pr: PR, head: HEAD_B } });
    await second.result;
    // The third head is the one the leaked in-flight claim used to refuse forever.
    const third = await dispatch(host, { review: { pr: PR, head: HEAD_C } });
    await third.result;

    expect(second.activationId).toBe(first.activationId);
    expect(third.activationId).toBe(first.activationId);
    expect(second.review?.mode).toBe('resumed');
    expect(third.review?.mode).toBe('resumed');
    expect(host.inspect(first.activationId)?.reviewHead).toBe(HEAD_C);
    expect(host.list()).toHaveLength(1);
    expect(session.prompts).toHaveLength(3);
  });

  it('releases the family claim on a refusal, so the next dispatch is served (HIGH review finding)', async () => {
    const session = fakeSession();
    session.holdOpen = true;
    const { host } = newHost(session);

    const running = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    const refused = await dispatch(host, { review: { pr: PR, head: HEAD_B } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect((refused as DispatchRejectedError).reason).toBe('reviewer_family_busy');
    // The refusal must name the activation being admitted, not a placeholder.
    expect((refused as DispatchRejectedError).detail.activationId).toBe(running.activationId);

    // Same-head refusal releases too, and `fresh:true` is not wedged behind a leaked claim.
    session.holdOpen = false;
    const fresh = await dispatch(host, { review: { pr: PR, head: HEAD_B, fresh: true } });
    expect(fresh.review?.mode).toBe('fresh');
    await fresh.result;

    // And the family is served normally afterwards.
    const next = await dispatch(host, { review: { pr: PR, head: HEAD_C } });
    expect(next.activationId).toBe(fresh.activationId);
    expect(next.review?.mode).toBe('resumed');
    await next.result;
  });

  it('releases the family claim after a same-head refusal', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;
    await dispatch(host, { review: { pr: PR, head: HEAD_A } }).then(() => null, (e: unknown) => e);

    const next = await dispatch(host, { review: { pr: PR, head: HEAD_B } });
    expect(next.activationId).toBe(first.activationId);
    expect(next.review?.mode).toBe('resumed');
    await next.result;
  });

  it('releases the family claim when the resume itself is refused (MEDIUM review finding)', async () => {
    const session = fakeSession();
    const { host, forensics } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;

    // A refused resume is rethrown straight out of the dispatch (no `reject`, no admission):
    // the exit that used to leak the claim.
    const resume = vi.spyOn(host, 'resume').mockRejectedValueOnce(
      new DispatchRejectedError('model_unavailable', { note: 'no route for the resumed attempt' }),
    );
    const refused = await dispatch(host, { review: { pr: PR, head: HEAD_B } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect((refused as DispatchRejectedError).reason).toBe('model_unavailable');
    expect(forensics.names).toContain('reviewer_family_resume_failed');

    const next = await dispatch(host, { review: { pr: PR, head: HEAD_B } });
    expect(next.activationId).toBe(first.activationId);
    expect(next.review?.mode).toBe('resumed');
    expect(next.review?.previousHead).toBe(HEAD_A);
    expect(resume).toHaveBeenCalledTimes(2);
    await next.result;
  });

  it('releases the family claim when a refusal is thrown instead of rejected (MEDIUM review finding)', async () => {
    const session = fakeSession();
    const { host, workItems } = newHost(session);

    // The lease refusal is REBUILT and thrown rather than routed through `reject`, and so is any
    // store error: same boundary, and the one the previous fix missed.
    const original = workItems.epicAncestors;
    workItems.epicAncestors = async () => {
      throw new DispatchRejectedError('workspace_held_by_another_writer', { holder: 'act:other' });
    };
    const refused = await dispatch(host, { review: { pr: PR, head: HEAD_A } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect((refused as DispatchRejectedError).reason).toBe('workspace_held_by_another_writer');
    expect(host.list()).toHaveLength(0);

    workItems.epicAncestors = original;
    const good = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    expect(good.review?.mode).toBe('started');
    await good.result;
  });

  it('refuses a pr-less dispatch when the Issue holds more than one PR family', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const a = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await a.result;
    const b = await dispatch(host, { review: { pr: 'xtrm-dev/specialists#603', head: HEAD_B } });
    await b.result;

    const error = await dispatch(host, { review: { head: HEAD_C } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DispatchRejectedError);
    expect((error as DispatchRejectedError).reason).toBe('review_pr_required');
    expect(String((error as DispatchRejectedError).detail.note)).toContain('#602');
    expect(String((error as DispatchRejectedError).detail.note)).toContain('#603');
  });

  it('leaves a forensic trace when the family note cannot be journaled', async () => {
    const session = fakeSession();
    const { host, workItems, forensics } = newHost(session);
    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;
    workItems.journal = async () => { throw new Error('substrate store gone'); };

    const otherIssue = await host.start({
      specialist: 'pr-reviewer',
      issueRef: 'ISSUE-2',
      review: { pr: PR, head: HEAD_B },
    });
    // The dispatch stands...
    expect(otherIssue.activationId).toBe(first.activationId);
    // ...and the missing durable record is not silent.
    expect(forensics.names).toContain('review_family_note_failed');
    await otherIssue.result;
  });

  it('starts a new reviewer for a DIFFERENT PR under the same Issue (HIGH review finding)', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;

    // Same Issue ref, another PR: the family key matches, the PR does not. Resuming would send
    // `git diff A..B` across two different PRs.
    const other = await dispatch(host, { review: { pr: 'xtrm-dev/specialists#603', head: HEAD_B } });

    expect(other.activationId).not.toBe(first.activationId);
    expect(other.review?.mode).toBe('started');
    expect(other.review?.pr).toBe('xtrm-dev/specialists#603');
    expect(host.inspect(other.activationId)?.reviewPr).toBe('xtrm-dev/specialists#603');
    expect(host.inspect(first.activationId)?.reviewPr).toBe(PR);
    expect(host.inspect(first.activationId)?.reviewHead).toBe(HEAD_A);
    await other.result;
  });

  it('never resumes a reviewer on the HEAD it already holds', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;
    const promptsBefore = session.prompts.length;

    const error = await dispatch(host, { review: { pr: PR, head: HEAD_A } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DispatchRejectedError);
    expect((error as DispatchRejectedError).reason).toBe('review_head_unchanged');
    expect(String((error as DispatchRejectedError).detail.note)).toContain(HEAD_A);
    // No turn spent on `git diff A..A`.
    expect(session.prompts.length).toBe(promptsBefore);
    expect(host.list()).toHaveLength(1);
  });

  it('fresh starts a new activation and journals the replacement as a decision', async () => {
    const session = fakeSession();
    const journaled: JournalCall[] = [];
    const { host, forensics } = newHost(session, { journaled });

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;
    const journalCountBefore = journaled.length;

    const fresh = await dispatch(host, { review: { pr: PR, head: HEAD_B, fresh: true } });

    expect(fresh.activationId).not.toBe(first.activationId);
    expect(fresh.review?.mode).toBe('fresh');
    expect(fresh.review?.previousActivationId).toBe(first.activationId);
    expect(fresh.review?.previousHead).toBe(HEAD_A);
    expect(host.list()).toHaveLength(2);

    // Durable, not implicit: one decision entry on the Issue naming what was replaced.
    const decisions = journaled.slice(journalCountBefore).filter(entry => entry.kind === 'decision');
    expect(decisions).toHaveLength(1);
    expect(decisions[0].ref).toBe('ISSUE-1');
    expect(String(decisions[0].opts?.summary)).toContain('fresh pr-reviewer');
    expect(String(decisions[0].opts?.summary)).toContain(first.activationId);
    expect(decisions[0].opts?.activationId).toBe(fresh.activationId);

    expect(forensics.names).toContain('review_family_fresh');
    await fresh.result;
  });

  it('never resumes a failed activation; a new reviewer starts in its place', async () => {
    const session = fakeSession();
    session.failNext = true;
    const { host } = newHost(session);

    const failed = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    const failedResult = await failed.result;
    expect(failedResult.status).toBe('failed');
    expect(host.inspect(failed.activationId)?.state).toBe('failed');

    session.failNext = false;
    const next = await dispatch(host, { review: { pr: PR, head: HEAD_B } });

    expect(next.activationId).not.toBe(failed.activationId);
    expect(next.review?.mode).toBe('started');
    expect(next.review?.previousActivationId).toBeUndefined();
    expect(host.list()).toHaveLength(2);
    await next.result;
  });

  it('lets a FAILED newest reviewer start a new one instead of resuming an older settled one', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const settled = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await settled.result;

    // fresh over the settled reviewer, and this one dies: the family's newest row is failed.
    session.failNext = true;
    const failedFresh = await dispatch(host, { review: { pr: PR, head: HEAD_B, fresh: true } });
    expect((await failedFresh.result).status).toBe('failed');
    session.failNext = false;

    const next = await dispatch(host, { review: { pr: PR, head: HEAD_C } });
    // Neither the failed reviewer nor the superseded settled one is resumed.
    expect(next.activationId).not.toBe(failedFresh.activationId);
    expect(next.activationId).not.toBe(settled.activationId);
    expect(next.review?.mode).toBe('started');
    await next.result;
  });

  it('never resumes a terminal (stopped) activation; a new reviewer starts', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;
    await host.stop(first.activationId, 'test disposal');
    expect(host.inspect(first.activationId)).toBeUndefined();

    const next = await dispatch(host, { review: { pr: PR, head: HEAD_B } });
    expect(next.activationId).not.toBe(first.activationId);
    expect(next.review?.mode).toBe('started');
    await next.result;
  });

  it('lets the newest reviewer speak after fresh superseded a running one (MEDIUM review finding)', async () => {
    const oldSession = fakeSession();
    const newSession = fakeSession();
    oldSession.holdOpen = true;
    const sessions = [oldSession, newSession];
    let created = 0;
    const workItems = testWorkItems({ description: REVIEW_CONTRACT });
    const host = new NativeActivationHost({
      loader: loaderFor(prReviewerSpec()),
      workItems,
      loadSdk: async () => makeSdk(sessions[Math.min(created++, sessions.length - 1)]!),
      cwd: tempDir('review-family-ws-'),
      identityEnvRun: () => ({ status: 0, stdout: JSON.stringify({ env: {} }) }),
    });

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    expect(['starting', 'running']).toContain(host.inspect(first.activationId)?.state);

    // fresh replaces the running reviewer with a NEW one; the old one keeps running.
    const replacement = await dispatch(host, { review: { pr: PR, head: HEAD_B, fresh: true } });
    await replacement.result;
    expect(replacement.activationId).not.toBe(first.activationId);
    expect(host.inspect(first.activationId)?.state).toBe('running');
    expect(host.inspect(replacement.activationId)?.state).toBe('settled');

    // The next head resumes the newest reviewer. The superseded running one must not refuse it.
    const next = await dispatch(host, { review: { pr: PR, head: HEAD_C } });
    expect(next.activationId).toBe(replacement.activationId);
    expect(next.review?.mode).toBe('resumed');
    expect(next.review?.previousHead).toBe(HEAD_B);
    await next.result;
  });

  it('admits exactly one of two concurrent first dispatches for one family', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const [a, b] = await Promise.allSettled([
      dispatch(host, { review: { pr: PR, head: HEAD_A } }),
      dispatch(host, { review: { pr: PR, head: HEAD_B } }),
    ]);

    const fulfilled = [a, b].filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof dispatch>>> => r.status === 'fulfilled');
    const rejected = [a, b].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0]!.reason as DispatchRejectedError).reason).toBe('reviewer_family_busy');
    expect(host.list()).toHaveLength(1);
    await fulfilled[0]!.value.result;
  });

  it('refuses a second dispatch while the family reviewer is running', async () => {
    const session = fakeSession();
    session.holdOpen = true;
    const { host } = newHost(session);

    const running = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    expect(['starting', 'running']).toContain(host.inspect(running.activationId)?.state);

    const error = await dispatch(host, { review: { pr: PR, head: HEAD_B } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DispatchRejectedError);
    expect((error as DispatchRejectedError).reason).toBe('reviewer_family_busy');
    expect(String((error as DispatchRejectedError).detail.note)).toContain(running.activationId);

    // Two heads, still one reviewer: the refusal did not duplicate the family.
    expect(host.list()).toHaveLength(1);
    session.holdOpen = false;
  });

  it('falls back to the repo+PR pair when the dispatch names a different Issue', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;

    const otherIssue = await host.start({
      specialist: 'pr-reviewer',
      issueRef: 'ISSUE-2',
      review: { pr: PR, head: HEAD_B },
    });

    // The family key differs (issue:ISSUE-2) but the PR pair reaches the same reviewer.
    expect(otherIssue.activationId).toBe(first.activationId);
    expect(otherIssue.review?.mode).toBe('resumed');
    expect(otherIssue.review?.familyKey).toBe('issue:ISSUE-2');
    await otherIssue.result;
  });

  it('tells the resumed reviewer which Issue the cross-Issue dispatch named, and records it', async () => {
    const session = fakeSession();
    const journaled: JournalCall[] = [];
    const { host } = newHost(session, { journaled });

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;

    const otherIssue = await host.start({
      specialist: 'pr-reviewer',
      issueRef: 'ISSUE-2',
      review: { pr: PR, head: HEAD_B },
    });
    expect(otherIssue.activationId).toBe(first.activationId);

    // The reviewer's pinned contract is ISSUE-1; the prompt says so instead of implying a re-pin.
    const delta = session.prompts.at(-1) ?? '';
    expect(delta).toContain('This dispatch names Issue ISSUE-2, but your pinned contract is ISSUE-1.');
    expect(delta).toContain('Your contract stays ISSUE-1');

    // And ISSUE-2 gets a durable note: its provenance is not a blank.
    const notes = journaled.filter(entry => entry.kind === 'note' && entry.ref === 'ISSUE-2');
    expect(notes).toHaveLength(1);
    expect(String(notes[0].opts?.summary)).toContain(first.activationId);
    expect(String(notes[0].opts?.summary)).toContain('bound to ISSUE-1');
    await otherIssue.result;
  });

  it('tells the resumed reviewer when its own Issue moved to a newer revision', async () => {
    const session = fakeSession();
    const { host, workItems } = newHost(session);

    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;

    // The Issue is re-attested while the reviewer waits: revision 2, same contract semantics.
    const original = workItems.view.bind(workItems);
    workItems.view = (ref: string) => ({ ...original(ref), revision: 2 });

    const next = await dispatch(host, { review: { pr: PR, head: HEAD_B } });
    const delta = session.prompts.at(-1) ?? '';
    expect(delta).toContain('ISSUE-1 is now at revision 2 (you were dispatched on revision');
    expect(delta).toContain('Re-read the contract at its new revision');
    await next.result;
  });

  it('keeps an ordinary dispatch free of family behaviour', async () => {
    const session = fakeSession();
    const { host } = newHost(session);

    const plain = await dispatch(host);
    await plain.result;
    expect(plain.review).toBeUndefined();
    expect(host.inspect(plain.activationId)?.reviewFamilyKey).toBeUndefined();

    // A second plain dispatch (no review params) starts a second activation as before.
    const again = await dispatch(host);
    expect(again.activationId).not.toBe(plain.activationId);
    await again.result;
  });

  it('refuses review parameters for a Specialist with no review family', async () => {
    const { host } = newHost(fakeSession());
    await expect(host.start({
      specialist: 'researcher',
      issueRef: 'ISSUE-1',
      review: { pr: PR },
    })).rejects.toMatchObject({ reason: 'review_params_unsupported' });
  });

  it('refuses a malformed PR locator and a malformed head at the host boundary', async () => {
    const { host } = newHost(fakeSession());
    await expect(dispatch(host, { review: { pr: 'not a pr' } }))
      .rejects.toMatchObject({ reason: 'invalid_pr_ref' });
    await expect(dispatch(host, { review: { pr: PR, head: 'zzzz' } }))
      .rejects.toMatchObject({ reason: 'invalid_head_sha' });
  });

  it('normalises a PR URL and an uppercase head before recording them', async () => {
    const { host } = newHost(fakeSession());
    const handle = await dispatch(host, {
      review: { pr: `https://github.com/xtrm-dev/specialists/pull/602/files`, head: 'ABC1234' },
    });
    await handle.result;
    const snapshot = host.inspect(handle.activationId);
    expect(snapshot?.reviewPr).toBe(PR);
    expect(snapshot?.reviewHead).toBe('abc1234');
  });
});

describe('PR-review family — dispatch surface', () => {
  const dispatcherLookup = {
    env: { SUBSTRATE_HOLDER: 'sp-lead-1' },
    pid: 4242,
    run: () => ({ status: 0 as const, stdout: JSON.stringify({ name: 'lead', sessionId: 'lead-sess' }) }),
  };

  it('projects the family decision on the tool result and reuses the activation', async () => {
    const session = fakeSession();
    const { host } = newHost(session);
    const first = await dispatch(host, { review: { pr: PR, head: HEAD_A } });
    await first.result;
    const tool = createSpecialistDispatchTool(() => host, undefined, dispatcherLookup);

    const second = await tool.execute({
      specialist: 'pr-reviewer', issue_ref: 'ISSUE-1', pr: PR, head_sha: HEAD_B,
    }) as Record<string, unknown>;

    expect(second.status).toBe('dispatched');
    expect(second.activation_id).toBe(first.activationId);
    expect(second.review).toEqual(expect.objectContaining({
      mode: 'resumed',
      family_key: 'issue:ISSUE-1',
      pr: PR,
      head: HEAD_B,
      previous_head: HEAD_A,
    }));
  });

  it('refuses review parameters on any other Specialist before dispatching', async () => {
    const { host } = newHost(fakeSession());
    const before = host.list().length;
    const tool = createSpecialistDispatchTool(() => host, undefined, dispatcherLookup);

    const out = await tool.execute({
      specialist: 'researcher', issue_ref: 'ISSUE-1', pr: PR,
    }) as Record<string, unknown>;

    expect(out.status).toBe('rejected');
    expect(out.reason).toBe('review_params_unsupported');
    expect(typeof out.fix).toBe('string');
    expect(host.list()).toHaveLength(before);
  });

  it('refuses an unusable PR locator with a structured code and a fix', async () => {
    const { host } = newHost(fakeSession());
    const tool = createSpecialistDispatchTool(() => host, undefined, dispatcherLookup);
    const out = await tool.execute({
      specialist: 'pr-reviewer', issue_ref: 'ISSUE-1', pr: 'somewhere',
    }) as Record<string, unknown>;
    expect(out.status).toBe('rejected');
    expect(out.reason).toBe('invalid_pr_ref');
    expect(String(out.fix)).toContain('owner/repo#123');
  });
});
