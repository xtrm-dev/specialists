import { describe, it, expect } from 'vitest';
import {
  deltaReviewPrompt,
  FAMILY_BUSY_STATES,
  FAMILY_RESUMABLE_STATES,
  matchingFamilyActivations,
  normalizeHeadSha,
  normalizePrRef,
  reviewFamilyKey,
  reviewOutcomePayload,
  validateReviewParams,
} from '../../../src/activation/pr-review-family.js';
import type { ActivationSnapshot } from '../../../src/activation/types.js';

/**
 * SPECIALISTS-4545 — the PR-review family vocabulary.
 *
 * Pure functions, pinned directly: the normalisers decide what counts as "the same PR" and
 * "the same head", and the gate decides which dispatch may claim a family at all. A loose
 * normaliser here starts a second reviewer for the same PR, which is the defect the issue exists
 * to remove.
 */

describe('normalizePrRef', () => {
  it('accepts the shorthand, a GitHub URL and the owner/repo/pull path', () => {
    expect(normalizePrRef('xtrm-dev/specialists#602')).toBe('xtrm-dev/specialists#602');
    expect(normalizePrRef('https://github.com/xtrm-dev/specialists/pull/602')).toBe('xtrm-dev/specialists#602');
    expect(normalizePrRef('https://github.com/xtrm-dev/specialists/pull/602/files')).toBe('xtrm-dev/specialists#602');
    expect(normalizePrRef('xtrm-dev/specialists/pull/602')).toBe('xtrm-dev/specialists#602');
  });

  it('lowercases owner and repo and trims surrounding whitespace', () => {
    expect(normalizePrRef('  XTRM-Dev/Specialists#602  ')).toBe('xtrm-dev/specialists#602');
  });

  it('refuses anything that does not name a PR', () => {
    for (const bad of ['', '   ', '602', 'somewhere', 'owner/repo', 'owner/repo#0', 'owner/repo#abc', 'https://github.com/owner/repo']) {
      expect({ bad, out: normalizePrRef(bad) }).toEqual({ bad, out: undefined });
    }
  });
});

describe('normalizeHeadSha', () => {
  it('accepts a full SHA and a git abbreviation, lowercased', () => {
    expect(normalizeHeadSha('a'.repeat(40))).toBe('a'.repeat(40));
    expect(normalizeHeadSha('ABC1234')).toBe('abc1234');
    expect(normalizeHeadSha('  deadbeef  ')).toBe('deadbeef');
  });

  it('refuses a non-commit id', () => {
    for (const bad of ['', 'abc123', 'zzzzzzz', 'a'.repeat(41), 'refs/heads/main']) {
      expect({ bad, out: normalizeHeadSha(bad) }).toEqual({ bad, out: undefined });
    }
  });
});

describe('reviewFamilyKey', () => {
  it('keys by the Issue ref and falls back to the PR pair', () => {
    expect(reviewFamilyKey({ issueRef: 'SPECIALISTS-4545', pr: 'a/b#1' })).toBe('issue:SPECIALISTS-4545');
    expect(reviewFamilyKey({ pr: 'a/b#1' })).toBe('pr:a/b#1');
    expect(reviewFamilyKey({})).toBeUndefined();
    expect(reviewFamilyKey({ issueRef: '  ' })).toBeUndefined();
  });
});

describe('validateReviewParams', () => {
  const base = { specialist: 'pr-reviewer', issueRef: 'SPECIALISTS-4545', inline: false };

  it('treats an empty parameter set as an ordinary dispatch', () => {
    expect(validateReviewParams(base)).toEqual({ ok: true });
    expect(validateReviewParams({ ...base, pr: '  ', headSha: '', fresh: false })).toEqual({ ok: true });
  });

  it('normalises the accepted parameters', () => {
    expect(validateReviewParams({
      ...base,
      pr: 'https://github.com/A/B/pull/7',
      headSha: 'ABCDEF1',
      fresh: true,
    })).toEqual({
      ok: true,
      review: { pr: 'a/b#7', head: 'abcdef1', fresh: true },
    });
  });

  it('refuses the parameters for a Specialist with no review family', () => {
    const out = validateReviewParams({ ...base, specialist: 'researcher', pr: 'a/b#1' });
    expect(out).toMatchObject({ ok: false, code: 'review_params_unsupported' });
    expect(out.ok === false && out.fix).toMatch(/pr-reviewer/);
  });

  it('refuses the parameters with an inline contract', () => {
    const out = validateReviewParams({ specialist: 'pr-reviewer', inline: true, fresh: true });
    expect(out).toMatchObject({ ok: false, code: 'review_params_unsupported' });
    expect(out.ok === false && out.reason).toMatch(/inline contract/);
  });

  it('refuses an unusable PR locator', () => {
    expect(validateReviewParams({ ...base, pr: 'nope' })).toMatchObject({
      ok: false, code: 'invalid_pr_ref',
    });
  });

  it('refuses an unusable head', () => {
    expect(validateReviewParams({ ...base, headSha: 'zzzz' })).toMatchObject({
      ok: false, code: 'invalid_head_sha',
    });
  });

  it('refuses review parameters that name no family', () => {
    const out = validateReviewParams({
      specialist: 'pr-reviewer', inline: false, headSha: 'a'.repeat(40),
    });
    expect(out).toMatchObject({ ok: false, code: 'review_family_required' });
    expect(out.ok === false && out.fix).toMatch(/issue_ref/);
  });
});

describe('deltaReviewPrompt', () => {
  it('names the range and the carry-forward rule', () => {
    const prompt = deltaReviewPrompt({
      familyKey: 'issue:SPECIALISTS-4545',
      pr: 'xtrm-dev/specialists#602',
      head: 'b'.repeat(40),
      previousHead: 'a'.repeat(40),
    });
    expect(prompt).toContain('Family: issue:SPECIALISTS-4545.');
    expect(prompt).toContain('PR: xtrm-dev/specialists#602.');
    expect(prompt).toContain(`git diff ${'a'.repeat(40)}..${'b'.repeat(40)}`);
    expect(prompt).toContain('Do not re-review unaffected files.');
  });

  it('names the new Issue and keeps the pinned contract when the two differ (MEDIUM review finding)', () => {
    const prompt = deltaReviewPrompt({
      familyKey: 'pr:a/b#1',
      pr: 'a/b#1',
      head: 'b'.repeat(40),
      previousHead: 'a'.repeat(40),
      issue: { ref: 'ISSUE-2', revision: 4, pinnedRef: 'ISSUE-1', pinnedRevision: 2 },
    });
    expect(prompt).toContain('This dispatch names Issue ISSUE-2, but your pinned contract is ISSUE-1.');
    expect(prompt).toContain('Your contract stays ISSUE-1');
    expect(prompt).toContain('escalate any conflict');
    expect(prompt).toContain('ISSUE-2 is now at revision 4 (you were dispatched on revision');
    expect(prompt).toContain('2). Re-read the contract at its new revision');
  });

  it('says nothing about the contract when the Issue and revision are unchanged', () => {
    const prompt = deltaReviewPrompt({
      familyKey: 'issue:X',
      head: 'b'.repeat(40),
      previousHead: 'a'.repeat(40),
      issue: { ref: 'X', revision: 3, pinnedRef: 'X', pinnedRevision: 3 },
    });
    expect(prompt).not.toContain('pinned contract is');
    expect(prompt).not.toContain('Re-read the contract at its new revision');
  });

  it('tells the reviewer to read the head when the dispatch named none', () => {
    const prompt = deltaReviewPrompt({ familyKey: 'issue:X' });
    expect(prompt).toContain('not named in this dispatch');
    expect(prompt).toContain('since the head you last reviewed');
  });
});

describe('reviewOutcomePayload', () => {
  it('emits one snake_case shape for both surfaces, omitting absent fields', () => {
    expect(reviewOutcomePayload({
      mode: 'resumed',
      familyKey: 'issue:X',
      head: 'b'.repeat(40),
      previousHead: 'a'.repeat(40),
      previousActivationId: 'act:1',
      previousState: 'settled',
    })).toEqual({
      mode: 'resumed',
      family_key: 'issue:X',
      head: 'b'.repeat(40),
      previous_head: 'a'.repeat(40),
      previous_activation_id: 'act:1',
      previous_state: 'settled',
    });
    expect(reviewOutcomePayload({ mode: 'started', familyKey: 'pr:a/b#1' }))
      .toEqual({ mode: 'started', family_key: 'pr:a/b#1' });
  });
});

describe('matchingFamilyActivations', () => {
  function snapshot(overrides: Partial<ActivationSnapshot> & { startedAt: number }): ActivationSnapshot {
    return {
      activationId: `act:${overrides.startedAt}`,
      participantId: 'p',
      attemptId: 'att:1',
      specialist: 'pr-reviewer',
      issueId: 'iss_1',
      issueRef: 'ISSUE-1',
      issueRevision: 1,
      contractHash: 'h',
      executionBindingId: 'exb_1',
      state: 'settled',
      access: 'read',
      workspace: '/tmp/w',
      piSessionId: 'pi-1',
      configuredModel: 'm',
      requestedModel: 'm',
      resolvedModel: 'm',
      modelOverride: false,
      thinkingOverride: false,
      turnCount: 1,
      ...overrides,
    } as ActivationSnapshot;
  }

  it('matches the exact family key and the recorded PR pair, newest first', () => {
    const exact = snapshot({ startedAt: 10, reviewFamilyKey: 'issue:X' });
    const samePr = snapshot({ startedAt: 20, reviewFamilyKey: 'issue:Y', reviewPr: 'a/b#1' });
    const other = snapshot({ startedAt: 30, reviewFamilyKey: 'issue:Z', reviewPr: 'a/b#2' });
    const wrongRole = snapshot({ startedAt: 40, specialist: 'researcher', reviewPr: 'a/b#1' });

    const rows = matchingFamilyActivations([other, exact, samePr, wrongRole], 'issue:X', 'a/b#1');
    expect(rows.map(r => r.activationId)).toEqual(['act:20', 'act:10']);
  });

  it('does not match an exact key that holds a DIFFERENT PR (HIGH review finding)', () => {
    const otherPr = snapshot({ startedAt: 10, reviewFamilyKey: 'issue:X', reviewPr: 'a/b#2' });
    const samePr = snapshot({ startedAt: 20, reviewFamilyKey: 'issue:X', reviewPr: 'a/b#1' });
    const rows = matchingFamilyActivations([samePr, otherPr], 'issue:X', 'a/b#1');
    expect(rows.map(r => r.activationId)).toEqual(['act:20']);
  });

  it('matches an exact key with no recorded PR, and a row with no PR key at all', () => {
    const unrecorded = snapshot({ startedAt: 10, reviewFamilyKey: 'issue:X' });
    expect(matchingFamilyActivations([unrecorded], 'issue:X', 'a/b#1').map(r => r.activationId))
      .toEqual(['act:10']);
  });

  it('breaks a same-millisecond tie by registry order (the later row is newer)', () => {
    const older = snapshot({ startedAt: 10, reviewFamilyKey: 'issue:X', reviewPr: 'a/b#1' });
    const newer = snapshot({ startedAt: 10, reviewFamilyKey: 'issue:X', reviewPr: 'a/b#1' });
    (newer as { activationId: string }).activationId = 'act:newer';
    expect(matchingFamilyActivations([older, newer], 'issue:X', 'a/b#1').map(r => r.activationId))
      .toEqual(['act:newer', 'act:10']);
  });

  it('does not fall back to the PR pair when none was named', () => {
    const samePr = snapshot({ startedAt: 20, reviewFamilyKey: 'issue:Y', reviewPr: 'a/b#1' });
    expect(matchingFamilyActivations([samePr], 'issue:X')).toEqual([]);
  });
});

describe('family state sets', () => {
  it('resumes only a finished reviewer and treats every other live state as busy', () => {
    expect([...FAMILY_RESUMABLE_STATES].sort()).toEqual(['settled', 'waiting']);
    // needs_reply/escalated are BUSY, not resumable: a new prompt would race the open ask.
    expect(FAMILY_BUSY_STATES.has('needs_reply')).toBe(true);
    expect(FAMILY_BUSY_STATES.has('escalated')).toBe(true);
    expect(FAMILY_BUSY_STATES.has('running')).toBe(true);
    // failed is absent from both sets on purpose — it starts a new reviewer.
    expect(FAMILY_RESUMABLE_STATES.has('failed' as never)).toBe(false);
    expect(FAMILY_BUSY_STATES.has('failed' as never)).toBe(false);
  });
});
