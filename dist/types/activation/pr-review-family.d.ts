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
export declare const PR_REVIEWER_SPECIALIST = "pr-reviewer";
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
export declare const FAMILY_RESUMABLE_STATES: ReadonlySet<ActivationState>;
/**
 * States that hold the family but cannot take a new head. A second dispatch while one of these
 * is live is refused, never silently turned into a second reviewer.
 */
export declare const FAMILY_BUSY_STATES: ReadonlySet<ActivationState>;
/**
 * Normalise a PR locator to `owner/repo#N`, or return undefined when it names no PR.
 *
 * Accepts `owner/repo#123`, a GitHub PR URL, and `owner/repo/pull/123`. Owner and repo are
 * lowercased because GitHub treats the pair case-insensitively; a family key that differed only
 * by case would start a second reviewer for the same PR.
 */
export declare function normalizePrRef(raw: string | undefined): string | undefined;
/** Normalise a head SHA to lowercase hex, or return undefined when it is not a commit id. */
export declare function normalizeHeadSha(raw: string | undefined): string | undefined;
/**
 * The family key: the Issue ref when one is named, else the repo+PR pair.
 *
 * The two prefixes keep the spaces distinct — an Issue literally named like a PR ref can never
 * collide with the PR key.
 */
export declare function reviewFamilyKey(args: {
    issueRef?: string;
    pr?: string;
}): string | undefined;
/** The adapter-side refusal codes the shared gate emits (all present in rejection.ts). */
export type ReviewRefusalCode = 'review_params_unsupported' | 'invalid_pr_ref' | 'invalid_head_sha' | 'review_family_required';
export type ReviewParamValidation = {
    ok: true;
    review?: ReviewRequest;
} | {
    ok: false;
    code: ReviewRefusalCode;
    reason: string;
    fix: string;
};
/**
 * The dispatch-parameter gate, shared by both coordinator surfaces.
 *
 * The review parameters are accepted for `pr-reviewer` only: applying them to another role would
 * silently promise a family behaviour that role does not have.
 */
export declare function validateReviewParams(args: {
    specialist: string;
    issueRef?: string;
    inline: boolean;
    pr?: string;
    headSha?: string;
    fresh?: boolean;
}): ReviewParamValidation;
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
export declare function deltaReviewPrompt(args: {
    familyKey: string;
    pr?: string;
    head?: string;
    previousHead?: string;
    issue?: ReviewIssueContext;
}): string;
/** The tool payload for a dispatch served by the family logic (snake_case, one shape). */
export declare function reviewOutcomePayload(outcome: ReviewDispatchOutcome): Record<string, unknown>;
/**
 * Live activations that hold a family: the exact family key plus the repo+PR fallback.
 *
 * Newest first across the union, because both keys describe the same PR and the reviewer with
 * the freshest context is the one that should take the next head. Exported for the host's
 * decision and for tests.
 */
export declare function matchingFamilyActivations(activations: readonly ActivationSnapshot[], familyKey: string, pr?: string): ActivationSnapshot[];
//# sourceMappingURL=pr-review-family.d.ts.map