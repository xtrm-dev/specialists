// src/activation/workitem-store.ts
//
// Shared runtime boundary (ADR §8-§12, bead xtrm-6qu.7): the native Specialist
// runtime consumes Substrate durable work through the WorkItemStore seam, never
// through a Beads client.
//
// STRUCTURAL DECOUPLING (xtrm-6qu.7.1+): this module has NO static dependency
// on @jaggerxtrm/substrate — no import, no package.json entry, nothing for public CI
// to resolve.
//
// CORRECTED: this block used to say Substrate "lives in the PRIVATE xtrm repo" and
// that "private code must never be vendored, bundled, or lockfiled here". Substrate is
// PUBLISHED, as @jaggerxtrm/substrate — src/substrate/services.ts recorded that correction
// on 2026-09-12 (XTRM-267) and this block was missed, leaving the load-bearing rationale
// resting on a false premise. The real reason for the decoupling is install topology, not
// secrecy: Substrate is an OPTIONAL RUNTIME PREREQUISITE on its own release cadence, and a
// static dependency would force every legacy-only install to carry it and couple Specialists
// publishes to its version cuts (the same reasoning docs/installation.md records for
// xtrm-tools). Integration happens two ways:
//
//   1. `createWorkItemBoundary(ports)` — pure factory over injected ports.
//      Public unit tests inject fakes; the private integration job injects the
//      real services. This is the seam the private CI lane programs against.
//   2. `openWorkItemBoundary()` — convenience opener that dynamic-imports the
//      services from an explicit `XTRM_SUBSTRATE_DIR` checkout at RUNTIME.
//      Static builds, typechecks, and public CI never resolve the package; the
//      import fails closed with `work_item_store_unavailable` when absent.
//
// The boundary is deliberately narrow — view/claim/bind/lineage/inline-create.
// No issue, claim, or readiness logic is reimplemented: the check outcome and
// the ExecutionBinding come from the injected gate, because a second readiness
// derivation in the consumer would fork the shared authority (ADR §12). The
// ONE exception is the defense-in-depth claim-ownership refusal in `bind`
// (xtrm-6qu.7.2): until the producer gate pins same-holder semantics, this
// consumer refuses to inherit a foreign or cross-activation claim.

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { resolveGlobalNodeModulesDirs } from '../pi/session.js';
import { runtimeWarn } from '../utils/runtime-diagnostics.js';
import { extractSections, scrutinyLevel, validateContractText } from './contract-sections.js';
import { dispatcherBindingFields } from './dispatcher-identity.js';
import { resolveAuthorityDbPath } from './authority-store.js';
import {
  createRemoteWorkItemPorts,
  createReopeningService,
  type RemoteProjectTarget,
  type RemoteWorkItemService,
} from './workitem-remote.js';

const require = createRequire(import.meta.url);

/**
 * The one name this loader will execute code from. Checked against the resolved
 * directory's own package.json before any deep module runs, on EVERY resolution
 * path — see `openWorkItemBoundary`. Strict equality against this single
 * constant is the point: a check that accepts two names accepts a spoof.
 *
 * Renamed from `@xtrm/substrate` under XTRM-267 when Substrate was published to
 * a scope the project actually owns.
 */
const SUBSTRATE_PACKAGE = '@jaggerxtrm/substrate';

/**
 * Where Substrate lives, in precedence order: an explicit checkout, then normal
 * module resolution, then nowhere.
 *
 * The explicit path wins deliberately. A developer who points
 * XTRM_SUBSTRATE_DIR at a working tree means it, and an installed copy silently
 * shadowing that checkout would make local Substrate changes untestable from
 * here — the exact confusion the variable exists to avoid.
 *
 * Module resolution is what makes the plugin work for someone who installed it
 * from npm and has never heard of the Substrate repository. Before it existed,
 * dispatch was unavailable to every such user (XTRM-267).
 */
/**
 * Where Substrate lives, in precedence order: an explicit checkout, then an injected or
 * installed resolution, then normal module resolution, then nowhere.
 *
 * `resolveInstalled` is the overridable-for-testing seam (unitAI-7co1i, landed on master as
 * PR #349): a test can STATE "nothing is installed" instead of depending on the machine not
 * having the package. It defaults to the real module resolution below and is never supplied in
 * production. SPECIALISTS-24 fixed the same defect independently with an equivalent seam under
 * a different name; that duplicate was dropped when this branch merged master, so exactly one
 * seam remains.
 *
 * MEASURED (closeout §3), because the answer is counter-intuitive and it decides the install
 * contract. Typical module resolution is NOT sufficient for the XTRM-managed layout:
 *
 *   - Core's `xt init` enrolls Substrate with `npm install --global <checkout>`. On npm 7+ a
 *     folder install is a SYMLINK, so `<prefix>/lib/node_modules/@jaggerxtrm/substrate` points at
 *     the checkout and `<prefix>/lib/node_modules/@jaggerxtrm/specialists` points at the
 *     Specialists checkout.
 *   - Default resolution dereferences the Specialists symlink and walks the ancestors of the
 *     CHECKOUT, not of the prefix. Measured on a synthetic prefix with a symlinked Specialists
 *     checkout that carries no local Substrate: plain `require.resolve` FAILS under node. (Under
 *     bun it appeared to succeed, but resolved Bun's own install cache, which is an artifact of
 *     this machine and not the npm global layout.)
 *   - A TARBALL/registry global install is a real directory and DOES resolve by the ancestor walk,
 *     which is why the failure is invisible to anyone whose Specialists install is not a folder
 *     link — the exact shape Core produces.
 *
 * So the npm prefix is tried explicitly as a FALLBACK, after normal resolution, via
 * `resolve(spec, { paths: [<prefix>/lib] })` — measured to find the real checkout behind the
 * global symlink under BOTH node and bun where plain resolution failed. Precedence is unchanged:
 * an explicit checkout, then the injected seam, then ordinary resolution, then the prefix.
 */
export function resolveSubstrateDir(explicit: string, resolveInstalled?: () => string | null): string | null {
  const trimmed = explicit.trim();
  if (trimmed) return trimmed;
  if (resolveInstalled) return resolveInstalled();
  try {
    return dirname(require.resolve(`${SUBSTRATE_PACKAGE}/package.json`));
  } catch {
    // Not resolvable from here. Absence is an ordinary state, not an error to report here:
    // the caller turns it into work_item_store_unavailable with both remedies.
  }
  return resolveSubstrateFromGlobalPrefix();
}

/**
 * Substrate installed under an npm-style global prefix, which the ancestor walk cannot reach
 * through a symlinked Specialists install. See the measurement note on `resolveSubstrateDir`.
 *
 * Each candidate is a `<prefix>/lib` directory, because `resolve(spec, { paths })` appends
 * `node_modules` itself. Deduplicated and existence-checked so a candidate that cannot possibly
 * hold the package costs nothing.
 */
export function resolveSubstrateFromGlobalPrefix(libDirs?: readonly string[]): string | null {
  const runtimePrefix = dirname(dirname(process.execPath));
  const candidates = uniqueExistingLibDirs(libDirs ?? [
    // EVERY global modules root, not just the first that exists. Root existence says nothing about
    // this package being inside it: bun's own root exists on a box where Substrate was installed
    // under nvm, and stopping at that first existing root is exactly what produced
    // "no Substrate package configured" for the bun-spawned Claude plugin MCP server while the
    // identical code resolved fine under node.
    ...resolveGlobalNodeModulesDirs().map(modulesDir => dirname(modulesDir)),
    join(runtimePrefix, 'lib'),
    // Bun's global install root, which is neither `<prefix>/lib` nor seen by the node walk.
    join(homedir(), '.bun', 'install', 'global'),
  ]);
  for (const libDir of candidates) {
    try {
      return dirname(require.resolve(`${SUBSTRATE_PACKAGE}/package.json`, { paths: [libDir] }));
    } catch {
      // Try the next prefix. A miss here is not an error: the caller reports the remedies.
    }
  }
  return null;
}

function uniqueExistingLibDirs(candidates: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const normalized = join(candidate);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    try {
      if (existsSync(normalized)) out.push(normalized);
    } catch {
      // Unreadable candidate: skip it rather than fail the whole resolution.
    }
  }
  return out;
}

/**
 * The store path every path that opens the work store uses.
 *
 * This is a DELEGATION, not a second precedence rule. It used to resolve only
 * `XTRM_STATE_DB`, so an operator who set `SUBSTRATE_DB` — the owner-defined variable
 * README.md and the using-specialists skill (references/claude-code.md) tell them to use — got Substrate
 * services and forensics on one database and dispatch on another, silently, because the
 * test suite pinned the correct precedence only for the resolver that was NOT on the
 * dispatch path (SPECIALISTS-3). One rule, one home.
 */
export function resolveWorkItemDbPath(env: NodeJS.ProcessEnv = process.env): string {
  return resolveAuthorityDbPath(env);
}

/**
 * Open a SQLite database behind the DatabaseSync surface the work services use.
 *
 * bun:sqlite first (bun 1.3.14 has no node:sqlite), node:sqlite fallback for
 * non-bun runtimes — the same dual-driver discipline authority-store.ts applies
 * to the same file. bun binds undefined as NULL where node:sqlite refuses it,
 * so params are normalized where the two disagree; nothing else differs on the
 * prepare/exec/close surface. Opening a database is generic sqlite work and
 * carries no Substrate code.
 *
 * SPECIALISTS-59: each driver attempt is recorded rather than discarded. The
 * `node:sqlite` require used to sit OUTSIDE a try, so on bun — where that built-in does not
 * exist — a genuine open failure (a missing parent directory is the usual cause) was replaced
 * by the module-resolution error `ResolveMessage: No such built-in module: node:sqlite`. That
 * string names neither the store nor a remedy, and it escaped the caller's normalized
 * `work_item_store_unavailable` refusal. Reachable on any host whose HOME has no `.xtrm`
 * directory: containers, service accounts, systemd units, sudo with a different HOME.
 */
export function openSubstrateDb(dbPath: string): DatabaseSync {
  const applyPragmas = (db: { exec(sql: string): void }): void => {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA synchronous = FULL');
    db.exec('PRAGMA foreign_keys = ON');
  };
  /** Why each driver was not used. Reported together, so the real cause is never the last one tried. */
  const failures: string[] = [];
  try {
    const bun = require('bun:sqlite') as { Database?: new (path: string) => { exec(sql: string): void } };
    if (bun?.Database) {
      const db = new bun.Database(dbPath);
      applyPragmas(db);
      return db as unknown as DatabaseSync;
    }
    failures.push('bun:sqlite: module exposes no Database export');
  } catch (error) {
    failures.push(`bun:sqlite: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const node = require('node:sqlite') as { DatabaseSync?: new (path: string) => { exec(sql: string): void } };
    if (node?.DatabaseSync) {
      const db = new node.DatabaseSync(dbPath);
      applyPragmas(db);
      return db as unknown as DatabaseSync;
    }
    failures.push('node:sqlite: module exposes no DatabaseSync export');
  } catch (error) {
    failures.push(`node:sqlite: ${error instanceof Error ? error.message : String(error)}`);
  }
  throw new Error(
    `work-item store: cannot open the sqlite store at ${dbPath} `
      + `(bun:sqlite and node:sqlite both unavailable: ${failures.join('; ')})`,
  );
}

/** One resolved issue revision, flattened for the admission and render surface. */
export interface WorkItemView {
  ref: string;
  issueId: string;
  revision: number;
  contractHash: string;
  /** Substrate lifecycle state (`src/domain/issue.ts`): open|deferred|done|cancelled|archived. */
  lifecycleState: string;
  title: string;
  contract: unknown;
  readinessState: string;
  dispatchable: boolean;
  reasons: string[];
}

/** One resolved contextRef as the turn-1 prompt shows it, with its source. */
export interface ResolvedContextEntryView {
  key: string;
  value: unknown;
  /** Human ref of the Issue whose revision carries the ref (the machine id when unresolvable). */
  sourceRef: string;
  sourceRevision: number;
  inherited: boolean;
}

/** The Issue's resolved contextRefs plus the hash Substrate binds into the ExecutionBinding. */
export interface ResolvedContextView {
  hash: string;
  entries: ResolvedContextEntryView[];
}

/** Epic lineage hop: whatever the prompt renderer needs from an ancestor issue. */
export interface EpicAncestor {
  ref: string;
  title: string;
  description?: string;
}

/** One active `blocks`-edge source, flattened for the dependency-context renderer. */
export interface BlockerIssue {
  id: string;
  humanRef: string;
  title: string;
  currentRevision: number;
  lifecycleState: string;
}

/** Lifecycle states that SATISFY a `blocks` edge (Substrate `isBlockerSatisfied`). */
const SATISFIED_BLOCKER_STATES = new Set(['done', 'archived']);

/**
 * Parent-openness rule for ad hoc dispatch (XT-108): mirrors Substrate
 * `TERMINAL_STATES` (substrate `src/domain/issue.ts`: `done/cancelled/archived`).
 * A parent in one of these refuses the dispatch BEFORE any issue is created;
 * `deferred` is NOT terminal and is accepted. Never consult readiness here —
 * openness is lifecycle only, dispatchability is never the test.
 */
export const INLINE_PARENT_TERMINAL_STATES: ReadonlySet<string> = new Set(['done', 'cancelled', 'archived']);

/** Substrate issue kinds an ad hoc dispatch may create — never `epic`. */
export const INLINE_ISSUE_KINDS = ['task', 'bug', 'research', 'decision', 'followup'] as const;
export type InlineIssueKind = (typeof INLINE_ISSUE_KINDS)[number];

/**
 * Default kind for an auto-created issue, derived from the Specialist's
 * `output_type` (`src/specialist/schema.ts`). Investigatory outputs (research,
 * analysis) ask a question → `research`; everything else does work → `task`.
 */
export function defaultKindForOutputType(outputType: string | undefined): InlineIssueKind {
  return outputType === 'research' || outputType === 'analysis' ? 'research' : 'task';
}

/** Result of an inline-contract dispatch (§10): the created issue's identity. */
export interface InlineIssueResult {
  ref: string;
  issueId: string;
  claimId: number | null;
}

/**
 * Dispatch request carried across the seam. Extra producer-specific fields may
 * ride along; the consumer only reads ref/holder/claim/activation identity.
 */
export interface DispatchRequest {
  ref: string;
  holder: string;
  specialist?: string;
  claimId?: number | null;
  activationId?: string | null;
  attemptId?: string | null;
  sessionId?: string | null;
  /**
   * Who dispatched this execution, for the ExecutionBinding's durable record (XTRM-839).
   * Both carry the SAME value the activation env and lineage do — resolved once by the
   * frontend — and are validated at this boundary against sb's label rules: an invalid
   * half is dropped (one warning) so a bad label can never refuse the dispatch.
   */
  dispatcherParticipantId?: string | null;
  dispatcherSessionId?: string | null;
  workspace?: unknown;
  baseCommit?: string | null;
  [key: string]: unknown;
}

/** Structural projection of the producer's ExecutionBinding — the fields the host pins. */
export interface ExecutionBindingView {
  id: string;
  issueId: string;
  issueRevision: number;
  contractHash: string;
  claimId: number | null;
  [key: string]: unknown;
}

/** Readiness + binding outcome for the admission path. */
export interface BindResult {
  check: { issueId: string; revision: number; contractHash: string; report: unknown };
  binding: ExecutionBindingView;
}

/** Read-only dispatch gate outcome (§49 ordering: check before any mutation). */
export interface CheckResult {
  issueId: string;
  revision: number;
  contractHash: string;
  report: unknown;
}

/**
 * S1 settlement input: the bounded Journal `result` publication (ADR §39).
 *
 * Field-for-field the Substrate ResultPayload shape plus the shared X1
envelope, mirrored structurally so this module keeps no static dependency on
 * producer code. Substrate validates every field fail-closed on write; an
 * oversized summary is rejected there, which is why the host bounds BEFORE
 * calling (see settlement-publication.ts).
 */
export interface SettlementResultInput {
  result: {
    summary: string;
    resultVersion?: number;
    attempted?: string;
    outcome?: string;
    completed?: string[];
    validation?: string[];
    findings?: string[];
    artifactRefs?: string[];
    receiptRefs?: string[];
    provenanceRefs?: string[];
  };
  executionContext?: unknown;
  refs?: Array<{ kind: string; key: string; value?: unknown }>;
  participantId?: string;
  activationId?: string;
  sessionId?: string;
}

/** Structural projection of the producer's WorkReceipt — the fields the host pins. */
export interface WorkReceiptView {
  id: string;
  executionBindingId: string;
  issueId: string;
  issueRevision: number;
  contractHash: string;
  [key: string]: unknown;
}

/** Structural projection of one producer artifact binding. */
export interface SettlementArtifactView {
  receiptId: string;
  kind: string;
  value: string;
  [key: string]: unknown;
}

/**
 * The consumer-side work boundary (ADR §8-§12).
 *
 * `check` is the fail-closed read-only gate (draft/unready/blocked/terminal/
 * scope-expansion refuse before anything is created); `bind` performs the
 * mutation at activation start, pinning the immutable ExecutionBinding over
 * issue/revision/hash/claim/participant/activation/attempt/session/workspace
 * (§9). `inlineCreate` implements §10 — an inline contract becomes a real
 * Substrate Issue through structural validation, creation, attestation and
 * claim; there is no bd subprocess and no hidden temporary work item on any
 * path in this module.
 */
export interface SpecialistWorkItemBoundary {
  view(ref: string): Promise<WorkItemView>;
  epicAncestors(ref: string, depth: number): Promise<EpicAncestor[]>;
  /**
   * Completed `blocks`-edge sources, up to `depth` hops, as dependency context for the
   * turn-1 prompt. The Substrate edge graph through this boundary is the ONE traversal —
   * the host never queries the store or walks edges itself (SPECIALISTS-22).
   */
  completedBlockers(ref: string, depth: number): Promise<EpicAncestor[]>;
  /**
   * The Issue's resolved contextRefs (own + inherited from parents) for the turn-1 prompt.
   * Optional so fakes keep compiling. Throws when Substrate refuses the context
   * (journal/memory authority, parent cycle) or exposes no context reader: fail closed.
   */
  resolvedContext?(ref: string): Promise<ResolvedContextView | null>;
  check(req: DispatchRequest): Promise<CheckResult>;
  bind(req: DispatchRequest): Promise<ExecutionBindingView>;
  inlineCreate(contract: string, opts?: { title?: string; holder?: string; activationId?: string; parentId?: string; kind?: string }): Promise<InlineIssueResult>;
  /**
   * Release the claim an inline contract took, so a refused inline dispatch leaves an issue that is
   * immediately re-dispatchable rather than one locked by an activation that never ran
   * (SPECIALISTS-53). Returns false when there is no live claim or the boundary cannot release.
   * Optional for the same reason as the port method: the boundary is structural and test doubles
   * predate it.
   */
  releaseInlineClaim?(ref: string, opts?: { activationId?: string }): Promise<boolean>;
  /**
   * Append a journal entry on an issue. `summary` carries the ad hoc dispatch
   * evidence note (XT-108: surface, specialist, requested_by, parent_ref, kind,
   * title-source) as a `note` semantic summary; without it this is the plain
   * store journal write it always was. Never a provenance receipt, never a new store.
   */
  journal(ref: string, kind: string, opts?: { participantId?: string; activationId?: string; summary?: string }): Promise<void>;
  /**
   * Append one Journal entry that carries text and report where it landed (SPECIALISTS-4544).
   * `journal` returns nothing, and a fix round must hand the executor or the author the entry's
   * sequence number — a pointer, not a retelling. Optional for the same reason as the writers:
   * a boundary without a journal service cannot give a sequence and the caller must refuse.
   */
  appendSummaryEntry?(ref: string, kind: string, summary: string, opts?: { participantId?: string; activationId?: string }): Promise<{ sequence: number }>;
  /**
   * The text of existing entries of one kind, oldest first, with their sequence numbers.
   * Reads the semantic summary only; an entry without one is omitted. Optional like the writers.
   */
  listEntrySummaries?(ref: string, kind: string, opts?: { limit?: number }): Promise<Array<{ sequence: number; summary: string }>>;
  /**
   * S1 settlement surface (ADR §§38–39). Optional so existing fakes keep
   * compiling; the host degrades to store-only publication when absent.
   * `appendResult` writes the bounded Journal `result` with the X1 envelope;
   * `allocateReceipt` mints the WorkReceipt over a live ExecutionBinding
   * (revision/hash copied host-side, never from model output); `attachArtifact`
   * links a non-commit artifact (the runtime result ref) to the receipt.
   * Commits are never attached here — zero-commit results publish identically.
   */
  appendResult?(ref: string, input: SettlementResultInput): Promise<{ entryId: string; sequence: number }>;
  allocateReceipt?(bindingId: string): Promise<WorkReceiptView>;
  attachArtifact?(receiptId: string, kind: string, value: string): Promise<SettlementArtifactView>;
  /**
   * Reconciliation reads (SPECIALISTS-54). A republish has to prove it is the FIRST publication
   * of (activation, attempt) before it writes anything, because neither the receipt nor the
   * Journal append is idempotent.
   *
   * TRI-STATE, deliberately. Collapsing "no receipt exists" and "this boundary cannot tell me"
   * into one falsy answer is how a republish mints a SECOND receipt: the caller cannot
   * distinguish a proven absence from an unanswerable question, and defaults to the safe-looking
   * "absent". Optional for the same reason as the writers: a boundary without them defers.
   */
  findResultEntry?(ref: string, key: { activationId: string; attemptId: string }): Promise<SettlementLookup<{ entryId: string }>>;
  /** The receipt already allocated over a binding, if any. One receipt per binding is the rule. */
  findReceiptForBinding?(ref: string, bindingId: string): Promise<SettlementLookup<{ receiptId: string }>>;
}

/** The attempt an entry belongs to, read from the envelope first and the fake-only flat field second. */
function attemptOfEntry(entry: { attemptId?: string | null; executionContext?: { specialist?: { attemptId?: string | null } | null } | null }): string | null {
  return entry.executionContext?.specialist?.attemptId ?? entry.attemptId ?? null;
}

/**
 * The answer to "did this already land?".
 *
 * `absent` is a PROOF that nothing was written; `unavailable` is the absence of a proof. Only
 * `absent` licenses a write.
 */
export type SettlementLookup<T> =
  | { status: 'found'; value: T }
  | { status: 'absent' }
  | { status: 'unavailable'; reason: string };

/** Structural view of the producer's active claim — the only claim fields the seam reads. */
export interface ActiveClaimView {
  id: number;
  holder: string;
  activationId: string | null;
}

/** Structural port over the producer's issue service. Implemented by fakes in public tests. */
export interface IssueServicePort {
  resolveRef(ref: string): Promise<{ id: string; humanRef: string }>;
  getActiveClaim(issueId: string): Promise<ActiveClaimView | null>;
  /**
   * Release a live claim (SPECIALISTS-53). Optional because this port is structural and several
   * public-test doubles predate it; a double that omits it has no claim to release. The real
   * service implements it (substrate issue-service `releaseClaim`).
   */
  releaseClaim?(issueId: string, holder: string, opts?: { activationId?: string }): Promise<{ id: number } | null>;
  getParent(childId: string): Promise<{ id: string; humanRef: string; title: string; currentRevision: number } | null>;
  /**
   * Every ACTIVE `blocks` edge whose target is `childId`, resolved to its sources. Optional
   * so an existing in-memory fake keeps compiling; absent means "no blocker information",
   * never "no blockers".
   */
  getBlockers?(childId: string): Promise<BlockerIssue[]>;
  getRevision(issueId: string, revision: number): Promise<{ contract: unknown }>;
  /**
   * The Issue's revisioned contextRefs, inherited root -> leaf with source provenance and the
   * hash the ExecutionBinding records (substrate issue-service `getResolvedContext`). Optional so
   * existing fakes keep compiling; absent means "no context information".
   */
  getResolvedContext?(issueId: string): Promise<{
    entries: Array<{ key: string; value: unknown; sourceIssueId: string; sourceRevision: number; resolutionRule: string }>;
    hash: string;
  }>;
  resolveProject(opts: { gitRoot: string }): Promise<{ projectId: string }>;
  createIssue(input: {
    projectId: string;
    title: string;
    kind: string;
    contract: unknown;
    scrutiny: string;
    authoredBy: string;
    /** Parent machine id, checked for existence with the link written atomically (never setParent). */
    parentId?: string;
  }): Promise<{ id: string }>;
  claimReady(
    issueId: string,
    holder: string,
    attestation: { outcome: string; policy: string; attestedBy: string },
    opts?: { activationId?: string },
  ): Promise<{ claim: { id: number } }>;
}

/** Structural port over the producer's issue store (read + journal). */
export interface IssueStorePort {
  get(ref: string): Promise<{
    issue: { humanRef: string; id: string; currentRevision: number; currentContractHash: string; title: string; lifecycleState: string };
    contract: unknown;
    readinessState: string;
    dispatchable: boolean;
    reasons: string[];
  }>;
  addJournal(ref: string, kind: string, opts?: { participantId?: string; activationId?: string }): Promise<void>;
}

/** Structural port over the producer's dispatch gate (check + bind mutation). */
export interface DispatchGatePort {
  check(issues: unknown, req: DispatchRequest): Promise<{ issueId: string; revision: number; contractHash: string; report: unknown }>;
  dispatch(issues: unknown, provenance: unknown, req: DispatchRequest): Promise<{ binding: ExecutionBindingView }>;
}

/** Journal read paging: newest first, this many entries per call, at most this many calls. */
const JOURNAL_PAGE_SIZE = 200;
const JOURNAL_PAGE_MAX_PAGES = 50;

/** Structural port over the producer's journal service (S1 result publication). */
export interface JournalServicePort {
  appendEntry(issueId: string, input: {
    kind: string;
    result?: unknown;
    /** Semantic summary for kinds that carry one (`note`): validated fail-closed by the producer. */
    semantic?: { summary: string };
    executionContext?: unknown;
    refs?: Array<{ kind: string; key: string; value?: unknown }>;
    participantId?: string;
    activationId?: string;
    sessionId?: string;
  }): Promise<{ id: string; sequence: number }>;
  /** Existing entries, for the settlement reconciliation read (SPECIALISTS-54). */
  listEntries?(issueId: string, opts?: { kind?: string; limit?: number; before?: number }): Promise<Array<{
    id: string;
    kind?: string;
    /** Entry sequence on its Issue. Optional so fakes keep compiling. */
    sequence?: number;
    /** Semantic checkpoint; only `summary` is read here. */
    semantic?: { summary?: string | null } | null;
    activationId?: string | null;
    /**
     * NOT a producer field. `issue_journal` has no attempt column (substrate
     * src/domain/journal.ts:193-211), so the real entry never carries this — it is declared only so
     * a fake can supply it. The ATTEMPT identity that does exist is
     * `executionContext.specialist.attemptId`, which is why matching reads that.
     */
    attemptId?: string | null;
    executionContext?: { specialist?: { attemptId?: string | null } | null } | null;
  }>>;
}

/** Structural port over the producer's provenance service (S1 receipt publication). */
export interface ProvenanceServicePort {
  allocateReceipt(bindingId: string): Promise<{ id: string; executionBindingId: string; issueId: string; issueRevision: number; contractHash: string }>;
  attachArtifact(receiptId: string, kind: string, value: string): Promise<{ receiptId?: string; kind?: string; value?: string }>;
  /** Receipts already allocated for an issue, for the reconciliation read (SPECIALISTS-54). */
  listReceipts?(issueId: string): Promise<Array<{ id: string; executionBindingId: string }>>;
}

/** The injected ports `createWorkItemBoundary` programs against. */
export interface WorkItemPorts {
  issues: IssueServicePort;
  provenance: unknown;
  store: IssueStorePort;
  gate: DispatchGatePort;
  /**
   * S1 settlement services. Optional so the private integration job can wire
   * them independently of the dispatch ports; absent means the boundary
   * carries no settlement surface and the host stores results only.
   */
  journalService?: JournalServicePort;
  provenanceService?: ProvenanceServicePort;
}

/**
 * Build the consumer boundary over injected producer ports.
 *
 * Public unit tests inject fakes; the private integration job injects the real
 * Substrate services; `openWorkItemBoundary` injects them via runtime dynamic
 * import. No path here statically imports producer code.
 */
export function createWorkItemBoundary(ports: WorkItemPorts): SpecialistWorkItemBoundary {
  const { issues, provenance, store, gate, journalService, provenanceService } = ports;

  const viewOf = async (ref: string): Promise<WorkItemView> => {
    const v = await store.get(ref);
    return {
      ref: v.issue.humanRef,
      issueId: v.issue.id,
      revision: v.issue.currentRevision,
      contractHash: v.issue.currentContractHash,
      lifecycleState: v.issue.lifecycleState,
      title: v.issue.title,
      contract: v.contract,
      readinessState: v.readinessState,
      dispatchable: v.dispatchable,
      reasons: v.reasons,
    };
  };

  return {
    async view(ref: string): Promise<WorkItemView> {
      return viewOf(ref);
    },

    async epicAncestors(ref: string, depth: number): Promise<EpicAncestor[]> {
      if (depth !== 1 && depth !== 2) return [];
      const ancestors: EpicAncestor[] = [];
      const seen = new Set<string>();
      let childId = (await issues.resolveRef(ref)).id;
      for (let i = 0; i < depth; i += 1) {
        const parent = await issues.getParent(childId);
        if (!parent) break;
        if (seen.has(parent.id)) break; // fail-closed: never loop on a corrupt cycle
        seen.add(parent.id);
        const rev = await issues.getRevision(parent.id, parent.currentRevision);
        ancestors.push({
          ref: parent.humanRef,
          title: parent.title,
          description: typeof rev.contract === 'object' && rev.contract !== null
            ? String((rev.contract as { problem?: string }).problem ?? '')
            : undefined,
        });
        childId = parent.id;
      }
      return ancestors;
    },

    async resolvedContext(ref: string): Promise<ResolvedContextView | null> {
      // Fail closed: Substrate binds the Issue's resolved context hash on every dispatch, so a
      // store that cannot read that context cannot prove the prompt matches the binding.
      if (!issues.getResolvedContext) {
        throw new Error('Substrate exposes no getResolvedContext: the bound context cannot be read or verified');
      }
      const resolved = await issues.getResolvedContext((await issues.resolveRef(ref)).id);
      const humanRefOf = async (issueId: string): Promise<string> => {
        try {
          return (await issues.resolveRef(issueId)).humanRef;
        } catch {
          return issueId;
        }
      };
      return {
        hash: resolved.hash,
        entries: await Promise.all(resolved.entries.map(async (entry) => ({
          key: entry.key,
          value: entry.value,
          sourceRef: await humanRefOf(entry.sourceIssueId),
          sourceRevision: entry.sourceRevision,
          inherited: entry.resolutionRule === 'inherited',
        }))),
      };
    },

    async completedBlockers(ref: string, depth: number): Promise<EpicAncestor[]> {
      if (depth !== 1 && depth !== 2) return [];
      if (!issues.getBlockers) return [];
      const collected: EpicAncestor[] = [];
      const seen = new Set<string>();
      let frontier = [(await issues.resolveRef(ref)).id];
      for (let hop = 0; hop < depth && frontier.length > 0; hop += 1) {
        const next: string[] = [];
        for (const id of frontier) {
          for (const blocker of await issues.getBlockers(id)) {
            if (seen.has(blocker.id)) continue; // fail-closed: never loop on a corrupt cycle
            seen.add(blocker.id);
            // Only SATISFIED blockers are dependency context. An unsatisfied blocker is a
            // reason the dispatch would have been refused, not context for the child.
            if (!SATISFIED_BLOCKER_STATES.has(blocker.lifecycleState)) continue;
            const rev = await issues.getRevision(blocker.id, blocker.currentRevision);
            collected.push({
              ref: blocker.humanRef,
              title: blocker.title,
              description: typeof rev.contract === 'object' && rev.contract !== null
                ? String((rev.contract as { problem?: string }).problem ?? '')
                : undefined,
            });
            next.push(blocker.id);
          }
        }
        frontier = next;
      }
      return collected;
    },

    async check(req: DispatchRequest): Promise<CheckResult> {
      // checkDispatch is the fail-closed pre-activation gate: draft/unready/
      // blocked/terminal/scope-expansion refuse before any mutation exists.
      const check = await gate.check(issues, req);
      return { issueId: check.issueId, revision: check.revision, contractHash: check.contractHash, report: check.report };
    },

    async bind(req: DispatchRequest): Promise<ExecutionBindingView> {
      const issueId = (await issues.resolveRef(req.ref)).id;
      const active = await issues.getActiveClaim(issueId);
      if (active) {
        // Defense in depth (xtrm-6qu.7.2): never inherit a foreign or
        // cross-activation claim. The producer gate must pin same-holder
        // semantics itself; until it does, this consumer refuses rather than
        // misattributing another holder's (or activation's) claim. A spoofed
        // holder string (B dispatching AS A) remains producer-side
        // responsibility — this check compares, it does not authenticate.
        if (active.holder !== req.holder) {
          throw new Error(
            `dispatch refused: issue is claimed by '${active.holder}' — holder '${req.holder}' must claim first`,
          );
        }
        const claimActivation = active.activationId ?? null;
        const reqActivation = req.activationId ?? null;
        if (claimActivation !== reqActivation) {
          // Strict equality, both directions: a mismatched activation, an
          // omitted activationId against a bound claim, and a fabricated
          // activationId against an unbound claim all refuse. Coordinator
          // flows must claim WITH the activation id they will dispatch with.
          throw new Error(
            'dispatch refused: claim activation does not match dispatch activation — claim with the dispatching activation id',
          );
        }
        if (req.claimId != null && req.claimId !== active.id) {
          // Never silently substitute: a supplied claimId that is not the
          // live claim is a different binding, not a default.
          throw new Error(
            `dispatch refused: supplied claim ${req.claimId} is not the active claim ${active.id}`,
          );
        }
      }
      // Bind the live claim when one exists (coordinator-claims-first), else
      // the caller-supplied claimId (inline path) — the gate pins the
      // revision/hash regardless, and a concurrent edit between check and bind
      // is refused by the gate's divergence check, never re-derived here.
      const claimId = active?.id ?? req.claimId ?? undefined;
      // sb validates the dispatcher at its write seam and writes NO binding on a malformed
      // value, which would make a bad label refuse the dispatch. Validated and dropped here
      // instead: the binding records what sb accepts, never a placeholder.
      const dispatcher = dispatcherBindingFields({
        participant: req.dispatcherParticipantId ?? undefined,
        sessionId: req.dispatcherSessionId ?? undefined,
      });
      const out = await gate.dispatch(issues, provenance, {
        ...req,
        claimId,
        dispatcherParticipantId: dispatcher.dispatcherParticipantId ?? null,
        dispatcherSessionId: dispatcher.dispatcherSessionId ?? null,
      });
      return out.binding;
    },

    async inlineCreate(contract: string, opts: { title?: string; holder?: string; activationId?: string; parentId?: string; kind?: string } = {}): Promise<InlineIssueResult> {
      // §10: structural validation BEFORE any Issue exists, so a refused
      // dispatch leaves the board unchanged. The shared contract-text gate is
      // the canonical reader; failures land here, never inside a worker prompt.
      const validation = validateContractText(contract);
      if (!validation.ok) {
        throw new Error(`${validation.reason}: ${validation.missing.join(', ')}`);
      }
      const sections = extractSections(contract);
      // Validated above, so a level exists; the fallback only satisfies the type.
      const scrutiny = scrutinyLevel(contract) ?? 'MEDIUM';

      const problem = sections.get('PROBLEM') ?? '';
      const firstLine = problem.split('\n').map((s) => s.trim()).find(Boolean);
      const contractObj = {
        problem,
        success: sections.get('SUCCESS') ?? '',
        scope: splitLines(sections.get('SCOPE')),
        nonGoals: splitLines(sections.get('NON_GOALS')),
        constraints: splitLines(sections.get('CONSTRAINTS')),
        validation: splitLines(sections.get('VALIDATION')).map((check) => ({ check })),
        output: splitLines(sections.get('OUTPUT')).map((artifact) => ({ artifact })),
      };

      // Never an epic: the adapters exclude it structurally (zod enum), and this
      // authoritative guard holds for programmatic callers that bypass them.
      const kind = opts.kind ?? 'task';
      if (!(INLINE_ISSUE_KINDS as readonly string[]).includes(kind)) {
        throw new Error(
          `inline contract kind '${kind}' is not creatable — an ad hoc dispatch creates one of ${INLINE_ISSUE_KINDS.join(', ')}, never epic`,
        );
      }

      // The dispatcher holds the created issue: the coordinator (or adapter)
      // that supplied the contract owns it until the activation settles.
      const holder = opts.holder ?? 'adapter::specialists';
      const { projectId } = await issues.resolveProject({ gitRoot: process.cwd() });
      const issue = await issues.createIssue({
        projectId,
        title: opts.title ?? (firstLine ?? 'Specialist dispatch contract').slice(0, 72),
        kind,
        contract: contractObj,
        scrutiny,
        authoredBy: holder,
        // Creation-with-parent is ONE atomic step: Substrate checks the parent's
        // existence and writes the link inside the same transaction (XT-108).
        // The host verifies openness BEFORE this call; never setParent after.
        ...(opts.parentId ? { parentId: opts.parentId } : {}),
      });
      // claimReady attests + claims in one transaction (§10: readiness
      // attestation then claim, atomically, before the ExecutionBinding).
      const { claim } = await issues.claimReady(
        issue.id,
        holder,
        { outcome: 'ready', policy: 'default', attestedBy: holder },
        { activationId: opts.activationId },
      );
      // The machine id remains available separately, while dispatch returns the
      // human locator that IssueService.resolveRef accepts across all frontends.
      return { ref: (await issues.resolveRef(issue.id)).humanRef, issueId: issue.id, claimId: claim.id };
    },
    async releaseInlineClaim(ref: string, opts: { activationId?: string } = {}): Promise<boolean> {
      const issueId = (await issues.resolveRef(ref)).id;
      const active = await issues.getActiveClaim(issueId);
      if (!active || !issues.releaseClaim) return false;
      // Release only a claim THIS activation took. Releasing as the recorded holder is what makes a
      // release possible at all, and it is also what makes it dangerous: if anything re-claimed
      // between creation and refusal - a TTL edge, a coordinator racing on created_ref, a future
      // path that re-claims - the recorded holder is someone else, and releasing as them would
      // destroy a claim that is not ours. Checked, not assumed (SPECIALISTS-53 review).
      if (opts.activationId && active.activationId !== opts.activationId) return false;
      // Still released AS THE RECORDED HOLDER, read from the claim rather than from the caller:
      // only the recorded holder and activation may release.
      const released = await issues.releaseClaim(
        issueId,
        active.holder,
        active.activationId ? { activationId: active.activationId } : {},
      );
      return released !== null;
    },

    async journal(ref: string, kind: string, opts: { participantId?: string; activationId?: string; summary?: string } = {}): Promise<void> {
      // Evidence with content cannot ride the store write: the producer's addJournal
      // forwards kind/identity only, never a body. A summary routes through the journal
      // service as a `note` semantic summary instead — the same append path the journal
      // tool uses — and falls back to the plain store write when no journal service is
      // wired (fakes, NULL boundary) so the call never fails a dispatch.
      if (opts.summary !== undefined && journalService) {
        const issueId = (await issues.resolveRef(ref)).id;
        await journalService.appendEntry(issueId, {
          kind,
          semantic: { summary: opts.summary },
          ...(opts.participantId ? { participantId: opts.participantId } : {}),
          ...(opts.activationId ? { activationId: opts.activationId } : {}),
        });
        return;
      }
      const { summary: _evidence, ...storeOpts } = opts;
      await store.addJournal(ref, kind, storeOpts);
    },

    ...(journalService
      ? {
          async appendSummaryEntry(
            ref: string,
            kind: string,
            summary: string,
            opts: { participantId?: string; activationId?: string } = {},
          ): Promise<{ sequence: number }> {
            const issueId = (await issues.resolveRef(ref)).id;
            const entry = await journalService.appendEntry(issueId, {
              kind,
              semantic: { summary },
              ...(opts.participantId ? { participantId: opts.participantId } : {}),
              ...(opts.activationId ? { activationId: opts.activationId } : {}),
            });
            return { sequence: entry.sequence };
          },
        }
      : {}),
    ...(journalService?.listEntries
      ? {
          async listEntrySummaries(
            ref: string,
            kind: string,
            opts: { limit?: number } = {},
          ): Promise<Array<{ sequence: number; summary: string }>> {
            const issueId = (await issues.resolveRef(ref)).id;
            const pick = (entries: Awaited<ReturnType<NonNullable<JournalServicePort['listEntries']>>>) => {
              const picked: Array<{ sequence: number; summary: string }> = [];
              for (const entry of entries) {
                const summary = entry.semantic?.summary;
                if (typeof entry.sequence === 'number' && typeof summary === 'string' && summary.length > 0) {
                  picked.push({ sequence: entry.sequence, summary });
                }
              }
              return picked;
            };
            // An explicit limit is a caller who wants the OLDEST entries (a forward window).
            if (opts.limit !== undefined) {
              return pick(await journalService.listEntries!(issueId, { kind, limit: opts.limit }));
            }
            // Otherwise read the NEWEST entries first, page by page, back to the start. A forward
            // LIMIT drops the newest entries on a long Journal, and the newest are the ones a round
            // count cannot do without. `before` is exclusive, so each page ends where the last began.
            const collected: Array<{ sequence: number; summary: string }> = [];
            let before = Number.MAX_SAFE_INTEGER;
            for (let page = 0; page < JOURNAL_PAGE_MAX_PAGES; page += 1) {
              const entries = await journalService.listEntries!(issueId, { kind, limit: JOURNAL_PAGE_SIZE, before });
              const sequences = entries.map((entry) => entry.sequence).filter((value): value is number => typeof value === 'number');
              collected.push(...pick(entries));
              if (entries.length < JOURNAL_PAGE_SIZE || sequences.length === 0) break;
              const oldest = Math.min(...sequences);
              // No progress means the service ignored `before`: stop rather than loop on one page.
              if (oldest >= before) break;
              before = oldest;
              if (page === JOURNAL_PAGE_MAX_PAGES - 1) {
                throw new Error(`journal has more than ${JOURNAL_PAGE_MAX_PAGES * JOURNAL_PAGE_SIZE} ${kind} entries: the count cannot be proven`);
              }
            }
            const seen = new Set<number>();
            return collected
              .filter((entry) => (seen.has(entry.sequence) ? false : (seen.add(entry.sequence), true)))
              .sort((left, right) => left.sequence - right.sequence);
          },
        }
      : {}),

    ...((journalService || provenanceService)
      ? {
          async appendResult(ref: string, input: SettlementResultInput): Promise<{ entryId: string; sequence: number }> {
            if (!journalService) throw new Error('settlement unavailable: no journal service on this boundary');
            const issueId = (await issues.resolveRef(ref)).id;
            const entry = await journalService.appendEntry(issueId, {
              kind: 'result',
              result: input.result,
              executionContext: input.executionContext ?? null,
              refs: input.refs ?? [],
              participantId: input.participantId,
              activationId: input.activationId,
              sessionId: input.sessionId,
            });
            return { entryId: entry.id, sequence: entry.sequence };
          },
          async allocateReceipt(bindingId: string): Promise<WorkReceiptView> {
            if (!provenanceService) throw new Error('settlement unavailable: no provenance service on this boundary');
            const receipt = await provenanceService.allocateReceipt(bindingId);
            return {
              id: receipt.id,
              executionBindingId: receipt.executionBindingId,
              issueId: receipt.issueId,
              issueRevision: receipt.issueRevision,
              contractHash: receipt.contractHash,
            };
          },
          async attachArtifact(receiptId: string, kind: string, value: string): Promise<SettlementArtifactView> {
            if (!provenanceService) throw new Error('settlement unavailable: no provenance service on this boundary');
            const attached = await provenanceService.attachArtifact(receiptId, kind, value);
            return {
              receiptId: attached.receiptId ?? receiptId,
              kind: attached.kind ?? kind,
              value: attached.value ?? value,
            };
          },
          // Reconciliation reads (SPECIALISTS-54). Every way of failing to answer returns
          // `unavailable`, never `absent`: a missing method, a service that is not wired, and a
          // query that throws are all "cannot prove", and treating any of them as "nothing
          // there" is what would mint a duplicate receipt.
          async findResultEntry(ref: string, key: { activationId: string; attemptId: string }): Promise<SettlementLookup<{ entryId: string }>> {
            if (!journalService?.listEntries) {
              return { status: 'unavailable', reason: 'journal service exposes no entry listing' };
            }
            try {
              const entries = await journalService.listEntries((await issues.resolveRef(ref)).id, { kind: 'result' });
              const forActivation = entries.filter((entry) => entry.activationId === key.activationId);
              // The attempt lives in the X1 envelope, NOT as a flat column: `issue_journal` has no
              // attempt_id (substrate src/domain/journal.ts:193-211). Matching on a flat
              // `entry.attemptId` compared `null` to a real attempt id and could never succeed, so
              // an append that had actually landed read as "absent" and the republish appended a
              // SECOND Journal result.
              const match = forActivation.find((entry) => attemptOfEntry(entry) === key.attemptId);
              if (match) return { status: 'found', value: { entryId: match.id } };
              const unattributed = forActivation.filter((entry) => attemptOfEntry(entry) === null);
              if (unattributed.length > 0) {
                // Entries exist for this activation but none names an attempt, so "absent" cannot
                // be proven — and claiming it would license a duplicate append.
                return {
                  status: 'unavailable',
                  reason: `${unattributed.length} Journal result(s) for this activation carry no attempt attribution`,
                };
              }
              return { status: 'absent' };
            } catch (error) {
              return { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
            }
          },
          async findReceiptForBinding(ref: string, bindingId: string): Promise<SettlementLookup<{ receiptId: string }>> {
            if (!provenanceService?.listReceipts) {
              return { status: 'unavailable', reason: 'provenance service exposes no receipt listing' };
            }
            try {
              const rows = await provenanceService.listReceipts((await issues.resolveRef(ref)).id);
              const match = rows.find((receipt) => receipt.executionBindingId === bindingId);
              return match ? { status: 'found', value: { receiptId: match.id } } : { status: 'absent' };
            } catch (error) {
              return { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
            }
          },
        }
      : {}),
  };
}

function splitLines(body: string | undefined): string[] {
  if (!body) return [];
  return body
    .split('\n')
    .map((l) => l.trim().replace(/^[-*•]\s*/, '').replace(/^\d+[.)]\s*/, '').trim())
    .filter((l) => l.length > 0);
}

/** Options for the runtime opener. */
export interface OpenWorkItemsOptions {
  dbPath?: string;
  /** Absolute path to a Substrate checkout. Overrides module resolution; see resolveSubstrateDir. */
  substrateDir?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * How to find an INSTALLED Substrate when no explicit path is given. Defaults to real
   * module resolution.
   *
   * Exists so a test can state "nothing is installed" instead of depending on the machine
   * not having the package (unitAI-7co1i). The absent-Substrate paths were previously
   * asserted by accident: they passed on CI, which carries no Substrate, and failed the
   * moment anyone installed it — which publishing it made normal.
   */
  resolveInstalled?: () => string | null;
}

/**
 * The Substrate modules this loader imports, in load order, named by their source path.
 *
 * Exported because they are the loadability contract, and more than one surface has to know it:
 * `openWorkItemBoundary` imports them, and `sp doctor` checks they exist. Each entry resolves via
 * `resolveSubstrateModule` to the source file in a checkout or to `dist/src/*.js` in a published
 * package; a package shipping neither installs green and then fails at dispatch, which is the
 * shape the doctor check exists to surface. One list, so the two cannot disagree.
 */
export const SUBSTRATE_REQUIRED_MODULES = [
  'src/store/migrations/runner.ts',
  'src/service/issue-service.ts',
  'src/service/journal-service.ts',
  'src/service/provenance-service.ts',
  'src/workitems/substrate-store.ts',
  'src/workitems/dispatch-gate.ts',
] as const;

/**
 * IssueService methods this build calls through the port. Separate from the module list on
 * purpose: a Substrate that ships every required module can still lack a method the boundary
 * relies on. The install then looks healthy and every native dispatch is refused at admission
 * (`context_unresolvable`) instead of the upgrade being named once, at open time.
 */
export const SUBSTRATE_REQUIRED_ISSUE_METHODS = ['getResolvedContext'] as const;

/** Required IssueService methods a loaded `issue-service` module does not implement. */
export function missingSubstrateIssueMethodsIn(issueServiceModule: Record<string, unknown>): string[] {
  const ctor = issueServiceModule.IssueService as { prototype?: Record<string, unknown> } | undefined;
  const prototype = ctor?.prototype ?? {};
  return SUBSTRATE_REQUIRED_ISSUE_METHODS.filter((method) => typeof prototype[method] !== 'function');
}

/**
 * The same check for a Substrate DIRECTORY, so `sp doctor` reports the skew before any dispatch
 * is attempted instead of leaving it to a per-dispatch refusal. An absent module file is the
 * module list's finding, not this one's: it returns [] so the doctor cannot report it twice.
 */
export async function findMissingSubstrateIssueMethods(substrateDir: string): Promise<string[]> {
  const modulePath = resolveSubstrateModule(substrateDir, 'src/service/issue-service.ts');
  if (!modulePath) return [];
  try {
    const mod = (await import(pathToFileURL(modulePath).href)) as Record<string, unknown>;
    return missingSubstrateIssueMethodsIn(mod);
  } catch {
    // An unloadable module is reported by the module/exports checks; this check states nothing.
    return [];
  }
}

/**
 * Resolve one required module inside a Substrate package directory: the TypeScript source when
 * the directory is a checkout, otherwise the prebuilt `dist/src/*.js` a published package ships.
 * Returns null when neither exists.
 */
export function resolveSubstrateModule(substrateDir: string, rel: string): string | null {
  const source = join(substrateDir, rel);
  if (existsSync(source)) return source;
  const built = join(substrateDir, 'dist', rel.replace(/\.ts$/, '.js'));
  return existsSync(built) ? built : null;
}

/**
 * The two members of Substrate's service client this build relies on. Structural: the module is
 * loaded at runtime, so the type states only what is called, never a static producer import.
 */
interface SubstrateServiceClientModule {
  localOrRemote(env: NodeJS.ProcessEnv): { kind: 'local'; dbPath: string } | { kind: 'remote'; remote: string; host: string };
  openService(opts: { env?: NodeJS.ProcessEnv }): {
    service: RemoteWorkItemService;
    endpoint:
      | { kind: 'local'; dbPath: string }
      | { kind: 'remote'; remote: string; host: string; config: { checkouts: Record<string, { root: string }> } };
  };
}

/** A Substrate module this build can use, or null when the install does not carry it. */
async function loadOptionalSubstrateModule(substrateDir: string, rel: string): Promise<Record<string, any> | null> {
  const modulePath = resolveSubstrateModule(substrateDir, rel);
  if (!modulePath) return null;
  try {
    return (await import(pathToFileURL(modulePath).href)) as Record<string, any>;
  } catch {
    return null;
  }
}

/**
 * The verified PC checkout → server checkout mapping for the host's own repository.
 *
 * Derived here, once, because `issue.resolveProject` takes a `gitRoot` and matches it against the
 * links of the store it RUNS ON: over the transport that store is the other machine, where a PC
 * path is not evidence even when both machines use the same layout. Reading the mapping the same
 * way `openService` did (repository key → `checkouts[<host> <key>]`) keeps the two in step.
 *
 * Absent discovery, an absent module, or an unverified mapping all answer `undefined`: reads keep
 * working, and inline creation refuses and names `sb remote setup` rather than guessing a project.
 */
async function remoteProjectTarget(
  substrateDir: string,
  endpoint: { host: string; config: { checkouts: Record<string, { root: string }> } },
): Promise<RemoteProjectTarget | undefined> {
  const discovery = await loadOptionalSubstrateModule(substrateDir, 'src/domain/repository-discovery.ts');
  const config = await loadOptionalSubstrateModule(substrateDir, 'src/remote/config.ts');
  const discoverRepository = discovery?.['discoverRepository'];
  const mappingKey = config?.['mappingKey'];
  if (typeof discoverRepository !== 'function' || typeof mappingKey !== 'function') return undefined;
  let found: { gitRoot?: string | null; identity?: { repositoryKey?: string } | null } | null = null;
  try {
    found = (discoverRepository as () => typeof found)();
  } catch {
    found = null;
  }
  const localRoot = found?.gitRoot ?? null;
  const repositoryKey = found?.identity?.repositoryKey ?? null;
  if (localRoot === null || repositoryKey === null) return undefined;
  const mapped = endpoint.config.checkouts[(mappingKey as (host: string, key: string) => string)(endpoint.host, repositoryKey)];
  return { localRoot, repositoryKey, serverRoot: mapped?.root ?? null };
}

/**
 * Load Substrate's service client, or answer null for a Substrate that predates it.
 *
 * A module that is ABSENT is the older install this build still supports: without the selector
 * there was no remote feature, so the local path is the only behaviour it ever had. A module that
 * is PRESENT and fails to load is a broken install and must not be read as "no remote" — that is
 * precisely the silent fallback to a store the operator did not choose (SPECIALISTS-4398).
 */
async function loadServiceClientModule(substrateDir: string): Promise<SubstrateServiceClientModule | null> {
  const modulePath = resolveSubstrateModule(substrateDir, 'src/service/client.ts');
  if (!modulePath) return null;
  let mod: Record<string, unknown>;
  try {
    mod = (await import(pathToFileURL(modulePath).href)) as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `work_item_store_unavailable: cannot load the Substrate service client at ${modulePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof mod['localOrRemote'] !== 'function' || typeof mod['openService'] !== 'function') return null;
  return mod as unknown as SubstrateServiceClientModule;
}

/** The store this process will use, decided before anything is opened. */
export type WorkItemStoreSelection =
  | { kind: 'local'; dbPath: string }
  | { kind: 'remote'; remote: string };

/**
 * Which store this process must use (SPECIALISTS-4398, XTRM-693).
 *
 * Delegates the rule to Substrate: an explicit local file wins, then a configured remote, then the
 * canonical local store. Only the REMOTE signal is taken from that selector; the local path keeps
 * `resolveWorkItemDbPath`, which also honours the legacy `XTRM_STATE_DB` that Substrate's own
 * selector does not read, so a local deployment behaves exactly as before.
 *
 * `dbPath` is the caller stating "a local file, deliberately" — the same precedence Substrate
 * gives `SUBSTRATE_DB` — which is why callers that already decided local pass it and callers that
 * have not do not.
 */
export async function selectWorkItemStore(
  env: NodeJS.ProcessEnv = process.env,
  opts: { dbPath?: string; substrateDir?: string; resolveInstalled?: () => string | null } = {},
): Promise<WorkItemStoreSelection> {
  if (opts.dbPath !== undefined) return { kind: 'local', dbPath: opts.dbPath };
  const local: WorkItemStoreSelection = { kind: 'local', dbPath: resolveWorkItemDbPath(env) };
  const substrateDir = resolveSubstrateDir(opts.substrateDir ?? env.XTRM_SUBSTRATE_DIR ?? '', opts.resolveInstalled);
  if (!substrateDir) return local;
  const client = await loadServiceClientModule(substrateDir);
  if (!client) return local;
  const selection = client.localOrRemote(env);
  return selection.kind === 'remote' ? { kind: 'remote', remote: selection.remote } : local;
}

/** The one call the producer's dispatch gate makes on the provenance service for a binding. */
type DispatcherRecordingProvenance = {
  dispatch(issueId: string, input: Record<string, unknown>, opts?: unknown): unknown;
};

let dispatcherUnsupportedWarned = false;

/** Test seam: the next dispatch against a pre-017 store may warn again. */
export function resetDispatcherUnsupportedWarning(): void {
  dispatcherUnsupportedWarned = false;
}

/**
 * The dispatcher fields merged into the binding write.
 *
 * Substrate's specialist gate (src/workitems/dispatch-gate.ts) builds the provenance.dispatch
 * input itself and therefore never forwards the dispatcher fields (XTRM-839), so they are
 * merged into that one call here. Everything else the gate does — the fail-closed check, the
 * revision/claim pins, the execution envelope, the divergence assertions — stays the producer's.
 *
 * A substrate older than migration 017 has no columns for the value: the dispatch proceeds
 * unchanged and one warning says why the binding records no dispatcher. It is never allowed to
 * throw, because a dispatch must not fail over a provenance label.
 */
export function provenanceRecordingDispatcher(
  provenance: unknown,
  req: DispatchRequest,
  canRecord: boolean,
): unknown {
  const service = provenance as Partial<DispatcherRecordingProvenance> | null | undefined;
  if (!service || typeof service.dispatch !== 'function') return provenance;
  const fields: Record<string, string> = {};
  if (typeof req.dispatcherParticipantId === 'string' && req.dispatcherParticipantId !== '') {
    fields['dispatcherParticipantId'] = req.dispatcherParticipantId;
  }
  if (typeof req.dispatcherSessionId === 'string' && req.dispatcherSessionId !== '') {
    fields['dispatcherSessionId'] = req.dispatcherSessionId;
  }
  if (Object.keys(fields).length === 0) return provenance;
  if (!canRecord) {
    if (!dispatcherUnsupportedWarned) {
      dispatcherUnsupportedWarned = true;
      runtimeWarn(
        'work-item-store',
        '[specialists] the Substrate in use predates the dispatcher columns (migration 017); '
          + 'the dispatch proceeds and the binding records no dispatcher',
      );
    }
    return provenance;
  }
  // Only `dispatch` is replaced. Every other member of the real service stays reachable and bound to
  // it, so a later Substrate whose gate makes a second provenance call cannot break at runtime
  // (Substrate 0.4.0's gate makes exactly one, dispatch-gate.ts:170, but the object it is handed is
  // the whole ProvenanceService, so the wrapper must not be narrower than that).
  const dispatch = (issueId: string, input: Record<string, unknown>, opts?: unknown) =>
    (service.dispatch as DispatcherRecordingProvenance['dispatch']).call(service, issueId, { ...input, ...fields }, opts);
  return new Proxy(service as object, {
    get(target, property) {
      if (property === 'dispatch') return dispatch;
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * The producer gate's dispatch with the dispatcher merged into its one provenance call. Extracted
 * from openWorkItemBoundary so the wiring has a seam a test can hold: the gate must receive the
 * recording wrapper (or the untouched service when the store cannot record), and the request is
 * passed through unchanged (found in review of #586: removing the wiring survived every test).
 */
export function dispatchRecordingDispatcher<T>(
  gateDispatch: (issues: unknown, provenance: unknown, req: DispatchRequest) => T,
  issues: unknown,
  provenance: unknown,
  req: DispatchRequest,
  canRecord: boolean,
): T {
  return gateDispatch(issues, provenanceRecordingDispatcher(provenance, req, canRecord), req);
}

/** Whether the migrated store can record a dispatcher identity (migration 017). */
export function bindsDispatcherIdentity(db: Pick<DatabaseSync, 'prepare'>): boolean {
  try {
    const columns = db.prepare('PRAGMA table_info(execution_bindings)').all() as Array<{ name?: unknown }>;
    return columns.some((column) => column.name === 'dispatcher_participant_id');
  } catch {
    // An unreadable table is reported by the migration/open path, not here.
    return false;
  }
}

/**
 * Open the canonical work store and build the boundary over the REAL producer
 * services, dynamic-imported at runtime from an explicit checkout.
 *
 * `substrateDir` (or `XTRM_SUBSTRATE_DIR`) must point at a @jaggerxtrm/substrate
 * package directory exposing `src/store/migrations/runner.ts`,
 * `src/service/issue-service.ts`, `src/service/journal-service.ts`,
 * `src/service/provenance-service.ts`, `src/workitems/substrate-store.ts` and
 * `src/workitems/dispatch-gate.ts` with the `migrate`, `IssueService`,
 * `JournalService`, `ProvenanceService`, `SubstrateIssueStore`,
 * `checkDispatch` and `dispatchToSpecialist` members. Anything else — absent
 * directory, failed import, unopenable store — fails closed with
 * `work_item_store_unavailable`; there is no fallback work authority.
 */
export async function openWorkItemBoundary(opts: OpenWorkItemsOptions = {}): Promise<SpecialistWorkItemBoundary> {
  const env = opts.env ?? process.env;
  const substrateDir = resolveSubstrateDir(
    opts.substrateDir ?? env.XTRM_SUBSTRATE_DIR ?? '',
    opts.resolveInstalled,
  );
  if (!substrateDir) {
    throw new Error(
      `work_item_store_unavailable: no Substrate package configured (install ${SUBSTRATE_PACKAGE}, ` +
        'or set XTRM_SUBSTRATE_DIR to a checkout of it)',
    );
  }
  // Package identity BEFORE executing any deep module: a spoofed or wrong
  // directory must fail closed here, never as a confusing import error — or
  // worse, by executing untrusted code past the export-presence check.
  let pkgName: unknown;
  try {
    const pkgRaw = await import(pathToFileURL(join(substrateDir, 'package.json')).href, { with: { type: 'json' } });
    pkgName = (pkgRaw as { default?: { name?: unknown } }).default?.name;
  } catch (error) {
    throw new Error(
      `work_item_store_unavailable: cannot read Substrate package identity at ${substrateDir}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (pkgName !== SUBSTRATE_PACKAGE) {
    throw new Error(
      `work_item_store_unavailable: expected ${SUBSTRATE_PACKAGE} at ${substrateDir}, found ${JSON.stringify(pkgName) ?? 'no name'}`,
    );
  }
  const load = async (rel: string): Promise<Record<string, any>> => {
    const modulePath = resolveSubstrateModule(substrateDir, rel);
    if (!modulePath) {
      throw new Error(
        `work_item_store_unavailable: cannot load Substrate module ${rel}: neither ${rel} nor dist/${rel.replace(/\.ts$/, '.js')} exists under ${substrateDir}`,
      );
    }
    try {
      return (await import(pathToFileURL(modulePath).href)) as Record<string, any>;
    } catch (error) {
      throw new Error(
        `work_item_store_unavailable: cannot load Substrate module ${rel}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  // Which store this process uses is decided BEFORE one is opened (SPECIALISTS-4398, XTRM-693).
  // A configured remote is reached through Substrate's typed service and the local sqlite file is
  // never opened on that path, so there is no store to fall back to when the server cannot answer.
  const selection = await selectWorkItemStore(env, {
    dbPath: opts.dbPath,
    substrateDir,
    ...(opts.resolveInstalled ? { resolveInstalled: opts.resolveInstalled } : {}),
  });
  if (selection.kind === 'remote') {
    const client = await loadServiceClientModule(substrateDir);
    // selectWorkItemStore answers `remote` only through this module, so its absence here is a
    // broken install, not a state to interpret.
    if (!client) {
      throw new Error(
        `work_item_store_unavailable: substrate.remote is ${selection.remote} but ${substrateDir} has no usable service client`,
      );
    }
    const opened = client.openService({ env });
    if (opened.endpoint.kind !== 'remote') {
      throw new Error(
        `work_item_store_unavailable: substrate.remote is configured but the service client chose the local store at ${opened.endpoint.dbPath}`,
      );
    }
    const project = await remoteProjectTarget(substrateDir, opened.endpoint);
    // The host keeps this boundary for the life of the process, so one dropped ssh link must not
    // strand every later dispatch (SPECIALISTS-4398 review). The adapter records the loss and the
    // NEXT call opens a fresh link — the failed call is never retried, so a mutation still runs at
    // most once. The project mapping is read here, when the connection is opened; a later
    // `sb remote setup` change takes effect on the next host start.
    const remote = opened.endpoint.remote;
    const service = createReopeningService(opened.service, async () => {
      const again = client.openService({ env });
      if (again.endpoint.kind !== 'remote') {
        throw new Error(
          `work_item_store_unavailable: substrate.remote is configured but the reopened service chose the local store at ${again.endpoint.dbPath}`,
        );
      }
      return again.service;
    });
    return createWorkItemBoundary(
      createRemoteWorkItemPorts(service, {
        remote,
        ...(project === undefined ? {} : { project }),
      }),
    );
  }

  const [runner, issueSvcMod, journalMod, provMod, storeMod, gateMod] = await Promise.all(
    SUBSTRATE_REQUIRED_MODULES.map((rel) => load(rel)),
  );
  for (const [mod, name] of [
    [runner, 'migrate'], [issueSvcMod, 'IssueService'], [journalMod, 'JournalService'],
    [provMod, 'ProvenanceService'], [storeMod, 'SubstrateIssueStore'],
    [gateMod, 'checkDispatch'], [gateMod, 'dispatchToSpecialist'],
  ] as const) {
    if (typeof (mod as Record<string, unknown>)[name] === 'undefined') {
      throw new Error(`work_item_store_unavailable: Substrate module is missing export ${name}`);
    }
  }
  const dbPath = selection.dbPath;
  // SPECIALISTS-59: opening the store and running migrations is the point at which the lookup
  // depends on the HOST rather than on the package. Anything thrown here (an unopenable store, a
  // migration that refuses, a missing HOME/.xtrm directory) is normalized into the same refusal
  // the rest of this function uses, so the caller never sees a raw runtime error in place of a
  // remedy. The drivers' own messages are kept, so the cause is still named.
  const storeRefusal = (error: unknown): Error => new Error(
    `work_item_store_unavailable: cannot open the Substrate store at ${dbPath} `
      + `(set SUBSTRATE_DB or XTRM_STATE_DB to a writable database path, or install `
      + `${SUBSTRATE_PACKAGE}): ${error instanceof Error ? error.message : String(error)}`,
  );
  let db: DatabaseSync;
  try {
    // XTRM-693 guard, adopted here (SPECIALISTS-4398): with `substrate.remote` set the store
    // lives on another machine, so opening the canonical local file would answer from a store
    // the operator did not choose. Substrate refuses that and names the remote and the path;
    // we call its guard rather than re-deriving the rule. A Substrate without the export
    // predates the guard, so the call is skipped rather than failing the install check.
    const guard = (storeMod as Record<string, unknown>)['assertStoreIsChosen'];
    if (typeof guard === 'function') (guard as (dbPath: string, env: NodeJS.ProcessEnv) => void)(dbPath, env);
    db = openSubstrateDb(dbPath);
    runner.migrate(db);
  } catch (error) {
    throw storeRefusal(error);
  }
  // Constructing the producer services is host-dependent too: the pinned producer assigns fields,
  // but a producer that validated on construction would throw here, and that must surface as the
  // same refusal rather than as a raw error. The previous comment claimed db-open was the last such
  // point while these four sat outside it.
  let issueService: IssueServicePort & {
    listActiveEdges(): Array<{ fromIssue: string; toIssue: string; kind: string; active: boolean }>;
    getIssue(id: string): { id: string; humanRef: string; title: string; currentRevision: number; lifecycleState: string };
  };
  let journalSvc: InstanceType<typeof journalMod.JournalService>;
  let provenance: InstanceType<typeof provMod.ProvenanceService>;
  let store: IssueStorePort;
  try {
    issueService = new issueSvcMod.IssueService(db) as typeof issueService;
    journalSvc = new journalMod.JournalService(db, issueService);
    provenance = new provMod.ProvenanceService(db, issueService, journalSvc);
    store = new storeMod.SubstrateIssueStore(issueService, journalSvc) as IssueStorePort;
  } catch (error) {
    throw storeRefusal(error);
  }
  // A module that loads, exports the class and constructs a service can still lack the methods
  // the boundary calls. Checked AFTER the store opens so an unopenable or unmigratable store keeps
  // its own refusal (a different remedy); checked BEFORE the boundary is built so the skew is
  // named once, at open time, instead of decaying into a per-dispatch `context_unresolvable`.
  const missingIssueMethods = missingSubstrateIssueMethodsIn(issueSvcMod);
  if (missingIssueMethods.length > 0) {
    throw new Error(
      `work_item_store_unavailable: ${SUBSTRATE_PACKAGE} at ${substrateDir} does not implement `
        + `${missingIssueMethods.map((method) => `IssueService.${method}`).join(', ')}, which native dispatch `
        + 'needs to read and verify the Issue context (npm install -g @jaggerxtrm/substrate)',
    );
  }
  // The blocker traversal lives here, over the producer's own edge list, so the boundary
  // stays the single consumer surface and no host queries the store directly.
  issueService.getBlockers = async (childId: string): Promise<BlockerIssue[]> =>
    issueService
      .listActiveEdges()
      .filter((edge) => edge.active && edge.kind === 'blocks' && edge.toIssue === childId)
      .map((edge) => {
        const issue = issueService.getIssue(edge.fromIssue);
        return {
          id: issue.id,
          humanRef: issue.humanRef,
          title: issue.title,
          currentRevision: issue.currentRevision,
          lifecycleState: issue.lifecycleState,
        };
      });
  const issues = issueService;
  const canRecordDispatcher = bindsDispatcherIdentity(db);
  return createWorkItemBoundary({
    issues,
    provenance,
    store,
    // The ports are async so the remote adapter can satisfy the same shape; the local
    // producer is synchronous and is wrapped here rather than forking the boundary.
    gate: {
      check: async (i, r) => gateMod.checkDispatch(i, r),
      dispatch: async (i, p, r) =>
        dispatchRecordingDispatcher((a, b, c) => gateMod.dispatchToSpecialist(a, b, c), i, p, r, canRecordDispatcher),
    },
    // S1 settlement surface over the same live services: the Journal result
    // publication and WorkReceipt allocation the host performs automatically
    // at settlement. Structural ports only — no static producer import.
    journalService: {
      appendEntry: async (issueId, input) => journalSvc.appendEntry(issueId, input),
      listEntries: async (issueId, listOpts) => journalSvc.listEntries(issueId, listOpts),
    },
    provenanceService: {
      allocateReceipt: async (bindingId) => provenance.allocateReceipt(bindingId),
      attachArtifact: async (receiptId, kind, value) => provenance.attachArtifact(receiptId, kind, value),
      listReceipts: async (issueId) => provenance.listReceipts(issueId),
    },
  });
}

/** Used where work is genuinely not available (unit tests); every call refuses. */
export const NULL_WORK_ITEMS: SpecialistWorkItemBoundary = {
  view: async () => { throw new Error('no work-item store: test double'); },
  epicAncestors: async () => [],
  completedBlockers: async () => [],
  check: async () => { throw new Error('no work-item store: test double'); },
  bind: async () => { throw new Error('no work-item store: test double'); },
  inlineCreate: async () => { throw new Error('no work-item store: test double'); },
  journal: async () => {},
};
