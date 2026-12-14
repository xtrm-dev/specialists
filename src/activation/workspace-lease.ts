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

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { runtimeWarn } from '../utils/runtime-diagnostics.js';
import { runtimeIgnoreExcludePatterns } from '../utils/runtime-ignore.js';
import { DispatchRejectedError, type ActivationId, type AttemptId, type FixRoundPlacement, type WorkspaceIdentity } from './types.js';

/**
 * Build the one workspace identity used by the native runtime and every lease reader.
 *
 * The runtime has historically written leases below the checkout it runs in. Keeping the
 * repository root equal to that checkout is deliberate: it makes existing
 * `<cwd>/.specialists/leases` records valid and avoids silently migrating a live lease store.
 * The worktree path remains the mutation domain and is kept separately for its stable key.
 */
export function workspaceIdentityFor(cwd: string): WorkspaceIdentity {
  return { repositoryRoot: cwd, worktreePath: cwd };
}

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

/**
 * The remote's default branch: its live HEAD (`ls-remote --symref`), else the local
 * `origin/HEAD`, else a `main`/`master` probe. A failing `ls-remote` propagates, so an
 * unreachable remote refuses the dispatch instead of silently choosing a stale base.
 */
function resolveOriginDefaultBranch(git: (...args: string[]) => string): string {
  const live = git('ls-remote', '--symref', 'origin', 'HEAD').match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m)?.[1];
  if (live) return live;
  try {
    return git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, '');
  } catch {
    const present = ['main', 'master'].filter((b) => git('ls-remote', '--heads', 'origin', b) !== '');
    if (present.length > 1) runtimeWarn('workspace-lease', `origin HEAD unresolvable and both main and master exist; using ${present[0]}`);
    if (present.length > 0) return present[0];
  }
  throw new Error('origin has no resolvable default branch (no remote HEAD, no origin/HEAD, no main or master)');
}

/** `origin/<default>` after a fetch, or `HEAD` with a warning when the checkout has no remote. */
function resolveWorktreeBase(git: (...args: string[]) => string): string {
  if (!git('remote').split('\n').includes('origin')) {
    runtimeWarn('workspace-lease', 'no "origin" remote; creating the writer worktree from the dispatcher HEAD');
    return 'HEAD';
  }
  const defaultBranch = resolveOriginDefaultBranch(git);
  git('fetch', 'origin', defaultBranch);
  return `origin/${defaultBranch}`;
}

/**
 * Lower-case path slug: non-alphanumerics collapse to `-`, then leading and
 * trailing `-` are dropped. The trim is a scan rather than `/^-+|-+$/`: the
 * Issue ref and role are caller input (CodeQL js/polynomial-redos).
 */
function slugify(value: string): string {
  const lowered = value.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  let start = 0;
  let end = lowered.length;
  while (start < end && lowered[start] === '-') start++;
  while (end > start && lowered[end - 1] === '-') end--;
  return lowered.slice(start, end);
}

export function provisionWriterWorkspace(cwd: string, issueRef: string, role: string): ProvisionedWorkspace {
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const slug = slugify(issueRef);
  const roleSlug = slugify(role);
  const branch = `sp/${slug}`;
  try {
    const existing = git('worktree', 'list', '--porcelain')
      .split('\n\n')
      .find((entry) => entry.split('\n').includes(`branch refs/heads/${branch}`));
    let worktreePath = existing?.match(/^worktree (.+)$/m)?.[1];
    let created = false;
    if (!worktreePath) {
      const mainRoot = dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir'));
      worktreePath = join(mainRoot, '.xtrm', 'worktrees', `${basename(mainRoot)}-sp-${roleSlug}-${slug}`);
      // An unignored nested worktree or runtime state directory would show up as `?? ...` in
      // the dispatcher's status. Keep them out of git's view via info/exclude (per-clone, not
      // tracked), using the shared runtime inventory so this list cannot drift from the one
      // `sp init` writes. Authored config under `.specialists/` (user/, default/, catalog/) is
      // deliberately absent: it is source, and a repository's own .gitignore still governs it.
      const excludePath = git('rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
      // Idempotent by construction: a pattern already in info/exclude is never appended twice,
      // which glob patterns would defeat if membership were decided by `git check-ignore` alone.
      // A plain path that some other ignore source already covers is left out of the file.
      const existing = existsSync(excludePath) ? readFileSync(excludePath, 'utf-8').split('\n') : [];
      const additions = runtimeIgnoreExcludePatterns()
        .filter((pattern) => !existing.includes(pattern))
        .filter((pattern) => pattern.includes('*')
          || spawnSync('git', ['check-ignore', '-q', join(mainRoot, pattern.slice(1), 'x')], { cwd: mainRoot }).status !== 0)
        .join('\n');
      if (additions) appendFileSync(excludePath, '\n' + additions + '\n');
      const branchExists = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { cwd }).status === 0;
      const base = branchExists ? undefined : resolveWorktreeBase(git);
      git('worktree', 'add', ...(base ? ['-b', branch, worktreePath, base] : [worktreePath, branch]));
      created = !branchExists;
    }
    return { repositoryRoot: cwd, worktreePath, branch, created };
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    throw new DispatchRejectedError('workspace_isolation_unavailable', {
      issueRef,
      workspace: cwd,
      note: `a write-capable activation needs its own git worktree and none could be created for ${cwd}: `
        + (String(stderr ?? '').trim() || (error instanceof Error ? error.message : String(error))),
    });
  }
}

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
export function provisionFixRoundWorkspace(
  cwd: string,
  issueRef: string,
  role: string,
  placement: FixRoundPlacement,
): ProvisionedWorkspace {
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('fetch', 'origin', `+refs/heads/${placement.branch}:refs/remotes/origin/${placement.branch}`);
    const tip = git('rev-parse', '--verify', `refs/remotes/origin/${placement.branch}^{commit}`);
    if (!tip.toLowerCase().startsWith(placement.head.toLowerCase())) {
      throw new DispatchRejectedError('fix_round_head_moved', {
        issueRef,
        workspace: cwd,
        note: `origin/${placement.branch} is at ${tip.slice(0, 12)}, not the reviewed head ${placement.head}: `
          + 'the findings describe a head that is no longer the PR head. Delta-review the new head instead of fixing the old one.',
      });
    }
    const missing = placement.files.filter((file) =>
      spawnSync('git', ['cat-file', '-e', `${tip}:${file}`], { cwd, stdio: 'ignore' }).status !== 0);
    if (missing.length > 0) {
      throw new DispatchRejectedError('fix_round_file_missing', {
        issueRef,
        workspace: cwd,
        note: `the findings name files that do not exist at ${tip.slice(0, 12)}: ${missing.join(', ')}. A fix round adds no file; `
          + 'a finding that needs one is a scope change for the coordinator.',
      });
    }
    const mainRoot = dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir'));
    // Keyed on the PR Issue and the reviewed head (the resolved commit, so an abbreviated SHA keys the
    // same tree), never on `issueRef`: that is the EXECUTOR's Issue, created fresh for every dispatch, so
    // a key built from it is never seen twice and neither reuse nor the dirty refusal could fire in
    // production. One PR head, one fix worktree.
    const worktreePath = join(mainRoot, '.xtrm', 'worktrees', `${basename(mainRoot)}-fix-${slugify(role)}-${slugify(placement.prIssueRef)}-${tip.slice(0, 12)}`);
    let created = false;
    if (existsSync(worktreePath)) {
      // A reused tree is only INSPECTED here, never moved. Provisioning runs before the writer
      // lease is taken, so a `git checkout` on a tree another executor still holds would reset its
      // HEAD and orphan its commit before the lease refusal could fire (review F-E). Reuse is
      // therefore allowed only when the tree is exactly what a fresh one would be: clean, and at
      // the reviewed commit. An unpushed commit moves HEAD, so it is not "clean".
      const inTree = (...args: string[]): string =>
        execFileSync('git', args, { cwd: worktreePath, encoding: 'utf-8' }).trim();
      const dirty = inTree('status', '--porcelain');
      if (dirty) {
        throw new DispatchRejectedError('fix_round_workspace_dirty', {
          issueRef,
          workspace: cwd,
          note: `${worktreePath} holds uncommitted changes from an earlier round; clean it before another round.`,
        });
      }
      const at = inTree('rev-parse', 'HEAD');
      if (at !== tip) {
        throw new DispatchRejectedError('fix_round_workspace_dirty', {
          issueRef,
          workspace: cwd,
          note: `${worktreePath} is at ${at.slice(0, 12)}, not the reviewed head ${tip.slice(0, 12)}: an earlier round committed there `
            + '(pushed or not). Push or discard that work before another round; the tree was not touched.',
        });
      }
    } else {
      git('worktree', 'add', '--detach', worktreePath, tip);
      created = true;
    }
    return { repositoryRoot: cwd, worktreePath, created };
  } catch (error) {
    if (error instanceof DispatchRejectedError) throw error;
    const stderr = (error as { stderr?: unknown }).stderr;
    throw new DispatchRejectedError('workspace_isolation_unavailable', {
      issueRef,
      workspace: cwd,
      note: `the fix-round worktree for ${placement.branch} could not be created: `
        + (String(stderr ?? '').trim() || (error instanceof Error ? error.message : String(error))),
    });
  }
}

/**
 * Undo a `provisionWriterWorkspace` that created a fresh worktree and branch for a dispatch that
 * was then refused. Best effort: a refusal stays a refusal even when cleanup cannot run.
 */
export function removeWriterWorkspace(cwd: string, workspace: WorkspaceIdentity): void {
  spawnSync('git', ['worktree', 'remove', '--force', workspace.worktreePath], { cwd, stdio: 'ignore' });
  if (workspace.branch) spawnSync('git', ['branch', '-D', workspace.branch], { cwd, stdio: 'ignore' });
}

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
export function procLeaseProbe(): LeaseProcessProbe {
  return {
    canVerify: () => existsSync('/proc/self/stat'),
    startTicks(pid: number): number | undefined {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8');
        const afterComm = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
        // Fields 1 and 2 (pid, comm) were consumed above, so field 22 is index 19 here.
        const ticks = Number(afterComm[19]);
        return Number.isFinite(ticks) ? ticks : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

/** This process's own start time, for the record written at acquisition. */
export function selfHolder(probe: LeaseProcessProbe = procLeaseProbe()): HolderProcess {
  const startTicks = probe.startTicks(process.pid);
  if (startTicks === undefined) {
    // Without a start-time guard the record cannot survive PID reuse, and a lease that
    // cannot be verified later is worse than no lease.
    throw new Error('cannot read this process start time; a lease cannot be acquired without the PID-reuse guard');
  }
  return { pid: process.pid, startTicks };
}

/**
 * The stable key for a mutation domain.
 *
 * `realpath` resolves symlinks so two spellings of one worktree cannot both hold it. The
 * hash keeps the filename bounded and filesystem-safe while the record inside still carries
 * the readable path.
 */
export function workspaceKey(workspace: WorkspaceIdentity): string {
  let resolved = workspace.worktreePath;
  try {
    resolved = realpathSync(workspace.worktreePath);
  } catch {
    // A worktree path that does not resolve is still a distinct domain; hashing the literal
    // path keeps acquisition possible rather than failing on a not-yet-created directory.
  }
  return createHash('sha256').update(resolved).digest('hex').slice(0, 16);
}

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
export function leaseDir(workspace: WorkspaceIdentity): string {
  return join(workspace.gitCommonDir ?? workspace.repositoryRoot, '.specialists', 'leases');
}

/**
 * The lease record for a workspace.
 *
 * Exported because Phase 9 reconciliation resolves the same record without going through
 * `release`, which refuses an uncertain lease by design.
 */
export function leasePath(workspace: WorkspaceIdentity): string {
  return join(leaseDir(workspace), `${workspaceKey(workspace)}.json`);
}

/**
 * Read the lease and apply the liveness verdict.
 *
 * The record's own contents never decide the state — only the probe does. A record that
 * cannot be parsed is `uncertain` rather than `free`, because an unreadable lease is
 * evidence that something wrote it badly, not evidence that nobody holds the workspace.
 */
export function inspect(
  workspace: WorkspaceIdentity,
  probe: LeaseProcessProbe = procLeaseProbe(),
): LeaseStatus {
  const path = leasePath(workspace);
  if (!existsSync(path)) return { state: 'free' };

  let lease: WorkspaceLease;
  try {
    lease = JSON.parse(readFileSync(path, 'utf-8')) as WorkspaceLease;
    if (typeof lease?.holder?.pid !== 'number') throw new Error('missing holder');
  } catch {
    return { state: 'uncertain', uncertainReason: 'unreadable_record' };
  }

  if (!probe.canVerify()) {
    return { state: 'uncertain', lease, uncertainReason: 'liveness_unverifiable' };
  }
  const actual = probe.startTicks(lease.holder.pid);
  if (actual === undefined) {
    // The holder's process is gone. It is NOT free: the holder may have died mid-write.
    return { state: 'uncertain', lease, uncertainReason: 'holder_process_gone' };
  }
  if (actual !== lease.holder.startTicks) {
    // The PID is running but is a different process. PID reuse, not the holder.
    return { state: 'uncertain', lease, uncertainReason: 'holder_start_mismatch' };
  }
  return { state: 'held', lease };
}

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
export function releaseHolderLease(
  workspace: WorkspaceIdentity,
  input: { activationId: ActivationId; actor: string; now?: number },
): RecoveryOutcome {
  const path = leasePath(workspace);
  let lease: WorkspaceLease;
  try {
    lease = JSON.parse(readFileSync(path, 'utf-8')) as WorkspaceLease;
  } catch {
    return { applied: false, reason: 'already_free' };
  }
  if (lease?.activationId !== input.activationId) {
    return { applied: false, reason: 'activation_mismatch' };
  }
  const at = input.now ?? Date.now();
  try {
    appendFileSync(
      join(dirname(path), 'recoveries.jsonl'),
      `${JSON.stringify({
        workspace: workspace.worktreePath,
        holderActivationId: lease.activationId,
        holderPid: lease.holder.pid,
        observedReason: 'released_by_holder',
        actor: input.actor,
        recoveredAt: at,
      })}\n`,
    );
    rmSync(path, { force: true });
  } catch {
    return { applied: false, reason: 'not_recoverable' };
  }
  return { applied: true, observedReason: 'released_by_holder', actor: input.actor };
}

export function recoverDeadHolder(
  workspace: WorkspaceIdentity,
  input: { actor: string; probe?: LeaseProcessProbe; now?: number },
): RecoveryOutcome {
  const probe = input.probe ?? procLeaseProbe();
  const path = leasePath(workspace);
  const status = inspect(workspace, probe);
  if (status.state === 'free') return { applied: false, reason: 'already_free' };
  if (status.state === 'held') return { applied: false, reason: 'not_recoverable' };
  if (status.uncertainReason !== 'holder_process_gone' || !status.lease) {
    return { applied: false, reason: 'not_recoverable', observedReason: status.uncertainReason };
  }

  // Re-read and compare: never delete a lease that changed under us.
  let current: WorkspaceLease;
  try {
    current = JSON.parse(readFileSync(path, 'utf-8')) as WorkspaceLease;
  } catch {
    return { applied: false, reason: 'already_free' };
  }
  if (
    current?.activationId !== status.lease.activationId
    || current?.holder?.pid !== status.lease.holder.pid
    || current?.holder?.startTicks !== status.lease.holder.startTicks
  ) {
    return { applied: false, reason: 'raced_by_new_holder' };
  }

  const at = input.now ?? Date.now();
  try {
    appendFileSync(
      join(dirname(path), 'recoveries.jsonl'),
      `${JSON.stringify({
        workspace: workspace.worktreePath,
        holderActivationId: status.lease.activationId,
        holderPid: status.lease.holder.pid,
        observedReason: status.uncertainReason,
        actor: input.actor,
        recoveredAt: at,
      })}\n`,
    );
    rmSync(path, { force: true });
  } catch {
    // A failed heal must never be mistaken for a free workspace.
    return { applied: false, reason: 'not_recoverable', observedReason: status.uncertainReason };
  }
  return { applied: true, observedReason: status.uncertainReason, actor: input.actor };
}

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
export function acquire(
  request: AcquireRequest,
  probe: LeaseProcessProbe = procLeaseProbe(),
): WorkspaceLease {
  const { workspace, activationId, attemptId } = request;
  const path = leasePath(workspace);
  const status = inspect(workspace, probe);

  if (status.state === 'held' && status.lease) {
    if (status.lease.activationId === activationId) {
      // Resume: the same activation reacquires, advancing only the attempt.
      return rewrite(workspace, { ...status.lease, attemptId });
    }
    throw refusal('workspace_held_by_another_writer', request, status);
  }

  if (status.state === 'uncertain') {
    // Never steal. A holder whose liveness is unknown may still be mutating this worktree,
    // and Phase 9 recovery — not an acquirer — decides what happened.
    throw refusal('workspace_lease_uncertain', request, status);
  }

  const lease: WorkspaceLease = {
    workspaceKey: workspaceKey(workspace),
    worktreePath: workspace.worktreePath,
    activationId,
    attemptId,
    specialist: request.specialist,
    ...(request.leaseWaiver ? { leaseWaiver: true } : {}),
    holder: selfHolder(probe),
    acquiredAtMs: Date.now(),
  };

  mkdirSync(leaseDir(workspace), { recursive: true, mode: 0o700 });
  const staging = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(staging, `${JSON.stringify(lease, null, 2)}\n`, { mode: 0o600 });
  try {
    // `link` publishes a fully-written file or fails with EEXIST. This is the atomic step:
    // a concurrent acquirer either sees no lease at all or sees a complete one, never a
    // half-written record, and the loser cannot overwrite the winner.
    linkSync(staging, path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      // Lost the race. Re-read so the refusal names whoever actually won it.
      throw refusal('workspace_held_by_another_writer', request, inspect(workspace, probe));
    }
    throw err;
  } finally {
    try { unlinkSync(staging); } catch { /* the published link is what matters */ }
  }
  return lease;
}

/** Replace a lease record in place, for the resume case only. */
function rewrite(workspace: WorkspaceIdentity, lease: WorkspaceLease): WorkspaceLease {
  const path = leasePath(workspace);
  const staging = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(staging, `${JSON.stringify(lease, null, 2)}\n`, { mode: 0o600 });
  // Rename, not link: this path deliberately REPLACES the record, and only for the resume
  // case where the caller has already been proven to be the current holder.
  renameSync(staging, path);
  return lease;
}

/**
 * Release a lease.
 *
 * Only the holding activation may release, and releasing an `uncertain` lease is refused
 * outright: that is the blind free this module exists to prevent, and it is Phase 9's
 * decision rather than a caller's. Releasing a workspace that is already free is a no-op,
 * so a duplicated teardown is not an error.
 */
export function release(
  workspace: WorkspaceIdentity,
  activationId: ActivationId,
  probe: LeaseProcessProbe = procLeaseProbe(),
): void {
  const status = inspect(workspace, probe);
  if (status.state === 'free') return;

  if (status.state === 'uncertain') {
    throw new DispatchRejectedError('workspace_lease_uncertain', {
      activationId,
      workspace: workspace.worktreePath,
      holder: describeHolder(status),
      note: 'refusing to release a lease whose holder liveness is unknown; recovery is PRD Phase 9',
    });
  }
  if (status.lease && status.lease.activationId !== activationId) {
    throw new DispatchRejectedError('workspace_lease_not_held_by_caller', {
      activationId,
      workspace: workspace.worktreePath,
      holder: describeHolder(status),
    });
  }
  try {
    unlinkSync(leasePath(workspace));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

function describeHolder(status: LeaseStatus): string {
  if (!status.lease) return status.uncertainReason ?? 'unknown';
  const { activationId, specialist, holder } = status.lease;
  const who = specialist ? `${specialist} ` : '';
  const why = status.uncertainReason ? ` (${status.uncertainReason})` : '';
  return `${who}${activationId} pid ${holder.pid}${why}`;
}

function refusal(reason: string, request: AcquireRequest, status: LeaseStatus): DispatchRejectedError {
  return new DispatchRejectedError(reason, {
    activationId: request.activationId,
    specialist: request.specialist,
    workspace: request.workspace.worktreePath,
    holder: describeHolder(status),
    note: status.state === 'uncertain'
      ? 'the previous holder\'s liveness could not be established; the lease is uncertain, not free. '
        + 'An operator resolves it with `specialists lease list`, then '
        + '`specialists lease reconcile <worktree> --outcome <outcome> --basis <text>` '
        + '(MCP: specialist_lease_reconcile)'
      : 'exactly one writer holds a mutable workspace at a time',
  });
}

// --------------------------------------------------------------- mutation admission

/**
 * Tools that cannot mutate a workspace.
 *
 * An allowlist rather than a denylist, and the direction matters: an unrecognised tool is
 * treated as mutating. A denylist would silently admit every tool added after this list was
 * written, which is the failure mode PRD §54 warns about — a model where only edit and
 * write are protected while custom mutation stays unrestricted.
 */
const NON_MUTATING_TOOLS = new Set([
  'read', 'grep', 'glob', 'ls', 'list', 'search', 'view', 'todowrite', 'websearch', 'webfetch',
]);

export function isMutatingTool(toolName: string): boolean {
  return !NON_MUTATING_TOOLS.has(toolName.trim().toLowerCase());
}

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
export const WORKSPACE_WRITE_TOOLS: ReadonlySet<string> = new Set(['edit', 'write', 'bash', 'powershell']);

/** True for a tool the coordinator advisory treats as a workspace writer. */
export function isWorkspaceWriteTool(toolName: string): boolean {
  return WORKSPACE_WRITE_TOOLS.has(toolName.trim().toLowerCase());
}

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
export function admitCoordinatorToolCall(
  input: { toolName: string; workspace: WorkspaceIdentity },
  probe: LeaseProcessProbe = procLeaseProbe(),
): AdmissionVerdict {
  let status = inspect(input.workspace, probe);

  // Reclaim a provably dead holder before advising on it; a just-freed workspace is not a
  // warning. `holder_process_gone` is terminal and race-safe to heal; every other uncertain
  // reason is left for reconciliation.
  if (status.state === 'uncertain' && status.uncertainReason === 'holder_process_gone') {
    recoverDeadHolder(input.workspace, { actor: 'coordinator-fence', probe });
    status = inspect(input.workspace, probe);
  }

  // Never refuse. A writer tool gets one advisory when a Specialist holds (or might hold) the
  // workspace; reads and Fleet tools get nothing.
  if (isWorkspaceWriteTool(input.toolName) && status.state !== 'free') {
    return {
      allow: true,
      warning: `workspace ${input.workspace.worktreePath} is held by ${describeHolder(status)}; `
        + `${input.toolName} still applies and can interleave with the Specialist's writes`,
    };
  }
  return { allow: true };
}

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
export function admitToolCall(
  input: {
    toolName: string;
    workspace: WorkspaceIdentity;
    activationId: ActivationId;
  },
  probe: LeaseProcessProbe = procLeaseProbe(),
): AdmissionVerdict {
  if (!isMutatingTool(input.toolName)) return { allow: true };

  const status = inspect(input.workspace, probe);
  if (status.state === 'held' && status.lease?.activationId === input.activationId) {
    return { allow: true };
  }
  if (status.state === 'held') {
    return {
      allow: false,
      reason: `workspace ${input.workspace.worktreePath} is held by ${describeHolder(status)}; `
        + `${input.toolName} would mutate a workspace this activation does not hold`,
    };
  }
  if (status.state === 'uncertain') {
    return {
      allow: false,
      reason: `workspace ${input.workspace.worktreePath} lease is uncertain (${status.uncertainReason}); `
        + 'mutation is refused until recovery resolves the previous holder',
    };
  }
  return {
    allow: false,
    reason: `workspace ${input.workspace.worktreePath} is not leased by this activation; `
      + `${input.toolName} may not mutate it`,
  };
}
