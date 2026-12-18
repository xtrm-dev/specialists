import type { DatabaseSync } from 'node:sqlite';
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
export declare function resolveSubstrateDir(explicit: string, resolveInstalled?: () => string | null): string | null;
/**
 * Substrate installed under an npm-style global prefix, which the ancestor walk cannot reach
 * through a symlinked Specialists install. See the measurement note on `resolveSubstrateDir`.
 *
 * Each candidate is a `<prefix>/lib` directory, because `resolve(spec, { paths })` appends
 * `node_modules` itself. Deduplicated and existence-checked so a candidate that cannot possibly
 * hold the package costs nothing.
 */
export declare function resolveSubstrateFromGlobalPrefix(libDirs?: readonly string[]): string | null;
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
export declare function resolveWorkItemDbPath(env?: NodeJS.ProcessEnv): string;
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
export declare function openSubstrateDb(dbPath: string): DatabaseSync;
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
/**
 * Parent-openness rule for ad hoc dispatch (XT-108): mirrors Substrate
 * `TERMINAL_STATES` (substrate `src/domain/issue.ts`: `done/cancelled/archived`).
 * A parent in one of these refuses the dispatch BEFORE any issue is created;
 * `deferred` is NOT terminal and is accepted. Never consult readiness here —
 * openness is lifecycle only, dispatchability is never the test.
 */
export declare const INLINE_PARENT_TERMINAL_STATES: ReadonlySet<string>;
/** Substrate issue kinds an ad hoc dispatch may create — never `epic`. */
export declare const INLINE_ISSUE_KINDS: readonly ['task', 'bug', 'research', 'decision', 'followup'];
export type InlineIssueKind = (typeof INLINE_ISSUE_KINDS)[number];
/**
 * Default kind for an auto-created issue, derived from the Specialist's
 * `output_type` (`src/specialist/schema.ts`). Investigatory outputs (research,
 * analysis) ask a question → `research`; everything else does work → `task`.
 */
export declare function defaultKindForOutputType(outputType: string | undefined): InlineIssueKind;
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
    check: {
        issueId: string;
        revision: number;
        contractHash: string;
        report: unknown;
    };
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
    refs?: Array<{
        kind: string;
        key: string;
        value?: unknown;
    }>;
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
    inlineCreate(contract: string, opts?: {
        title?: string;
        holder?: string;
        activationId?: string;
        parentId?: string;
        kind?: string;
    }): Promise<InlineIssueResult>;
    /**
     * Release the claim an inline contract took, so a refused inline dispatch leaves an issue that is
     * immediately re-dispatchable rather than one locked by an activation that never ran
     * (SPECIALISTS-53). Returns false when there is no live claim or the boundary cannot release.
     * Optional for the same reason as the port method: the boundary is structural and test doubles
     * predate it.
     */
    releaseInlineClaim?(ref: string, opts?: {
        activationId?: string;
    }): Promise<boolean>;
    /**
     * Append a journal entry on an issue. `summary` carries the ad hoc dispatch
     * evidence note (XT-108: surface, specialist, requested_by, parent_ref, kind,
     * title-source) as a `note` semantic summary; without it this is the plain
     * store journal write it always was. Never a provenance receipt, never a new store.
     */
    journal(ref: string, kind: string, opts?: {
        participantId?: string;
        activationId?: string;
        summary?: string;
    }): Promise<void>;
    /**
     * Append one Journal entry that carries text and report where it landed (SPECIALISTS-4544).
     * `journal` returns nothing, and a fix round must hand the executor or the author the entry's
     * sequence number — a pointer, not a retelling. Optional for the same reason as the writers:
     * a boundary without a journal service cannot give a sequence and the caller must refuse.
     */
    appendSummaryEntry?(ref: string, kind: string, summary: string, opts?: {
        participantId?: string;
        activationId?: string;
    }): Promise<{
        sequence: number;
    }>;
    /**
     * The text of existing entries of one kind, oldest first, with their sequence numbers.
     * Reads the semantic summary only; an entry without one is omitted. Optional like the writers.
     */
    listEntrySummaries?(ref: string, kind: string, opts?: {
        limit?: number;
    }): Promise<Array<{
        sequence: number;
        summary: string;
    }>>;
    /**
     * S1 settlement surface (ADR §§38–39). Optional so existing fakes keep
     * compiling; the host degrades to store-only publication when absent.
     * `appendResult` writes the bounded Journal `result` with the X1 envelope;
     * `allocateReceipt` mints the WorkReceipt over a live ExecutionBinding
     * (revision/hash copied host-side, never from model output); `attachArtifact`
     * links a non-commit artifact (the runtime result ref) to the receipt.
     * Commits are never attached here — zero-commit results publish identically.
     */
    appendResult?(ref: string, input: SettlementResultInput): Promise<{
        entryId: string;
        sequence: number;
    }>;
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
    findResultEntry?(ref: string, key: {
        activationId: string;
        attemptId: string;
    }): Promise<SettlementLookup<{
        entryId: string;
    }>>;
    /** The receipt already allocated over a binding, if any. One receipt per binding is the rule. */
    findReceiptForBinding?(ref: string, bindingId: string): Promise<SettlementLookup<{
        receiptId: string;
    }>>;
}
/**
 * The answer to "did this already land?".
 *
 * `absent` is a PROOF that nothing was written; `unavailable` is the absence of a proof. Only
 * `absent` licenses a write.
 */
export type SettlementLookup<T> = {
    status: 'found';
    value: T;
} | {
    status: 'absent';
} | {
    status: 'unavailable';
    reason: string;
};
/** Structural view of the producer's active claim — the only claim fields the seam reads. */
export interface ActiveClaimView {
    id: number;
    holder: string;
    activationId: string | null;
}
/** Structural port over the producer's issue service. Implemented by fakes in public tests. */
export interface IssueServicePort {
    resolveRef(ref: string): Promise<{
        id: string;
        humanRef: string;
    }>;
    getActiveClaim(issueId: string): Promise<ActiveClaimView | null>;
    /**
     * Release a live claim (SPECIALISTS-53). Optional because this port is structural and several
     * public-test doubles predate it; a double that omits it has no claim to release. The real
     * service implements it (substrate issue-service `releaseClaim`).
     */
    releaseClaim?(issueId: string, holder: string, opts?: {
        activationId?: string;
    }): Promise<{
        id: number;
    } | null>;
    getParent(childId: string): Promise<{
        id: string;
        humanRef: string;
        title: string;
        currentRevision: number;
    } | null>;
    /**
     * Every ACTIVE `blocks` edge whose target is `childId`, resolved to its sources. Optional
     * so an existing in-memory fake keeps compiling; absent means "no blocker information",
     * never "no blockers".
     */
    getBlockers?(childId: string): Promise<BlockerIssue[]>;
    getRevision(issueId: string, revision: number): Promise<{
        contract: unknown;
    }>;
    /**
     * The Issue's revisioned contextRefs, inherited root -> leaf with source provenance and the
     * hash the ExecutionBinding records (substrate issue-service `getResolvedContext`). Optional so
     * existing fakes keep compiling; absent means "no context information".
     */
    getResolvedContext?(issueId: string): Promise<{
        entries: Array<{
            key: string;
            value: unknown;
            sourceIssueId: string;
            sourceRevision: number;
            resolutionRule: string;
        }>;
        hash: string;
    }>;
    resolveProject(opts: {
        gitRoot: string;
    }): Promise<{
        projectId: string;
    }>;
    createIssue(input: {
        projectId: string;
        title: string;
        kind: string;
        contract: unknown;
        scrutiny: string;
        authoredBy: string;
        /** Parent machine id, checked for existence with the link written atomically (never setParent). */
        parentId?: string;
    }): Promise<{
        id: string;
    }>;
    claimReady(issueId: string, holder: string, attestation: {
        outcome: string;
        policy: string;
        attestedBy: string;
    }, opts?: {
        activationId?: string;
    }): Promise<{
        claim: {
            id: number;
        };
    }>;
}
/** Structural port over the producer's issue store (read + journal). */
export interface IssueStorePort {
    get(ref: string): Promise<{
        issue: {
            humanRef: string;
            id: string;
            currentRevision: number;
            currentContractHash: string;
            title: string;
            lifecycleState: string;
        };
        contract: unknown;
        readinessState: string;
        dispatchable: boolean;
        reasons: string[];
    }>;
    addJournal(ref: string, kind: string, opts?: {
        participantId?: string;
        activationId?: string;
    }): Promise<void>;
}
/** Structural port over the producer's dispatch gate (check + bind mutation). */
export interface DispatchGatePort {
    check(issues: unknown, req: DispatchRequest): Promise<{
        issueId: string;
        revision: number;
        contractHash: string;
        report: unknown;
    }>;
    dispatch(issues: unknown, provenance: unknown, req: DispatchRequest): Promise<{
        binding: ExecutionBindingView;
    }>;
}
/** Structural port over the producer's journal service (S1 result publication). */
export interface JournalServicePort {
    appendEntry(issueId: string, input: {
        kind: string;
        result?: unknown;
        /** Semantic summary for kinds that carry one (`note`): validated fail-closed by the producer. */
        semantic?: {
            summary: string;
        };
        executionContext?: unknown;
        refs?: Array<{
            kind: string;
            key: string;
            value?: unknown;
        }>;
        participantId?: string;
        activationId?: string;
        sessionId?: string;
    }): Promise<{
        id: string;
        sequence: number;
    }>;
    /** Existing entries, for the settlement reconciliation read (SPECIALISTS-54). */
    listEntries?(issueId: string, opts?: {
        kind?: string;
        limit?: number;
        before?: number;
    }): Promise<Array<{
        id: string;
        kind?: string;
        /** Entry sequence on its Issue. Optional so fakes keep compiling. */
        sequence?: number;
        /** Semantic checkpoint; only `summary` is read here. */
        semantic?: {
            summary?: string | null;
        } | null;
        activationId?: string | null;
        /**
         * NOT a producer field. `issue_journal` has no attempt column (substrate
         * src/domain/journal.ts:193-211), so the real entry never carries this — it is declared only so
         * a fake can supply it. The ATTEMPT identity that does exist is
         * `executionContext.specialist.attemptId`, which is why matching reads that.
         */
        attemptId?: string | null;
        executionContext?: {
            specialist?: {
                attemptId?: string | null;
            } | null;
        } | null;
    }>>;
}
/** Structural port over the producer's provenance service (S1 receipt publication). */
export interface ProvenanceServicePort {
    allocateReceipt(bindingId: string): Promise<{
        id: string;
        executionBindingId: string;
        issueId: string;
        issueRevision: number;
        contractHash: string;
    }>;
    attachArtifact(receiptId: string, kind: string, value: string): Promise<{
        receiptId?: string;
        kind?: string;
        value?: string;
    }>;
    /** Receipts already allocated for an issue, for the reconciliation read (SPECIALISTS-54). */
    listReceipts?(issueId: string): Promise<Array<{
        id: string;
        executionBindingId: string;
    }>>;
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
export declare function createWorkItemBoundary(ports: WorkItemPorts): SpecialistWorkItemBoundary;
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
export declare const SUBSTRATE_REQUIRED_MODULES: readonly ['src/store/migrations/runner.ts', 'src/service/issue-service.ts', 'src/service/journal-service.ts', 'src/service/provenance-service.ts', 'src/workitems/substrate-store.ts', 'src/workitems/dispatch-gate.ts'];
/**
 * IssueService methods this build calls through the port. Separate from the module list on
 * purpose: a Substrate that ships every required module can still lack a method the boundary
 * relies on. The install then looks healthy and every native dispatch is refused at admission
 * (`context_unresolvable`) instead of the upgrade being named once, at open time.
 */
export declare const SUBSTRATE_REQUIRED_ISSUE_METHODS: readonly ['getResolvedContext'];
/** Required IssueService methods a loaded `issue-service` module does not implement. */
export declare function missingSubstrateIssueMethodsIn(issueServiceModule: Record<string, unknown>): string[];
/**
 * The same check for a Substrate DIRECTORY, so `sp doctor` reports the skew before any dispatch
 * is attempted instead of leaving it to a per-dispatch refusal. An absent module file is the
 * module list's finding, not this one's: it returns [] so the doctor cannot report it twice.
 */
export declare function findMissingSubstrateIssueMethods(substrateDir: string): Promise<string[]>;
/**
 * Resolve one required module inside a Substrate package directory: the TypeScript source when
 * the directory is a checkout, otherwise the prebuilt `dist/src/*.js` a published package ships.
 * Returns null when neither exists.
 */
export declare function resolveSubstrateModule(substrateDir: string, rel: string): string | null;
/** The store this process will use, decided before anything is opened. */
export type WorkItemStoreSelection = {
    kind: 'local';
    dbPath: string;
} | {
    kind: 'remote';
    remote: string;
};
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
export declare function selectWorkItemStore(env?: NodeJS.ProcessEnv, opts?: {
    dbPath?: string;
    substrateDir?: string;
    resolveInstalled?: () => string | null;
}): Promise<WorkItemStoreSelection>;
/** Test seam: the next dispatch against a pre-017 store may warn again. */
export declare function resetDispatcherUnsupportedWarning(): void;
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
export declare function provenanceRecordingDispatcher(provenance: unknown, req: DispatchRequest, canRecord: boolean): unknown;
/**
 * The producer gate's dispatch with the dispatcher merged into its one provenance call. Extracted
 * from openWorkItemBoundary so the wiring has a seam a test can hold: the gate must receive the
 * recording wrapper (or the untouched service when the store cannot record), and the request is
 * passed through unchanged (found in review of #586: removing the wiring survived every test).
 */
export declare function dispatchRecordingDispatcher<T>(gateDispatch: (issues: unknown, provenance: unknown, req: DispatchRequest) => T, issues: unknown, provenance: unknown, req: DispatchRequest, canRecord: boolean): T;
/** Whether the migrated store can record a dispatcher identity (migration 017). */
export declare function bindsDispatcherIdentity(db: Pick<DatabaseSync, 'prepare'>): boolean;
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
export declare function openWorkItemBoundary(opts?: OpenWorkItemsOptions): Promise<SpecialistWorkItemBoundary>;
/** Used where work is genuinely not available (unit tests); every call refuses. */
export declare const NULL_WORK_ITEMS: SpecialistWorkItemBoundary;
//# sourceMappingURL=workitem-store.d.ts.map