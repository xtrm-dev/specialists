---
title: Native Activation Runtime
scope: native-activation
category: guide
version: 1.1.0
updated: 2026-09-20
synced_at: SPECIALISTS-13
description: Primary reference for the native Specialist activation runtime: Substrate work authority, admission order, run-in-place workspaces, the writer-lease lifecycle, and the lease's tool-path-only boundary.
source_of_truth_for:
  - "src/activation/native-host.ts"
  - "src/activation/workitem-store.ts"
  - "src/activation/workspace-lease.ts"
  - "src/activation/guarded-tools.ts"
  - "src/activation/step-contract.ts"
  - "src/activation/types.ts"
  - "src/activation/registry.ts"
domain:
  - activation
  - specialists
---

# Native Activation Runtime

This document is the primary reference for the native runtime. It describes
only the executing code listed in `source_of_truth_for` above. For the MCP
tool contract (tool names, input schemas, refusal envelopes), see
`docs/mcp-tools.md` — this document does not restate it.

## What it is

`NativeActivationHost` hosts a real Specialist on an in-process Pi
`AgentSession`. The Pi extension and the Claude Code MCP server are frontends
over this class; neither invokes the legacy `sp run` CLI.

Writers are admitted: a `MEDIUM` or `HIGH` permission tier resolves to
`access: 'write'` and must hold the workspace lease before an `AgentSession`
exists. Readers are admitted without a lease and are refused on every
mutating tool call.

## Work authority

Work authority is Substrate Issues, consumed through the `WorkItemStore`
boundary. The host opens the canonical store (`~/.xtrm/state.db`,
`XTRM_STATE_DB` override) and refuses dispatch fail-closed when the store is
absent or unopenable — it never falls back to another authority.

There is no Beads client and no `bd` subprocess on the native path. The
readiness gate lives in the Substrate dispatch service; the host only renders
its refusals. (`src/activation/bead-gate.ts` still shells out to
`bd state <id> contract`, but that module serves the legacy CLI surface, not
this host.)

`bead_id` is compatibility vocabulary only. The host dispatch request names
the work item `issueRef` (mutually exclusive with an inline `contract`). The MCP and Pi dispatch surfaces name `issue_ref` as the primary work locator.
`bead_id` remains a permanent compatibility alias for the same Substrate locator;
it does not address a live Beads board. Projections may carry both keys with the same
value for compatibility, alongside `issue_id`, `issue_revision`,
`contract_hash`, and `execution_binding_id`.

## Admission order

Every rejection below happens before an `AgentSession` exists, and each
leaves forensic evidence. The order is fixed:

1. **Specialist resolution.** Unknown specialist refuses as
   `unknown_specialist`.
   **Host budget (CORE-2920).** Right after, and before any Issue is
   created or claimed, the host runs `xt budget check --json`: the same gate
   and the same thresholds (`~/.xtrm/config/host-budget.json`) that
   `xt claude|pi|codex` apply to a launch (PSI full avg10, MemAvailable, load1,
   live agents). Live agents are agent processes plus the in-process
   activations that hosts report (the host writes
   `~/.xtrm/state/live-agents/<pid>.json`, `xtrm.live-agents.v1`, counting the
   live activations that have no child `claude` process). `sp run` runs the
   same gate. Outcomes:
   - A failing gate refuses as `host_budget_exceeded`, and the note lists each
     reading with its limit.
   - `xt` started and did not answer in 5 s: the gate fails closed and refuses
     (`gate_timeout` in the note).
   - The gate could not run (`xt` missing, too old to know `budget`, a crash,
     unreadable output): the dispatch proceeds, but never silently. The
     response carries `host_budget: {status: "unchecked", detail}`, the host
     writes a runtime warning (tag `host-budget`) and emits
     `host_budget_unchecked`.
   - Operator override, per dispatch: `host_budget_override: "<reason>"` on
     `specialist_dispatch` (`--host-budget-override <reason>` on `sp run`),
     passed to `xt budget check --override`, which writes its audit log and
     the Issue Journal. The host also writes a runtime warning (tag
     `host-budget`), the only record when `xt` never ran (a timeout the
     dispatcher overrode). The response then carries
     `host_budget: {status: "overridden"}`. `XTRM_HOST_BUDGET_OVERRIDE` in the
     host's environment is the host-wide form.
   A resume of a live PR-review family reviewer starts no new process and is
   not gated.
2. **Workspace resolution.** The workspace is resolved before the work gate.
   It defaults to the coordinator's own working directory: a writer does not
   get a new worktree, and there is no per-activation worktree provisioning
   on the native path.
3. **Work gate.** Inline `contract` and `issueRef` are mutually exclusive
   (`contract_and_ref` when both are given; `no_work_ref` when neither is).
   An inline contract is validated as text, then created through the
   boundary (validate → create → attest → claim) with this activation's id,
   before any session exists. An existing issue is resolved with `view`,
   checked read-only with `check`, then re-read: if the revision or contract
   hash moved under the check, dispatch refuses with
   `issue_revision_diverged` instead of prompting against a stale contract.
   A non-dispatchable issue (draft, unattested, blocked, deferred,
   terminal, scope-expanding) refuses as `issue_not_dispatchable`.
4. **Tool contract and preflight.** An empty resolved tool contract refuses
   as `empty_tool_contract`. `validateBeforeRun` failures (missing skill
   path, absent external command, required tool the tier does not grant)
   refuse as `preflight_failed`. Required `pre`-phase scripts run locally
   before the session exists; a nonzero exit refuses as
   `required_pre_script_failed`, and `inject_output` script stdout reaches
   the prompt as `$pre_script_output`.
5. **SDK and model gate.** The session requires the real Pi SDK resource
   loader (`DefaultResourceLoader` + `getAgentDir`); a stale SDK refuses
   rather than falling back to auto-discovery. The model gate has two
   halves — the pattern must match a real model (a `no-match` diagnostic
   refuses) and its provider must have configured auth. An explicit
   `modelOverride` replaces the chain with a chain of one and, when
   unavailable, refuses as `model_unavailable` rather than substituting
   silently. Without an override, an unavailable primary is skipped with
   forensics and the winner is recorded on the snapshot.
6. **Lease acquisition.** A writer acquires the workspace lease before the
   session exists, so contention is refused without spending a model turn.
   A denied or uncertain lease refuses; the refusal names the holder.
7. **StepContract compilation.** Compiled from the pinned issue revision —
   the contract the worker sees is the contract the gate admitted, not a
   later "latest". Derived and in-memory only: compiling creates no issue,
   chain, or graph.
8. **Session creation and binding.** The session is created with the
   resolved model, the declared-skills resource loader, and the fail-closed
   tool set (below). The `ExecutionBinding` mutation then pins
   issue / revision / hash / claim / participant / activation / attempt /
   session / workspace. A concurrent contract edit between the read-only
   check and this binding refuses here via the gate's divergence check.

Epic lineage comes from Substrate `parent_child` edges
(`epicAncestors(ref, depth)` with depth 1 or 2, anything else yields none),
rendered into the turn-1 prompt. The seven-section work contract is the
prompt's task source; a missing or empty section set refuses at the gate,
and inline-contract text is validated against the 7-section + `SCRUTINY`
shape before anything is created.

## PR-review families

One reviewer owns one PR family, and a new head goes to that reviewer as a
delta review instead of to a cold one (SPECIALISTS-4545). The rule is
enforced at dispatch, not left to coordinator memory: a `pr-reviewer`
dispatch carrying `pr` and/or `head_sha` looks up the family first.

The family key is the Issue ref when the dispatch names one (`issue:<ref>`),
falling back to the normalised `owner/repo#N` pair (`pr:<pair>`) — the
lookup prefers an exact family key and then accepts a reviewer that already
recorded the same PR. A reviewer in `settled` or `waiting` is resumed with
`head_sha` as `previous head..head`; the activation id is reused and the
attempt advances. `needs_reply`, `escalated`, `starting`, `running`,
`stopping` and `uncertain` hold the family and refuse a second dispatch as
`reviewer_family_busy`, naming the activation and the action to take.

A failed activation is never resumed; the dispatch starts a new reviewer
with the family recorded on it. `fresh: true` forces a new reviewer over a
live one, emits `review_family_fresh`, and journals the replacement as a
`decision` on the Issue. The dispatch result carries a `review` block
(`mode`, `family_key`, `pr`, `head`, `previous_head`) so a coordinator can
see which activation served the head.

## Fix rounds: findings without the lead

After a PARTIAL review the findings used to travel reviewer -> coordinator ->
worker, retold at each hop (SPECIALISTS-4544). A definition that declares
`execution.fix_round: { executor, max_rounds }` (shipped on `pr-reviewer`,
`max_rounds` capped at 2) receives one extra host tool, `dispatch_fix_round`.
It is the reviewer's only dispatch path: it starts the named executor and
nothing else, with a contract the tool renders, never one the reviewer writes.

One call does the whole round:

1. It validates the request and refuses before any write: a file outside the
   findings (`fix_round_file_outside_findings`), a path outside the repository,
   a protected or malformed branch, a malformed head.
2. It counts the PR's rounds on ONE record every host shares: the Journal of the
   PR's own Issue. That Issue is derived by the host, never taken from the caller:
   the `issue=` of the PR's xtrm marker (read with `gh pr view`) and nothing else. The
   marker is read the way merge-guard reads it: fenced code blocks and `>` quote lines
   are skipped, the last marker speaks for the PR, two markers naming different Issues
   name none, and a ref that is not a Substrate ref is refused. There is no fallback to
   the reviewer's review family, which is the reviewer's own task Issue. An
   `issue_ref` that is not the PR's Issue is refused (`fix_round_issue_mismatch`,
   naming the right one), and a PR with no usable marker, or whose body cannot be
   read, is refused (`fix_round_issue_unresolved`). A
   replaced reviewer on its own task Issue, another coordinator's host in another
   worktree, or a PR spelled with another case, leading zeros or a `.git` suffix
   therefore reads the same count. The `review_url` must name the same PR. Calls for
   one PR run one at a time in the host (the tool is declared
   `executionMode: sequential`, and a per-PR lock covers the check, the append and
   the dispatch); the wait for the coordinator on a limit happens outside the lock.
   Across host processes the shared Journal arbitrates: after its append a call
   re-reads the Journal and, when an entry with a lower sequence changes the
   decision, withdraws its own round (`fix_round_raced`) and dispatches nothing.
   The third automatic round does not run: the tool raises the escalate path to the
   coordinator and returns its answer. A read that fails refuses and names the
   Journal it tried (`fix_round_count_unavailable`) instead of reading as zero
   rounds. The finding entries are read newest first in pages back to the start (a
   forward LIMIT drops the newest rounds on a long Journal); a Journal past 10 000
   finding entries also refuses, because the count cannot be proven.
3. It writes the findings verbatim as ONE `finding` entry on the PR's Issue
   (review URL, head SHA, numbered `file:line` findings) and gets its sequence.
   The entry stays under Substrate's 20 000-character summary limit (the tool refuses a
   longer list as `fix_round_findings_too_long`), and a Journal write that fails
   comes back as `fix_round_entry_unavailable` with nothing dispatched.
4. `route: "executor"` dispatches one executor on the PR branch. The writer
   workspace is a worktree detached at the reviewed head, not `sp/<issue>`; the
   host refuses a branch that moved past that head (`fix_round_head_moved`), a
   named file that is not in the tree (`fix_round_file_missing`, so the fix
   adds no file) and a dirty reused worktree (`fix_round_workspace_dirty`). The
   contract names the Issue, the review URL, the entry sequence and the head,
   limits SCOPE to the finding files and pushes to the PR branch only.
   `route: "author"` records the round and returns the pointer the reviewer
   sends to the PR author; a second call for the same head with `executor`
   is a second round, counted toward the cap, when the author session is gone.
5. A refused executor withdraws its round (`fix-round-withdrawn` entry), so a
   host refusal never burns one of the two. A head is routed once: after an
   author round the same head may go to the executor one time (a second round,
   counted), and any further call for that head is refused.
6. The executor's dispatcher is the reviewer, not the coordinator: its
   settlement wakes nobody else, and the host resumes the reviewer with a delta
   review prompt when the executor settles (`fix_round_reviewer_woken`). An
   executor that failed wakes the reviewer too, with the failure named. When the
   reviewer cannot be resumed, a `note` on the PR Issue says so
   (`fix_round_wake_undelivered`), including when the reviewer was stopped, failed or
   is still busy after the wait. A question the executor raises waits in the
   Fleet's pending asks. The executor's Issue is created as a child of the PR Issue (`parent_ref`), so a
   terminal PR Issue refuses the round (`parent_terminal`) and the round is
   withdrawn. The round's executor and its Issue are also named in a
   `fix-round-dispatched` entry on the PR Issue. The fix worktree is keyed on
   the PR Issue and the reviewed head (never on the executor's own Issue, which is
   new for every dispatch), so a later dispatch for the same head reuses it; a new
   head gets its own tree. A reused tree is only inspected, never moved (the lease
   is taken later than provisioning): it must be clean AND at the reviewed commit,
   so uncommitted work and an unpushed commit both refuse with
   `fix_round_workspace_dirty`, and the earlier executor keeps its work.

The reviewer never approves in the pass that routed a fix; it delta-reviews the
new head against its own finding list. The coordinator reads rounds from the
Journal, not from messages.

## Workspaces: run in place

Writers run in the coordinator's own working directory. The session `cwd`
and the resource-loader `cwd` are the workspace's worktree path, and the
mutation domain is the worktree path itself: two linked worktrees sharing
one repo are distinct workspaces. The lease directory lives under the git
common directory so every worktree of one repository is discoverable in one
place, while the key still separates them.

The resource loader admits only declared resources (`noSkills` plus the
definition's skill paths, curated plus declared-local extension paths, no
ambient context files / prompt templates / themes), and it is reloaded once
before the first attempt so every later attempt sees the same resources.
The session takes `noTools: 'builtin'` with `tools` set to exactly the
resolved contract's tools plus the two ask tools; omitting `tools` would
admit every builtin, and `tools: []` would also empty `customTools`.

### Extension sources

The in-process resource loader accepts filesystem paths only, so a declared
`execution.extensions` source is resolved to a directory before the loader is
built. A local path passes through; `npm:<pkg>` resolves to the installed
package directory; `git:<spec>` resolves to pi's own checkout cache
(`<agent dir>/git/<spec>`) when a readable `package.json` is present there. A
source with no local form — `http:`, `https:`, `ssh:`, or a `git:`/`npm:` spec
with no checkout — is reported and skipped, and the message names both the
source and the remedy rather than only the fact.

The allowlist itself is built from catalog tool names, so the names a resolved
source actually registers are discovered in a separate fenced session (no
ambient or curated extensions, no skills, context files, prompt templates or
themes, `noTools: 'builtin'`, `tools` omitted, never prompted, disposed in a
`finally`) and pinned into the effective contract before the prompt is
rendered. A discovered name is pinned only when it is attributable to a
declared source; a name that collides with a builtin from the dynamically
enumerated baseline, that cannot be attributed, or that shadows a granted
native or an ask tool refuses the activation instead.

The cost is operator-visible: a dynamic activation creates two extra fenced
sessions (one to enumerate the builtin baseline, without which a shadowed
builtin would be indistinguishable from an extension tool, and one to discover
the declared sources). Each enabled extension therefore runs its load-time
work twice per activation. An extension with load-time side effects — a bound
port, a spawned watcher, a timer — pays that twice.

The legacy CLI path differs: it forwards remote sources to Pi itself, and its
policy extension does not activate `git:`-sourced tools.

## The writer lease

The lease provides single-writer exclusion over the worktree path, and it is
wired at three points: acquisition before the session exists, a per-call
check on every mutating tool call, and release at settle and teardown.

**Lifecycle.** A writer acquires before the session exists. The lease is
released at settle — the `agent_settled` handler releases unconditionally,
whether the turn succeeded, failed, or aborted, and completion releases
again (a no-op when already free). `stop` releases on the only ordinary
disposal path. `resume` and `retry` reacquire with the same `activationId`
and the next `attemptId`; reacquiring one's own lease advances the attempt
rather than contending. Acquisition while another writer holds the workspace
refuses (`workspace_held_by_another_writer`, surfaced as `lease_denied`
forensics on dispatch, resume, and retry). An uncertain lease — holder
process gone, PID reused, liveness unverifiable, or unreadable record — is
never stolen and never released by the holder path; it refuses
(`workspace_lease_uncertain`, `lease_uncertain` evidence) until Phase 9
recovery resolves the previous holder. Only the holding activation may
release; releasing a free workspace is a no-op.

**Per-call enforcement.** The mutating builtins (`edit`, `write`, `bash`,
`powershell`, reconstructed from the SDK factories) are wrapped so the only
mutating tool the child can reach consults `admitToolCall` against live
lease state on every call. A refusal returns as a tool RESULT naming the
reason — never a throw — so the child can react instead of retry-looping.
A mutating tool the runtime cannot reconstruct is `unguardable`, and the
dispatch is refused rather than passing it through unfenced. The check is a
per-call block, never `setActiveToolsByName`: within a turn the agent loop
runs against a tool snapshot taken at turn start, so revoking tools cannot
cancel an already-planned call. Unknown tools are treated as mutating; the
known-read-only names (`read`, `grep`, `glob`, `ls`, `list`, `search`,
`view`, `todowrite`, `websearch`, `webfetch`, …) always pass. A read-only
activation holds no lease and is refused on every mutating call — that is
the capability grant being enforced, not an error state. The coordinator
uses the mirror predicate: a free workspace is its to write, and only an
active holder or an uncertain lease takes it away.

**Boundary: the lease guards the LLM tool path only.** `pi.exec` and
`AgentSession.executeBash` do not fire the `tool_call` handler, so a child
reaching the filesystem that way is not fenced; extension code running
in-process (`node:fs`, `child_process`, `fetch`) bypasses the gate the same
way. The host holds this line by discipline — it never calls
`executeBash`, and shell work is routed through prompt-induced tool calls
rather than RPC `bash`. Do not describe writers as fenced without this
qualifier.

## StepContract

A `StepContract` bounds one activation. It is compiled from the resolved
issue revision plus the `SpecialistDefinition`, is reproducible from those
inputs, and persists nothing. Fields: `rootWorkRef` (always the issue ref,
never a synthetic id), `mandate` (the issue's `SUCCESS` narrowed by
`SCOPE`), `inputs` (today exactly the dispatch issue), `outputs` (the
contract's output artifacts with the specialist's response format),
`scope` (`inScope`), `nonGoals`, optional `constraints` and `validation`,
and `provenance` (`specialist`, `generatedAt`, `sourceIssueRevision` — the
revision the `ExecutionBinding` pinned). Compilation is total: a missing
field yields an empty projection, never a throw on an admitted activation.

## Session lifetime, resume, retry

Reaching `agent_settled` makes a Specialist waiting and resumable, never
disposed. Disposal is an explicit act: `stop` aborts, unsubscribes,
disposes, removes the Fleet record, releases a writer's lease, and emits
`activation_disposed`. Session lifetime deliberately exceeds turn lifetime,
and `agent_end` (per-turn boundary, carries `willRetry`) must not be
confused with `agent_settled` (governed quiescence).

`resume` keeps the `activationId` and advances the `attemptId`; it accepts
`settled`, `waiting`, `needs_reply`, and `escalated` states and re-runs on
the live session with a new prompt. `retry` re-runs a `failed` activation
in place — failed only, mirroring the CLI gate — reusing the same session
unless a validated model override requires a new one. Both reacquire a
writer's lease and both refuse while another writer holds it.

A settled session is not necessarily a successful one: a last assistant
message with `stopReason` `error` or `aborted` reports `failed` with the
provider detail, never `completed` with empty output. A settled activation
with empty or whitespace-only output fails output validation. Retryable
provider failures (`rate_limit`, `timeout`, `transient`, per the classifier
shared with the CLI runner) advance the model-chain walk on a fresh session
under the same activation and attempt; auth, unknown, and abort classes
settle failed immediately. The winner lands on the snapshot and the result
(`resolvedModel`, `fallbackUsed`), so attribution answers what actually ran.

`turnCount` starts at 0 at dispatch and increments exactly once per raw Pi
`turn_end`, cumulative for the logical activation across attempts. Token
spend accumulates on `message_end` only, handling both delta-shape and
cumulative-shape providers, and is absent until the first usage event —
never zero-filled. Window-context % is coordinator-owned and never computed
here.

## Asking without restarting

The ask/escalate tools are custom tools admitted alongside the resolved
allowlist: a read-only specialist gains the ability to ask without gaining
any mutation capability. Asking suspends the asker; the child stays alive
and resumable. Correlation is by `messageId` only — there is no "answer the
latest ask". Without a configured coordinator address the host is
polling-only and every ask reads as `pending` through `specialist_status`;
supplying a peer channel is an optimisation on delivery, never a
prerequisite, and delivery is only ever marked on a real receipt. Answering
returns the reply as the outstanding tool call's result, so the same session
continues with its context intact.

## Operator control channel

A native activation runs inside its dispatcher's process. That is the design, and it
leaves the operator with no handle on the thing they can see: the Fleet is a projection,
and the only way to stop a child was the dispatcher's next model turn. Reconstructing
state from transcripts is worse than weak — a stop issued from the extension UI leaves no
transcript entry, so an outside reader keeps showing a row the host already disposed of.

Each host process therefore serves one unix socket, and `sp control` (plus any frontend
that speaks the same protocol) reaches the host directly:

```
$XDG_STATE_HOME/specialists/control/<pid>.sock   socket, mode 0600
$XDG_STATE_HOME/specialists/control/<pid>.json   {v, pid, proc_start, cwd, started_at, package_version, socket}
```

`$SPECIALISTS_CONTROL_DIR` overrides the directory; `SPECIALISTS_CONTROL=0` disables the
channel for a frontend. The directory is created mode 0700 and the socket 0600, so the
filesystem is the authorization boundary — the same posture as an `xt` tmux socket. There
is no token: anything that can open the socket is already the same user, and a fake
credential store would suggest a guarantee this runtime cannot make.

**Protocol.** One request per connection, newline-delimited JSON, versioned envelope:

```json
{"v":1,"op":"status"}
{"v":1,"op":"stop","activation_id":"act:9a61d0c4-341","reason":"operator: wrong issue"}
{"v":1,"op":"resume","activation_id":"act:9a61d0c4-341","prompt":"finish the gate"}
{"v":1,"op":"retry","activation_id":"act:9a61d0c4-341","model_override":"claude-opus-4"}
{"v":1,"op":"reply","message_id":"msg:612982c6-5b7","body":"use the 5199 preview"}
```

The answer is `{"ok":true,"op":…,"data":…}` or `{"ok":false,"error":{"code":…,"message":…}}`
with the codes `bad_request`, `unsupported_version`, `not_found`,
`invalid_state`, `internal`. `sp control` exits 0 when the verb lands, 1 when the host
refuses it, and 2 for a usage error, no live host, or an ambiguous host selection — an
unreachable socket is not a host refusal. `status` returns
`{activations:[{activation_id, specialist, state, access, issue_ref, issue_id,
issue_revision, attempt_id, pi_session_id, worktree, model, thinking_level, turn_count,
token_usage, started_at, last_activity_at, purpose}], asks:[{message_id, activation_id,
attempt_id, kind, asked_at, body}]}` — the runtime's own vocabulary, so a caller never
invents a second one, and `token_usage` under the same counter names `specialist_status`
uses.

**Semantics that matter.** `stop` is the same call the Fleet's stop makes: it cancels the
outstanding asks, aborts the run, disposes the session and records the reason. `resume`
and `retry` are the host's own resume/retry, so their state rules are unchanged (a
`resume` needs a settled or waiting activation and a prompt). `reply` is correlated by
`message_id` only; there is no "answer the latest ask". Mutating verbs are serialized per
host so two resumes of one activation cannot race the state machine; `status` and `ping`
answer while a mutation runs. A read is authoritative: this is the host's live registry,
not a reconstruction.

The channel never keeps the process alive (`unref`), and it unlinks its socket and record
on close and on `exit`. Stale cleanup at start removes only `<pid>.sock`/`<pid>.json` pairs
whose PID is dead or whose `proc_start` no longer matches, so a live host is never
unlinked.

## Results and projections

`ActivationResult` is the validated outcome (`completed` / `failed` /
`uncertain`, with `output`, `validation`, the pinned
`issueId` / `issueRef` / `issueRevision` / `contractHash` /
`executionBindingId`, model attribution, `fallbackUsed`, and
`completedAt`); an interaction message is not a result and performs no state
transition. The MCP surface projects snapshots and results without
restating them: the progress projection carries the activation identity,
`issue_id` / `issue_ref` / `issue_revision` / `contract_hash` /
`execution_binding_id`, state, access, worktree path, model attribution,
`turn_count`, `token_usage`, `purpose`, and activity timestamps; the result
projection carries the same identity plus `status`, `output` (explicitly
`null` when absent), `validation`, and `fallback_used`; pending asks carry
`message_id`, kind, activation/attempt, participants, body, delivery, and
`asked_at`. Native activations write the same `observability.db` as the
legacy runner — there is no native-subagent telemetry database — and the
test-only sink interface exists so tests can observe the stream without one.
Every dispatch refusal renders through the single shared rejection renderer
with build identity attached, so a stale-build refusal can never again read
as a broken contract.
