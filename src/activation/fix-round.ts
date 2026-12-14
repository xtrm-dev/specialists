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
import { validateContractText } from './contract-sections.js';

/** The tool name the reviewer sees. Stable: it appears in the role prompt. */
export const FIX_ROUND_TOOL = 'dispatch_fix_round';

/** Automatic rounds per PR, whatever a definition asks for. The next one escalates. */
export const FIX_ROUND_HARD_MAX = 2;

/** First token of the first line of a round's finding entry. */
export const FIX_ROUND_MARKER = 'fix-round';
const WITHDRAWN_MARKER = 'fix-round-withdrawn';
const DISPATCHED_MARKER = 'fix-round-dispatched';
/** Substrate's JOURNAL_SUMMARY_MAX (src/domain/journal.ts): a summary above it is refused, not cut. */
const JOURNAL_SUMMARY_MAX = 20_000;
/** What a finding entry may hold: under the Journal cap, with room for the header the entry adds. */
const MAX_ENTRY_CHARS = JOURNAL_SUMMARY_MAX - 2_000;
/** A withdraw note carries a host error text; bound it so the withdraw itself can never be refused. */
const MAX_NOTE_CHARS = 1_000;

/** Findings one round may carry; a longer list is a re-plan, not a fix list. */
const MAX_FINDINGS = 30;
const MAX_FINDING_TEXT = 600;
const MAX_FILES = 30;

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

export type FixRoundValidation =
  | { ok: true; value: FixRoundArgs & { files: string[] } }
  | { ok: false; refusal: FixRoundRefusal };

const refuse = (reason: string, note: string): { ok: false; refusal: FixRoundRefusal } =>
  ({ ok: false, refusal: { reason, note } });

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A repo-relative path: no root, no parent segment, no backslash, no whitespace or control char. */
/** `owner/repo#N` in one spelling: lower-case owner and repo, the number without leading zeros. */
export function canonicalPr(pr: string): string | undefined {
  const match = pr.trim().match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/);
  if (!match) return undefined;
  const number = Number(match[3]);
  if (!Number.isSafeInteger(number) || number < 1) return undefined;
  const owner = match[1]!.toLowerCase();
  // `owner/repo.git` and `owner/repo` are one repository. A name that ends in `.` (which includes `.`
  // and `..`) is no repository name: refused rather than normalised into one.
  const repo = match[2]!.toLowerCase().replace(/\.git$/, '');
  for (const name of [owner, repo]) {
    if (name === '' || name.endsWith('.')) return undefined;
  }
  return `${owner}/${repo}#${number}`;
}

// The marker grammar below is a port of the one XTRM uses everywhere else (core
// cli/src/core/review-posting.ts `parseIssueMarkers`, which merge-guard calls; CORE-2590): an xtrm
// comment, `<!-- xtrm issue=<REF> holder=<h> run=<id> -->`, whose content STARTS with `xtrm`, that
// carries `issue=`, outside fenced code blocks and `>` quote lines. It is kept in step by hand: a
// body that reads one way here and another way in merge-guard would count rounds on one Issue and
// be merged under another.
const XTRM_MARKER = /<!--[ \t]*xtrm[ \t]+([^>]*?)-->/g;
/** A fence opens with up to 3 spaces, then 3+ backticks or 3+ tildes. */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A fence closes on the same character, at least as long, with nothing else. */
const FENCE_CLOSE = /^ {0,3}(`+|~+)[ \t]*$/;
/** The ref format a Substrate Issue uses: an upper-case key, a dash and digits. Safe as an `sb` argument. */
const ISSUE_REF_PATTERN = /^[A-Z][A-Z0-9]*-\d+$/;

/** Every `issue=` an xtrm marker declares in a PR body, in body order, skipping fences and quotes. */
export function parsePrMarkerIssues(body: string): string[] {
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  // CRLF: a body from the GitHub web editor keeps a \r on every line.
  for (const line of (body ?? '').split(/\r?\n/)) {
    if (fence) {
      const close = line.match(FENCE_CLOSE);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) fence = null;
      continue;
    }
    const open = line.match(FENCE_OPEN);
    // A backtick fence's info string may not contain a backtick (CommonMark).
    if (open && !(open[1]![0] === '`' && open[2]!.includes('`'))) {
      fence = { char: open[1]![0]!, length: open[1]!.length };
      continue;
    }
    if (/^\s*>/.test(line)) continue;
    for (const match of line.matchAll(XTRM_MARKER)) {
      for (const part of (match[1] ?? '').trim().split(/\s+/)) {
        const index = part.indexOf('=');
        if (index > 0 && part.slice(0, index) === 'issue' && part.slice(index + 1)) out.push(part.slice(index + 1));
      }
    }
  }
  return out;
}

export type PrMarkerIssue =
  | { kind: 'issue'; ref: string }
  | { kind: 'none' }
  | { kind: 'ambiguous'; refs: string[] }
  | { kind: 'unsafe'; ref: string };

/**
 * The Issue a PR names, by the merge-guard rule: the LAST marker speaks for the PR (a body may be
 * appended to), two markers naming DIFFERENT Issues are a contradiction and name none, and a ref that
 * is not a Substrate ref is never passed on (it is attacker-controlled text on its way to `sb`).
 */
export function resolvePrMarkerIssue(body: string): PrMarkerIssue {
  const issues = parsePrMarkerIssues(body);
  const distinct = [...new Set(issues)];
  if (distinct.length > 1) return { kind: 'ambiguous', refs: distinct };
  const ref = issues.at(-1);
  if (ref === undefined) return { kind: 'none' };
  return ISSUE_REF_PATTERN.test(ref) ? { kind: 'issue', ref } : { kind: 'unsafe', ref };
}

export function isRepoRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > 300) return false;
  if (path.startsWith('/') || path.includes('\\')) return false;
  if (/[\s\u0000-\u001f]/.test(path)) return false;
  return !path.split('/').some((segment) => segment === '' || segment === '..' || segment === '.');
}

/** Branches the executor must never push to, whatever the caller names. */
const PROTECTED_BRANCHES = new Set(['main', 'master', 'stable', 'HEAD']);

function validBranch(branch: string): boolean {
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) return false;
  if (branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.lock')) return false;
  if (branch.includes('..') || branch.includes('//')) return false;
  return !PROTECTED_BRANCHES.has(branch);
}

/**
 * Validate a raw tool call into a request the rest of the module may trust.
 *
 * Everything the executor's reach depends on is decided here, before any write: the file list
 * is the findings' own files, a caller-supplied `files` can only narrow it, and a path outside
 * the repository is refused rather than normalised.
 */
export function validateFixRoundArgs(raw: unknown): FixRoundValidation {
  const input = (raw ?? {}) as Record<string, unknown>;
  const issueRef = str(input.issue_ref);
  if (!issueRef) return refuse('fix_round_issue_required', 'issue_ref is required: the finding entry is written on the PR\'s Issue.');
  const pr = canonicalPr(str(input.pr));
  if (!pr) {
    return refuse('fix_round_pr_invalid', 'pr must be owner/repo#<number>.');
  }
  const reviewUrl = str(input.review_url);
  if (!/^https:\/\/\S+\/pull\/\d+\S*$/.test(reviewUrl)) {
    return refuse('fix_round_review_url_invalid', 'review_url must be the https URL of the formal review you posted on the PR.');
  }
  // The review must be a review of THIS PR: the URL names the same owner, repo and number.
  const [slug, number] = pr.split('#') as [string, string];
  const urlPath = reviewUrl.replace(/^https:\/\/[^/]+\//, '').toLowerCase();
  if (!urlPath.startsWith(`${slug}/pull/${number}`) || /^\d/.test(urlPath.slice(`${slug}/pull/${number}`.length))) {
    return refuse('fix_round_review_url_mismatch', `review_url does not name ${pr}: a fix round is routed from a review of the PR it fixes.`);
  }
  const head = str(input.head_sha);
  if (!/^[0-9a-f]{7,40}$/i.test(head)) {
    return refuse('fix_round_head_invalid', 'head_sha must be the reviewed commit SHA (7-40 hex characters).');
  }
  const branch = str(input.branch);
  if (!validBranch(branch)) {
    return refuse('fix_round_branch_invalid', `branch '${branch}' is not a pushable PR branch name (it must be the PR head ref, never a default or protected branch).`);
  }
  const route = str(input.route);
  if (route !== 'author' && route !== 'executor') {
    return refuse('fix_round_route_invalid', 'route must be "author" or "executor".');
  }
  const authorHolder = str(input.author_holder);
  if (route === 'author' && !/^[A-Za-z0-9._-]+$/.test(authorHolder)) {
    return refuse('fix_round_author_required', 'route "author" needs author_holder: the holder= value from the PR marker.');
  }

  if (!Array.isArray(input.findings) || input.findings.length === 0) {
    return refuse('fix_round_findings_required', 'findings must list at least one finding with file, line and text.');
  }
  if (input.findings.length > MAX_FINDINGS) {
    return refuse('fix_round_too_many_findings', `a fix round carries at most ${MAX_FINDINGS} findings; more than that is a re-plan for the coordinator.`);
  }
  const findings: FixRoundFinding[] = [];
  for (const [index, entry] of input.findings.entries()) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const file = str(item.file);
    const line = typeof item.line === 'number' ? item.line : Number.NaN;
    const text = str(item.text);
    if (!isRepoRelativePath(file)) {
      return refuse('fix_round_file_invalid', `finding ${index + 1}: file '${file}' is not a repo-relative path.`);
    }
    if (!Number.isInteger(line) || line < 1) {
      return refuse('fix_round_line_invalid', `finding ${index + 1}: line must be a positive integer.`);
    }
    if (!text || text.length > MAX_FINDING_TEXT) {
      return refuse('fix_round_text_invalid', `finding ${index + 1}: text must be 1-${MAX_FINDING_TEXT} characters.`);
    }
    findings.push({ file, line, text });
  }

  const findingFiles = [...new Set(findings.map((finding) => finding.file))];
  if (findingFiles.length > MAX_FILES) {
    return refuse('fix_round_too_many_files', `the findings name ${findingFiles.length} files; a fix round touches at most ${MAX_FILES}.`);
  }
  let files = findingFiles;
  if (input.files !== undefined) {
    if (!Array.isArray(input.files) || input.files.length === 0) {
      return refuse('fix_round_files_invalid', 'files, when given, must be a non-empty list drawn from the finding files.');
    }
    const requested = [...new Set(input.files.map(str))];
    const outside = requested.filter((file) => !findingFiles.includes(file));
    if (outside.length > 0) {
      return refuse(
        'fix_round_file_outside_findings',
        `the executor may touch only files the findings name; refused: ${outside.join(', ')}. `
          + 'A file the fix needs but no finding names is a scope change: escalate to the coordinator.',
      );
    }
    files = requested;
  }

  return {
    ok: true,
    value: {
      issue_ref: issueRef, pr, review_url: reviewUrl, head_sha: head, branch,
      route, ...(route === 'author' ? { author_holder: authorHolder } : {}),
      findings, files,
    },
  };
}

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
export function parseFixRounds(entries: ReadonlyArray<{ summary: string; sequence?: number }>, pr: string): RecordedRound[] {
  const rounds: RecordedRound[] = [];
  for (const { summary, sequence } of entries) {
    const lines = summary.split('\n');
    const first = lines[0] ?? '';
    const started = first.match(/^fix-round (\d+)\/\d+ pr=(\S+) route=(\S+)/);
    if (started) {
      if (canonicalPr(started[2] ?? '') === pr) {
        const head = lines.find((line) => line.startsWith('head: '))?.slice(6).trim() ?? '';
        rounds.push({ round: Number(started[1]), route: started[3] ?? '', head, ...(sequence !== undefined ? { sequence } : {}) });
      }
      continue;
    }
    const withdrawn = first.match(/^fix-round-withdrawn (\d+) pr=(\S+)(?: head=([0-9a-fA-F]{7,40}))?/);
    if (withdrawn && canonicalPr(withdrawn[2] ?? '') === pr) {
      // A withdrawal names the round AND its head: two hosts that raced both wrote "round 1", for
      // different heads, and a withdrawal by number alone removed whichever came last (review D). An
      // entry from before the head was recorded still matches by number.
      const head = withdrawn[3];
      for (let index = rounds.length - 1; index >= 0; index -= 1) {
        const candidate = rounds[index]!;
        if (candidate.round === Number(withdrawn[1]) && (head === undefined || sameCommit(candidate.head, head))) {
          rounds.splice(index, 1);
          break;
        }
      }
    }
  }
  return rounds;
}

/** Rounds recorded for a PR. A withdrawn round does not count; a reroute does. */
export function countFixRounds(entries: ReadonlyArray<{ summary: string; sequence?: number }>, pr: string): number {
  return parseFixRounds(entries, pr).length;
}

/** One commit named by two SHAs of different length (7-40 hex) is still one commit. */
function sameCommit(left: string, right: string): boolean {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return a.length > 0 && b.length > 0 && (a.startsWith(b) || b.startsWith(a));
}

/** The one finding entry of a round: verbatim findings, the review, the head. */
export function renderFindingEntry(input: {
  round: number;
  maxRounds: number;
  route: FixRoundRoute;
  authorHolder?: string;
  pr: string;
  branch: string;
  reviewUrl: string;
  head: string;
  findings: readonly FixRoundFinding[];
}): string {
  const lines = [
    `${FIX_ROUND_MARKER} ${input.round}/${input.maxRounds} pr=${input.pr} route=${input.route}`
      + (input.authorHolder ? ` author=${input.authorHolder}` : ''),
    `review: ${input.reviewUrl}`,
    `head: ${input.head}`,
    `branch: ${input.branch}`,
    'findings:',
    ...input.findings.map((finding, index) => `${index + 1}. ${finding.file}:${finding.line} ${finding.text}`),
  ];
  return lines.join('\n');
}

/**
 * The executor's contract for one fix round.
 *
 * The contract names the Issue, the review, the finding entry's sequence and the head, and
 * limits the work to the files the findings name. Built here, never taken from the reviewer's
 * prose: the permission to dispatch is the permission to dispatch THIS contract.
 */
export function buildFixRoundContract(input: {
  issueRef: string;
  pr: string;
  round: number;
  maxRounds: number;
  reviewUrl: string;
  findingSeq: number;
  head: string;
  branch: string;
  files: readonly string[];
}): string {
  const fileLines = input.files.map((file) => `• ${file}`).join('\n');
  return [
    'PROBLEM',
    `Fix round ${input.round}/${input.maxRounds} for ${input.pr} (Issue ${input.issueRef}). The pr-reviewer reviewed head ${input.head} `
      + `and returned PARTIAL (review: ${input.reviewUrl}). The numbered findings are Journal entry seq ${input.findingSeq} `
      + `(kind finding) on Issue ${input.issueRef}: read it with \`sb journal show ${input.issueRef} --kind finding\`. That entry is the fix list, verbatim.`,
    '',
    'SUCCESS',
    `Every numbered finding in entry seq ${input.findingSeq} is fixed in the files below, committed on top of ${input.head} and pushed to ${input.branch}. `
      + 'The new head SHA is reported in the result.',
    '',
    'SCOPE',
    fileLines,
    '',
    'NON_GOALS',
    '• Adding, renaming or deleting any file.',
    '• Any change a finding does not ask for.',
    `• Pushing to any branch other than ${input.branch}; force pushes; merging, closing or reviewing the PR.`,
    '',
    'CONSTRAINTS',
    `• The workspace is already at ${input.head} of ${input.branch}. Commit there, then \`git push origin HEAD:${input.branch}\`.`,
    '• Touch only the files listed in SCOPE. If a finding cannot be fixed inside them, stop and ask the coordinator: do not widen.',
    '• Commit messages carry no attribution lines.',
    '',
    'VALIDATION',
    `• {"check":"git diff --name-only ${input.head}..HEAD lists only the SCOPE files and adds none"}`,
    '• {"check":"The targeted tests the findings name pass; report the exact command and result"}',
    '',
    'OUTPUT',
    `• {"artifact":"a commit on ${input.branch}, pushed; its SHA in the result"}`,
    '',
    'SCRUTINY',
    'MEDIUM',
  ].join('\n');
}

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
  listFindings(issueRef: string): Promise<Array<{ sequence: number; summary: string }>>;
  /** Append the round's finding entry; returns its sequence. */
  appendFinding(issueRef: string, summary: string): Promise<{ sequence: number }>;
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
  }): Promise<{ activationId: string; issueRef?: string }>;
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

/**
 * One call at a time per PR. The round check, the finding append and the dispatch are a single
 * decision: two parallel calls that both read "no round yet" would both write round 1 and both
 * dispatch (review F-B). The lock is in-process, which is where one host's tool calls run. A second
 * host process is arbitrated by the shared Journal instead: see the re-read after the append.
 */
const prLocks = new Map<string, Promise<unknown>>();
async function withPrLock<T>(pr: string, work: () => Promise<T>): Promise<T> {
  const previous = prLocks.get(pr) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.catch(() => undefined);
  prLocks.set(pr, tail);
  try {
    return await run;
  } finally {
    if (prLocks.get(pr) === tail) prLocks.delete(pr);
  }
}

/** Run one fix-round request. The tool wrapper and the tests both call this. */
export async function runFixRound(ctx: FixRoundToolContext, raw: unknown): Promise<FixRoundOutcome> {
  const validated = validateFixRoundArgs(raw);
  if (!validated.ok) {
    ctx.emit?.('fix_round_refused', { reason: validated.refusal.reason });
    return {
      ok: false,
      text: `Refused (${validated.refusal.reason}): ${validated.refusal.note}`,
      details: { refused: validated.refusal.reason },
    };
  }
  const args = validated.value;
  const decided = await withPrLock(args.pr, () => runFixRoundLocked(ctx, args));
  if (!('escalation' in decided)) return decided;
  // The coordinator may take as long as it likes to answer: wait OUTSIDE the lock, so another
  // call for this PR is not held behind a human.
  const answer = await ctx.escalate(decided.escalation.body);
  return {
    ok: false,
    text: `Refused (fix_round_limit): ${decided.escalation.rounds} of ${decided.escalation.maxRounds} automatic rounds already ran for ${args.pr}. `
      + `You escalated to the coordinator; the answer: ${answer}`,
    details: { refused: 'fix_round_limit', rounds: decided.escalation.rounds },
  };
}

/** The decision itself, a pure function of the rounds already recorded. Null means: go ahead. */
type RoundVerdict =
  | { kind: 'head_already_routed'; round: number; route: string }
  | { kind: 'limit'; rounds: number };

function judgeRound(recorded: readonly RecordedRound[], args: FixRoundArgs, maxRounds: number): RoundVerdict | null {
  // A head is routed once. The only second call allowed for a head is the move from a dead author
  // session to the executor, and it is a round of its own: it counts toward the cap.
  const latest = recorded.at(-1);
  const sameHead = latest !== undefined && sameCommit(latest.head, args.head_sha);
  if (latest && sameHead && !(latest.route === 'author' && args.route === 'executor')) {
    return { kind: 'head_already_routed', round: latest.round, route: latest.route };
  }
  if (recorded.length >= maxRounds) return { kind: 'limit', rounds: recorded.length };
  return null;
}

async function runFixRoundLocked(
  ctx: FixRoundToolContext,
  args: FixRoundArgs & { files: string[] },
): Promise<FixRoundOutcome | { escalation: { body: string; rounds: number; maxRounds: number } }> {
  const maxRounds = Math.min(ctx.maxRounds, FIX_ROUND_HARD_MAX);
  const refuseRound = (reason: string, text: string, extra: Record<string, unknown> = {}): FixRoundOutcome => {
    ctx.emit?.('fix_round_refused', { reason });
    return { ok: false, text: `Refused (${reason}): ${text}`, details: { refused: reason, ...extra } };
  };

  // 1. The count lives on the PR's own Issue, and that Issue is derived, not supplied. A caller that
  //    names any other Issue would read a different Journal, which is the bypass this closes.
  let prIssue: string | undefined;
  let named = false;
  try {
    prIssue = await ctx.resolvePrIssue(args.pr);
    named = prIssue !== undefined && await ctx.sameIssue(prIssue, args.issue_ref);
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error);
    return refuseRound(
      'fix_round_issue_unresolved',
      `the Issue of ${args.pr} could not be determined (its xtrm marker or the Issue ${args.issue_ref}): ${note}. `
        + 'Without it the round count cannot be bound to one Journal. Escalate this blocker to the coordinator.',
    );
  }
  if (prIssue === undefined) {
    return refuseRound(
      'fix_round_issue_unresolved',
      `${args.pr} names no Issue (no usable \`issue=\` in an xtrm marker of its body), so its rounds cannot be counted on one Journal. `
        + 'Escalate this blocker to the coordinator.',
    );
  }
  if (!named) {
    return refuseRound(
      'fix_round_issue_mismatch',
      `issue_ref ${args.issue_ref} is not the Issue of ${args.pr}, which is ${prIssue}. The round count and the finding entries live on that `
        + `Issue's Journal, which every host shares. Call again with issue_ref: ${prIssue}.`,
      { prIssue },
    );
  }

  // 2. Read the shared Journal. A count that cannot be read must not be read as zero rounds.
  let recorded: RecordedRound[];
  try {
    recorded = parseFixRounds(await ctx.listFindings(prIssue), args.pr);
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error);
    return refuseRound(
      'fix_round_count_unavailable',
      `the finding entries on the Journal of ${prIssue} (the Issue of ${args.pr}) could not be read, so the round count is unknown: ${note}. `
        + 'Escalate this blocker to the coordinator.',
    );
  }

  const verdict = judgeRound(recorded, args, maxRounds);
  if (verdict?.kind === 'head_already_routed') {
    return refuseRound(
      'fix_round_head_already_routed',
      `round ${verdict.round} already routed head ${args.head_sha} to ${verdict.route}. Wait for a new head and delta-review it; a head is routed once.`,
      { round: verdict.round },
    );
  }
  const prior = recorded.length;
  if (verdict?.kind === 'limit') {
    ctx.emit?.('fix_round_limit', { pr: args.pr, rounds: prior });
    return {
      escalation: {
        rounds: prior,
        maxRounds,
        body: `Fix round limit reached for ${args.pr} (Issue ${prIssue}): ${prior} automatic round(s) already ran and the head `
          + `${args.head_sha} is still PARTIAL (review ${args.review_url}). A third automatic round is not allowed. `
          + 'Decide who fixes the remaining findings, or whether the PR is re-scoped.',
      },
    };
  }

  const round = prior + 1;
  const entry = renderFindingEntry({
    round, maxRounds, route: args.route, authorHolder: args.author_holder,
    pr: args.pr, branch: args.branch, reviewUrl: args.review_url, head: args.head_sha, findings: args.findings,
  });
  if (entry.length > MAX_ENTRY_CHARS) {
    ctx.emit?.('fix_round_refused', { reason: 'fix_round_findings_too_long' });
    return {
      ok: false,
      text: `Refused (fix_round_findings_too_long): the finding entry would be ${entry.length} characters; the Journal takes about ${MAX_ENTRY_CHARS}. `
        + 'Shorten the finding texts or send fewer findings. A list that long is a re-plan: escalate it to the coordinator.',
      details: { refused: 'fix_round_findings_too_long' },
    };
  }
  let sequence: number;
  try {
    ({ sequence } = await ctx.appendFinding(prIssue, entry));
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error);
    ctx.emit?.('fix_round_refused', { reason: 'fix_round_entry_unavailable' });
    return {
      ok: false,
      text: `Refused (fix_round_entry_unavailable): the finding entry could not be written, so nothing was dispatched: ${note}. Escalate this blocker to the coordinator.`,
      details: { refused: 'fix_round_entry_unavailable' },
    };
  }
  ctx.emit?.('fix_round_recorded', { pr: args.pr, round, route: args.route, finding_seq: sequence });
  // 3. Another host process may have appended between our read and our append: the in-process lock
  //    cannot see it, the shared Journal can. Re-read, and judge the round again against the
  //    entries that were there BEFORE ours (lower sequence). If they change the answer, ours loses:
  //    it is withdrawn and nothing is dispatched. The later append always loses, so exactly one wins.
  try {
    const predecessors = parseFixRounds(await ctx.listFindings(prIssue), args.pr)
      .filter((entry) => entry.sequence !== undefined && entry.sequence < sequence);
    const lost = judgeRound(predecessors, args, maxRounds);
    if (lost) {
      await withdraw(ctx, args, prIssue, round, `raced: ${lost.kind === 'limit' ? `${lost.rounds} earlier rounds already spent the cap` : `round ${lost.round} already routed this head`}`);
      return refuseRound(
        'fix_round_raced',
        `another call for ${args.pr} recorded a round first (${lost.kind === 'limit' ? 'the cap is spent' : 'this head is routed'}), so this round is withdrawn and nothing was dispatched.`,
        { withdrawnRound: round },
      );
    }
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error);
    await withdraw(ctx, args, prIssue, round, `re-read failed: ${note}`);
    return refuseRound(
      'fix_round_count_unavailable',
      `the finding entries on the Journal of ${prIssue} could not be re-read after the append, so the round cannot be confirmed: ${note}. Nothing was dispatched. Escalate this blocker to the coordinator.`,
    );
  }

  if (args.route === 'author') {
    return {
      ok: true,
      text: [
        `Round ${round}/${maxRounds} recorded: finding entry seq ${sequence} on ${prIssue}.`,
        `Resume the PR author (holder ${args.author_holder}) with a pointer, not a retelling: `
          + `"${args.pr} head ${args.head_sha} is PARTIAL. Findings: Issue ${prIssue} journal entry seq ${sequence} `
          + `(sb journal show ${prIssue} --kind finding). Review: ${args.review_url}. Fix on ${args.branch} and push. Then hand me the new head yourself: `
          + `specialist_dispatch(specialist: pr-reviewer, issue_ref: ${prIssue}, pr: ${args.pr}, head_sha: <new head>), which resumes me for the delta review."`,
        'If the author session is not alive, call this tool again for the same head with route "executor": that is a second round and counts toward the cap of 2.',
        'Do not approve in this pass. Wait for the new head, then delta-review it against this finding list only.',
      ].join('\n'),
      details: { round, findingSeq: sequence, route: 'author' },
    };
  }

  const contract = buildFixRoundContract({
    issueRef: prIssue, pr: args.pr, round, maxRounds, reviewUrl: args.review_url,
    findingSeq: sequence, head: args.head_sha, branch: args.branch, files: args.files,
  });
  const check = validateContractText(contract);
  if (!check.ok) {
    // A defect in this module, not in the request: withdraw so the round is not burned.
    await withdraw(ctx, args, prIssue, round, `rendered contract invalid: ${JSON.stringify(check)}`);
    return { ok: false, text: 'Refused (fix_round_contract_invalid): the host could not render a valid executor contract. Escalate to the coordinator.', details: { refused: 'fix_round_contract_invalid' } };
  }
  try {
    const started = await ctx.dispatchExecutor({
      executor: ctx.executor,
      contract,
      title: `fix round ${round}/${maxRounds} for ${args.pr}`,
      issueRef: prIssue,
      pr: args.pr,
      branch: args.branch,
      head: args.head_sha,
      files: args.files,
    });
    ctx.emit?.('fix_round_dispatched', { pr: args.pr, round, finding_seq: sequence, executor_activation: started.activationId });
    // The PR Issue's Journal is where the coordinator reads rounds: name the executor there, so the
    // fix can be found from the round (review F3). A failed write leaves the forensic event only.
    try {
      await ctx.appendFinding(
        prIssue,
        `${DISPATCHED_MARKER} ${round} pr=${args.pr}\nexecutor: ${ctx.executor} ${started.activationId}`
          + `${started.issueRef ? `\nexecutor issue: ${started.issueRef}` : ''}\nfinding entry: seq ${sequence}`,
      );
    } catch (error) {
      ctx.emit?.('fix_round_dispatch_unrecorded', { note: error instanceof Error ? error.message : String(error) });
    }
    return {
      ok: true,
      text: [
        `Round ${round}/${maxRounds} dispatched: ${ctx.executor} ${started.activationId}${started.issueRef ? ` on ${started.issueRef}` : ''}, `
          + `finding entry seq ${sequence} on ${prIssue}, files: ${args.files.join(', ')}.`,
        'Do not approve in this pass. End your turn: when the executor settles, the host resumes you for the delta review of the new head against this finding list only. Nobody else needs to relay it.',
      ].join('\n'),
      details: { round, findingSeq: sequence, route: 'executor', executorActivation: started.activationId },
    };
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error);
    const reason = (error as { reason?: string }).reason ?? 'fix_round_dispatch_failed';
    // The round was recorded before the dispatch; withdraw it so a host refusal does not burn one.
    await withdraw(ctx, args, prIssue, round, `${reason}: ${note}`);
    ctx.emit?.('fix_round_refused', { reason });
    return {
      ok: false,
      text: `Refused (${reason}): the executor was not started and round ${round} is withdrawn: ${note}`,
      details: { refused: reason, withdrawnRound: round },
    };
  }
}

async function withdraw(
  ctx: FixRoundToolContext,
  args: FixRoundArgs,
  prIssue: string,
  round: number,
  why: string,
): Promise<void> {
  try {
    await ctx.appendFinding(prIssue, `${WITHDRAWN_MARKER} ${round} pr=${args.pr} head=${args.head_sha}\n${why.slice(0, MAX_NOTE_CHARS)}`);
  } catch {
    // The failure to withdraw leaves the round counted and the head routed: the safe direction, never an extra executor.
  }
}

interface AgentToolResult {
  content: Array<{ type: 'text'; text: string }>;
  details: Record<string, unknown>;
}

/** Build the one dispatch tool a fix-round reviewer holds. */
export function createFixRoundTools(sdk: PiSdk, ctx: FixRoundToolContext): unknown[] {
  return [
    sdk.defineTool({
      name: FIX_ROUND_TOOL,
      description:
        'Route the findings of a PARTIAL review to whoever fixes them, without the coordinator. Writes ONE finding entry on the '
        + 'PR\'s Issue (verbatim findings, review URL, head SHA) and, for route "executor", starts one scoped executor on the PR '
        + 'branch limited to the files the findings name. For route "author" it records the round and returns the pointer to send '
        + 'to the PR author. At most 2 automatic rounds per PR: the next call escalates to the coordinator. It never approves.',
      parameters: {
        type: 'object',
        properties: {
          issue_ref: { type: 'string', description: 'The PR\'s Substrate Issue ref.' },
          pr: { type: 'string', description: 'owner/repo#number.' },
          review_url: { type: 'string', description: 'URL of the formal review you posted at head_sha.' },
          head_sha: { type: 'string', description: 'The reviewed head SHA.' },
          branch: { type: 'string', description: 'The PR head branch (never main or master).' },
          route: { type: 'string', enum: ['author', 'executor'], description: 'author: author session is alive. executor: dispatch one scoped executor.' },
          author_holder: { type: 'string', description: 'holder= from the PR marker. Required for route author.' },
          findings: {
            type: 'array',
            description: 'The numbered findings, verbatim. file is repo-relative.',
            items: {
              type: 'object',
              properties: {
                file: { type: 'string' },
                line: { type: 'number' },
                text: { type: 'string' },
              },
              required: ['file', 'line', 'text'],
            },
          },
          files: { type: 'array', items: { type: 'string' }, description: 'Optional: narrow the executor to a subset of the finding files.' },
        },
        required: ['issue_ref', 'pr', 'review_url', 'head_sha', 'branch', 'route', 'findings'],
      },
      // Pi runs the tool calls of one assistant message in parallel unless a tool says otherwise. The
      // round check and the dispatch are one decision, so this tool never runs beside itself.
      executionMode: 'sequential',
      execute: async (_toolCallId: string, args: unknown): Promise<AgentToolResult> => {
        const outcome = await runFixRound(ctx, args);
        return { content: [{ type: 'text', text: outcome.text }], details: outcome.details };
      },
    }),
  ];
}
