---
title: MCP Tools Reference
scope: mcp-tools
category: reference
version: 3.0.0
updated: 2026-10-04
description: MCP tool contract for the Specialists server, regenerated from the live registration surface.
source_of_truth_for:
  - "src/mcp/v2-server.ts"
  - "src/mcp/channel.ts"
  - "src/mcp/resume-tool.ts"
  - "src/tools/specialist/activation.tool.ts"
  - "src/tools/specialist/specialist_status.tool.ts"
  - "src/tools/specialist/specialist_list.tool.ts"
  - "src/tools/substrate/issue.tool.ts"
  - "src/tools/substrate/journal.tool.ts"
  - "src/tools/substrate/provenance.tool.ts"
  - "src/activation/rejection.ts"
  - "config/pi-extensions/native-specialists/index.mjs"
domain:
  - mcp
  - tools
---

# MCP Tools Reference

The server (`src/mcp/v2-server.ts`, `buildV2Server`) registers its tools
explicitly in one array. There are two surfaces:

- **Core Specialists activation tools (always registered, 10):**
  `specialist_status`, `specialist_result`, `specialist_dispatch`,
  `specialist_reply`, `specialist_resume`, `specialist_retry`,
  `specialist_steer`, `specialist_stop_activation`, `specialist_list`,
  `specialist_lease_reconcile`.
- **Specialists-hosted Substrate service tools (conditional, 3):**
  `substrate_issue`, `substrate_journal`, `substrate_provenance`. Admitted
  only when Substrate resolves (`resolveSubstrate()` reports available) or
  when `XTRM_SUBSTRATE_TOOLS=1` is set for inspection. On an install without
  Substrate they are absent from `tools/list` by design, not by failure.

No `sp` child process is spawned by any of these tools. All activation tools
call the in-process `NativeActivationHost` directly.

## Active tool inventory

Tool-call payloads are COMPACT by default (SPECIALISTS-142): `specialist_status`,
`specialist_dispatch`, `specialist_resume`, `specialist_retry` and the new
`specialist_steer` return identity, state, cost and intent per activation, and
status rows carry only the result status. Pass `full: true` for the pre-142
verbose shape (full `ActivationView` rows, whole validated results, health
sections) — the same flag on every tool, including `specialist_list` (as an
alias for `detail: "full"`). Placement: the flag lives on the tool schemas
(the plugin/MCP surface), not the CLI, because the CLI prints human text
while the tools return machine JSON. Downstream audit: the Channel push
frames, `wake-watch.mjs`, `precompact`/`postcompact.mjs` and
`session-start.mjs` read the store or the push reference — never the verbose
tool JSON — so compact changes no wake path; `full: true` keeps any script
that parsed the verbose form working with one flag.

| Tool | Purpose |
|---|---|
| `specialist_status` | authoritative read: compact Fleet (activations, pending asks) by default; `full:true` adds results, health, interactions, workspaces |
| `specialist_result` | full output of one settled activation by id or short prefix, from memory or `observability.db` |
| `specialist_feed` | one activation's event feed: tool calls, text, turns, status and completion (`view:"terminal"`, default) or every lifecycle event (`view:"forensic"`); `since_seq` follows a running activation |
| `specialist_dispatch` | admit-and-start a Specialist on the native runtime (async; returns on admission; compact view, `full:true` for verbose) |
| `specialist_reply` | answer an outstanding ask by `message_id` |
| `specialist_resume` | resume a settled or waiting activation in the same session (id kept, attempt advances; compact view, `full:true` for verbose) |
| `specialist_steer` | redirect a RUNNING activation mid-run, session and context intact (SPECIALISTS-141) |
| `specialist_retry` | re-run a FAILED activation in place (compact view, `full:true` for verbose) |
| `specialist_stop_activation` | stop and dispose a native activation |
| `specialist_list` | resolved Specialist registry with per-row dispatchability (compact already; `full:true` aliases `detail:"full"`) |
| `specialist_lease_reconcile` | list uncertain writer leases or record an operator's reconciliation decision (outcome and basis are never inferred) |
| `substrate_issue` | read and write XTRM work items through Substrate IssueService (op-discriminated; conditional) |
| `substrate_journal` | Substrate journal service (conditional) |
| `substrate_provenance` | Substrate provenance service (conditional) |

Inventory derived from the `tools` array in `src/mcp/v2-server.ts`: eleven core
factories plus three Substrate factories behind the availability gate.

## `specialist_status`

The authoritative read. Reports backend circuit-breaker states, loaded
specialist count, the native Fleet (`activations`, `pending_asks`), recorded
completions (`activation_results`), outstanding peer-channel interactions
(`pending_interactions`), and workspaces needing reconciliation
(`uncertain_workspaces`).

Source: `src/tools/specialist/specialist_status.tool.ts`.

```ts
z.object({
  full: z.boolean().optional(),               // pre-142 verbose shape; compact by default
  wait_for_change: z.boolean().optional(),    // park server-side until the fleet changes
  timeout_s: z.number().int().min(1).max(60).optional(),  // wait budget; default 25
})
```

### Behavior highlights

- `activations` projects the host's own snapshots (`toActivationView`), so an
  MCP-dispatched activation reads back identically to a Pi-dispatched one.
- `pending_asks` projects outstanding questions (`toPendingAskView`) — answer
  them with `specialist_reply`.
- `activation_results` projects the same validated `ActivationResult` the push
  channel serialises (`toActivationResultView`); see "Notification model".
- `specialist_status` is the authority. A pushed completion is a projection of
  the same object readable here; a coordinator that never received the push
  reads the identical result here.
- `wait_for_change` parks server-side until the fleet actually changes — an
  activation settles, is added or disposed, a result status lands, an ask is
  raised or answered — then returns the SAME payload, or the payload unchanged
  at `timeout_s`. The wake is event-driven (a `fleetChangeEpoch` on the host,
  bumped by every forensic emit and by an answered ask), so a real transition
  returns in well under a second while an idle waiter costs no CPU and holds no
  database handle. Volatile display fields (`elapsed_s`, `token_usage`,
  `turn_count`) are not a change. SPECIALISTS-4218.

## `specialist_dispatch`

Dispatch a Specialist onto the in-process runtime. Provide EITHER a work
locator OR `contract` (an inline contract: the same readiness gate runs
first, then a work record is created and dispatched). Never both.

### Input schema

Source: `src/tools/specialist/activation.tool.ts`
(`specialistDispatchSchema`).

```ts
z.object({
  specialist: z.string().describe('Specialist name, e.g. codebase-explorer'),
  issue_ref: z.string().optional().describe(
    'The locator of an EXISTING READY issue — a Substrate Issue locator such as ' +
    'XTRM-227, XTRM-184.2.3, an iss_... id, a historical locator, or an imported ' +
    'Beads alias. This is NOT an address on the live bd board. Mutually exclusive ' +
    'with contract: provide exactly one of a locator or contract, never both.',
  ),
  bead_id: z.string().optional().describe(
    'Permanent compatibility alias for issue_ref: the same locator value under ' +
    'its historical name. Prefer issue_ref in new calls.',
  ),
  contract: z.string().optional().describe(
    'An INLINE task contract, used instead of a locator: the SAME readiness gate ' +
    'runs first, then a work record is created from it and dispatched. The contract ' +
    'must contain all seven sections — PROBLEM, SUCCESS, SCOPE, NON_GOALS, ' +
    'CONSTRAINTS, VALIDATION, OUTPUT — plus a SCRUTINY level, which must be exactly ' +
    'one of LOW, MEDIUM, HIGH or CRITICAL. Note that this is EIGHT required parts, ' +
    'not seven; SCRUTINY is the one most often left out. Write each section as a ' +
    'heading: either the section name on its own line with its body beneath, or ' +
    '`PROBLEM: the body` on one line. Both forms are accepted. ' +
    'A contract missing any section is refused and nothing is created.',
  ),
  title: z.string().optional().describe(
    'Optional title for the Substrate Issue created from `contract` (default: `<specialist>: <first PROBLEM line>`). ' +
    'An explicit title wins; blank counts as absent. Ignored when issue_ref (or its bead_id alias) is given.',
  ),
  parent_ref: z.string().optional().describe(
    'Parent locator for the Substrate Issue created from `contract` — any locator the shared ' +
    'work boundary resolves. ONLY with contract: refused alongside issue_ref/bead_id, and ' +
    'refused without contract. The parent must exist and not be terminal ' +
    '(done/cancelled/archived; deferred is accepted); the check runs BEFORE anything is ' +
    'created, and creation-with-parent is one atomic step.',
  ),
  kind: z.enum(['task', 'bug', 'research', 'decision', 'followup']).optional().describe(
    'Substrate kind for the Substrate Issue created from `contract` (never epic — refused ' +
    'structurally). ONLY with contract: refused alongside issue_ref/bead_id, and refused ' +
    'without contract. Absent means the default from the Specialist output_type ' +
    '(research/analysis give research, everything else gives task).',
  ),
  epic_context_depth: z.number().optional().describe(
    'Walk Substrate parent_child edges UP this many hops (1 = immediate parent Issue, ' +
    "2 = parent + grandparent) and render each ancestor contract into the turn-1 prompt as an '" +
    "'## Epic lineage' section. Must be 1 or 2; anything else is refused. Omit for " +
    'a single-Issue dispatch with no lineage. Honoured for an inline contract ONLY when ' +
    'parent_ref is given (a parentless auto-created Issue has no lineage); still dropped ' +
    'for parentless inline creates.',
  ),
  host_budget_override: z.string().optional().describe(
    'Operator override of the host budget for THIS dispatch only; the reason is written to the xt audit log and the Issue Journal.',
  ),
  model_override: z.string().optional().describe(
    'Override the configured model for THIS activation only. An unavailable model is refused before the session is created, never silently replaced.',
  ),
  thinking_override: z.enum(THINKING_LEVELS).optional().describe(
    'Override the definition thinking_level for THIS activation only. Absent means the definition level. An unknown value is refused before the session is created.',
  ),
  requested_by: z.string().optional().describe(
    'ParticipantId of the requesting coordinator. Defaults to the MCP gateway participant.',
  ),
  coordinator_session_id: z.string().optional().describe('MCP session id, for lineage.'),
  full: z.boolean().optional().describe('Return the full verbose view. Default compact.'),
})
```

`THINKING_LEVELS` (`src/activation/types.ts`) is
`['off', 'minimal', 'low', 'medium', 'high', 'xhigh']`.

### Behavior highlights

- Admit-not-block: returns once the activation is ADMITTED and started, NOT
  when it finishes — learn about completion and questions through the
  notification model below, and answer with `specialist_reply`.
- The issue is the prompt and MUST be a complete 7-section contract plus a
  SCRUTINY level; a draft or incomplete issue is refused before a model turn
  is spent. If the issue is not dispatchable, fix the issue (planning skill),
  not the dispatch.
- An inline `contract` that passes the gate creates a durable Substrate Issue.
  The result carries `created_issue_ref` plus `created_issue_note`. The old
  `created_bead_id` / `created_bead_note` keys remain compatibility aliases only.
  Settlement/result is evidence; it does not perform Issue Closure.
- `epic_context_depth` must be 1 or 2; anything else is a structured refusal
  (bare `z.number()` deliberately, so range errors return the refusal envelope
  instead of an opaque zod throw).
- Write-capable Specialists (MEDIUM/HIGH tiers) activate only when they can
  acquire the workspace lease; otherwise dispatch is refused with a structured
  reason.

## `specialist_reply`

Answer an outstanding question or escalation by its `message_id` (read them
from `specialist_status.pending_asks`). The answer returns as that tool
call's result, so the Specialist continues with its context intact. An
unknown or already-answered `message_id` is reported, not silently accepted.

Source: `src/tools/specialist/activation.tool.ts`
(`specialistReplySchema`).

```ts
z.object({
  message_id: z.string().describe(
    'The message_id of the outstanding ask, from specialist_status.pending_asks. Correlation is by message id and nothing else — there is no "answer the latest ask", because with two asks outstanding that is a coin flip.',
  ),
  body: z.string().describe('The answer. Returned to the Specialist as its tool result.'),
})
```

## `specialist_resume`

Resume a settled or waiting activation in the SAME session. Not a second
dispatch: the `activation_id` is kept and the `attempt_id` advances, so the
child keeps its CONTEXT rather than starting over. The writer lease is NOT kept
across settle — it is released at settle and reacquired here, and a resume that
loses the race to another writer is refused with a structured `lease_denied`
reason.
Use this after answering a question, or to give a settled Specialist more
work. A disposed activation cannot be resumed — that is what makes
`specialist_stop_activation` the irreversible one.

Source: `src/mcp/resume-tool.ts` (`specialistResumeSchema`; mirrors the Pi
extension tool of the same name field-for-field).

```ts
z.object({
  activation_id: z.string().describe('The settled or waiting activation to resume.'),
  prompt: z.string().describe('The new instruction for the resumed Specialist.'),
  full: z.boolean().optional().describe('Return the full verbose view. Default compact.'),
})
```

## `specialist_steer`

Redirect a RUNNING activation mid-run (SPECIALISTS-141). The channel a quiet
executor was missing: `specialist_reply` answers outstanding asks only and
`specialist_resume` refuses running activations, so running work was
stoppable but not redirectable. Delivers into the LIVE session
(`host.steer` → `session.steer`): same session, same attempt, no lease
movement. Refused on any non-running state with a pointer to the owning
tool (resume for settled/waiting, retry for failed, reply for asks, stop
for disposal).

Source: `src/tools/specialist/activation.tool.ts`
(`specialistSteerSchema`).

```ts
z.object({
  activation_id: z.string().describe('The running activation to redirect mid-run.'),
  message: z.string().describe('Steering instruction delivered into the live session.'),
  full: z.boolean().optional().describe('Return the full verbose view. Default compact.'),
})
```

## `specialist_stop_activation`

Stop and dispose a native activation. This is the only ordinary path to
disposal — a settled Specialist is waiting and resumable, not finished. For
legacy CLI-started jobs, which are separate processes, use the CLI surface
instead (see "Retired and out-of-scope surfaces").

Source: `src/tools/specialist/activation.tool.ts`
(`specialistStopSchema`).

```ts
z.object({
  activation_id: z.string().describe('Activation to stop and dispose.'),
  reason: z.string().optional().describe('Recorded forensically with the disposal.'),
})
```

## `specialist_list`

List the resolved Specialist registry after repo and user layer overrides.
Compact one line per specialist by default; pass `name` for one full record
or `detail: "full"` for everything (large — prefer `name`). The loader is
authoritative; dispatchability reuses the shared admission checks, never a
second resolver.

Source: `src/tools/specialist/specialist_list.tool.ts`
(`specialistListSchema`).

```ts
z.object({
  name: z.string().optional().describe('Return the full record for this one specialist instead of the compact list.'),
  detail: z
    .enum(['compact', 'full'])
    .optional()
    .describe('"compact" (default) is one line each; "full" returns every field for every specialist.'),
})
```

### Behavior highlights

- Every row carries the native-only note: dispatch through
  `specialist_dispatch`; do not shell out to the specialists CLI.
- Write-capable tiers (MEDIUM/HIGH) still need the workspace lease at dispatch
  time.

## Substrate service tools

These tools are hosted by this server but served by Substrate: this server is
transport, Substrate is the authority. They appear in `tools/list` only when
Substrate resolves or `XTRM_SUBSTRATE_TOOLS=1` is set.

- `substrate_issue` — one op-discriminated tool over IssueService (`op`:
  `resolve`, `get`, `create`, `update_contract`, `project_resolve`,
  `project_create`, `link_checkout`, `list_links`). `create` and
  `update_contract` mutate. Source:
  `src/tools/substrate/issue.tool.ts` (`substrateIssueSchema`).
- `substrate_journal` — Substrate journal service. Source:
  `src/tools/substrate/journal.tool.ts`.
- `substrate_provenance` — Substrate provenance service. Source:
  `src/tools/substrate/provenance.tool.ts`.

When Substrate is unresolvable the tools answer with the shared unavailable
payload rather than failing at registration; see `src/substrate/services.ts`.

## Retired and out-of-scope surfaces

- **`use_specialist` (retired).** The legacy synchronous specialist run was
  removed: its module (`src/tools/specialist/use_specialist.tool.ts`) no
  longer exists and the name is not registered by `buildV2Server`. There is
  no synchronous dispatch path; use `specialist_dispatch` plus the
  notification model below.
- **Legacy `sp` CLI job tools.** The CLI-managed job tools (`stop_specialist`,
  `resume_specialist`, `feed_specialist`, `steer_specialist`,
  `list_specialists`) are not registered on this MCP
  server. They are documented with the CLI in
  [cli-reference.md](cli-reference.md).
- **Pi extension tools.** The Pi extension
  (`config/pi-extensions/native-specialists/index.mjs`) exposes its own
  `specialist_*` tools over the same `NativeActivationHost`, mirroring this
  surface tool-for-tool including `specialist_steer`, `specialist_feed`
  (same lines as the MCP tool, via the shared factory in
  `src/tools/specialist/specialist_feed.tool.ts`), and the `full` flag —
  only `specialist_lease_reconcile` remains Claude Code only.
  That surface is documented with the Pi integration, not here.

## Notification model

Primary, authority, fallback — in that order:

1. **Channel wake (primary).** Actionable transitions (settled, failed,
   escalation, clarification) push a `notifications/claude/channel` frame.
   The first line names the activation and the tool to read it with
   (`specialist_result` for a settled or failed activation, `specialist_status`
   for an ask). The lines under it are a bounded brief, the same context a Pi
   wake card carries: run cost and purpose for a completion with its first 3
   result lines, the failing model and the error for a failure, the purpose
   and the ask body for an ask. Each part is capped (`BRIEF_LIMITS`); the full
   result stays in `specialist_result`. Delivery is
   unacknowledged and gated (capability, protocol era, provider, flags); only
   a legacy-era connection can carry it. Source: `src/mcp/channel.ts`
   (`withChannelPush`, `buildChannelFrame`).
2. **`specialist_status` (authoritative read).** The push can be unroutable,
   held, or refused without ever reporting delivery — so the validated result
   must be readable without one. `activation_results` projects the SAME
   object the push serialises. A coordinator that never received the push
   reads the identical result here; the notification is a projection, never
   the authority.
3. **Blocking wait (degraded fallback).** The path taken when no coordinator is
   listening — suppressed wake (`--no-specialist-wake` on Pi, `SPECIALISTS_WAKE=off` on
   Claude Code), unroutable push,
   or a client with no notification path. Watch with
   `specialist_status {wait_for_change: true, timeout_s: …}`, re-issued as it
   times out: one parked request per budget, and a real transition still
   returns in well under a second. An ask with no notification stays `pending`
   and stays readable here. A fast poll LOOP is not the fallback and should
   not be written: every MCP request costs server CPU even when the fleet is
   empty, and a fixed-rate loop costs it whether or not anything changed
   (SPECIALISTS-4218 — the shipped fleet band did exactly that, at one request
   per 2 s per session, forever). The Pi extension wakes via `sendMessage`
   with `triggerTurn` instead of polling; see
   `config/pi-extensions/native-specialists/index.mjs`.

Provider limits on this transport (preview status, platform availability,
untrusted inbound, no-ack delivery) are stated in
[claude-channel-constraints.md](claude-channel-constraints.md).

## Refusal shape

Refusals are returned tool results, never thrown errors — throwing would reach
the coordinator as an opaque MCP error string. All gate refusals render
through the single shared renderer. Source: `src/activation/rejection.ts`.

```ts
export interface RejectionInput {
  reason: string;
  detail?: DispatchRejectedError['detail'];
  missing?: string[];
}

export function renderRejection(input: RejectionInput, build?: string) {
  return {
    status: 'rejected' as const,
    reason: input.reason,
    ...(input.detail ? { detail: input.detail } : {}),
    ...(input.missing?.length ? { missing: input.missing } : {}),
    ...(build ? { build } : {}),
  };
}
```

- `status` is always `'rejected'`; `reason` names the gate outcome.
- `missing` lists the absent contract sections at the top level when the gate
  reports them — and is never stripped from `detail` where the host put it.
- `build` carries the loaded-vs-on-disk build identity
  (`describeBuildIdentity`), so a stale-build refusal is distinguishable from
  a broken-contract refusal.

## Coordinator behavior notes

- Admit-not-block: `specialist_dispatch` returns on admission. The handle's
  `result` promise is observed server-side (settling records the validated
  result, then the notification is pushed); the dispatching call never blocks
  on it, because a coordinator blocked waiting on completion cannot answer the
  clarification that would unblock it.
- Wake-first: Channel wake is the primary discovery mechanism and
  `specialist_status` is the authority. When the wake lane is known dead
  (suppressed, unroutable, or unsupported), watch with `wait_for_change`
  rather than a poll loop; a reader that cannot see the ask leaves the
  Specialist stuck forever.
- Push-as-projection: a pushed completion serialises the SAME validated
  `ActivationResult` that `specialist_status.activation_results` projects.

## See also

- [cli-reference.md](cli-reference.md) — legacy `sp` CLI job tools
- [workflow.md](workflow.md)
- [background-jobs.md](background-jobs.md)
- [claude-channel-constraints.md](claude-channel-constraints.md)
