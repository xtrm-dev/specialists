/**
 * PR-review families (SPECIALISTS-4545).
 *
 * The doctrine rule "one reviewer per PR family; every new head goes to the same reviewer as a
 * delta review" used to be prose a coordinator had to remember. When it was forgotten, a cold
 * `pr-reviewer` re-read the whole PR and the previous findings were lost with the old session.
 *
 * This module owns the vocabulary of that rule: the family key, the dispatch parameters that
 * name a PR and a head, the states in which a live reviewer can take a new head, and the delta
 * prompt. The HOST owns the decision and the resume, because the host is the one place both
 * coordinator surfaces (Pi extension and MCP server) route through.
 *
 * A family key is the Issue ref when the dispatch names one, and `repo#PR` otherwise. A lookup
 * prefers the exact family key and falls back to the PR pair, so a follow-up Issue that reviews
 * the same PR still reaches the reviewer that already holds the findings.
 */

import type { ActivationSnapshot, ActivationState } from './types.js';

/** The only specialist whose dispatch is family-resumed. Never name-matched for others. */
export const PR_REVIEWER_SPECIALIST = 'pr-reviewer';

/**
 * One dispatch's review identity.
 *
 * `pr` is normalised to `owner/repo#N`; `head` to a lowercase hex SHA. Absent means the caller
 * did not name one — never fabricated.
 */
export interface ReviewRequest {
  pr?: string;
  head?: string;
  /**
   * Force a new reviewer even when a live one owns the family. The forced choice is journaled:
   * replacing the reviewer that already read the PR is a decision, not an implementation detail.
   */
  fresh?: boolean;
}

/** Which activation served the dispatch, and what the family looked like before it. */
export interface ReviewDispatchOutcome {
  /** `started`: no live reviewer held the family. `resumed`: the live one took the new head. */
  mode: 'started' | 'resumed' | 'fresh';
  familyKey: string;
  pr?: string;
  head?: string;
  /** The head the previous activation last recorded (resumed / fresh only). */
  previousHead?: string;
  /** The activation that held the family before this dispatch (resumed / fresh only). */
  previousActivationId?: string;
  previousState?: string;
}

/**
 * States in which the family's reviewer can take a new head as a delta review.
 *
 * Deliberately narrower than `RESUMABLE_STATES` in registry.ts: `needs_reply` and `escalated`
 * mean the reviewer is waiting for the COORDINATOR to answer, and a new prompt would race the
 * outstanding ask. Those states are busy here, not resumable.
 */
export const FAMILY_RESUMABLE_STATES: ReadonlySet<ActivationState> = new Set<ActivationState>([
  'settled',
  'waiting',
]);

/**
 * States that hold the family but cannot take a new head. A second dispatch while one of these
 * is live is refused, never silently turned into a second reviewer.
 */
export const FAMILY_BUSY_STATES: ReadonlySet<ActivationState> = new Set<ActivationState>([
  'starting',
  'running',
  'stopping',
  'needs_reply',
  'escalated',
  'uncertain',
]);

const PR_SHORTHAND = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/;
const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const PR_PATH = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)$/i;
const HEAD_SHA = /^[0-9a-f]{7,40}$/;

/**
 * Normalise a PR locator to `owner/repo#N`, or return undefined when it names no PR.
 *
 * Accepts `owner/repo#123`, a GitHub PR URL, and `owner/repo/pull/123`. Owner and repo are
 * lowercased because GitHub treats the pair case-insensitively; a family key that differed only
 * by case would start a second reviewer for the same PR.
 */
export function normalizePrRef(raw: string | undefined): string | undefined {
  const value = (raw ?? '').trim();
  if (!value) return undefined;
  const match = PR_SHORTHAND.exec(value) ?? PR_URL.exec(value) ?? PR_PATH.exec(value);
  if (!match) return undefined;
  const [, owner, repo, number] = match;
  const n = Number(number);
  if (!Number.isSafeInteger(n) || n <= 0) return undefined;
  return `${owner.toLowerCase()}/${repo.toLowerCase()}#${n}`;
}

/** Normalise a head SHA to lowercase hex, or return undefined when it is not a commit id. */
export function normalizeHeadSha(raw: string | undefined): string | undefined {
  const value = (raw ?? '').trim().toLowerCase();
  return HEAD_SHA.test(value) ? value : undefined;
}

/**
 * The family key: the Issue ref when one is named, else the repo+PR pair.
 *
 * The two prefixes keep the spaces distinct — an Issue literally named like a PR ref can never
 * collide with the PR key.
 */
export function reviewFamilyKey(args: { issueRef?: string; pr?: string }): string | undefined {
  const issueRef = (args.issueRef ?? '').trim();
  if (issueRef) return `issue:${issueRef}`;
  return args.pr ? `pr:${args.pr}` : undefined;
}

/** The adapter-side refusal codes the shared gate emits (all present in rejection.ts). */
export type ReviewRefusalCode =
  | 'review_params_unsupported'
  | 'invalid_pr_ref'
  | 'invalid_head_sha'
  | 'review_family_required';

export type ReviewParamValidation =
  | { ok: true; review?: ReviewRequest }
  | { ok: false; code: ReviewRefusalCode; reason: string; fix: string };

/**
 * The dispatch-parameter gate, shared by both coordinator surfaces.
 *
 * The review parameters are accepted for `pr-reviewer` only: applying them to another role would
 * silently promise a family behaviour that role does not have.
 */
export function validateReviewParams(args: {
  specialist: string;
  issueRef?: string;
  inline: boolean;
  pr?: string;
  headSha?: string;
  fresh?: boolean;
}): ReviewParamValidation {
  const rawPr = (args.pr ?? '').trim();
  const rawHead = (args.headSha ?? '').trim();
  const fresh = args.fresh === true;
  if (!rawPr && !rawHead && !fresh) return { ok: true };

  if (args.specialist !== PR_REVIEWER_SPECIALIST) {
    return {
      ok: false,
      code: 'review_params_unsupported',
      reason: 'pr, head_sha and fresh only apply to a pr-reviewer dispatch — they name a review '
        + `family, and '${args.specialist}' has none`,
      fix: 'Drop pr/head_sha/fresh, or dispatch pr-reviewer for a PR review.',
    };
  }
  if (args.inline) {
    return {
      ok: false,
      code: 'review_params_unsupported',
      reason: 'pr, head_sha and fresh cannot be used with an inline contract — the host creates '
        + 'that Issue during dispatch, so the review family cannot be keyed before it exists',
      fix: 'Dispatch pr-reviewer against an existing issue_ref when the review family must be reused.',
    };
  }
  const pr = normalizePrRef(rawPr);
  if (rawPr && !pr) {
    return {
      ok: false,
      code: 'invalid_pr_ref',
      reason: `pr '${rawPr}' is not a usable PR locator — the family key would be a guess`,
      fix: 'Use owner/repo#123 or the GitHub PR URL, e.g. xtrm-dev/specialists#602.',
    };
  }
  const head = normalizeHeadSha(rawHead);
  if (rawHead && !head) {
    return {
      ok: false,
      code: 'invalid_head_sha',
      reason: `head_sha '${rawHead}' is not a commit id — a delta review needs a real head`,
      fix: 'Pass the commit SHA (7-40 hex characters), e.g. the PR head from `gh pr view --json headRefOid`.',
    };
  }
  if (!pr && !(args.issueRef ?? '').trim()) {
    return {
      ok: false,
      code: 'review_family_required',
      reason: 'pr, head_sha and fresh need a review family, and neither issue_ref nor pr names one',
      fix: 'Pass issue_ref for the family, or pr with owner/repo#123.',
    };
  }
  return {
    ok: true,
    review: {
      ...(pr ? { pr } : {}),
      ...(head ? { head } : {}),
      ...(fresh ? { fresh: true } : {}),
    },
  };
}

/** What the resumed reviewer needs to know about the Issue this dispatch names. */
export interface ReviewIssueContext {
  /** The Issue this dispatch names, when it names one. */
  ref?: string;
  /** That Issue's CURRENT revision, when it could be read. */
  revision?: number;
  /** The Issue the reviewer's own contract was pinned to at dispatch. */
  pinnedRef?: string;
  pinnedRevision?: number;
}

/**
 * The resume prompt for a new head.
 *
 * The reviewer keeps its context and its findings; this prompt names only what changed. It is a
 * delta review instruction, never a re-dispatch: the child must not re-read unaffected files.
 */
export function deltaReviewPrompt(args: {
  familyKey: string;
  pr?: string;
  head?: string;
  previousHead?: string;
  issue?: ReviewIssueContext;
}): string {
  const lines = [
    'PR-review family resume (delta review, SPECIALISTS-4545).',
    `Family: ${args.familyKey}.`,
    args.pr ? `PR: ${args.pr}.` : 'PR: the one named in your pinned Issue contract.',
    args.head
      ? `New head to review: ${args.head}.`
      : 'New head: not named in this dispatch — read the current head with `gh pr view <pr> --json headRefOid`.',
    args.previousHead
      ? `Previously reviewed head: ${args.previousHead}.`
      : 'Previously reviewed head: none recorded by the runtime — use the head in your own prior verdict.',
    '',
    'One reviewer owns this family. This dispatch resumed you instead of starting a cold reviewer,',
    'because your context already holds the findings.',
    args.previousHead && args.head
      ? `Audit only \`git diff ${args.previousHead}..${args.head}\` (plus any regression it introduces).`
      : 'Audit only the range since the head you last reviewed.',
    'Carry your prior findings forward as a checklist, re-run the mandatory checks at the new head',
    '(CI rollup, OCR preflight with --from <previous> --to <new>, head pin), post ONE formal review',
    'at the new head, and escalate the verdict as usual. Do not re-review unaffected files.',
  ];
  const issue = args.issue;
  if (issue?.ref && issue.pinnedRef && issue.ref !== issue.pinnedRef) {
    // A cross-Issue family: the host resumed THIS reviewer because the PR is the same, but the
    // contract it is bound to is still its own. Say so instead of implying a re-pin that did not
    // happen (pr-review 2026-12-13, MEDIUM).
    lines.push(
      '',
      `This dispatch names Issue ${issue.ref}, but your pinned contract is ${issue.pinnedRef}.`,
      `Your contract stays ${issue.pinnedRef}: use ${issue.ref} only as context for this head, and`,
      'escalate any conflict between the two to your dispatcher instead of assuming it.',
    );
  }
  if (issue?.ref && issue.revision !== undefined && issue.pinnedRevision !== undefined
    && issue.revision !== issue.pinnedRevision) {
    lines.push(
      '',
      `${issue.ref} is now at revision ${issue.revision} (you were dispatched on revision`,
      `${issue.pinnedRevision}). Re-read the contract at its new revision; if its scope or scrutiny`,
      'changed, escalate that before the review.',
    );
  }
  return lines.join('\n');
}

/** The tool payload for a dispatch served by the family logic (snake_case, one shape). */
export function reviewOutcomePayload(outcome: ReviewDispatchOutcome): Record<string, unknown> {
  return {
    mode: outcome.mode,
    family_key: outcome.familyKey,
    ...(outcome.pr ? { pr: outcome.pr } : {}),
    ...(outcome.head ? { head: outcome.head } : {}),
    ...(outcome.previousHead ? { previous_head: outcome.previousHead } : {}),
    ...(outcome.previousActivationId ? { previous_activation_id: outcome.previousActivationId } : {}),
    ...(outcome.previousState ? { previous_state: outcome.previousState } : {}),
  };
}

/**
 * Live activations that hold a family: the exact family key plus the repo+PR fallback.
 *
 * Newest first across the union, because both keys describe the same PR and the reviewer with
 * the freshest context is the one that should take the next head. Exported for the host's
 * decision and for tests.
 */
export function matchingFamilyActivations(
  activations: readonly ActivationSnapshot[],
  familyKey: string,
  pr?: string,
): ActivationSnapshot[] {
  const rows = activations.filter(a => a.specialist === PR_REVIEWER_SPECIALIST);
  // The exact family key is the Issue ref (`issue:<ref>`), which names the WORK, not the PR: a
  // second PR under the same Issue must not reach a reviewer holding another one (HIGH review
  // finding, 2026-12-13). A row that recorded no PR yet is not excluded — it may be the very
  // reviewer this dispatch is about to give its first head.
  const samePr = (a: ActivationSnapshot): boolean => !pr || !a.reviewPr || a.reviewPr === pr;
  const exact = rows.filter(a => a.reviewFamilyKey === familyKey && samePr(a));
  const byPr = pr ? rows.filter(a => a.reviewFamilyKey !== familyKey && a.reviewPr === pr) : [];
  // Newest first, with LIST ORDER as the tie-break: two dispatches in the same millisecond share
  // `startedAt`, and without the tie-break a superseded running reviewer could sort above the
  // replacement that already took its head. The registry lists oldest first.
  return [...exact, ...byPr]
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (b.row.startedAt - a.row.startedAt) || (b.index - a.index))
    .map((entry) => entry.row);
}
