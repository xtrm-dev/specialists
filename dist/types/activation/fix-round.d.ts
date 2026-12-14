/**
 * The fix round — SPECIALISTS-4544.
 *
 * After a PARTIAL review the findings used to travel reviewer -> coordinator -> worker, retold
 * at every hop, and each hop was a wake. This module is the reviewer's own route for them: ONE
 * finding entry on the PR's Issue holds the findings verbatim, and the fix goes either to the
 * PR author (pointed at that entry) or to ONE executor on the PR branch whose contract names
 * the entry. The coordinator learns of a round from the journal, not from a message.
 *
 * The permission model is the shape of the tool, not a flag on the reviewer. A LOW reviewer has
 * no general dispatch tool. It has `dispatch_fix_round`, which can start exactly the Specialist
 * its definition names (`execution.fix_round.executor`), only with a contract THIS module
 * renders, only for files the findings name, and only a bounded number of times per PR. A
 * request outside those limits is refused with a reason before anything is written, so a
 * prompt that drifts cannot widen what the reviewer can reach.
 *
 * Rounds are counted on ONE record that every host shares and the caller cannot vary: the Journal
 * of the PR's own Issue. That Issue is not taken from the caller. The host derives it from the PR
 * (the `issue=` of the PR's xtrm marker, and nothing else) and this module refuses any
 * `issue_ref` that is not that Issue, so a replaced reviewer, a reviewer dispatched by another
 * coordinator in another worktree, or a PR spelled another way (case, leading zeros, `.git`) all
 * read the same count (review rounds 2 and 4). A per-host file was tried and removed: it lived under
 * one host's cwd, so another host saw an empty record.
 *
 * Calls for one PR run one at a time in this process, because the check, the append and the
 * dispatch are one decision. Across processes the shared Journal arbitrates: after its append a
 * call re-reads the Journal and withdraws itself when an earlier entry changes the decision.
 */
import type { PiSdk } from './pi-sdk.js';
import type { ParticipantId } from './types.js';
/** The tool name the reviewer sees. Stable: it appears in the role prompt. */
export declare const FIX_ROUND_TOOL = "dispatch_fix_round";
/** Automatic rounds per PR, whatever a definition asks for. The next one escalates. */
export declare const FIX_ROUND_HARD_MAX = 2;
/** First token of the first line of a round's finding entry. */
export declare const FIX_ROUND_MARKER = "fix-round";
export type FixRoundRoute = 'author' | 'executor';
export interface FixRoundFinding {
    file: string;
    line: number;
    text: string;
}
export interface FixRoundArgs {
    issue_ref: string;
    pr: string;
    review_url: string;
    head_sha: string;
    branch: string;
    route: FixRoundRoute;
    /** The PR author's holder, from the PR marker. Required for `route: "author"`. */
    author_holder?: string;
    findings: FixRoundFinding[];
    /** Optional narrowing of the executor's files. Every entry must be a file a finding names. */
    files?: string[];
}
export interface FixRoundRefusal {
    reason: string;
    note: string;
}
export type FixRoundValidation = {
    ok: true;
    value: FixRoundArgs & {
        files: string[];
    };
} | {
    ok: false;
    refusal: FixRoundRefusal;
};
/** A repo-relative path: no root, no parent segment, no backslash, no whitespace or control char. */
/** `owner/repo#N` in one spelling: lower-case owner and repo, the number without leading zeros. */
export declare function canonicalPr(pr: string): string | undefined;
/** Every `issue=` an xtrm marker declares in a PR body, in body order, skipping fences and quotes. */
export declare function parsePrMarkerIssues(body: string): string[];
export type PrMarkerIssue = {
    kind: 'issue';
    ref: string;
} | {
    kind: 'none';
} | {
    kind: 'ambiguous';
    refs: string[];
} | {
    kind: 'unsafe';
    ref: string;
};
/**
 * The Issue a PR names, by the merge-guard rule: the LAST marker speaks for the PR (a body may be
 * appended to), two markers naming DIFFERENT Issues are a contradiction and name none, and a ref that
 * is not a Substrate ref is never passed on (it is attacker-controlled text on its way to `sb`).
 */
export declare function resolvePrMarkerIssue(body: string): PrMarkerIssue;
export declare function isRepoRelativePath(path: string): boolean;
/**
 * Validate a raw tool call into a request the rest of the module may trust.
 *
 * Everything the executor's reach depends on is decided here, before any write: the file list
 * is the findings' own files, a caller-supplied `files` can only narrow it, and a path outside
 * the repository is refused rather than normalised.
 */
export declare function validateFixRoundArgs(raw: unknown): FixRoundValidation;
export interface RecordedRound {
    /** Journal sequence of the entry that opened the round, when the entry list carried one. */
    sequence?: number;
    round: number;
    route: string;
    head: string;
}
/**
 * The rounds recorded for a PR, oldest first, read from the finding entries' own text.
 *
 * Two markers matter: `fix-round N/M` opens a round and `fix-round-withdrawn N` removes it. A
 * reroute (author -> executor at the same head) is NOT a marker of its own: it is a second
 * `fix-round` entry, so it counts toward the cap like any round. A separate reroute marker that
 * the parser ignored is how one author round could fan out into any number of executors
 * (review F1); one that it merely tracked would still leave the executor outside the cap.
 */
export declare function parseFixRounds(entries: ReadonlyArray<{
    summary: string;
    sequence?: number;
}>, pr: string): RecordedRound[];
/** Rounds recorded for a PR. A withdrawn round does not count; a reroute does. */
export declare function countFixRounds(entries: ReadonlyArray<{
    summary: string;
    sequence?: number;
}>, pr: string): number;
/** The one finding entry of a round: verbatim findings, the review, the head. */
export declare function renderFindingEntry(input: {
    round: number;
    maxRounds: number;
    route: FixRoundRoute;
    authorHolder?: string;
    pr: string;
    branch: string;
    reviewUrl: string;
    head: string;
    findings: readonly FixRoundFinding[];
}): string;
/**
 * The executor's contract for one fix round.
 *
 * The contract names the Issue, the review, the finding entry's sequence and the head, and
 * limits the work to the files the findings name. Built here, never taken from the reviewer's
 * prose: the permission to dispatch is the permission to dispatch THIS contract.
 */
export declare function buildFixRoundContract(input: {
    issueRef: string;
    pr: string;
    round: number;
    maxRounds: number;
    reviewUrl: string;
    findingSeq: number;
    head: string;
    branch: string;
    files: readonly string[];
}): string;
/** What the host gives the tool. Everything it cannot do alone is injected, so tests need no host. */
export interface FixRoundToolContext {
    /** The one Specialist this reviewer may dispatch (`execution.fix_round.executor`). */
    executor: string;
    /** Automatic rounds before escalation, already capped at FIX_ROUND_HARD_MAX. */
    maxRounds: number;
    self: ParticipantId;
    activationId: string;
    /**
     * The Issue the PR belongs to, derived by the host from the PR itself (the `issue=` of its xtrm
     * marker; a marker-less PR has none). Never taken from the caller. Resolves to undefined when
     * the PR names none, which refuses the round.
     */
    resolvePrIssue(pr: string): Promise<string | undefined>;
    /** Whether two Issue refs name one Issue (a ref, an id and an alias all count). */
    sameIssue(left: string, right: string): Promise<boolean>;
    /** Existing finding entries of the Issue, oldest first. */
    listFindings(issueRef: string): Promise<Array<{
        sequence: number;
        summary: string;
    }>>;
    /** Append the round's finding entry; returns its sequence. */
    appendFinding(issueRef: string, summary: string): Promise<{
        sequence: number;
    }>;
    /**
     * Start the executor on the PR branch with a rendered contract. Rejects with the host's refusal
     * (a missing file, an unavailable workspace) so the round can be withdrawn.
     */
    dispatchExecutor(input: {
        executor: string;
        contract: string;
        title: string;
        /** The PR's Issue: where the round is recorded, and whose reviewer the executor reports to. */
        issueRef: string;
        pr: string;
        branch: string;
        head: string;
        files: readonly string[];
    }): Promise<{
        activationId: string;
        issueRef?: string;
    }>;
    /** Raise a blocker to the coordinator and wait for the answer (the escalate path). */
    escalate(body: string): Promise<string>;
    /** Forensic event hook; never decides anything. */
    emit?(name: string, payload?: Record<string, unknown>): void;
}
export interface FixRoundOutcome {
    ok: boolean;
    text: string;
    details: Record<string, unknown>;
}
/** Run one fix-round request. The tool wrapper and the tests both call this. */
export declare function runFixRound(ctx: FixRoundToolContext, raw: unknown): Promise<FixRoundOutcome>;
/** Build the one dispatch tool a fix-round reviewer holds. */
export declare function createFixRoundTools(sdk: PiSdk, ctx: FixRoundToolContext): unknown[];
//# sourceMappingURL=fix-round.d.ts.map