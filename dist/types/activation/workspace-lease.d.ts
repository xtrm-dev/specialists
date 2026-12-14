/**
 * Workspace writer lease — exactly one writer per mutable workspace, coordinator included.
 *
 * Nothing in this codebase implemented workspace exclusion before this module. The console
 * once displayed a lease that was a hardcoded placeholder, and `worktree_owner_job_id` is
 * chain provenance for `--job` reuse, not an exclusion primitive. Until a lease exists no
 * native Specialist can mutate a workspace, and the coordinator itself runs unfenced.
 *
 * Three properties are load-bearing, and each of them is a rule the obvious implementation
 * gets wrong:
 *
 *   1. **The worktree path is the mutation domain.** Two linked git worktrees sharing one
 *      common repo are DISTINCT mutable workspaces even though they share history and one
 *      observability database. Keying a lease by repository would serialise unrelated work;
 *      keying it by branch would miss two activations on one branch in one worktree.
 *   2. **Acquisition is atomic against another process**, so it cannot be a read-then-write
 *      on a JSON file. `link()` publishes a fully-written file or fails with `EEXIST`; the
 *      loser never observes a half-written holder record and never overwrites the winner.
 *   3. **A crashed holder yields `uncertain`, never a blind free.** Releasing a lease whose
 *      holder's liveness is unknown is exactly how two writers end up in one worktree, and
 *      two writers in one worktree is data loss, not a race to tolerate. Recovery from
 *      `uncertain` is PRD Phase 9 and deliberately not implemented here — this module's job
 *      is to produce the state honestly, not to resolve it.
 *
 * Liveness is process existence plus a start-time guard, never a self-reported status field
 * and never the presence of a file. That rule is not a preference: on this host 10 of 20
 * peer registrations advertised `status: "idle"` while naming PIDs with no `/proc` entry,
 * and 128 socket files existed for those 20 registrations (memory
 * `claude-peer-transport-liveness`). A lease that trusted either signal would free itself
 * under a live holder.
 *
 * ## Residual enforcement hole — read this before relying on the guard
 *
 * `docs/design/native-activation-reconciliation.md` §5.8, re-verified against Pi 0.85.1
 * (`unitAI-rrdnt.17`): `tool_call` is a genuine choke point for every LLM-initiated tool
 * path — built-in edit/write, bash-as-tool, `pi.registerTool`, and `customTools` are all
 * wrapped into one registry and the hook is tool-agnostic. Four paths bypass it entirely:
 *
 *   H1  `AgentSession.executeBash()` called directly by any in-process holder of the
 *       session, our own host included — no `emitToolCall` on that path.
 *   H2  the operator `user_bash` path — interactive `!bash` and RPC `bash` emit
 *       `user_bash`, not `tool_call`.
 *   H3  `pi.exec(command, args, options)` inside any extension handler.
 *   H4  direct `node:fs` / `child_process` / `fetch` inside extension code, which runs
 *       in-process.
 *
 * H1 and H2 are satisfiable by our own discipline: the host never calls `executeBash`, and
 * the MCP server routes shell work through prompt-induced tool calls rather than RPC
 * `bash`. **H3 and H4 are not satisfiable on Pi 0.85.1** — no exec or filesystem
 * interposition layer exists, so a trusted extension can mutate a leased workspace without
 * the agent loop ever seeing it. That is a trusted-extension threat, not a delegated-agent
 * threat: the lease still covers every mutation an LLM can initiate, which is the entire
 * threat model for a delegated Specialist. It is stated here rather than implied away,
 * because a lease that claims total enforcement is more dangerous than one that documents
 * its boundary.
 *
 * The guard is a per-tool-call block and NOT `setActiveToolsByName` (§5.9). Within a turn
 * the agent loop executes against a snapshot taken at turn start, and in parallel mode every
 * call is prepared before any executes, so revoking active tools cannot cancel an
 * already-planned call. All `tool_call` handlers in a batch fire before any execution, so a
 * mid-batch block IS enforceable. Building it the other way round produces a lease that
 * silently leaks for the remainder of every turn in which it is acquired.
 *
 * ## Wiring note for the coordinator
 *
 * This module is deliberately not wired into `NativeActivationHost` — that file belongs to
 * the coordinator lane this round. Four call sites are needed, in this order:
 *
 *   1. **Admission, before session creation.** For a `WorkspaceAccess` of `write`, call
 *      `acquire({ workspace, activationId, attemptId, specialist })`. It throws
 *      `DispatchRejectedError` on contention, which already renders `AgentSession: not
 *      created` — so let it propagate rather than catching and re-wrapping it. A `read`
 *      activation acquires nothing and must never be given a lease.
 *   2. **The guard, inside `beforeToolCall`.** Call `admitToolCall({ toolName, workspace,
 *      activationId })` and convert `allow: false` into `{ block: true }` carrying
 *      `reason`. This must be the per-call block; see §5.9 above for why
 *      `setActiveToolsByName` cannot serve as the fence.
 *   3. **Release on settle, stop and failure.** Call `release(workspace, activationId)`.
 *      It is a no-op when already free, so a duplicated teardown path is safe. It THROWS
 *      when the lease is uncertain — that is intentional and must surface, not be
 *      swallowed in a `finally`.
 *   4. **Resume.** Call `acquire` again with the same `activationId` and the next
 *      `attemptId`; it reacquires rather than contending with itself.
 *
 * The host must never call `AgentSession.executeBash()` (H1) and the MCP server must not
 * route shell work through RPC `bash` (H2), because those are the two bypasses that our own
 * discipline is what closes.
 */
import { type ActivationId, type AttemptId, type FixRoundPlacement, type WorkspaceIdentity } from './types.js';
/**
 * Build the one workspace identity used by the native runtime and every lease reader.
 *
 * The runtime has historically written leases below the checkout it runs in. Keeping the
 * repository root equal to that checkout is deliberate: it makes existing
 * `<cwd>/.specialists/leases` records valid and avoids silently migrating a live lease store.
 * The worktree path remains the mutation domain and is kept separately for its stable key.
 */
export declare function workspaceIdentityFor(cwd: string): WorkspaceIdentity;
/**
 * The isolated worktree a write-capable activation runs in (SPECIALISTS-4310).
 *
 * Run-in-place assumed the dispatcher already sat in an isolated worktree. Over MCP the host's
 * cwd is whatever checkout the coordinator was launched in, and an executor dispatched from a
 * main checkout checked out its branch and ran `npm ci` there. A writer therefore never gets
 * the dispatcher's checkout: it gets `<main checkout>/.xtrm/worktrees/<repo>-sp-<role>-<issue>`
 * on branch `sp/<issue>`, created from `origin/<default branch>` (after a fetch) on first use
 * and reused by every later writer on the same Issue — including a worktree at the legacy
 * `<main checkout>/.worktrees/<issue>` root, so a fix loop lands on the same tree and its PR is the merge path.
 *
 * `repositoryRoot` stays the dispatcher's checkout so leases keep living where
 * `leaseScopeFor(process.cwd())` reconciles them. A directory that is not a git checkout
 * cannot be isolated and is refused rather than written in place.
 */
export type ProvisionedWorkspace = WorkspaceIdentity & {
    /** True when this call created the worktree, so a refused dispatch may remove it again. */
    created?: boolean;
};
export declare function provisionWriterWorkspace(cwd: string, issueRef: string, role: string): ProvisionedWorkspace;
/**
 * The worktree a fix-round executor works in (SPECIALISTS-4544): detached at the reviewed head of
 * the PR branch, never on `sp/<issue>` and never on a branch of its own.
 *
 * Three refusals are the point of the function, each made before any session exists:
 *  - the branch tip is not the reviewed head (`fix_round_head_moved`): the reviewer's findings
 *    describe a head that is no longer the PR's, so the fix would land on code nobody read;
 *  - a named file is not in the tree at that head (`fix_round_file_missing`): a fix round adds no
 *    file, and a finding that needs one is a scope change for the coordinator;
 *  - a reused worktree is dirty (`fix_round_workspace_dirty`): it belongs to an earlier round.
 *
 * `branch` is left off the returned identity on purpose: `removeWriterWorkspace` deletes
 * `workspace.branch`, and this one is the PR's branch, which a refused dispatch must never delete.
 */
export declare function provisionFixRoundWorkspace(cwd: string, issueRef: string, role: string, placement: FixRoundPlacement): ProvisionedWorkspace;
/**
 * Undo a `provisionWriterWorkspace` that created a fresh worktree and branch for a dispatch that
 * was then refused. Best effort: a refusal stays a refusal even when cleanup cannot run.
 */
export declare function removeWriterWorkspace(cwd: string, workspace: WorkspaceIdentity): void;
/**
 * What the lease store believes about a workspace.
 *
 * `uncertain` is not a degraded `free`. It is the state in which acquisition is refused
 * and a human or Phase 9 recovery decides what happened.
 */
export type LeaseState = 'free' | 'held' | 'uncertain';
/** The holder's process, recorded so liveness can be checked without trusting the holder. */
export interface HolderProcess {
    pid: number;
    /** Raw field 22 of `/proc/<pid>/stat` at acquisition — the PID-reuse guard. */
    startTicks: number;
}
/** The durable lease record. Written once, atomically, and never edited in place. */
export interface WorkspaceLease {
    /** Stable key for the mutation domain: the resolved worktree path. */
    workspaceKey: string;
    worktreePath: string;
    activationId: ActivationId;
    attemptId: AttemptId;
    /** Display only — for the rejection message. Never used to decide anything. */
    specialist?: string;
    /**
     * True when the activation holds this workspace under `execution.lease_waiver` rather than a
     * write tier. Display only, like `specialist`: it lets a reader (the coordinator's lease hook,
     * `specialists lease list`) tell a read-tier observer apart from a writer. It is never read by
     * admission — the waiver is resolved from the definition, not from the lease file, so a
     * hand-edited record cannot widen anything.
     */
    leaseWaiver?: boolean;
    holder: HolderProcess;
    acquiredAtMs: number;
}
/** A lease read back, with the liveness verdict applied. */
export interface LeaseStatus {
    state: LeaseState;
    lease?: WorkspaceLease;
    /** Why the state is `uncertain`. Absent otherwise. */
    uncertainReason?: 'holder_process_gone' | 'holder_start_mismatch' | 'liveness_unverifiable' | 'unreadable_record';
}
/**
 * Process facts the liveness check needs, injectable so `uncertain` is reachable in a test
 * without killing a real process (validation criterion 3).
 */
export interface LeaseProcessProbe {
    /** Start time in clock ticks since boot, or `undefined` when the PID is not running. */
    startTicks(pid: number): number | undefined;
    /** False when this host cannot establish liveness at all — then nothing is ever freed. */
    canVerify(): boolean;
}
/**
 * `/proc`-backed probe.
 *
 * Field 22 is read by tail-indexing past the closing parenthesis of the comm field, because
 * a process name may itself contain spaces and parentheses and would otherwise shift every
 * index after it.
 *
 * On a host without `/proc`, `canVerify()` is false and every held lease reads `uncertain`
 * rather than `free`. That is the intended failure direction: a host that cannot see
 * processes must not conclude that a holder is gone.
 */
export declare function procLeaseProbe(): LeaseProcessProbe;
/** This process's own start time, for the record written at acquisition. */
export declare function selfHolder(probe?: LeaseProcessProbe): HolderProcess;
/**
 * The stable key for a mutation domain.
 *
 * `realpath` resolves symlinks so two spellings of one worktree cannot both hold it. The
 * hash keeps the filename bounded and filesystem-safe while the record inside still carries
 * the readable path.
 */
export declare function workspaceKey(workspace: WorkspaceIdentity): string;
/**
 * Where lease records live.
 *
 * Under the explicit git common directory when an identity supplies one; otherwise under
 * `repositoryRoot`. The canonical runtime identity deliberately uses the checkout as its
 * repository root, preserving the existing `<cwd>/.specialists/leases` store. The key still
 * separates worktrees because the worktree path is the mutation domain. This is runtime
 * state and not a second forensic database: `observability.db` remains the single forensic
 * store and nothing here writes to it.
 */
export declare function leaseDir(workspace: WorkspaceIdentity): string;
/**
 * The lease record for a workspace.
 *
 * Exported because Phase 9 reconciliation resolves the same record without going through
 * `release`, which refuses an uncertain lease by design.
 */
export declare function leasePath(workspace: WorkspaceIdentity): string;
/**
 * Read the lease and apply the liveness verdict.
 *
 * The record's own contents never decide the state — only the probe does. A record that
 * cannot be parsed is `uncertain` rather than `free`, because an unreadable lease is
 * evidence that something wrote it badly, not evidence that nobody holds the workspace.
 */
export declare function inspect(workspace: WorkspaceIdentity, probe?: LeaseProcessProbe): LeaseStatus;
export interface AcquireRequest {
    workspace: WorkspaceIdentity;
    activationId: ActivationId;
    attemptId: AttemptId;
    specialist?: string;
    /** Records the waiver on the lease for display; absent means an ordinary write-tier holder. */
    leaseWaiver?: boolean;
}
export interface RecoveryOutcome {
    applied: boolean;
    reason?: 'not_recoverable' | 'already_free' | 'raced_by_new_holder' | 'activation_mismatch';
    /** The uncertain reason that was healed. Absent when nothing was healed. */
    observedReason?: string;
    actor?: string;
}
/**
 * Heal a lease whose holder is verifiably GONE, and only that one (SPECIALISTS-4274).
 *
 * `inspect` deliberately reports `uncertain` for a dead holder: the process may have died
 * mid-write, and silence is not evidence of a clean tree. But a dead holder that escalates
 * forever is worse — observed live, the workspace stayed fenced until an operator ran the
 * reconcile command out of band, with no in-session way to run it.
 *
 * So `uncertain` stays reserved for holders that MIGHT be alive: `liveness_unverifiable`,
 * `holder_start_mismatch` and `unreadable_record` still block. `holder_process_gone` is
 * terminal, and terminal heals.
 *
 * Concurrency: the lease file is re-read and compared against the record the decision was
 * based on, so a coordinator that raced a fresh `acquire` refuses to delete the new holder's
 * lease (`raced_by_new_holder`). The recovery log keeps the forensic trail that deleting the
 * file would otherwise lose.
 */
/**
 * Release a lease on behalf of the activation named in `activationId` (SPECIALISTS-4275).
 *
 * Stopping an activation must end its write claim, or the coordinator is fenced by a worker
 * that no longer exists — observed live: `specialist_stop_activation` disposed the activation
 * and the lease survived, escalating the workspace to `uncertain`. This is the clean inverse
 * of `recoverDeadHolder`: it needs no death to justify it, only an exact holder match.
 *
 * A non-matching lease is never touched (`activation_mismatch`). The activationId comes from
 * the coordinator's own stop call, so the match is a claim about ownership, not a guess.
 */
export declare function releaseHolderLease(workspace: WorkspaceIdentity, input: {
    activationId: ActivationId;
    actor: string;
    now?: number;
}): RecoveryOutcome;
export declare function recoverDeadHolder(workspace: WorkspaceIdentity, input: {
    actor: string;
    probe?: LeaseProcessProbe;
    now?: number;
}): RecoveryOutcome;
/**
 * Take the writer lease for a workspace, or refuse with the holder named.
 *
 * Resume is the one case that is not contention: an activation that already holds this
 * workspace reacquires its own lease for a new attempt rather than colliding with itself.
 * The comparison is on `activationId`, because a retry is a new attempt under one
 * activation and not a new participant.
 *
 * Refusal is a `DispatchRejectedError`, so every refusal is forensic evidence carrying the
 * activation, the workspace and the holder.
 */
export declare function acquire(request: AcquireRequest, probe?: LeaseProcessProbe): WorkspaceLease;
/**
 * Release a lease.
 *
 * Only the holding activation may release, and releasing an `uncertain` lease is refused
 * outright: that is the blind free this module exists to prevent, and it is Phase 9's
 * decision rather than a caller's. Releasing a workspace that is already free is a no-op,
 * so a duplicated teardown is not an error.
 */
export declare function release(workspace: WorkspaceIdentity, activationId: ActivationId, probe?: LeaseProcessProbe): void;
export declare function isMutatingTool(toolName: string): boolean;
/**
 * The four tools that can actually write a workspace file or run a command.
 *
 * This is the INVERSE question to `isMutatingTool`, and it now scopes the coordinator's
 * non-blocking WARNING rather than a block (SPECIALISTS-4273, operator decision 2026-10-06).
 * The set is the same four pi builtins that `guarded-tools.ts` reconstructs, so the warning
 * and the guarded-tool reconstruction cannot drift; a parity test pins them together.
 *
 * A tool that mutates but is not in this set (a future shell wrapper, `python` executing a
 * script that writes) does not even warn. That is deliberate: the coordinator is not a
 * delegated writer and is fully waived from the lease, so the advisory is best-effort and a
 * quiet read is better than a noisy one.
 *
 * The Specialist side is unaffected: `admitToolCall` keeps the strict `isMutatingTool`
 * denylist, so a read-tier activation still may not touch anything it cannot prove harmless.
 */
export declare const WORKSPACE_WRITE_TOOLS: ReadonlySet<string>;
/** True for a tool the coordinator advisory treats as a workspace writer. */
export declare function isWorkspaceWriteTool(toolName: string): boolean;
/** The verdict a `tool_call` handler converts into `{ block: true }` plus a reason. */
export interface AdmissionVerdict {
    allow: boolean;
    reason?: string;
    /**
     * Coordinator-only, non-blocking advisory. When set, `allow` is true: the coordinator is
     * never refused, it is only told that a Specialist is writing the same worktree.
     */
    warning?: string;
}
/**
 * Advise the coordinator about a workspace a Specialist is writing.
 *
 * The coordinator is FULLY WAIVED from the workspace lease (operator decision 2026-10-06): it
 * never holds a lease, it is never fenced by one, and it may edit a worktree a Specialist is
 * writing. Concurrent coordinator edits are accepted behaviour — the same position the Claude
 * `PreToolUse` lease-warn hook already takes. This function therefore never returns
 * `allow: false`; the most it does is return a non-blocking `warning` for a workspace-writer
 * tool while a lease is held or uncertain.
 *
 * This is deliberately NOT `admitToolCall`, which refuses an unleased workspace because a
 * Specialist must HOLD a lease to mutate. Reusing that predicate for the coordinator would
 * refuse every write whenever no Specialist was running, which is almost always
 * (unitAI-rrdnt.61). A coordinator that cannot edit its own repository is not a fence.
 *
 * XTRM-109: a provably dead holder is still reclaimed on every coordinator-reachable path, so
 * a stale lease does not survive behind a read and block the NEXT dispatch's `acquire()`. The
 * reclaim is best-effort and race-safe, and it never touches a holder that might be alive —
 * `liveness_unverifiable` and `holder_start_mismatch` stay `uncertain`, which keeps the
 * PID-reuse guard meaningful.
 */
export declare function admitCoordinatorToolCall(input: {
    toolName: string;
    workspace: WorkspaceIdentity;
}, probe?: LeaseProcessProbe): AdmissionVerdict;
/**
 * Decide whether one tool call may proceed against a workspace.
 *
 * Wire this into `beforeToolCall` and convert `allow: false` into a per-call block. Do NOT
 * implement it with `setActiveToolsByName`: within a turn the agent loop runs against a
 * snapshot taken at turn start, so revoking a tool cannot cancel a call that is already
 * planned (§5.9). Every handler in a batch fires before any execution, so a per-call block
 * is enforceable where a tool-set change is not.
 *
 * A read-only activation is refused every mutating call, because it holds no lease and is
 * not entitled to one. That is not an error state — it is the capability grant being
 * enforced at the only choke point that can enforce it.
 */
export declare function admitToolCall(input: {
    toolName: string;
    workspace: WorkspaceIdentity;
    activationId: ActivationId;
}, probe?: LeaseProcessProbe): AdmissionVerdict;
//# sourceMappingURL=workspace-lease.d.ts.map