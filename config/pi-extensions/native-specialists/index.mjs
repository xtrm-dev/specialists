// config/pi-extensions/native-specialists/index.mjs
//
// The PRIMARY coordinator surface named in the PRD — the Pi extension over
// `NativeActivationHost`. MCP (integrations/claude-code) is the other frontend;
// both serialise the SAME `InteractionMessage` protocol and the SAME
// `ActivationSnapshot` projection, and neither spawns a process. A tool that
// shelled out to `sp run` would satisfy the letter of "dispatch a Specialist"
// and defeat the entire purpose of the native runtime; nothing in this file
// constructs a child process (VALIDATION 2 asserts this on the process table).
//
// What this file does NOT do (and why):
//   - No permission logic. The capability invariant (PRD §112) — extension
//     installed != extension selected != capability granted — is enforced by the
//     host: only the resolved tool contract reaches the child session, plus the
//     two ask/escalate tools, fail-closed. `extension-tool-policy` remains the
//     single selector; nothing here reimplements it (PRD §113).
//   - No scheduler and no workflow engine (PRD non-goals). Dispatch is one
//     activation; the Fleet Registry inside the host is the persistent state.
//   - No second message vocabulary (PRD invariant BH). `specialist_reply`
//     correlates on `message_id` and nothing else; the answer returns as the
//     child's ask-tool result, resuming the same AgentSession.
//
// The host is a process-lifetime singleton created on first tool use: the
// FleetRegistry inside it is the seam that survives a turn boundary (VALIDATION
// 5). A per-turn host would answer `specialist_status` with an empty Fleet while
// children were still running.
//
// POLLING BUDGET (measured, not guessed): a child turn on a typical small model
// takes ~2 minutes (120s observed with deepseek-v4-flash), and the coordinator
// must keep polling specialist_status across the whole window. A loop that ends
// before settlement returns an empty result that looks like a fast failure —
// budget >= 3 minutes of polling before concluding an activation is stuck.

import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Type } from 'typebox';
import {
  createActivationForensicSink,
  createObservabilitySqliteClient,
  createObservabilitySqliteClientAtPath,
  createSpecialistFeedTool,
  describeBuildIdentity,
  DispatchRejectedError,
  FEED_DEFAULT_LIMIT,
  FEED_MAX_LIMIT,
  validateContractText,
  validateReviewParams,
  reviewOutcomePayload,
  NativeActivationHost,
  installRuntimeDiagnosticsFileSink,
  resolveModelChain,
  resolveObservabilityDbLocation,
  resolveExecutionExtensionSelection,
  resolveRuntimeToolContract,
  SpecialistLoader,
  SPECIALIST_DISPATCH_PARAMS,
  SPECIALIST_DISPATCH_RUNTIME_PARAMS,
  SPECIALIST_FEED_PARAMS,
  SPECIALIST_LEASE_PARAMS,
  SPECIALIST_LIST_PARAMS,
  SPECIALIST_REPLY_PARAMS,
  SPECIALIST_RESUME_PARAMS,
  SPECIALIST_RESULT_PARAMS,
  SPECIALIST_RETRY_PARAMS,
  SPECIALIST_STEER_PARAMS,
  SPECIALIST_STATUS_PARAMS,
  SPECIALIST_STOP_PARAMS,
  specialistFeedLimitDescription,
  specialistToolDescription,
  admitCoordinatorToolCall,
  createSpecialistLeaseReconcileTool,
  releaseHolderLease,
  FIX_BY_REASON,
  isBuildStale,
  leaseScopeFor,
  readBuildId,
  renderRejection,
  supersedeStaleRefusal,
  toActivationCompactView,
  toActivationResultView,
  toActivationView,
  toPendingAskCompactView,
  toPendingAskView,
  buildFleetDisplay,
  validateBeforeRun,
  dispatcherFromHostEnv,
  normalizeDispatcherIdentity,
  sanitizeDispatcherValue,
  warnDispatcherIdentity,
} from '../../../dist/lib.js';


/**
 * Advise the COORDINATOR when a Specialist is writing the same workspace (PRD acceptance U,
 * unitAI-rrdnt.61).
 *
 * `pi.on('tool_call')` fires before a tool executes. This handler NEVER blocks: the coordinator
 * is fully waived from the workspace lease (operator decision 2026-10-06), so a coordinator edit
 * alongside a live Specialist is accepted behaviour — the same position the Claude `PreToolUse`
 * lease-warn hook already takes. When a writer tool touches a leased worktree the handler
 * surfaces a non-blocking notice and lets the call through.
 *
 * FAILS OPEN, on purpose and without exception. This runs on the operator's own session: a bug
 * here must never be the reason they cannot edit their own repository.
 *
 * It uses `admitCoordinatorToolCall`, NOT the Specialist-side `admitToolCall`. The latter
 * refuses an UNLEASED workspace, because a Specialist must hold a lease to mutate — applying
 * that to the coordinator would refuse every write whenever no Specialist was running.
 *
 * The boundary this does NOT cover: `pi.exec` and direct `node:fs` inside extension code
 * (H3/H4) are not interposable, so this advises on the coordinator's MODEL-initiated calls only.
 */
export function installCoordinatorFence(pi, deps = {}) {
  const scopeFor = deps.leaseScopeFor ?? leaseScopeFor;
  const admit = deps.admitCoordinatorToolCall ?? admitCoordinatorToolCall;
  const cwd = deps.cwd ?? process.cwd();

  pi.on('tool_call', (event, ctx) => {
    try {
      const verdict = admit({ toolName: event.toolName, workspace: scopeFor(cwd) });
      if (verdict.warning) {
        try {
          ctx?.ui?.notify?.(`native-specialists: ${verdict.warning}`, 'warning');
        } catch {
          // A warning must never fail the call it describes.
        }
      }
      return undefined;
    } catch {
      // Never let this handler be the reason an operator cannot write.
      return undefined;
    }
  });
}

/**
 * Specialist ENTRIES rendered before the overflow line — entries, not lines.
 *
 * Every entry is a two-line unit now, so the bound was halved deliberately from the
 * one-line era's 8. Eight two-line workers would be 17 rendered lines under a statusline
 * that already costs one and would scroll an ordinary terminal; four keeps the section's
 * ceiling exactly where it was (header + 2x4 + overflow = 10 lines) and buys the second line
 * for every entry instead of paying for two extra entries nobody can see. The header always
 * counts the WHOLE Fleet, so a truncated section stays honest about its size.
 */
export const FLEET_MAX_ROWS = 4;

// Wake cards are unrailed (operator decision): plain lines with a leading white
// big dot on the header, matching the xtrm-ui tool rows and substrate-suggest
// cards. RAIL is retained only for backwards compatibility with older sessions.
export const RAIL = '';

/** Identity — the rail is retired; lines render as-is. */
export function withRail(line) {
  return String(line ?? '');
}

// ── SGR helpers ──────────────────────────────────────────────────────────────
//
// Raw escapes, not pi theme helpers, for two reasons that are both structural: the footer
// section seam hands a renderer `width` and nothing else, so no `theme` object reaches this
// code; and wake-card styling is embedded in literal MESSAGE CONTENT, which is serialised
// as a string and never passes through a themed renderer. The accent is the Core footer's
// XTRM accent (#9a8bff, custom-footer/index.ts) — this file introduces no new palette.
const DIM = (text) => `\x1b[2m${text}\x1b[22m`;
const BOLD = (text) => `\x1b[1m${text}\x1b[22m`;
/** Folded wake markers: hollow for an automatic wake, `!` when the run failed. */
const HOLLOW = '○';
/** The verb a folded wake row reports, keyed by state. Lower case: identity leads, so the
 * verb no longer starts the phrase and never reads as a sentence-leading capital. */
const WAKE_VERB = { asked: 'asked', escalated: 'escalated', done: 'finished', failed: 'failed' };
/**
 * One folded wake row — the collapsed form of every wake card: marker, Specialist
 * identity, the bold verb, the event's own tail, then the dim facts. The verb is the
 * only bold text on the row, the marker leads untinted, and the facts close it —
 * separated by double spaces, no dividers, no backgrounds, no 24-bit colour.
 */
export function wakeHeader(name, state, bead, tail = '', facts = '') {
  const marker = state === 'failed' ? '!' : HOLLOW;
  return [
    `${marker} ${name} ${BOLD(WAKE_VERB[state] ?? String(state).toLowerCase())}  ${bead}`,
    ...(tail ? [tail] : []),
    ...(facts ? [DIM(facts)] : []),
  ].join('  ');
}
// Italic is set with `3` and cleared with `23`; `22m` after it clears the dim. Pi theme
// helpers have no italic token, so the raw SGR is the only way to mark the purpose excerpt.
const ITALIC_DIM = (text) => `\x1b[2m\x1b[3m${text}\x1b[23m\x1b[22m`;
/** Full italic, no dim — the specialist's own result text reads as its voice. */
const ITALIC = (text) => `\x1b[3m${text}\x1b[23m`;
const ACCENT = (text) => `\x1b[38;2;154;139;255m${text}\x1b[39m`;
const ACCENT_BOLD = (text) => `\x1b[38;2;154;139;255m\x1b[1m${text}\x1b[22m\x1b[39m`;
const WARNING = (text) => `\x1b[33m${text}\x1b[39m`;
const SUCCESS = (text) => `\x1b[2m\x1b[32m${text}\x1b[39m\x1b[22m`;
const FAILURE = (text) => `\x1b[31m${text}\x1b[39m`;

/**
 * Section label: bold lowercase, no background. The line keeps the two-space
 * indent where the retired `╰─` tree glyph was.
 */
export const SECTION_LABEL = '/specialists';
/** No leading indent: the header sits at the left edge, above the prompt. It names the
 * command that opens the full table, because the row itself no longer carries the model,
 * the thinking level or the issue ref — the overlay does. */
export const SECTION_INDENT = '';
/** Row indent, three spaces: rows hang under the header label, not under a tree glyph. */
export const FLEET_ROW_INDENT = '   ';

/** Header counts. `running` is live work, `blocked` is outstanding coordinator asks, and
 * `waiting` is everything else the Fleet is holding for the operator — buckets are
 * mutually exclusive so the three numbers always sum to the entry count. */
export function fleetSummaryOf({ activations, asks }) {
  const act = activations ?? [];
  const pending = asks ?? [];
  const running = act.filter((v) => v.state === 'running' || v.state === 'starting').length;
  const blocked = pending.length;
  return {
    running,
    waiting: Math.max(0, act.length - running - blocked),
    blocked,
    total: act.length,
  };
}

/**
 * The section header — also the collapsed line.
 *
 * No command hints. `/specialists inspect` and `/specialists:reply` were permanent fixtures
 * of a line whose job is to say what the Fleet is doing; they are discoverable through
 * `/specialists` help and its argument completions, and an idle Fleet says `idle` rather
 * than quoting a command at an operator who has nothing to do.
 */
export function renderFleetHeader({ activations, asks, display }) {
  const label = BOLD(SECTION_LABEL);
  // Canonical display (SPECIALISTS-4365): the runtime computed the header once;
  // it is styled here, and the local summary is the fallback for payloads that
  // predate the `display` block. A `display.header` of `idle` renders the same
  // line the fallback would.
  if (display && typeof display.header === 'string' && display.header) {
    return `${SECTION_INDENT}${label} ${display.header}`;
  }
  const { running, waiting, blocked, total } = fleetSummaryOf({ activations, asks });
  // Indent plus one separator space: `  specialists 1 running 1 waiting`.
  // Text only: no glyphs, no markers, no command hints — statuses joined by spaces.
  if (total === 0 && blocked === 0) return `${SECTION_INDENT}${label} idle`;
  const parts = [];
  if (running > 0) parts.push(`${running} running`);
  if (waiting > 0) parts.push(`${waiting} waiting`);
  if (blocked > 0) parts.push(`${blocked} blocked`);
  return `${SECTION_INDENT}${label} ${parts.join(' ')}`;
}

/**
 * Row-budget duration: seconds under a minute, then `2m14s`, then `1h05m`.
 *
 * Seconds stop being scannable past a minute, and a Specialist turn runs for minutes; the
 * old plain-seconds form rendered `134s`, which a reader has to convert before it means
 * anything.
 */
export function formatElapsedShort(elapsedS) {
  const total = Math.max(0, Math.floor(elapsedS ?? 0));
  if (total < 60) return `${total}s`;
  if (total < 3600) return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, '0')}s`;
  return `${Math.floor(total / 3600)}h${String(Math.floor((total % 3600) / 60)).padStart(2, '0')}m`;
}

/** Row-budget purpose excerpt: single line, whitespace-collapsed, bounded. */
export const PURPOSE_ROW_MAX = 60;

export function formatPurposeShort(purpose) {
  const flat = String(purpose ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  return flat.length <= PURPOSE_ROW_MAX ? flat : `${flat.slice(0, PURPOSE_ROW_MAX - 1)}…`;
}

// Spend counts only: pi's formula is input + output + cache_creation + cache_read
// (session-metrics-contract.ts). reasoning_tokens is a SUBSET of output and
// tool_tokens is outside pi's precomputed total — both are display-only splits,
// never summands. total_tokens is a rollup, never a summand.
export function formatSpendShort(tokenUsage) {
  if (!tokenUsage) return '';
  // Snapshot keys are snake_case (input_tokens, output_tokens, ...); the short
  // camel keys below are the legacy test/fixture shape.
  const total = ['input_tokens', 'output_tokens', 'cache_creation_tokens', 'cache_read_tokens']
    .reduce((n, k) => n + (tokenUsage[k] ?? 0), 0)
    + (tokenUsage.input ?? 0) + (tokenUsage.output ?? 0) + (tokenUsage.cache ?? 0);
  if (total <= 0) return '';
  if (total < 1000) return `${total}`;
  if (total < 10000) return `${(total / 1000).toFixed(1)}k`;
  return `${Math.round(total / 1000)}k`;
}

/**
 * Turn count, spelled out: `1 turn` / `3 turns`. Null renders nothing, a real zero renders
 * `0 turns` — turns are measured from dispatch on, so a zero is a measurement, not a
 * missing value (unlike spend, which has no value until a provider reports one).
 */
export function formatTurnsShort(turnCount) {
  if (turnCount === null || turnCount === undefined) return '';
  return `${turnCount} turn${turnCount === 1 ? '' : 's'}`;
}

/**
 * Calm geometric spinner for a running-and-working entry.
 *
 * Replaces the ten-frame braille cycle: four quarter-disc frames at ~220ms read as
 * "persistently busy" instead of demanding attention, and the frame is still selected
 * pure-functionally from the injected clock, so the render path owns no timer and no state.
 */
export const SPINNER_FRAMES = ['◐', '◓', '◑', '◒'];
export const SPINNER_FRAME_MS = 220;

/** Quiet-for-this-long means idle rather than working (unchanged threshold). */
export const IDLE_AFTER_S = 30;

/** States that are live work, as opposed to a terminal or pre-terminal row. */
const ACTIVE_STATES = new Set(['running', 'starting']);

const isActiveState = (state) => ACTIVE_STATES.has(state);

/**
 * Seconds since this activation last produced a session event.
 *
 * Both units here are milliseconds (`snapshot.lastActivityAt`, `PendingAsk.askedAt` are
 * `Date.now()`); the previous row renderer subtracted them from a SECONDS clock and so
 * rendered a 1.7-billion-second idle/waiting figure in production while its fixtures — which
 * passed seconds — looked right.
 */
function idleSeconds(view, nowMs) {
  if (view.last_activity_at == null) return null;
  return Math.max(0, Math.floor((nowMs - view.last_activity_at) / 1000));
}

function waitingSeconds(ask, nowMs) {
  return Math.max(0, Math.floor((nowMs - (ask.asked_at ?? nowMs)) / 1000));
}

/**
 * One activation's entry from a status payload's `display` block (SPECIALISTS-4365).
 *
 * Null when the payload predates `display` — the row then falls back to its local
 * formatters, which are retained exactly for that case.
 */
function displayEntryFor(fleetOrDisplay, activationId) {
  const list = Array.isArray(fleetOrDisplay) ? fleetOrDisplay : fleetOrDisplay?.activations;
  if (!Array.isArray(list)) return null;
  return list.find((e) => e?.activation_id === activationId) ?? null;
}

/**
 * Every status a Specialist can hold, as the row's lower-case verb. The runtime emits
 * the same word in `display.state_verb` (src/tools/specialist/specialist-display.ts);
 * this map is the fallback for payloads that predate it, and the two must agree.
 */
const FLEET_STATE_VERB = {
  starting: 'starting',
  running: 'running',
  waiting: 'waiting',
  needs_reply: 'needs reply',
  escalated: 'escalated',
  settled: 'settled',
  failed: 'failed',
  stopped: 'stopped',
  idle: 'idle',
  blocked: 'blocked',
};

/** The verb slot's own styling. Running is the one bold word; a state that means the
 * operator must act (asked, escalated) warns, a failure errors, the rest sit dim. */
function styleFleetVerb(verb) {
  if (verb === 'failed') return FAILURE(verb);
  if (verb === 'blocked' || verb === 'needs reply' || verb === 'escalated') return WARNING(verb);
  if (verb === 'running') return BOLD(verb);
  return DIM(verb);
}

/** Local verb, used only when the payload carries no canonical `display.state_verb`. */
function fleetStateVerb({ view, blocked, active, idle }) {
  if (blocked) return 'blocked';
  if (active && idle != null && idle > IDLE_AFTER_S) return 'idle';
  const state = String(view?.state ?? '').toLowerCase();
  return FLEET_STATE_VERB[state] ?? (state || 'waiting');
}

/**
 * ONE fleet row: identity, the bold state verb, the dim metrics — nothing else.
 *
 * Operator ruling (2026-11-03): the row above the prompt keeps only what a glance needs;
 * marker, model, thinking level and the issue ref move out of it, because `/specialists`
 * opens the table that carries all of them. The state verb is the one weighted word.
 */
function fleetRowLine({ view, verb, metrics }) {
  const identity = `${view.specialist}:${view.activation_id.slice(4)}`;
  return `${FLEET_ROW_INDENT}${identity} ${styleFleetVerb(verb)} ${DIM(metrics)}`;
}

/**
 * The metric slot on a one-line entry: elapsed, turns and tokens for work in
 * flight or finished, and the state REASON (`asked 19s`, `idle 42s`) when there
 * is one to give. Stats are space-separated (`16m00s 56 turns 3843k`); the `·`
 * separator lives between the identity block and the stats, never inside them.
 *
 * A blocked or idle child's elapsed/turns/spend are not what an operator is looking for at
 * that moment — how long it has been stuck is.
 */
function rowMetrics({ view, ask, nowMs }) {
  if (ask) return `asked ${formatElapsedShort(waitingSeconds(ask, nowMs))}`;
  const idle = idleSeconds(view, nowMs);
  if (isActiveState(view.state) && idle != null && idle > IDLE_AFTER_S) {
    return `idle ${formatElapsedShort(idle)}`;
  }
  const parts = [formatElapsedShort(view.elapsed_s)];
  // Turns are a real measurement from dispatch on, so a zero is shown as zero rather than
  // suppressed — unlike spend, which has no value until a provider reports one.
  parts.push(formatTurnsShort(view.turn_count));
  const tokens = formatSpendShort(view.token_usage);
  if (tokens) parts.push(tokens);
  return parts.filter(Boolean).join(' ');
}

/**
 * One Specialist as a ONE-LINE unit. Beads are deprecated: the tracked work is
 * the Substrate issue ref only. Full detail (purpose, result, feed, actions)
 * lives in the /specialists overlay — the row carries identity plus stats only:
 * marker, name:shortid, issue ref, model, thinking level, then `·` and the
 * space-separated stats (`16m00s 56 turns 3843k`). Forensic ids never appear.
 */
export function renderFleetRowLines(view, asks = [], nowMs = Date.now(), displayEntry = null) {
  const ask = (asks ?? []).find((a) => a.activation_id === view.activation_id);
  // Canonical display (SPECIALISTS-4365): the runtime computed marker, metrics and
  // work identity once; they are styled here, and the local formatters below are
  // the fallback for payloads that predate the `display` block.
  if (displayEntry && typeof displayEntry.marker === 'string' && typeof displayEntry.metrics === 'string') {
    const work = typeof displayEntry.work === 'string' && displayEntry.work
      ? displayEntry.work
      : (view.issue_ref ?? view.bead_id ?? view.issue_id ?? '—');
    const verb = typeof displayEntry.state_verb === 'string' && displayEntry.state_verb
      ? displayEntry.state_verb
      : fleetStateVerb({ view, blocked: Boolean(ask), active: isActiveState(view.state), idle: idleSeconds(view, nowMs) });
    return [fleetRowLine({ view, verb, metrics: displayEntry.metrics })];
  }
  const idle = idleSeconds(view, nowMs);
  return [
    fleetRowLine({
      view,
      verb: fleetStateVerb({ view, blocked: Boolean(ask), active: isActiveState(view.state), idle }),
      metrics: rowMetrics({ view, ask, nowMs }),
    }),
  ];
}

/** The fleet block: header + bounded one-line entries with overflow, no leading blank.
 * A blank first line directly above the prompt reads as a gap against the editor, so the
 * header is line one. Expanded by default; blocked rows sort first. `detail` selects one activation's result or feed rendered under the
 * rows (SPECIALISTS-4264); the cache carries the last completed read, so the
 * section never awaits. */
export function renderSectionLines({ activations, asks, display }, { expanded = true, nowMs = Date.now(), detail = null, detailCache = null } = {}) {
  // No leading blank line: the block sits directly above the prompt, so a blank first
  // line reads as a gap between the prompt and the block rather than as breathing room.
  const lines = [renderFleetHeader({ activations, asks, display })];
  if (!expanded) return lines;
  // Bounded by ENTRIES: each pushed entry is its whole one-line unit.
  const { entries, overflow } = selectFleetEntries({ activations, asks });
  for (const view of entries) lines.push(...renderFleetRowLines(view, asks, nowMs, displayEntryFor(display, view.activation_id)));
  if (overflow > 0) lines.push(`    +${overflow} more`);
  if (detail) lines.push(...renderDetailLines(detail, detailCache));
  return lines;
}

/**
 * The selected activation's result or feed under the fleet rows — the Pi twin
 * of the Claude pane's r/f detail. Pure projection over the last completed
 * read: a live feed shows its newest lines with a follow cursor, a settled one
 * its tail once, and a selection with no completed read yet shows `loading…`.
 */
export function renderDetailLines(detail, cache) {
  if (!detail) return [];
  const head = `    ${DIM('▾')} ${BOLD(detail.kind)} ${DIM(detail.id)}`;
  if (!cache || cache.id !== detail.id || cache.kind !== detail.kind) return [head, `      ${DIM('loading…')}`];
  const shown = (cache.lines ?? []).slice(-FEED_SECTION_LINES_EXPORTED);
  // Emitted outside the slice: the marker describes the whole read, so a long result
  // must not push it out of view with the tail (SPECIALISTS-4280).
  const marker = cache.unadjudicated === true ? [`      ${DIM(adjudicationLabel(cache.issueRef))}`] : [];
  const out = [head, ...marker, ...shown.map((l) => `      ${l}`)];
  if ((cache.lines ?? []).length > shown.length) out.push(`      ${DIM(`… +${cache.lines.length - shown.length} more`)}`);
  if (!cache.settled && detail.kind === 'feed') out.push(`      ${DIM(`live · last_seq ${cache.lastSeq ?? '?'} — /specialists feed ${detail.id} follows`)}`);
  return out;
}

/** Detail lines drawn in the fleet section; the commands print more. */
export const FEED_SECTION_LINES_EXPORTED = 12;

// ── Overlay chrome (SPECIALISTS-4325) ─────────────────────────────────────────
//
// The /specialists overlay ports the /bg TasksOverlay pattern into this
// extension: same bottom-drawer mount (`ui.custom` with overlay options), same
// keyboard grammar, same text fallback when no TUI mount exists. The header
// band is the xtrm design-system signal band, mirrored byte-identically from
// `packages/pi-extensions/shared/suggest.ts` — if that token changes, this
// copy changes in the same commit. Every overlay view (list, result, feed)
// opens with the band; only the header text carries a background.

/** Overlay signal band: gold #D9B06A, dark foreground — the /bg header band. */
export const FLEET_ACCENT = [217, 176, 106];
const FLEET_FG = [24, 20, 16];
const bandOnFleet = () => `\x1b[48;2;${FLEET_ACCENT[0]};${FLEET_ACCENT[1]};${FLEET_ACCENT[2]}m\x1b[38;2;${FLEET_FG[0]};${FLEET_FG[1]};${FLEET_FG[2]}m`;
const BAND_OFF_FLEET = '\x1b[49m\x1b[39m';

/**
 * Full-width panel title band: dark bold text on gold, padded to the width.
 * Single segment: bold opens once and closes once at the end of the band
 * (design-system SGR nesting rule). Plain text in, banded text out.
 */
export function fleetBandRow(text, width) {
  const safe = Math.max(1, Math.floor(width) || 80);
  const plain = String(text ?? '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  const padded = plain.length >= safe ? plain.slice(0, safe) : plain + ' '.repeat(safe - plain.length);
  return `${bandOnFleet()}\x1b[1m${padded}\x1b[22m${BAND_OFF_FLEET}`;
}

const stripOverlayAnsi = (v) => String(v ?? '').replace(/\x1b\[[0-9;]*m/g, '');

/** Width-safe cut with a `...` repair fallback (mirrors the /bg hardCut rule). */
export function fitOverlayWidth(line, maxWidth) {
  const width = Math.max(8, Math.floor(maxWidth) || 80);
  const text = String(line ?? '');
  if (stripOverlayAnsi(text).length <= width) return text;
  const ellipsis = '...';
  let prefix = stripOverlayAnsi(text);
  while (prefix.length > 0 && prefix.length + ellipsis.length > width) prefix = prefix.slice(0, -1);
  return `${prefix}${ellipsis}`;
}

/** Visible overlay rows per view (matches the /bg overlay window). */
export const OVERLAY_VISIBLE_ROWS = 16;

/**
 * Minimal key matcher for the overlay (this file takes no pi-tui dependency).
 * Names: `escape`, `q`, `ctrl+c`, `enter`, `up`, `down`, `pageUp`, `pageDown`,
 * `home`, `end`, plus single characters matched case-insensitively.
 */
export function matchOverlayKey(data, name) {
  const s = String(data ?? '');
  const want = String(name ?? '').toLowerCase();
  if (want === 'escape') return s === '\x1b';
  if (want === 'ctrl+c') return s === '\x03';
  if (want === 'enter') return s === '\r' || s === '\n';
  if (want === 'up') return s === '\x1b[A';
  if (want === 'down') return s === '\x1b[B';
  if (want === 'pageup') return s === '\x1b[5~';
  if (want === 'pagedown') return s === '\x1b[6~';
  if (want === 'home') return s === '\x1b[H' || s === '\x1b[1~';
  if (want === 'end') return s === '\x1b[F' || s === '\x1b[4~';
  return s.length === 1 && s.toLowerCase() === want;
}

/**
 * One overlay list row per activation, blocked-first. The line reuses the
 * footer section's one-line row, so the overlay and the section never drift.
 */
export function buildOverlayRows(fleet, nowMs = Date.now()) {
  const activations = fleet?.activations ?? [];
  const asks = fleet?.asks ?? [];
  const askIds = new Set(asks.map((a) => a.activation_id));
  const askById = new Map(asks.map((a) => [a.activation_id, a]));
  return [...activations]
    .sort((a, b) => Number(askIds.has(b.activation_id)) - Number(askIds.has(a.activation_id)))
    .map((view) => ({
      activation_id: view.activation_id,
      specialist: view.specialist,
      state: view.state,
      blocked: askIds.has(view.activation_id),
      message_id: askById.get(view.activation_id)?.message_id ?? null,
      line: renderFleetRowLines(view, asks, nowMs, displayEntryFor(fleet?.display, view.activation_id))[0],
    }));
}

/**
 * Blocked-first ordering plus the entry bound, shared by the text section
 * and the footer-split rows so the two can never disagree on order, bound,
 * or overflow wording. Returns the bounded entries plus the overflow count.
 */
export function selectFleetEntries(fleet) {
  const activations = fleet?.activations ?? [];
  const asks = fleet?.asks ?? [];
  const askIds = new Set(asks.map((a) => a.activation_id));
  const ordered = [...activations].sort(
    (a, b) => Number(askIds.has(b.activation_id)) - Number(askIds.has(a.activation_id)),
  );
  return { entries: ordered.slice(0, FLEET_MAX_ROWS), overflow: Math.max(0, ordered.length - FLEET_MAX_ROWS) };
}

/**
 * Plain work identity for detail heads (overlay, status): `issue … · model
 * [· thinking]`. Unstyled — heads apply their own dim at render. The styled
 * row identity lives in `renderFleetRowLines` alone.
 */
export function formatWorkIdentity(view) {
  // Detail-head identity begins with executor:<slug> (SPECIALISTS-93): the
  // specialist name plus the activation slug (activation_id minus its 'act:'
  // prefix, mirroring fleetRowLine). Absent either field, output is unchanged.
  const slug = typeof view?.activation_id === 'string' && view.activation_id.startsWith('act:')
    ? view.activation_id.slice(4)
    : null;
  const identity = view?.specialist && slug ? `${view.specialist}:${slug} · ` : '';
  return `${identity}issue ${view?.issue_ref ?? view?.issue_id ?? '—'} · ${view?.resolved_model ?? '?model'}${view?.thinking_level ? ` · ${view.thinking_level}` : ''}`;
}

/**
 * Detail head for one activation: the sb issue title in full when known,
 * then issue ref, purpose, model facts, run cost or the wait reason, and the
 * ask body when blocked. Full titles and bodies live here, never truncated
 * to row budget.
 */
export function buildOverlayDetailHead(view, ask, kind, nowMs = Date.now(), issueTitle = null, displayMetrics = null) {
  const head = [];
  const title = typeof issueTitle === 'string' && issueTitle.trim() ? issueTitle.trim() : '';
  if (title) head.push(title);
  head.push(formatWorkIdentity(view));
  const purpose = formatPurposeShort(view?.purpose);
  if (purpose) head.push(`purpose: ${purpose}`);
  // Canonical display (SPECIALISTS-4365): styled here, local rowMetrics is the fallback.
  head.push(typeof displayMetrics === 'string' && displayMetrics ? displayMetrics : rowMetrics({ view: view ?? {}, ask: ask ?? null, nowMs }));
  if (ask?.body?.trim()) head.push(`ask ${ask.message_id ?? ''}: ${ask.body.trim()}`.trim());
  if (kind === 'feed' && view && isActiveState(view.state) && !ask) head.push('live — new events arrive on fleet change');
  return head;
}

/**
 * The /specialists overlay: list + result/feed detail, ported from the /bg
 * TasksOverlay. Presentation only — reads through `actions`, mutates through
 * `actions.stop`/`actions.retry`, and follows live feeds through
 * `subscribeFleetChange` (event-driven, never a timer). Text commands stay
 * for everything needing free text (reply/resume/steer) and for scripts.
 */
export class SpecialistOverlay {
  constructor(options) {
    this.options = options;
    this.selected = 0;
    this.listScroll = 0;
    this.mode = 'list';
    this.detail = null; // { kind, id, head, lines, lastSeq, running, scroll } | null
    this.status = '';
    this.disposed = false;
    this.unsubscribe = typeof options.subscribeFleetChange === 'function'
      ? options.subscribeFleetChange(() => this.onExternalUpdate())
      : null;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    try { this.unsubscribe?.(); } catch { /* already gone */ }
    this.unsubscribe = null;
  }
  rows() {
    try {
      return buildOverlayRows(this.options.readFleet(), this.options.now?.() ?? Date.now());
    } catch {
      return [];
    }
  }
  rerender() {
    try { this.options.requestRender?.(); } catch { /* render is best effort */ }
  }
  setStatus(text) {
    this.status = text;
    this.rerender();
  }
  selectedRow() {
    return this.rows()[this.selected];
  }
  openDetail(row, kind) {
    if (!row) return;
    this.mode = kind;
    this.detail = null;
    this.status = `Loading ${row.activation_id}…`;
    this.rerender();
    const load = kind === 'result'
      ? this.options.actions.readResult(row.activation_id)
      : this.options.actions.readFeed(row.activation_id, null);
    Promise.resolve(load).then(
      (detail) => {
        // A dispose or mode change during the async load must not paint stale
        // lines over the new view (mirrors the /bg N2 rule).
        if (this.disposed || this.mode !== kind) return;
        this.detail = { kind, id: row.activation_id, scroll: 0, ...detail };
        this.status = '';
        this.rerender();
      },
      (error) => {
        if (this.disposed || this.mode !== kind) return;
        this.detail = null;
        this.setStatus(error instanceof Error ? error.message : String(error));
      },
    );
  }
  runStop(row) {
    if (!row) return;
    Promise.resolve(this.options.actions.stop(row.activation_id)).then(
      (text) => this.setStatus(text),
      (error) => this.setStatus(error instanceof Error ? error.message : String(error)),
    );
  }
  runRetry(row) {
    if (!row) return;
    if (row.state !== 'failed') {
      this.setStatus('r retries failed runs · resume via /specialists:resume <id> <prompt>');
      return;
    }
    Promise.resolve(this.options.actions.retry(row.activation_id)).then(
      (text) => this.setStatus(text),
      (error) => this.setStatus(error instanceof Error ? error.message : String(error)),
    );
  }
  onExternalUpdate() {
    if (this.disposed || this.mode !== 'feed' || !this.detail?.running) return;
    Promise.resolve(this.options.actions.readFeed(this.detail.id, this.detail.lastSeq ?? null)).then(
      (fresh) => {
        if (this.disposed || this.mode !== 'feed' || !this.detail) return;
        this.detail = { ...this.detail, ...fresh, scroll: 0 };
        this.rerender();
      },
      () => { /* a failed refresh keeps the previous lines */ },
    );
  }
  handleInput(data) {
    if (this.mode === 'result' || this.mode === 'feed') {
      if (matchOverlayKey(data, 'escape') || matchOverlayKey(data, 'q') || matchOverlayKey(data, 'ctrl+c')) {
        this.mode = 'list';
        this.detail = null;
        this.status = '';
        this.rerender();
        return;
      }
      if (!this.detail) return;
      const total = (this.detail.head?.length ?? 0) + (this.detail.lines?.length ?? 0);
      const maxScroll = Math.max(0, total - OVERLAY_VISIBLE_ROWS);
      if (matchOverlayKey(data, 'up')) this.detail.scroll = Math.min(this.detail.scroll + 1, maxScroll);
      else if (matchOverlayKey(data, 'down')) this.detail.scroll = Math.max(0, this.detail.scroll - 1);
      else if (matchOverlayKey(data, 'pageUp')) this.detail.scroll = Math.min(this.detail.scroll + OVERLAY_VISIBLE_ROWS, maxScroll);
      else if (matchOverlayKey(data, 'pageDown')) this.detail.scroll = Math.max(0, this.detail.scroll - OVERLAY_VISIBLE_ROWS);
      else if (matchOverlayKey(data, 'home')) this.detail.scroll = maxScroll;
      else if (matchOverlayKey(data, 'end')) this.detail.scroll = 0;
      else return;
      this.rerender();
      return;
    }
    if (matchOverlayKey(data, 'escape') || matchOverlayKey(data, 'q') || matchOverlayKey(data, 'ctrl+c')) {
      this.dispose();
      try { this.options.close(); } catch { /* already gone */ }
      return;
    }
    const count = this.rows().length;
    if (matchOverlayKey(data, 'up')) {
      this.selected = count === 0 ? 0 : (this.selected + count - 1) % count;
      this.rerender();
      return;
    }
    if (matchOverlayKey(data, 'down')) {
      this.selected = count === 0 ? 0 : (this.selected + 1) % count;
      this.rerender();
      return;
    }
    if (matchOverlayKey(data, 'enter')) {
      const row = this.selectedRow();
      if (row) this.openDetail(row, 'result');
      return;
    }
    if (matchOverlayKey(data, 'f')) {
      const row = this.selectedRow();
      if (row) this.openDetail(row, 'feed');
      return;
    }
    if (matchOverlayKey(data, 's')) {
      const row = this.selectedRow();
      if (row) this.runStop(row);
      return;
    }
    if (matchOverlayKey(data, 'r')) {
      const row = this.selectedRow();
      if (row) this.runRetry(row);
      return;
    }
    if (matchOverlayKey(data, 'y')) {
      const row = this.selectedRow();
      if (row?.blocked && row.message_id) this.setStatus(`reply via /specialists:reply ${row.message_id} <answer>`);
      else if (row) this.setStatus('nothing waiting on you · resume via /specialists:resume <id> <prompt>');
      return;
    }
  }  render(width) {
    const safe = Math.max(20, Math.floor(width) || 80);
    const cut = (line) => fitOverlayWidth(line, safe);
    if (this.mode === 'result' || this.mode === 'feed') {
      const d = this.detail;
      const out = [fleetBandRow(`${this.mode} ${d?.id ?? ''}`.trim(), safe), ''];
      if (!d) {
        out.push(cut(DIM(this.status || 'Loading…')));
      } else {
        for (const h of d.head ?? []) out.push(cut(DIM(h)));
        if ((d.head?.length ?? 0) > 0) out.push('');
        const body = d.lines ?? [];
        const total = (d.head?.length ?? 0) + body.length;
        const maxScroll = Math.max(0, total - OVERLAY_VISIBLE_ROWS);
        const scroll = Math.min(d.scroll ?? 0, maxScroll);
        const visible = body.slice(Math.max(0, body.length - OVERLAY_VISIBLE_ROWS - scroll), body.length - scroll || body.length);
        for (const line of visible) out.push(cut(line));
        if (d.running) out.push(cut(DIM('live — new events arrive on fleet change · esc back')));
      }
      if (this.status && d) out.push(cut(DIM(this.status)));
      out.push(cut(DIM('esc back · ↑↓ scroll')));
      return out;
    }
    const rows = this.rows();
    const maxOffset = Math.max(0, rows.length - OVERLAY_VISIBLE_ROWS);
    if (this.selected < this.listScroll) this.listScroll = this.selected;
    if (this.selected >= this.listScroll + OVERLAY_VISIBLE_ROWS) this.listScroll = this.selected - OVERLAY_VISIBLE_ROWS + 1;
    this.listScroll = Math.min(this.listScroll, maxOffset);
    const out = [fleetBandRow(rows.length === 1 ? 'specialists · 1' : `specialists · ${rows.length}`, safe), ''];
    if (rows.length === 0) {
      out.push(cut(DIM('Nothing running.')));
    } else {
      const visible = rows.slice(this.listScroll, this.listScroll + OVERLAY_VISIBLE_ROWS);
      visible.forEach((row, i) => {
        const marker = this.listScroll + i === this.selected ? '→ ' : '  ';
        out.push(cut(`${marker}${row.line}`));
      });
      if (rows.length > OVERLAY_VISIBLE_ROWS) out.push(cut(DIM(`… ${rows.length - OVERLAY_VISIBLE_ROWS} more · ↑↓ move`)));
    }
    if (this.status) out.push(cut(DIM(this.status)));
    out.push(cut(DIM('enter result · f feed · s stop · r retry · y reply · esc closes')));
    return out;
  }
}

// ── Substrate issue titles (SPECIALISTS-4325) ─────────────────────────────────
//
// The overlay detail head shows the sb issue title in full. Titles come from
// the operator's own state.db over a short-lived synchronous sqlite open —
// no subprocess (VALIDATION 2 asserts on the process table; a file read opens
// no process), no writes (`PRAGMA query_only = ON`, connection closed per
// read). Path resolution mirrors the owner's rule (SUBSTRATE_DB, then the
// legacy XTRM_STATE_DB, then ~/.xtrm/state.db). Everything fails open to
// null: a missing driver, file, or row renders the issue ref as before.

/** Canonical store path. Blank env values fall through, never become a path. */
export function resolveSubstrateDbPath(env = process.env) {
  const direct = String(env?.SUBSTRATE_DB ?? '').trim();
  if (direct) return direct;
  const legacy = String(env?.XTRM_STATE_DB ?? '').trim();
  if (legacy) return legacy;
  return join(homedir(), '.xtrm', 'state.db');
}

/** `PREFIX-number` into `{ prefix, number }`, or null when not a locator. */
export function parseIssueRef(ref) {
  const m = /^([A-Za-z][A-Za-z0-9]*)-(\d{1,15})$/.exec(String(ref ?? '').trim());
  if (!m) return null;
  const number = Number(m[2]);
  if (!Number.isSafeInteger(number)) return null;
  return { prefix: m[1].toUpperCase(), number };
}

/** One indexed join over an already-open db. No-row and blank titles are
 * `null`; handle errors THROW so the caller can reopen once — catching here
 * would make the reopen dead code (the outer layer only recovers on throw). */
export function queryIssueTitle(db, prefix, number) {
  let stmt = null;
  try {
    stmt = db.prepare(
      'SELECT i.title FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.prefix = ? COLLATE NOCASE AND i.human_number = ?',
    );
    const row = stmt.get(prefix, number);
    const title = row?.title;
    return typeof title === 'string' && title.trim() ? title : null;
  } finally {
    // Unfinalized statements pin native memory until GC notices; release eagerly.
    try { stmt?.finalize?.(); } catch { /* already gone */ }
  }
}

const substrateRequire = createRequire(import.meta.url);

/** Read-only open across both drivers (`bun:sqlite` under bun, `node:sqlite`
 * otherwise). The readonly flag is the TOCTOU fix: the existsSync guard can
 * race a deletion, but a read-only open throws instead of creating an empty
 * database. `busy_timeout` mirrors the observability precedent so a transient
 * writer lock waits briefly rather than surfacing a missing title. Null when
 * no driver loads. */
export function openSubstrateDb(dbPath) {
  try {
    const bun = substrateRequire('bun:sqlite');
    if (bun?.Database) {
      const db = new bun.Database(dbPath, { readonly: true });
      db.exec('PRAGMA query_only = ON');
      db.exec('PRAGMA busy_timeout = 5000');
      return db;
    }
  } catch { /* fall through to node:sqlite */ }
  try {
    const node = substrateRequire('node:sqlite');
    if (node?.DatabaseSync) {
      const db = new node.DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA query_only = ON');
      db.exec('PRAGMA busy_timeout = 5000');
      return db;
    }
  } catch { /* no driver: fail open */ }
  return null;
}

/** Process-lifetime read-only handles, keyed by path. Opening per read is
 * out: `bun:sqlite` open/query/close retains ~190KB per cycle, linearly and
 * without plateau (measured 95MB per 500 cycles), so one handle serves every
 * read and `closeSubstrateDb` resets it. */
const substrateDbCache = new Map();

export function closeSubstrateDb(dbPath) {
  const db = substrateDbCache.get(dbPath);
  substrateDbCache.delete(dbPath);
  if (db) {
    try { db.close(); } catch { /* already gone */ }
  }
}

export function closeAllSubstrateDb() {
  for (const path of [...substrateDbCache.keys()]) closeSubstrateDb(path);
}

function getSubstrateDb(dbPath, open) {
  // Null handles are never cached: one transient open failure must not poison
  // the path for the process lifetime.
  if (!substrateDbCache.has(dbPath)) {
    let db = null;
    try {
      db = open(dbPath);
    } catch {
      db = null;
    }
    if (db) substrateDbCache.set(dbPath, db);
    return db;
  }
  return substrateDbCache.get(dbPath);
}

/** Full issue title for a locator, or null. Seams (`deps`) keep tests hermetic. */
export function readIssueTitle(ref, deps = {}) {
  try {
    const parsed = parseIssueRef(ref);
    if (!parsed) return null;
    const exists = deps.existsSync ?? existsSync;
    const dbPath = deps.dbPath ?? resolveSubstrateDbPath(deps.env ?? process.env);
    if (!exists(dbPath)) return null;
    const open = deps.openDb ?? openSubstrateDb;
    let db = getSubstrateDb(dbPath, open);
    if (!db) return null;
    try {
      return queryIssueTitle(db, parsed.prefix, parsed.number);
    } catch {
      // A broken handle (replaced file, lost lock) reopens once, then gives up.
      closeSubstrateDb(dbPath);
      db = getSubstrateDb(dbPath, open);
      if (!db) return null;
      try {
        return queryIssueTitle(db, parsed.prefix, parsed.number);
      } catch {
        closeSubstrateDb(dbPath);
        return null;
      }
    }
  } catch {
    return null;
  }
}

// ── Forensic wiring (unitAI-rrdnt.37.1) ──────────────────────────────────────
//
// Native activations must be answerable from the SAME observability.db the legacy
// runner and the MCP frontend write — no second telemetry store (PRD §73/AP). The
// MCP server wires `createActivationForensicSink(createObservabilitySqliteClient())`
// at construction; this extension does the equivalent through the lib seam. The
// canonical file is created when absent (exactly what `sp run` does), then opened
// by the same client the CLI reads, so resolution parity holds by construction.
// Null-safe: if the client cannot open (e.g. `bun:sqlite` unavailable under the
// node-based pi runtime), the host falls back to its no-op sink exactly as MCP
// does when its client is null.

export function createCoordinatorHost({ createClient, wrapSink, Host } = {}) {
  const client = createClient
    ? createClient()
    : createObservabilitySqliteClientAtPath(resolveObservabilityDbLocation(process.cwd()).dbPath);
  const HostCtor = Host ?? NativeActivationHost;
  // A null client means forensics could not open, not that nothing is listening: the
  // wake rides this sink, so the wrapper must still run over a no-op base. Returning
  // `new HostCtor()` here would make a coordinator whose observability.db failed to
  // open silently lose every escalation notification — the exact silence this bead
  // exists to remove, reappearing only in the degraded case nobody runs (rrdnt.45).
  const sink = client ? createActivationForensicSink(client) : { emit: () => {} };
  // unitAI-rrdnt.45 seam: the wake lane wraps the sink so the extension can
  // observe host emits (escalation_raised / clarification_requested) without
  // touching NativeActivationHost or this constructor's internals.
  return new HostCtor({ forensics: wrapSink ? wrapSink(sink) : sink });
}

// ── Ask observation (unitAI-rrdnt.45) ────────────────────────────────────────
//
// The coordinator's wake-up rides a seam that already exists rather than adding
// one. `native-host.ts` already emits `clarification_requested` and
// `escalation_raised` through the forensic sink on every ask, and this extension
// is what constructs that sink — so observing asks costs a wrapper here and no
// change to the host, to `InteractionTransport`, or to `NativeActivationHostDeps`.
//
// The property that matters is what this DOES NOT touch. `DeliveryState` lives in
// the transport and the wake never reaches it, so an ask stays `pending` and stays
// readable through `specialist_status` whether the wake fires, is disabled, or
// throws. Push cannot become authoritative because it has no way to say otherwise
// (PRD SS30) — that is a consequence of where the seam is, not of care at the call
// site.
//
// Timing note, measured rather than assumed: `ask-tool.ts` calls `onAsk` BEFORE
// `transport.request()`, so at notification time the ask is not yet in
// `pendingAsks()` and no `message_id` exists to carry. The wake therefore carries
// the activation identity and the question, and the coordinator reads
// `specialist_status` for the id. That keeps the durable projection as the single
// correlation authority; a message_id sourced from anywhere else would be a second
// one for the exact thing that must have only one.

/** Forensic event names that mean a child is now blocked on the coordinator. */
const ASK_EVENTS = {
  clarification_requested: 'question',
  escalation_raised: 'escalation',
};

/**
 * Forensic event names that mean a child is DONE and the coordinator was never told.
 *
 * unitAI-rrdnt.64. Only asks woke the coordinator, so a session that dispatched and waited
 * had to poll `specialist_status` to learn anything had finished — which is the operator's
 * original complaint, still live after the ask wake shipped. The `.46` Fleet widget does not
 * close it: the widget repaints for an operator watching a TUI and never wakes the model.
 *
 * `activation_settled` is deliberately ABSENT. It precedes output validation, and
 * `activation_completed` follows it on the success path — waking on both would fire twice
 * for one activation. These two are terminal and mutually exclusive.
 *
 * Admission REFUSAL is also absent, and that is correct rather than an omission: a refusal is
 * the synchronous return value of the `specialist_dispatch` call the coordinator is already
 * blocked on, so there is no asynchronous window for silence to hide in. The hole is bounded
 * to post-admission events, which is why runtime failure IS here — `activation_failed` fires
 * on a running child whose turn ended with stopReason 'error' or 'aborted', and an unattended
 * coordinator is as blind to that as to success.
 */
const TERMINAL_EVENTS = {
  activation_completed: 'completed',
  activation_failed: 'failed',
};

/**
 * Wrap a forensic sink so asks are also reported to `onAsk`, forwarding everything
 * else untouched.
 *
 * `onAsk` throwing must never reach the sink's caller: forensics are on the
 * activation's path, and a failed notification is a diagnostic loss while a failed
 * activation is a functional one. The optional members are forwarded conditionally
 * because the host tests for their presence — defining them unconditionally over a
 * sink that lacks them would silently change which forensic paths the host takes.
 */
export function createAskObserverSink(base, onAsk, onTerminal) {
  const report = (fn, payload) => {
    if (!fn) return;
    try {
      fn(payload);
    } catch {
      // A wake that throws leaves the activation exactly as it was: the ask still pending,
      // the result still readable through specialist_status. That is the degraded path, and
      // it is the same path taken when no coordinator is listening at all.
    }
  };

  const wrapped = {
    emit(event) {
      try {
        base.emit(event);
      } finally {
        const identity = {
          activationId: event.activationId,
          attemptId: event.attemptId,
          specialist: event.specialist,
          beadId: event.beadId,
          issueRef: event.beadId,
        };
        const kind = ASK_EVENTS[event.name];
        if (kind) {
          report(onAsk, {
            ...identity,
            kind,
            body: typeof event.payload?.body === 'string' ? event.payload.body : '',
          });
        }
        const outcome = TERMINAL_EVENTS[event.name];
        if (outcome) {
          report(onTerminal, {
            ...identity,
            outcome,
            error: typeof event.payload?.error === 'string' ? event.payload.error : undefined,
            output: typeof event.payload?.output === 'string' ? event.payload.output : undefined,
          });
        }
      }
    },
  };
  if (base.sessionEvent) wrapped.sessionEvent = (input) => base.sessionEvent(input);
  if (base.peerTransportEvent) wrapped.peerTransportEvent = (event) => base.peerTransportEvent(event);
  return wrapped;
}

/**
 * ── Wake/event cards ────────────────────────────────────────────────────────
 *
 * A wake is an EVENT, not a panel. Collapsed, it is ONE row that carries the event, its
 * work and the one thing worth reading — and ctrl+o opens it to the full card: whatever
 * the Specialist wrote, the one instruction the coordinator must act on, and the run
 * facts. No background, no blank lines:
 *
 *   ○ researcher:act:b38da383-b44 asked  XTRM-241  Does the bracket look right?
 *   ○ reviewer:act:b38da383-b44 escalated  XTRM-241  The current implementation cannot…
 *   ○ executor:act:b38da383-b44 finished  XTRM-241  CODEMODE TOOL: ABSENT  42s
 *   ! executor:act:b38da383-b44 failed  XTRM-241  Provider rate limit exhausted…  42s
 *
 * No 24-bit colour anywhere in this lane: the marker is untinted, the verb is the only
 * bold text, and the facts close the row in dim.
 *
 * No `[customType]` label and no background: pi's DEFAULT custom-message component paints a
 * `customMessageBg` box and a bold `[specialist_ask]` header, which is where the card look
 * came from. Registering a message renderer (see `installEventCardRenderer`) replaces that
 * component entirely, so the message renders as the lines this module produces and nothing
 * else.
 *
 * Hierarchy is typography: bold verb for state, plain Specialist name, dim+italic purpose
 * and instruction, plain foreground for anything a Specialist wrote. Purple stays scarce —
 * the rail and the live spinner only.
 */

/**
 * The coordinator instruction, verbatim.
 *
 * Literal DELIVERY CONTENT, not decoration: the coordinator model reads this string and acts
 * on it, and `details` is display-only. Styled dim + italic so it reads as secondary to a
 * human without being hidden from the model.
 */
const ASK_INSTRUCTION =
  'Call specialist_status to obtain the pending message_id, then reply with specialist_reply.';
const ESCALATION_INSTRUCTION =
  'Call specialist_status to inspect the escalation and respond through specialist_reply.';
const RESULT_INSTRUCTION = 'Call specialist_result to read the complete result.';
const FAIL_INSTRUCTION =
  'Call specialist_result for the full failure detail, then use specialist_retry if appropriate.';

/** Run cost for a settled event: elapsed • turns • tokens (each part omitted when absent). */
function costFacts(view) {
  return [
    view ? formatElapsedShort(view.elapsed_s) : null,
    formatTurnsShort(view?.turn_count) || null,
    ...(view ? [formatSpendShort(view.token_usage)].filter(Boolean) : []),
  ].filter(Boolean).join(' • ');
}

/** Attribution for a failed event: the model that produced the failure, and its effort. */
function modelFacts(view) {
  return [
    view?.resolved_model ?? null,
    view?.thinking_level ?? null,
  ].filter(Boolean).join(' · ');
}

/** Two-space indent for every line below a wake header: empty space under the dot. */
const INDENT = '  ';
const indentBody = (lines) => lines.map((line, index) => (index === 0 ? line : `${INDENT}${line}`));

/** The instruction line, railed, with the activation id that specialist_* tools take. */
function instructionLine(instruction, activationId) {
  return withRail(`${ITALIC_DIM(instruction)} ${DIM('·')} ${DIM(`activation ${activationId}`)}`);
}

/** Work reference for a wake: the event's own ref first, the view's second. */
const wakeRef = (event, view) =>
  event.issueRef ?? event.beadId ?? view?.issue_ref ?? view?.bead_id ?? '—';

/** The one fact a folded row carries: how long the run took, when the view has it. */
const elapsedFact = (view) => (view ? formatElapsedShort(view.elapsed_s) : '');

/** Bound on a folded row's tail, so the row stays one row on a normal terminal. */
const WAKE_ROW_TAIL_MAX = 60;

/**
 * The first non-blank line of a text, whitespace-collapsed and bounded: the summary a
 * folded row carries for a question, a result verdict or a failure reason.
 */
function firstLineOf(text) {
  const line = String(text ?? '')
    .split('\n')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .find((part) => part !== '');
  if (!line) return '';
  return line.length <= WAKE_ROW_TAIL_MAX ? line : `${line.slice(0, WAKE_ROW_TAIL_MAX - 1)}…`;
}

/**
 * The model-visible form of a wake card: the same text with every SGR sequence removed.
 *
 * `content` reaches the model, so it carries no styling at all; the styled variants are
 * display-only (`details.collapsedContent`, `details.expandedContent`).
 */
export function plainWake(text) {
  return String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * The wake message a blocked child produces. Exported so its shape is testable.
 *
 * Collapsed (`opts.full` unset) this is ONE row: marker, identity, bold verb, the question's
 * first line. With `{ full: true }` it is the whole card the renderer opens on ctrl+o: the
 * header, every body line and the instruction the coordinator acts on.
 *
 * `view` is the SAME `ActivationView` the tools serialise — the purpose excerpt and the work
 * id are read from it, never re-derived here. It is optional because a wake is worth
 * delivering even when the snapshot is already gone.
 */
export function formatAskWake(ask, view, opts = {}) {
  const escalated = ask.kind === 'escalation';
  // The verb names what happened: `Asked` (blocked on your reply) vs `Escalated`
  // (raised for intervention) — never the overloaded `waiting`, which core also uses
  // for idle keep-alive jobs. Escalation is not failure: it keeps the hollow marker.
  const state = escalated ? 'escalated' : 'asked';
  const headerName = `${ask.specialist}:${ask.activationId}`;
  const beadId = wakeRef(ask, view);
  if (!opts.full) {
    // Ids leave the folded row (CORE-2573 seq 8): the activation id stays on the card
    // ctrl+o opens and in the model content, never on the one-row fold.
    return withRail(wakeHeader(ask.specialist, state, beadId, firstLineOf(ask.body || '(no body)')));
  }
  return indentBody([
    withRail(wakeHeader(headerName, state, beadId)),
    // Blank body lines are dropped: the rail used to render paragraph breaks
    // as a bare gutter; unrailed, they would become blank lines, which event
    // cards never carry.
    ...String(ask.body || '(no body)').split('\n').filter((line) => line.trim() !== '').map((line) => withRail(line)),
    instructionLine(escalated ? ESCALATION_INSTRUCTION : ASK_INSTRUCTION, ask.activationId),
  ]).join('\n');
}

/**
 * The wake message a finished child produces. Exported so its shape is testable.
 *
 * Three shapes, one builder:
 * - folded (no opts) is ONE row: marker, identity, bold verb, the verdict (a completed
 *   run's first result line) or the failure reason, then the dim elapsed. A failure leads
 *   with `!`; everything else keeps the hollow marker.
 * - `{ excerpt: true }` is the model-visible card: adjudication, the bounded result
 *   excerpt, the error, the instruction and the run facts.
 * - `{ full: true }` is the display card ctrl+o opens: the same content, unclipped.
 *
 * `view` supplies elapsed/turns/spend and the failure model — all existing snapshot
 * telemetry, projected by `toActivationView`, never recomputed here.
 */
export function formatSettlementWake(done, view, opts = {}) {
  const failed = done.outcome === 'failed';
  const state = failed ? 'failed' : 'done';
  const headerName = `${done.specialist}:${done.activationId}`;
  const beadId = wakeRef(done, view);
  if (!opts.full && !opts.excerpt) {
    // Ids leave the folded row (CORE-2573 seq 8); `headerName` stays on the opened card.
    const tail = failed ? firstLineOf(done.error) : firstLineOf(opts.resultText ?? done.output);
    return withRail(wakeHeader(done.specialist, state, beadId, tail, elapsedFact(view)));
  }
  const facts = failed ? modelFacts(view) : costFacts(view);
  const body = resultLines(opts.resultText ?? done.output, opts);
  return indentBody([
    withRail(wakeHeader(headerName, state, beadId)),
    // The marker sits between the header and the body, on the line a reader passes to
    // reach the conclusion (SPECIALISTS-4280). Only cards that actually show a result
    // carry it: a card with no body has no headline to misread.
    ...(body.length > 0 ? [withRail(DIM(adjudicationLabel(beadId)))] : []),
    ...body,
    ...(failed && done.error ? [withRail(done.error)] : []),
    instructionLine(failed ? FAIL_INSTRUCTION : RESULT_INSTRUCTION, done.activationId),
    // Run metadata lives here now, dimmed, CC-statusline style — never in the header.
    ...(facts ? [withRail(DIM(facts))] : []),
  ]).join('\n');
}

/**
 * The specialist's result text, as bounded italic lines under the header.
 *
 * The model-visible card (`excerpt`) shows at most RESULT_EXCERPT_LINES lines plus a dim
 * remainder hint (ctrl+o expands); `full` shows every line of the capped text. A failed
 * card usually has no output at all, in which case this is empty.
 */
export const RESULT_EXCERPT_LINES = 3;
const RESULT_TEXT_CAP = 4000;

function resultLines(output, opts = {}) {
  const text = typeof output === 'string' ? output.slice(0, RESULT_TEXT_CAP) : '';
  if (!text.trim()) return [];
  const lines = text.replace(/\n+$/, '').split('\n').filter((line) => line.trim() !== '');
  const shown = (opts.full ? lines : lines.slice(0, RESULT_EXCERPT_LINES)).map((line) => ITALIC(line));
  const out = [...shown];
  if (!opts.full && lines.length > RESULT_EXCERPT_LINES) {
    out.push(DIM(`… +${lines.length - RESULT_EXCERPT_LINES} lines · ctrl+o expands`));
  }
  return out;
}

/**
 * The adjudication marker every rendered Specialist RESULT carries (SPECIALISTS-4280).
 *
 * A settlement card shows the specialist's OWN conclusion, and it is emitted once at wake
 * time - before any coordinator could adjudicate it. Substrate owns that adjudication
 * (journal + closure on the Issue); this surface only points at it. Stating the fact that is
 * knowable in advance - this is an unadjudicated self-report - is what stops a reader taking
 * a headline like `CODEMODE TOOL: ABSENT` for fleet truth, which is exactly what happened on
 * SPECIALISTS-4278. No Substrate read is involved and no verdict is inferred, so the marker
 * is never wrong and never goes stale; the card never has to know its own future.
 */
export function adjudicationLabel(issueRef) {
  // '—' is the card's own "no Issue ref" placeholder: it names no record to check, so it
  // must not be printed as if it were one.
  const record = typeof issueRef === 'string' && issueRef !== '' && issueRef !== '—' ? issueRef : 'the Issue';
  return `unadjudicated self-report · not verified · adjudication: ${record} journal/closure`;
}

/**
 * Wrap one already-railed line so the rail repeats on every VISUAL line.
 *
 * Without wrapping a long instruction overflows the terminal width. pi-tui's
 * ANSI-aware wrapper does the work; when it is unavailable (unit tests, a
 * non-TUI runtime) the line is emitted as-is.
 */
export function wrapRailedLine(line, width, wrap = null) {
  const text = String(line ?? '');
  const budget = Math.floor(width) - 2;
  if (!wrap || !Number.isFinite(budget) || budget < 8) return [text];
  const pieces = wrap(text, budget);
  return Array.isArray(pieces) && pieces.length > 0 ? pieces : [text];
}

/**
 * A message renderer that renders ONLY this module's lines — no `[customType]` label and no
 * `customMessageBg` box. Returning a component makes pi skip its default card entirely.
 */
export function makeEventCardRenderer(getWrap) {
  return (message, renderCtx = {}) => {
    // ctrl+o toggles _expanded on the CustomMessageComponent, which re-invokes
    // this renderer with the flag. A wake card embeds its folded one-row variant in
    // details.collapsedContent and its full variant in details.expandedContent; cards
    // that carry neither render their own content.
    const expanded = renderCtx?.expanded === true && typeof message?.details?.expandedContent === 'string';
    const collapsed = typeof message?.details?.collapsedContent === 'string'
      ? message.details.collapsedContent
      : (typeof message?.content === 'string' ? message.content : '');
    const content = expanded ? message.details.expandedContent : collapsed;
    return {
      dispose: () => {},
      invalidate: () => {},
      render: (width) => String(content)
        .split('\n')
        .flatMap((line) => wrapRailedLine(line, Number(width) || 80, getWrap())),
    };
  };
}

/**
 * ANSI-aware wrapper for {@link makeEventCardRenderer}, resolved once at runtime.
 *
 * pi-tui is not a dependency of this extension (it ships with pi), so the import is
 * optional and its failure is silent: an unwrapped card is still a correct card.
 */
let wrapTextWithAnsi = null;
export function installEventCardRenderer(pi, customType) {
  if (typeof pi.registerMessageRenderer !== 'function') return;
  if (!wrapTextWithAnsi) {
    import('@earendil-works/pi-tui')
      .then((mod) => { if (typeof mod.wrapTextWithAnsi === 'function') wrapTextWithAnsi = mod.wrapTextWithAnsi; })
      .catch(() => { /* unwrapped fallback */ });
  }
  pi.registerMessageRenderer(customType, makeEventCardRenderer(() => wrapTextWithAnsi));
}

// ── Result projection ────────────────────────────────────────────────────────
//
// There is no Pi-surface result projection any more. This file used to carry its
// own `toResultView`, and it drifted from the shared one on `configured_model`,
// `requested_model` and the `output ?? null` fallback — so a Pi coordinator and a
// Claude coordinator described the same settled activation differently. Two
// functions describing one thing is one description too many; `toActivationResultView`
// is imported from the shared frontend module for the same reason `toActivationView`
// and `toPendingAskView` already were (unitAI-kv8ac).

function withIssuePair(view, fallback) {
  if (!view || typeof view !== 'object') return view;
  const workRef = view.issue_ref ?? view.bead_id ?? fallback;
  if (workRef == null) return view;
  if (view.bead_id === workRef && view.issue_ref === workRef) return view;
  return { ...view, bead_id: workRef, issue_ref: workRef };
}

/**
 * Attach a settled result to a shared view when one is available.
 * Additive-only over the MCP vocabulary: never mutates the shared projection.
 * Compact rows carry only the result STATUS (drill-down under `full`); full
 * rows carry the whole validated result, as before.
 */
function withResult(view, result, full = false) {
  const paired = withIssuePair(view, result?.issueRef);
  if (!result) return paired;
  if (full) {
    const resultView = toActivationResultView(result);
    const workRef = resultView.issue_ref ?? resultView.bead_id ?? result.issueRef;
    const pairedResult = workRef != null ? { ...resultView, bead_id: workRef, issue_ref: workRef } : resultView;
    return { ...paired, result: pairedResult };
  }
  return { ...paired, result_status: result.status ?? 'settled' };
}

/** Permission tiers that mutate the workspace (mirrors native-host.ts line 57). */
const WRITE_TIERS = new Set(['MEDIUM', 'HIGH']);

/**
 * The SAME admission checks the host runs (unitAI-rrdnt.49): model chain,
 * resolved tool contract, and preflight. A specialist whose checks pass is
 * dispatchable on the native runtime; `reason` explains the rest.
 */
export async function dispatchability(spec) {
  const execution = spec.specialist.execution;
  const tier = execution.permission_required ?? 'READ_ONLY';
  const modelChain = resolveModelChain(execution);
  if (modelChain.length === 0) {
    return { dispatchable: false, reason: 'no configured model — pass model_override at dispatch' };
  }
  // SPECIALISTS-4349 (mirrors SPECIALISTS-57 in the MCP surface,
  // src/tools/specialist/specialist_list.tool.ts:66-83): this listing must resolve the contract
  // from the SAME inputs the host does, and that includes the definition's OWN extension
  // selection. Without it, a definition that turns an extension OFF
  // (`execution.extensions.gitnexus = false`) was reported here as undispatchable on exactly
  // the hosts where the deny is active: the catalog's hard deny removes grep/find/ls, preflight
  // fails, and `dispatchable: false` is published for a Specialist the runtime would admit.
  const extensionSelection = resolveExecutionExtensionSelection(execution.extensions);
  let toolContract;
  try {
    toolContract = resolveRuntimeToolContract({
      level: tier,
      specialistName: spec.specialist.metadata.name,
      specialistPermissions: spec.specialist.permissions,
      excludeExtensions: extensionSelection.excludeExtensions,
      extensionSources: extensionSelection.extensionSources,
      cwd: process.cwd(),
    });
  } catch (error) {
    // Same shape as the MCP mirror: a contract that cannot be resolved is a per-row verdict,
    // not a listing failure.
    return { dispatchable: false, reason: error instanceof Error ? error.message : String(error) };
  }
  if (!toolContract || toolContract.toolsList.length === 0) {
    return { dispatchable: false, reason: 'empty tool contract for tier' };
  }
  try {
    validateBeforeRun(spec, tier, toolContract);
  } catch (error) {
    return { dispatchable: false, reason: error instanceof Error ? error.message : String(error) };
  }
  return { dispatchable: true };
}

/** Scope/layer provenance of a resolved specialist (repo + user overrides). */
/**
 * First sentence or 120 characters of a refusal reason, whichever is shorter.
 *
 * Compact mode is for scanning. A reader deciding WHICH specialist to use needs to know that
 * one is unavailable and roughly why; the full text is one `name=` call away.
 */
function shortReason(reason) {
  const text = String(reason ?? '').trim();
  if (!text) return text;
  const firstSentence = text.split(/(?<=[.!?])\s/)[0];
  const chosen = firstSentence.length > 0 && firstSentence.length <= 120 ? firstSentence : text;
  return chosen.length <= 120 ? chosen : `${chosen.slice(0, 117)}...`;
}

/**
 * Every listing answer ends with this.
 *
 * A coordinator that reads a registry listing is deciding how to delegate, and that is the
 * exact moment it might reach for the CLI. It must not: the `sp` CLI is deferred while this
 * extension is what runs Specialists, and a shelled run has no Fleet entry, no ask channel,
 * no workspace lease and no native forensics (unitAI-rrdnt.63).
 */
const NATIVE_ONLY_NOTE = 'Dispatch through specialist_dispatch. Do not shell out to the specialists CLI.';

/**
 * Chain-reference suggestion (SPECIALISTS-4364): the one informational line appended
 * to a successful specialist_dispatch result. Names the SPECIALISTS-4363 reference
 * and asks the coordinator to choose the next step by scrutiny and its own judgment;
 * never names a role, never denies/rewrites/delays. The byte-identical sentence lives
 * in plugins/specialists/scripts/chain-suggest.mjs (Claude PostToolUse); the parity
 * test pins the two copies equal because descriptions.ts (SPECIALISTS-4342) is outside
 * this Issue's scope, so no shared module carries it yet.
 */
const CHAIN_REFERENCE_SUGGESTION =
  'Chain reference: the using-specialists skill, references/chain-recipes.md \u2014 read it and choose the next step by scrutiny and your own judgment.';

function specialistSummaryView(summary) {
  return {
    name: summary.name,
    category: summary.category,
    description: summary.description,
    scope: summary.scope,
    source: summary.source,
    version: summary.version,
    permission_required: summary.permission_required,
    ...(summary.lease_waiver ? { lease_waiver: true } : {}),
  };
}

// Build identity (unitAI-rrdnt.55): which dist artifact this session loaded vs what
// is on disk now. The static dist import below is what keeps one session on one
// gate, so staleness is structural — the only fix is making it visible. The loaded
// id is hashed once at extension load; the on-disk id is re-read on every outcome
// (a sub-millisecond hash of one file, never a re-import).
const DIST_LIB_PATH = fileURLToPath(new URL('../../../dist/lib.js', import.meta.url));
const LOADED_BUILD_ID = readBuildId(DIST_LIB_PATH);

/**
 * Attach the loaded-vs-on-disk build identity to an outcome payload. Exported
 * (pure given explicit ids) for tests; the live path always uses the load-time
 * id and a fresh on-disk read.
 */
export function annexBuildIdentity(
  payload,
  loadedId = LOADED_BUILD_ID,
  onDiskId = readBuildId(DIST_LIB_PATH),
) {
  // SPECIALISTS-2: the same comparison that renders the build line decides whether
  // staleness outranks the refusal's own reason. A stale runtime used to answer every
  // dispatch with a work-store refusal telling the operator to install a package that
  // was already installed, while this very payload carried the staleness line.
  return {
    ...supersedeStaleRefusal(payload, isBuildStale(loadedId, onDiskId), describeBuildIdentity(loadedId, onDiskId)),
    build: describeBuildIdentity(loadedId, onDiskId),
  };
}

/** Render an inline-contract gate refusal through the shared renderer. */
function inlineRejectionResult(reason, missing, note, fix) {
  const onDiskId = readBuildId(DIST_LIB_PATH);
  const build = describeBuildIdentity(LOADED_BUILD_ID, onDiskId);
  const out = renderRejection(
    {
      reason,
      ...(missing?.length ? { missing } : {}),
      ...(fix ? { fix } : {}),
    },
    build,
    isBuildStale(LOADED_BUILD_ID, onDiskId),
  );
  return {
    ...out,
    ...(note ? { note } : {}),
  };
}

/** Render a host-thrown `DispatchRejectedError` through the shared renderer. */
function rejectionResult(error) {
  const onDiskId = readBuildId(DIST_LIB_PATH);
  const build = describeBuildIdentity(LOADED_BUILD_ID, onDiskId);
  return renderRejection(
    {
      reason: error.message,
      detail: error.detail,
      ...(error.detail?.missing?.length ? { missing: error.detail.missing } : {}),
    },
    build,
    isBuildStale(LOADED_BUILD_ID, onDiskId),
  );
}

// ── Result shapes (pi 0.99 tool exposure) ─────────────────────────────────────
//
// Every specialist_* result is built by ONE helper so its two channels cannot
// drift: `content[].text` is the model-facing JSON the coordinator JSON.parses,
// and `structuredContent` is the object a codemode script receives. pi resolves a
// call to `structuredContent` when the tool declares `outputSchema` — error
// results included — and to the text when it does not (docs/extensions.md, "Tool
// exposure"). Before 0.99 the eight tools returned text only, so a script
// calling `specialist_status({full:true})` received a JSON STRING.
//
// The schemas MIRROR the shared projections in src/tools/specialist/
// activation.tool.ts — the exact shapes `toActivationView`,
// `toActivationCompactView`, `toPendingAskView`, `toPendingAskCompactView` and
// `toActivationResultView` emit — plus the envelope each tool wraps them in. They
// are metadata for the tool listing: pi reads `structuredContent` and never
// validates it against the schema, so a stale schema misleads a script author
// rather than failing a call. What must not drift is the DATA, and that is
// enforced by test (structuredContent deep-equals JSON.parse(content[0].text)),
// not by this file.

const TokenUsage = Type.Object({
  input_tokens: Type.Optional(Type.Number()),
  output_tokens: Type.Optional(Type.Number()),
  cache_creation_tokens: Type.Optional(Type.Number()),
  cache_read_tokens: Type.Optional(Type.Number()),
  cache_write_1h_tokens: Type.Optional(Type.Number()),
  reasoning_tokens: Type.Optional(Type.Number()),
  tool_tokens: Type.Optional(Type.Number()),
  total_tokens: Type.Optional(Type.Number()),
  usage_source: Type.Optional(Type.String()),
  total_tokens_source: Type.Optional(Type.String()),
  // Provider-reported cost and the verbatim provider usage block. Declared open:
  // their inner shape is pi's, not this file's, and nothing here reads them.
  cost: Type.Optional(Type.Unknown()),
  pi_usage: Type.Optional(Type.Unknown()),
});

/** `ActivationResultView` — the settled result a `full:true` Fleet row carries. */
const ActivationResult = Type.Object({
  activation_id: Type.String(),
  participant_id: Type.String(),
  attempt_id: Type.String(),
  bead_id: Type.String(),
  issue_id: Type.String(),
  issue_ref: Type.String(),
  issue_revision: Type.Number(),
  contract_hash: Type.String(),
  execution_binding_id: Type.String(),
  status: Type.String(),
  output: Type.Unknown(),
  validation: Type.Object({
    valid: Type.Boolean(),
    schema: Type.Optional(Type.String()),
    errors: Type.Optional(Type.Array(Type.String())),
  }),
  pi_session_id: Type.Optional(Type.String()),
  configured_model: Type.Optional(Type.String()),
  requested_model: Type.Optional(Type.String()),
  resolved_model: Type.String(),
  model_override: Type.Boolean(),
  thinking_level: Type.Optional(Type.String()),
  thinking_override: Type.Boolean(),
  fallback_used: Type.Boolean(),
  completed_at: Type.Number(),
});

/** `ActivationView` — what `full:true` projects. */
const ActivationFull = Type.Object({
  activation_id: Type.String(),
  participant_id: Type.String(),
  attempt_id: Type.String(),
  specialist: Type.String(),
  bead_id: Type.String(),
  issue_id: Type.String(),
  issue_ref: Type.String(),
  issue_revision: Type.Number(),
  contract_hash: Type.String(),
  execution_binding_id: Type.String(),
  state: Type.String(),
  access: Type.String(),
  worktree_path: Type.String(),
  branch: Type.Optional(Type.String()),
  pi_session_id: Type.Optional(Type.String()),
  requested_model: Type.Optional(Type.String()),
  resolved_model: Type.String(),
  model_override: Type.Boolean(),
  thinking_override: Type.Boolean(),
  elapsed_s: Type.Number(),
  token_usage: Type.Optional(TokenUsage),
  turn_count: Type.Optional(Type.Number()),
  thinking_level: Type.Optional(Type.String()),
  purpose: Type.Optional(Type.String()),
  last_activity_at: Type.Number(),
  tool_contract_notes: Type.Optional(Type.Array(Type.String())),
  config_notes: Type.Optional(Type.Array(Type.String())),
  // Attached by `withResult` on a `full:true` Fleet row, never by the view itself.
  result: Type.Optional(ActivationResult),
});

/** `ActivationCompactView` — the default projection. */
const ActivationCompact = Type.Object({
  activation_id: Type.String(),
  specialist: Type.String(),
  bead_id: Type.String(),
  issue_ref: Type.Optional(Type.String()),
  state: Type.String(),
  access: Type.String(),
  resolved_model: Type.String(),
  thinking_level: Type.Optional(Type.String()),
  elapsed_s: Type.Number(),
  turn_count: Type.Optional(Type.Number()),
  token_usage: Type.Optional(TokenUsage),
  purpose: Type.Optional(Type.String()),
  result_status: Type.Optional(Type.String()),
});

/**
 * One Fleet row. Which projection it is depends on the `full` argument, so the
 * row is a union of the two and a script must read the fields both carry
 * (activation_id, specialist, state) rather than assume either.
 */
const ActivationRow = Type.Union([ActivationFull, ActivationCompact]);

const PendingAskFull = Type.Object({
  message_id: Type.String(),
  kind: Type.String(),
  activation_id: Type.String(),
  attempt_id: Type.String(),
  from: Type.String(),
  to: Type.String(),
  body: Type.String(),
  delivery: Type.String(),
  asked_at: Type.Number(),
});

const PendingAskCompact = Type.Object({
  message_id: Type.String(),
  kind: Type.String(),
  activation_id: Type.String(),
  from: Type.String(),
  body: Type.String(),
  asked_at: Type.Number(),
});

const PendingAskRow = Type.Union([PendingAskFull, PendingAskCompact]);

/**
 * The envelope dispatch/resume/retry/steer wrap a projection in.
 *
 * Every field is optional but `status` because the projection itself is
 * conditional: the one field a caller may rely on unconditionally is `status`.
 * `previous_attempt_id` is resume/retry/steer; the `created_*` and
 * `step_contract` fields appear only when an inline contract created the Issue.
 */
const Envelope = Type.Object({
  status: Type.String(),
  chain_reference: Type.Optional(Type.String()),
  activation_id: Type.Optional(Type.String()),
  specialist: Type.Optional(Type.String()),
  state: Type.Optional(Type.String()),
  access: Type.Optional(Type.String()),
  resolved_model: Type.Optional(Type.String()),
  elapsed_s: Type.Optional(Type.Number()),
  turn_count: Type.Optional(Type.Number()),
  thinking_level: Type.Optional(Type.String()),
  purpose: Type.Optional(Type.String()),
  token_usage: Type.Optional(TokenUsage),
  result_status: Type.Optional(Type.String()),
  message_id: Type.Optional(Type.String()),
  in_reply_to: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  attempt_id: Type.Optional(Type.String()),
  previous_attempt_id: Type.Optional(Type.String()),
  bead_id: Type.Optional(Type.String()),
  issue_ref: Type.Optional(Type.String()),
  created_issue_ref: Type.Optional(Type.String()),
  created_bead_id: Type.Optional(Type.String()),
  created_issue_note: Type.Optional(Type.String()),
  created_bead_note: Type.Optional(Type.String()),
  step_contract: Type.Optional(Type.Object({
    root_work_ref: Type.String(),
    inputs: Type.Number(),
    outputs: Type.Number(),
  })),
  // SPECIALISTS-4545: how a pr-reviewer dispatch was served by the PR family — started, resumed
  // with a new head as a delta review, or forced fresh. Absent for an ordinary dispatch.
  review: Type.Optional(Type.Object({
    mode: Type.Optional(Type.String()),
    family_key: Type.Optional(Type.String()),
    pr: Type.Optional(Type.String()),
    head: Type.Optional(Type.String()),
    previous_head: Type.Optional(Type.String()),
    previous_activation_id: Type.Optional(Type.String()),
    previous_state: Type.Optional(Type.String()),
  })),
  // Refusal fields. `rejected` is a gate refusal (a refused contract, an
  // unreclaimable lease); `error` is "no such activation / no such message_id".
  reason: Type.Optional(Type.String()),
  detail: Type.Optional(Type.Unknown()),
  error: Type.Optional(Type.String()),
  missing: Type.Optional(Type.Array(Type.String())),
  note: Type.Optional(Type.String()),
  build: Type.Optional(Type.String()),
});

const Fleet = Type.Object({
  activations: Type.Array(ActivationRow),
  pending_asks: Type.Array(PendingAskRow),
  build: Type.Optional(Type.String()),
  // Canonical display (SPECIALISTS-4365): the runtime-computed header plus one
  // entry per activation. Optional — payloads from older runtimes omit it and
  // every renderer falls back to its local formatters then.
  display: Type.Optional(Type.Object({
    header: Type.Optional(Type.String()),
    activations: Type.Optional(Type.Array(Type.Object({
      activation_id: Type.String(),
      marker: Type.Optional(Type.String()),
      metrics: Type.Optional(Type.String()),
      work: Type.Optional(Type.String()),
    })) ),
  })),
});

const SpecialistRow = Type.Object({
  name: Type.String(),
  tier: Type.Optional(Type.String()),
  access: Type.Optional(Type.String()),
  permission_required: Type.Optional(Type.String()),
  category: Type.Optional(Type.String()),
  // ALWAYS present, even when true: absence would read as "dispatchable", which
  // is indistinguishable from the field going missing through a bug.
  dispatchable: Type.Optional(Type.Boolean()),
  reason: Type.Optional(Type.String()),
});

const Registry = Type.Object({
  // `specialists` is the list, the `detail:"full"` array, or a single row when
  // `name=` matched; `specialist` carries that single row. `count`/`undispatchable`
  // come with the compact list only.
  specialists: Type.Optional(Type.Array(SpecialistRow)),
  specialist: Type.Optional(SpecialistRow),
  count: Type.Optional(Type.Number()),
  undispatchable: Type.Optional(Type.Number()),
  detail: Type.Optional(Type.String()),
  known: Type.Optional(Type.Array(Type.String())),
  error: Type.Optional(Type.String()),
  note: Type.Optional(Type.String()),
});

/** One activated specialist's complete settled result, or its not-settled guidance. */
const Result = Type.Object({
  activation_id: Type.Optional(Type.String()),
  specialist: Type.Optional(Type.String()),
  bead_id: Type.Optional(Type.String()),
  issue_ref: Type.Optional(Type.String()),
  status: Type.Optional(Type.String()),
  output: Type.Optional(Type.Unknown()),
  validation: Type.Optional(Type.Object({
    valid: Type.Optional(Type.Boolean()),
    schema: Type.Optional(Type.String()),
    errors: Type.Optional(Type.Array(Type.String())),
  })),
  resolved_model: Type.Optional(Type.String()),
  completed_at: Type.Optional(Type.Number()),
  source: Type.Optional(Type.String()),
  // Not-settled guidance and structured errors share this schema object.
  state: Type.Optional(Type.String()),
  next: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
  candidates: Type.Optional(Type.Array(Type.String())),
});

/** `specialist_feed` — the event lines for one activation, or a structured refusal. */
const Feed = Type.Object({
  activation_id: Type.Optional(Type.String()),
  view: Type.Optional(Type.String()),
  events: Type.Optional(Type.Array(Type.String())),
  last_seq: Type.Optional(Type.Number()),
  total: Type.Optional(Type.Number()),
  truncated: Type.Optional(Type.Boolean()),
  // Structured errors share this schema object.
  status: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
  candidates: Type.Optional(Type.Array(Type.String())),
});

/**
 * `outputSchema` per registered tool, by tool name. One map, referenced by every
 * `pi.registerTool` call below: a tool cannot declare a schema this map lacks,
 * and the test asserts the two sets are equal.
 */
export const TOOL_OUTPUT_SCHEMAS = {
  specialist_dispatch: Envelope,
  specialist_status: Fleet,
  specialist_result: Result,
  specialist_feed: Feed,
  specialist_reply: Envelope,
  specialist_resume: Envelope,
  specialist_retry: Envelope,
  specialist_steer: Envelope,
  specialist_stop_activation: Envelope,
  specialist_list: Registry,
  // SPECIALISTS-4275: list/reconcile returns the reconcile payload verbatim.
  specialist_lease_reconcile: Type.Object({
    uncertain_workspaces: Type.Optional(Type.Array(Type.Unknown(), {
      description: 'action=list: uncertain leases with the outcomes permitted for each.',
    })),
    applied: Type.Optional(Type.Boolean({ description: 'action=reconcile: whether the decision was applied.' })),
    outcome: Type.Optional(Type.String({ description: 'action=reconcile: the recorded outcome.' })),
    refusal_reason: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    status: Type.Optional(Type.String()),
    error: Type.Optional(Type.String()),
  }),
};

/** The namespace every tool belongs to, so codemode lists them under one heading. */
const TOOL_NAMESPACE = { name: 'specialists', description: 'Dispatch and supervise XTRM Specialists on the in-process native activation host.' };

/**
 * A payload that reports a failure rather than an outcome.
 *
 * One predicate, not eight decisions: a refused dispatch, an unknown activation,
 * a message_id nobody is waiting on, and a lease the host can no longer reacquire
 * are all failures, and all of them used to reach the model as SUCCESSFUL tool
 * results carrying a `status` field — so a coordinator model reading only the
 * tool's success saw a refusal as an outcome. `specialist_list` names its
 * failures with an `error` key and no `status`, which is why both are checked.
 */
const isFailurePayload = (payload) =>
  payload?.status === 'error'
  || payload?.status === 'rejected'
  || typeof payload?.error === 'string';

/**
 * Wrap a payload into the pi AgentToolResult shape.
 *
 * `structuredContent` is the SAME object `JSON.stringify` renders, which is what
 * keeps the model-facing text and the script-facing value from drifting. A
 * failure carries `isError: true` rather than throwing, so the model sees an error
 * AND a script still receives the refusal data — the pattern pi's own MCP adapter
 * uses (docs/extensions.md: "return the result with `isError: true` instead of
 * throwing"). Throwing would lose the structured refusal, which is the payload
 * that tells the coordinator what to fix.
 */
function resultOf(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...(isFailurePayload(payload) ? { isError: true } : {}),
    details: {},
  };
}

// ── Human-readable tool-result views (unitAI-55yjs) ──────────────────────────
//
// Every specialist_* tool result carries byte-identical machine JSON in
// content[].text (the coordinator JSON.parses it) and the same object again in
// structuredContent (a codemode script reads it); renderResult only changes what
// the operator SEES. Each summary below reads ONLY fields the tools already emit
// — never forensic internals. Unknown shapes fall back to the raw JSON lines, and
// the expanded view always appends the full JSON underneath.
function summarizePayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (Array.isArray(payload.activations)) {
    const lines = [`Fleet: ${payload.activations.length} activation(s), ${(payload.pending_asks ?? []).length} pending ask(s)`];
    for (const a of payload.activations) {
      lines.push(`- ${a.specialist ?? '?'} on ${a.issue_ref ?? a.bead_id ?? '?'} — ${a.state ?? '?'} (${a.activation_id ?? '?'})${a.resolved_model ? ` [${a.resolved_model}]` : ''}${a.result ? ` → ${a.result.status ?? 'settled'}` : ''}`);
    }
    for (const ask of payload.pending_asks ?? []) {
      lines.push(`? ${ask.kind ?? 'ask'} from ${ask.activation_id ?? '?'} (${ask.message_id ?? '?'}): ${(ask.body ?? '').split('\n')[0]}`);
    }
    return lines;
  }
  if (Array.isArray(payload.specialists)) {
    const rows = payload.specialists;
    const und = rows.filter((r) => r.dispatchable === false).length;
    const lines = [`Registry: ${payload.count ?? rows.length} specialist(s)${und ? `, ${und} undispatchable` : ''}`];
    for (const r of rows) {
      lines.push(`- ${r.name ?? '?'} [${r.tier ?? r.permission_required ?? '?'}]${r.category ? ` (${r.category})` : ''}${r.lease_waiver ? ' [lease:waived]' : ''}${r.dispatchable === false ? ` — not dispatchable: ${r.reason ?? 'unknown reason'}` : ''}`);
    }
    return lines;
  }
  if (payload.specialist && typeof payload.specialist === 'object') {
    const s = payload.specialist;
    return [`${s.name ?? '?'} [${s.permission_required ?? s.tier ?? '?'}]${s.category ? ` (${s.category})` : ''}${s.lease_waiver ? ' [lease:waived]' : ''}${s.dispatchable === false ? ` — not dispatchable: ${s.reason ?? 'unknown reason'}` : ''}`];
  }
  // specialist_result: a settled result (has `source`) or not-settled guidance (has `next`).
  if (typeof payload.activation_id === 'string' && typeof payload.source === 'string') {
    const text = typeof payload.output === 'string' ? payload.output : '';
    const lines = [`Result · ${payload.specialist ?? '?'} · ${payload.issue_ref ?? payload.bead_id ?? payload.activation_id} · ${payload.status ?? '?'} (${payload.source})${payload.resolved_model ? ` [${payload.resolved_model}]` : ''}`];
    if (text.trim()) {
      lines.push(...text.trim().split('\n').slice(0, RESULT_EXCERPT_LINES).map((l) => `  ${l.trim()}`));
    }
    return lines;
  }
  if (typeof payload.activation_id === 'string' && typeof payload.state === 'string' && typeof payload.next === 'string') {
    return [`${payload.activation_id} not settled — ${payload.state} → ${payload.next}`];
  }
  // specialist_feed: the event lines for one activation (machine JSON identical
  // to the MCP tool; `events` are the output lines the constraint covers).
  // Claude row shape: 'N of M events · last #seq' — the truncation count and the
  // follow cursor travel in the header, not in a trailing hint line.
  if (typeof payload.activation_id === 'string' && Array.isArray(payload.events)) {
    const head = payload.truncated === true
      ? `${payload.events.length} of ${payload.total ?? '?'} events · last #${payload.last_seq ?? '?'}`
      : `${payload.events.length} line(s)`;
    const lines = [`Feed · ${payload.activation_id} · ${payload.view ?? 'terminal'} · ${head}`];
    for (const event of payload.events) lines.push(`  ${String(event).trim()}`);
    return lines;
  }
  switch (payload.status) {
    case 'dispatched':
      return [
        `Dispatched ${payload.specialist ?? '?'} on ${payload.issue_ref ?? payload.bead_id ?? '?'} — ${payload.state ?? 'started'} as ${payload.activation_id ?? '?'}` +
        `${payload.resolved_model ? ` [${payload.resolved_model}]` : ''}` +
        `${payload.created_issue_ref ? ` (created Issue ${payload.created_issue_ref})` : payload.created_bead_id ? ` (created Issue ${payload.created_bead_id})` : ''}`,
      ];
    case 'answered':
      return [`Answered ${payload.message_id ?? '?'} for ${payload.activation_id ?? '?'}`];
    case 'resumed':
      return [`Resumed ${payload.activation_id ?? '?'} (${payload.specialist ?? '?'}) — attempt ${payload.previous_attempt_id ?? '?'} → ${payload.attempt_id ?? '?'}`];
    case 'retried':
      return [`Retried ${payload.activation_id ?? '?'} (${payload.specialist ?? '?'}) — attempt ${payload.previous_attempt_id ?? '?'} → ${payload.attempt_id ?? '?'}`];
    case 'stopped':
      return [`Stopped ${payload.activation_id ?? '?'}`];
    case 'rejected':
      return [`Rejected: ${payload.reason ?? 'no reason given'}${payload.missing?.length ? ` (missing: ${payload.missing.join(', ')})` : ''}`];
    case 'error':
      return [`Error: ${payload.error ?? 'unknown error'}`];
    default:
      return null;
  }
}

/** Build a renderResult that shows the human summary, with full JSON on expand. */
function humanResultOf() {
  return (result, { expanded } = {}) => {
    // Recomputed per render call: pi re-invokes render() as its own state
    // changes, so closing over first-call lines could go stale.
    const render = () => {
      const raw = (result?.content ?? []).find((c) => c?.type === 'text')?.text ?? '';
      let payload = null;
      try { payload = JSON.parse(raw); } catch { /* fall through to raw lines */ }
      const summary = payload ? summarizePayload(payload) : null;
      const lines = summary ?? (raw ? raw.split('\n') : ['(empty result)']);
      const body = summary && expanded ? [...summary, '', ...raw.split('\n')] : lines;
      return body;
    };
    // pi wraps every tool renderer in a MouseRegion and walks invalidate()
    // on theme/resume; a missing method kills the session (unitAI-q02sz).
    // Every custom renderer object in this file must expose it.
    return { dispose: () => {}, invalidate: () => {}, render };
  };
}

/** Build a renderCall one-liner naming the tool and its key argument. */
function humanCallOf(describe) {
  return (args) => {
    const line = describe(args ?? {});
    // invalidate() required: see humanResultOf (unitAI-q02sz).
    return { dispose: () => {}, invalidate: () => {}, render: () => [line] };
  };
}

// ── Extension factory ────────────────────────────────────────────────────────

/**
 * @param {import('@earendil-works/pi-coding-agent').ExtensionAPI} pi
 * @param {{ createHost?: () => NativeActivationHost, openObservability?: () => import('../../../dist/lib.js').ObservabilitySqliteClient | null, env?: NodeJS.ProcessEnv }} [options] — test seams;
 *   when omitted, one process-lifetime host is created on first tool use. `env` defaults to
 *   `process.env`; it is the source of this process's own dispatcher identity (SPECIALISTS-4503).
 */
export default function nativeSpecialistsExtension(pi, options = {}) {
  // Detail-refresh refs, assigned where the fleet state lives below. The wake
  // lane is defined before the fleet state in this file; the refs let the wakes
  // refresh the selected detail without reordering either block.
  // NOTE (SPECIALISTS-4264 review): this file currently declares `const wake` /
  // `const wakeSettled` BEFORE this point while the fleet state (incl. these
  // refs) is declared AFTER — reading the refs at wake time is safe (they are
  // assigned by the time any child can settle), but a future reorder should
  // keep the refs above both lanes.
  const fleetDetailRef = { current: null };
  const refreshFleetDetailRef = { current: async () => {} };
  // In-process boundary, installed at LOAD — not at first dispatch. This extension
  // runs inside the coordinator's Pi process, whose TUI a raw stderr line paints
  // over (the line lands between the chat and the editor and the differential
  // renderer leaves it stranded there). The runtime's default sink is stderr
  // (CLI behaviour), and the host constructor is the only other install site —
  // but `specialist_list` builds a SpecialistLoader without ever constructing
  // the host, so its claude_bridge shadow warnings reached stderr verbatim.
  // Installing here, before any tool handler exists, closes the whole class.
  // The injected-host test seam skips this: a fake host must keep the stderr
  // sink its assertions spy on, exactly as a fake-host dispatch does today.
  if (!options.createHost) {
    try { installRuntimeDiagnosticsFileSink(process.cwd()); } catch { /* a diagnostics install must never block extension load */ }
  }
  // PRD acceptance U: advise the coordinator when a Specialist holds the workspace it is
  // writing. Never blocks (the coordinator is fully waived); see installCoordinatorFence.
  installCoordinatorFence(pi, options);

  // Wake messages render as this module's lines and nothing else: pi's default custom-message
  // component paints a `customMessageBg` box and a bold `[specialist_ask]` header, which is
  // exactly the card/panel look the event surface must not have. Guarded — an older pi without
  // registerMessageRenderer keeps the default rendering and every semantic below.
  installEventCardRenderer(pi, 'specialist_ask');
  installEventCardRenderer(pi, 'specialist_settled');

  // The wake exists so that an operator who does nothing still learns a child is
  // blocked. The flag turns it off so the DEGRADED path is reproducible on demand:
  // the case worth regression-testing is not that a notification fires, it is that
  // an ask with no notification is still readable and still not marked delivered.
  pi.registerFlag('no-specialist-wake', {
    type: 'boolean',
    default: false,
    description:
      'Do not wake this coordinator when a Specialist asks, escalates, finishes or fails. ' +
      'Everything stays readable through specialist_status; only the notification is ' +
      'suppressed. With this set you must poll to learn any of it.',
  });

  /**
   * Wake the coordinator for one blocked child.
   *
   * `followUp` rather than `steer`: a question delivered between a tool call and
   * its result splits a turn the coordinator is in the middle of, and the child is
   * blocked either way — waiting for the current turn's tool calls to finish costs
   * the child nothing and costs the coordinator its train of thought otherwise.
   * `triggerTurn` is what makes an IDLE coordinator act, which is the whole bug:
   * without it a dispatched-then-waiting coordinator sees the message only when the
   * operator next types, which is the polling they were already doing.
   */
  /**
   * Wake the coordinator when a child FINISHES (unitAI-rrdnt.64).
   *
   * Always, rather than batched or only-when-idle. Each activation terminates exactly once,
   * so the volume is bounded by dispatches the coordinator itself made — and a coordinator
   * that dispatched something is the one participant that wants to know it is done. Batching
   * would trade the defect being fixed for a smaller version of itself.
   */
  const wakeSettled = (done) => {
    if (pi.getFlag('no-specialist-wake') === true) return;
    // The selected fleet detail follows settlement even when the wake is
    // suppressed or unroutable: the section paints the last completed read.
    if (fleetDetailRef.current?.id === done.activationId) void refreshFleetDetailRef.current();

    const summary = `Specialist ${done.specialist} ${done.outcome === 'failed' ? 'FAILED' : 'finished'}`;
    const ctx = liveContext({ requireUI: true });
    if (ctx) {
      try {
        ctx.ui.notify(summary, done.outcome === 'failed' ? 'warning' : 'info');
      } catch {
        // The UI can disappear while async work settles; the message below is the
        // load-bearing half and does not depend on it.
      }
    }

    const view = viewFor(done.activationId);
    // ONE builder produces every variant, so the fold cannot drift from the card it
    // folds. `content` is the excerpt card with the styling stripped: it reaches the
    // model, and raw SGR must never enter model context. The styled variants are
    // display-only, selected by the message renderer.
    const card = formatSettlementWake(done, view, { resultText: done.output, excerpt: true });
    pi.sendMessage(
      {
        customType: 'specialist_settled',
        content: plainWake(card),
        display: true,
        details: {
          ...done,
          collapsedContent: formatSettlementWake(done, view),
          expandedContent: formatSettlementWake(done, view, { resultText: done.output, full: true }),
        },
      },
      { deliverAs: 'followUp', triggerTurn: true },
    );
  };

  const wake = (ask) => {
    if (pi.getFlag('no-specialist-wake') === true) return;
    // An ask changes what the selected feed shows (status line, control row).
    if (fleetDetailRef.current?.id === ask.activationId) void refreshFleetDetailRef.current();

    const summary = `Specialist ${ask.specialist} ${ask.kind === 'escalation' ? 'escalated' : 'asked a question'}`;
    const ctx = liveContext({ requireUI: true });
    if (ctx) {
      try {
        ctx.ui.notify(summary, ask.kind === 'escalation' ? 'warning' : 'info');
      } catch {
        // The UI can disappear while async work settles; the message below is the
        // load-bearing half and does not depend on it.
      }
    }

    const view = viewFor(ask.activationId);
    const full = formatAskWake(ask, view, { full: true });
    pi.sendMessage(
      {
        customType: 'specialist_ask',
        content: plainWake(full),
        display: true,
        details: {
          ...ask,
          collapsedContent: formatAskWake(ask, view),
          expandedContent: full,
        },
      },
      { deliverAs: 'followUp', triggerTurn: true },
    );
  };

  /**
   * State the wake behaviour once, when the operator first dispatches a child.
   *
   * Not at session start: an extension that announces itself on every session is
   * noise, and before a dispatch there is nothing the wake could do. This fires at
   * the moment it becomes true that a child could start a turn on its own — which
   * is the behaviour a reader needs to have been told about, and the suppressed
   * case is the one a silent session would otherwise be unexplainable without.
   */
  let announced = false;
  const announceWake = () => {
    if (announced) return;
    announced = true;
    const ctx = liveContext({ requireUI: true });
    if (!ctx) return;
    const off = pi.getFlag('no-specialist-wake') === true;
    try {
      ctx.ui.notify(
        off
          ? 'Specialist wake is OFF (--no-specialist-wake): a child that blocks, finishes or fails will not notify you. Poll specialist_status.'
          : 'Specialist wake is on: a child that blocks, finishes or fails will start a turn here on its own. Disable with --no-specialist-wake.',
        off ? 'warning' : 'info',
      );
    } catch {
      // Announcing is courtesy, never a precondition for dispatching.
    }
  };

  /** One host for the life of the pi process — never per-turn (VALIDATION 5). */
  let host = null;

  /**
   * The shared activation projection for a wake, or undefined.
   *
   * Read through `host` directly rather than `getHost()`: a wake is emitted BY a live host,
   * so a wake with no host is impossible, and `getHost()` here would construct one from a
   * notification path. Absent view is survivable — the card keeps its header and body and
   * simply loses its telemetry line.
   */
  const viewFor = (activationId) => {
    try {
      const snapshot = host?.inspect(activationId);
      return snapshot ? withIssuePair(toActivationView(snapshot), snapshot?.issueRef) : undefined;
    } catch {
      return undefined;
    }
  };

  const getHost = () => {
    if (!host) {
      // The wrapper is handed to the test seam as well as to the real constructor,
      // so a test with an injected host still exercises the wake rather than
      // routing around the only path that matters here.
      const wrapSink = (sink) => createAskObserverSink(sink, wake, wakeSettled);
      host = options.createHost
        ? options.createHost({ wrapSink })
        : createCoordinatorHost({ wrapSink });
      // Operator control channel (XTRM-1062): the host serves one unix socket per process so
      // `sp control …` and the pi-viewer can reach it directly. Never awaited here — a turn
      // must not wait on a socket — and a failure is not the dispatcher's problem to see.
      Promise.resolve(host.startControlChannel?.()).catch(() => {});
      announceWake();
      // A host now exists where none did: park the fleet watcher so the widget
      // above the prompt follows every later transition. Idempotent when parked.
      kickFollowLoop();
    }
    return host;
  };

  /** Settled ActivationResults by activation id, collected without blocking a turn. */
  const results = new Map();

  /**
   * The shared MCP feed factory, never a second formatter (SPECIALISTS-4264).
   * Input/output lines are identical to the MCP `specialist_feed` by construction:
   * the factory IS the contract. One instance per extension (the factory is
   * stateless — it opens the timeline per call), shared by the specialist_feed
   * tool and the specialist_result earlier-session probe below. The observability
   * opener is an options seam so tests can inject a fake timeline without
   * touching the filesystem.
   */
  const feedTool = createSpecialistFeedTool(
    () => { try { return getHost(); } catch { return undefined; } },
    options.openObservability ?? (() => createObservabilitySqliteClient()),
  );

  const disposeActivation = async (activationId, reason) => {
    await getHost().stop(activationId, reason);
    results.delete(activationId);
  };

  // Per-activation detail selection (SPECIALISTS-4264): the id `/specialists
  // result|feed` opened, rendered under the fleet rows. A feed selection
  // refreshes on every fleet repaint while its activation runs (the Claude pane
  // refreshes on each status change, not on a timer); a settled activation or
  // a result selection is read once. Selection is projection state only — it
  // names an id, never caches lines, so a stale pick cannot outlive the fleet.
  let fleetDetail = null; // { kind: 'result'|'feed', id: string } | null
  let fleetDetailCache = null; // { id, kind, lines, lastSeq, settled } | null
  const FEED_COMMAND_LINES = 30;
  const isActiveStateFor = (state) => state === 'running' || state === 'starting';
  const feedCommandLines = (payload) => {
    const events = Array.isArray(payload?.events) ? payload.events.filter((e) => typeof e === 'string') : [];
    if (events.length === 0) return ['no events yet'];
    return payload.truncated === true ? [`… ${Number(payload.total ?? 0) - events.length} earlier events`, ...events] : events;
  };
  const resultCommandLines = (payload) => {
    if (typeof payload?.output === 'string') {
      const head = [payload.status, payload.resolved_model].filter((v) => typeof v === 'string' && v).join(' · ');
      const body = payload.output.trim() ? payload.output.replace(/\n+$/, '').split('\n') : ['(empty output)'];
      return head ? [head, ...body] : body;
    }
    if (typeof payload?.next === 'string') return [`${String(payload.state ?? 'not settled')} · use ${payload.next}`];
    return ['no result'];
  };

  const FEED_SECTION_LINES = FEED_SECTION_LINES_EXPORTED;

  // Overlay live-follow fan-out: the /specialists overlay subscribes here and
  // re-pulls its open feed on every completed detail refresh (commands, wakes,
  // follow loop) — event-driven, never a timer. Defined before
  // `refreshFleetDetail`, which notifies on every completion path.
  const detailListeners = new Set();
  const notifyDetailListeners = () => {
    for (const cb of detailListeners) {
      try { cb(); } catch { /* one bad subscriber never breaks the refresh */ }
    }
  };

  // Async state advances through `refreshFleetDetail`: the commands refresh the
  // selection they just opened, the two settlement/ask wakes refresh it when a
  // child settles or asks, and the fleet-change follow loop below refreshes it
  // on every Fleet change while the selection is live (the Claude pane
  // refreshes on status change, not on a timer). Text reports and the overlay
  // read the last completed cache, never a pending promise. No timers, no
  // polling, no execute-body wrapping.
  const refreshFleetDetail = async (followCursor = null) => {
    const sel = fleetDetail;
    // A detail refresh means the fleet moved: repark the watcher so the
    // widget above the prompt follows even when no feed selection is live.
    kickFollowLoop();
    if (!sel) { notifyDetailListeners(); return; }
    try {
      if (sel.kind === 'result') {
        const out = await resultToolDef('section', { activation_id: sel.id });
        const payload = out?.structuredContent ?? {};
        fleetDetailCache = { id: sel.id, kind: sel.kind, lines: resultCommandLines(payload), lastSeq: null, settled: true, unadjudicated: true, issueRef: payload.issue_ref ?? payload.bead_id ?? null };
        return;
      }
      // A live feed follows from its cursor: only events newer than the last
      // completed read are appended, so each refresh is bounded and lines
      // never duplicate across refreshes.
      const since = followCursor ?? fleetDetailCache?.lastSeq ?? null;
      const input = { activation_id: sel.id, limit: FEED_SECTION_LINES };
      if (since != null && fleetDetailCache?.id === sel.id && fleetDetailCache?.kind === sel.kind) input.since_seq = since;
      const out = await feedToolDef('section', input);
      const payload = out?.structuredContent ?? {};
      if (payload.status === 'error') {
        fleetDetailCache = { id: sel.id, kind: sel.kind, lines: [`feed unavailable · ${payload.error ?? 'unknown error'}`], lastSeq: null, settled: true };
        return;
      }
      const fresh = (Array.isArray(payload.events) ? payload.events : []).filter((e) => typeof e === 'string');
      const prior = fleetDetailCache?.id === (payload.activation_id ?? sel.id) && fleetDetailCache?.kind === sel.kind && since != null
        ? (fleetDetailCache.lines ?? [])
        : [];
      const fleet = readFleet();
      const live = fleet.activations.some((a) => a.activation_id === (payload.activation_id ?? sel.id) && isActiveStateFor(a.state));
      fleetDetailCache = {
        id: payload.activation_id ?? sel.id,
        kind: sel.kind,
        lines: [...prior, ...fresh].slice(-FEED_SECTION_LINES),
        lastSeq: payload.last_seq ?? fleetDetailCache?.lastSeq ?? null,
        settled: !live,
      };
    } catch {
      // A failed refresh keeps the previous cache: the section degrades to
      // stale lines rather than dropping the view.
    }
    notifyDetailListeners();
  };
  // Every settlement, ask, or Fleet change may have advanced the feed, so the
  // selected detail follows those events — the Claude pane's
  // refresh-on-status-change, without a timer and without wrapping every
  // tool's execute body. Wakes refresh through `refreshFleetDetailRef` above;
  // live feeds follow through the fleet-change loop further below, kicked by
  // the feed command and reseeded on session_start.
  fleetDetailRef.current = null; // reassigned below by selection; kept in sync
  const syncDetailRef = () => { fleetDetailRef.current = fleetDetail; };
  refreshFleetDetailRef.current = refreshFleetDetail;

  pi.registerTool({
    name: 'specialist_dispatch',
    label: 'Specialist dispatch',
    description: specialistToolDescription('specialist_dispatch', 'pi'),
    promptSnippet: 'Dispatch an XTRM Specialist (specialist_dispatch: specialist, issue_ref)',
    renderCall: humanCallOf((args) => `Dispatch ${args.specialist ?? '?'} on ${args.issue_ref || args.bead_id || 'inline contract'}`),
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_dispatch,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      specialist: Type.String({ description: SPECIALIST_DISPATCH_PARAMS.specialist }),
      issue_ref: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_PARAMS.issue_ref,
        }),
      ),
      bead_id: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_PARAMS.bead_id,
        }),
      ),
      contract: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_PARAMS.contract,
        }),
      ),
      title: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_PARAMS.title,
        }),
      ),
      parent_ref: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_PARAMS.parent_ref,
        }),
      ),
      kind: Type.Optional(
        Type.Union(
          [Type.Literal('task'), Type.Literal('bug'), Type.Literal('research'), Type.Literal('decision'), Type.Literal('followup')],
          {
            description: SPECIALIST_DISPATCH_PARAMS.kind,
          },
        ),
      ),
      pr: Type.Optional(Type.String({ description: SPECIALIST_DISPATCH_PARAMS.pr })),
      head_sha: Type.Optional(Type.String({ description: SPECIALIST_DISPATCH_PARAMS.head_sha })),
      fresh: Type.Optional(Type.Boolean({ description: SPECIALIST_DISPATCH_PARAMS.fresh })),
      host_budget_override: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_PARAMS.host_budget_override,
        }),
      ),
      model_override: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_PARAMS.model_override,
        }),
      ),
      thinking_override: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_PARAMS.thinking_override,
        }),
      ),
      requested_by: Type.Optional(
        Type.String({
          description: SPECIALIST_DISPATCH_RUNTIME_PARAMS.pi.requested_by,
        }),
      ),
      coordinator_session_id: Type.Optional(
        Type.String({ description: SPECIALIST_DISPATCH_RUNTIME_PARAMS.pi.coordinator_session_id }),
      ),
      epic_context_depth: Type.Optional(
        Type.Integer({
          description: SPECIALIST_DISPATCH_PARAMS.epic_context_depth,
          minimum: 1,
          maximum: 2,
        }),
      ),
      full: Type.Optional(Type.Boolean({
        description: SPECIALIST_DISPATCH_PARAMS.full,
      })),
    }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const h = getHost();
      try {
        // Native authority is a Substrate Issue. issue_ref is primary; bead_id is
        // a compatibility alias for the same locator. Never accept two locator spellings
        // or a locator plus inline contract: ambiguity must fail loud before durable work changes.
        const issueRef = (params.issue_ref ?? '').trim();
        const beadAlias = (params.bead_id ?? '').trim();
        const contract = (params.contract ?? '').trim();
        const parentRef = (params.parent_ref ?? '').trim();
        const kind = (params.kind ?? '').trim();
        if (issueRef && beadAlias) {
          return resultOf(inlineRejectionResult(
            'both issue_ref and bead_id were provided — bead_id is only an alias; provide one locator spelling',
            undefined,
            undefined,
            'Provide one locator spelling; bead_id is only an alias for issue_ref.',
          ));
        }
        const workRef = issueRef || beadAlias;
        if (workRef && contract) {
          return resultOf(inlineRejectionResult(
            'a work locator and contract were both provided — provide exactly one; silently preferring one would dispatch against work the coordinator did not mean',
            undefined,
            undefined,
            FIX_BY_REASON.contract_and_ref,
          ));
        }
        if (parentRef && workRef) {
          return resultOf(inlineRejectionResult(
            'parent_ref and issue_ref/bead_id were both provided — parent_ref only ' +
            'parents an issue created from an inline contract; provide exactly one of ' +
            'issue_ref, bead_id or contract',
            undefined,
            undefined,
            FIX_BY_REASON.parent_ref_and_ref,
          ));
        }
        if (kind && workRef) {
          return resultOf(inlineRejectionResult(
            'kind and issue_ref/bead_id were both provided — kind only flavours an ' +
            'issue created from an inline contract',
            undefined,
            undefined,
            FIX_BY_REASON.kind_and_ref,
          ));
        }
        if (parentRef && !contract) {
          return resultOf(inlineRejectionResult(
            'parent_ref was provided without contract — it only parents the issue ' +
            'created from an inline contract',
            undefined,
            undefined,
            FIX_BY_REASON.parent_ref_without_contract,
          ));
        }
        if (kind && !contract) {
          return resultOf(inlineRejectionResult(
            'kind was provided without contract — it only flavours the issue ' +
            'created from an inline contract',
            undefined,
            undefined,
            FIX_BY_REASON.kind_without_contract,
          ));
        }
        const epicContextDepth = params.epic_context_depth;
        if (epicContextDepth !== undefined && epicContextDepth !== 1 && epicContextDepth !== 2) {
          return resultOf(inlineRejectionResult(
            'epic_context_depth must be 1 or 2 — 1 walks to the immediate parent epic, 2 also includes the grand-epic',
            undefined,
            undefined,
            'Re-dispatch with epic_context_depth 1 or 2, or omit it for a single-Issue dispatch.',
          ));
        }
        // Lineage needs a parent: an inline contract honours epic_context_depth only
        // when parent_ref parents the created issue under an existing ancestor chain.
        const inline = !workRef && contract ? contract : undefined;
        if (!workRef && !inline) {
          return resultOf(inlineRejectionResult(
            'neither issue_ref/bead_id nor contract was provided — dispatch requires a READY Substrate Issue or an inline contract',
            undefined,
            undefined,
            FIX_BY_REASON.no_work_ref,
          ));
        }
        if (inline) {
          // The shared contract-text gate, BEFORE anything is created: a refused
          // dispatch leaves the board unchanged. The host re-validates
          // authoritatively inside inlineCreate — same parser, same verdict.
          const gate = validateContractText(inline);
          if (!gate.ok) {
            return resultOf(inlineRejectionResult(gate.reason, gate.missing, undefined, FIX_BY_REASON.issue_not_dispatchable));
          }
        }

        // SPECIALISTS-4545: the review-family parameters are gated HERE, before any dispatcher
        // lookup, with the SAME validator the MCP surface uses. A malformed locator is the
        // caller's to fix; it never reaches the host as a half-named family.
        const reviewGate = validateReviewParams({
          specialist: params.specialist,
          issueRef: workRef,
          inline: Boolean(inline),
          pr: params.pr,
          headSha: params.head_sha,
          fresh: params.fresh,
        });
        if (!reviewGate.ok) {
          return resultOf(inlineRejectionResult(reviewGate.code, undefined, reviewGate.reason, reviewGate.fix));
        }

        // SPECIALISTS-4503: this extension runs INSIDE the dispatching lead, so its env
        // already names the dispatcher (own SUBSTRATE_HOLDER + agent name) and the live Pi
        // session supplies the coordinator session id. One value, used by both sinks.
        //
        // SPECIALISTS-4510: both caller-supplied params are bounded HERE, at the tool
        // boundary — through the host's own sanitizer, not a second one. An unusable value is
        // dropped with one warning and the dispatch proceeds: it reaches the activation env
        // (an oversized one fails every shell with E2BIG) and a durable evidence line.
        const hostEnv = options.env ?? process.env;
        const held = liveContext();
        const hostDispatcher = dispatcherFromHostEnv(hostEnv, held?.sessionManager.getSessionId());
        const explicitParticipant = String(params.requested_by ?? '').trim();
        // An unusable override is dropped and the process's own participant stands: fail-open for
        // the dispatch, and never a placeholder for the record.
        const explicit = explicitParticipant
          ? normalizeDispatcherIdentity({ participant: params.requested_by }).participant
          : undefined;
        const dispatcher = explicit ? { ...hostDispatcher, participant: explicit } : hostDispatcher;
        const suppliedSession = sanitizeDispatcherValue(params.coordinator_session_id);
        if (String(params.coordinator_session_id ?? '').trim() && !suppliedSession) {
          // Dropped, never silent: the process's own session stands in for the caller's value.
          warnDispatcherIdentity("coordinator_session_id is oversized or has no usable characters; using this process's session instead");
        }
        const coordinatorSessionId = suppliedSession ?? dispatcher.sessionId;

        const handle = await h.start({
          specialist: params.specialist,
          ...(workRef ? { issueRef: workRef } : {}),
          // The host owns creation: validate → create → attest → claim through
          // the work boundary, claiming WITH this activation's id.
          ...(inline
            ? {
              contract: inline,
              ...(params.title ? { title: params.title } : {}),
              ...(parentRef ? { parentRef } : {}),
              ...(kind ? { kind } : {}),
            }
            : {}),
          // Honoured for an existing issue always; for an inline contract only when
          // parent_ref gives the created issue a lineage to walk.
          ...(epicContextDepth !== undefined && (!inline || parentRef) ? { epicContextDepth } : {}),
          ...(reviewGate.review ? { review: reviewGate.review } : {}),
          surface: 'pi-extension',
          ...(typeof params.host_budget_override === 'string' && params.host_budget_override.trim() ? { hostBudgetOverride: params.host_budget_override.trim() } : {}),
          ...(params.model_override ? { modelOverride: params.model_override } : {}),
          ...(params.thinking_override ? { thinkingOverride: params.thinking_override } : {}),
          ...(dispatcher.participant ? { requestedByParticipantId: dispatcher.participant } : {}),
          ...(coordinatorSessionId ? { coordinatorSessionId } : {}),
          dispatcher,
        });

        // Deliberately NOT awaited (a tool that blocked until completion would make
        // every clarification a deadlock) and deliberately not dropped either: an
        // unhandled rejection on a failed activation would crash the pi process. The
        // host has already recorded the failure forensically and in the snapshot; the
        // settled result is projected through specialist_status.
        handle.result
          .then((result) => { results.set(handle.activationId, result); })
          .catch(() => { /* observed via specialist_status */ });

        const snapshot = h.inspect(handle.activationId);
        const full = params.full === true;
        const view = withIssuePair(snapshot
          ? full ? toActivationView(snapshot) : toActivationCompactView(snapshot)
          : { activation_id: handle.activationId }, handle.issueRef);
        return resultOf(annexBuildIdentity({
              status: 'dispatched',
              ...view,
              // SPECIALISTS-4545: whether this dispatch started, resumed or replaced the family's
              // reviewer, and the heads involved. Absent for an ordinary dispatch.
              ...(handle.review ? { review: reviewOutcomePayload(handle.review) } : {}),
              // CORE-2920: present only when the dispatch was not a plain pass of the host budget.
              ...(handle.hostBudget ? { host_budget: handle.hostBudget } : {}),
              // Inline dispatch creates durable Substrate work. Surface the primary Issue ref
              // and retain created_bead_id only as a compatibility alias for old consumers.
              ...(inline
                ? {
                  created_issue_ref: handle.issueRef,
                  created_bead_id: handle.issueRef,
                  created_issue_note:
                    'This dispatch CREATED the Substrate Issue above from your inline contract. '
                    + 'Track its Journal/result/provenance explicitly. Specialist settlement is '
                    + 'evidence, not Issue Closure; use the authorized Substrate lifecycle for Closure.',
                  created_bead_note:
                    'Compatibility alias: created_issue_ref is the authority. Track Journal/result/'
                    + 'provenance explicitly; settlement is not Issue Closure.',
                }
                : {}),
              step_contract: {
                root_work_ref: handle.stepContract.rootWorkRef,
                inputs: handle.stepContract.inputs.length,
                outputs: handle.stepContract.outputs.length,
              },
              chain_reference: CHAIN_REFERENCE_SUGGESTION,
            }))
      } catch (error) {
        if (error instanceof DispatchRejectedError) {
          return resultOf(rejectionResult(error))
        }
        throw error;
      }
    },
  });

  pi.registerTool({
    name: 'specialist_status',
    label: 'Specialist fleet status',
    description: specialistToolDescription('specialist_status', 'pi'),
    promptSnippet: 'Show the Specialist Fleet (specialist_status)',
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_status,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      full: Type.Optional(Type.Boolean({
        description: SPECIALIST_STATUS_PARAMS.full,
      })),
    }),
    async execute(toolCallId, params = {}) {
      const h = getHost();
      const full = params.full === true;
      if (full) {
        const snapshots = h.list();
        const asks = h.pendingAsks();
        return resultOf(annexBuildIdentity({
              activations: snapshots.map((snapshot) =>
                withResult(withIssuePair(toActivationView(snapshot), snapshot?.issueRef), results.get(snapshot.activationId), true)),
              pending_asks: asks.map(toPendingAskView),
              // Canonical display (SPECIALISTS-4365): same block the MCP tool
              // carries, computed from the same snapshots.
              display: buildFleetDisplay(snapshots, asks),
            }))
      }
      const snapshots = h.list();
      const asks = h.pendingAsks();
      return resultOf(annexBuildIdentity({
            activations: snapshots.map((snapshot) => withIssuePair({
              ...toActivationCompactView(snapshot),
              ...(results.has(snapshot.activationId)
                ? { result_status: results.get(snapshot.activationId).status ?? 'settled' }
                : {}),
            }, snapshot?.issueRef)),
            pending_asks: asks.map(toPendingAskCompactView),
            display: buildFleetDisplay(snapshots, asks),
          }))
    },
  });

  // Identifiers are correlation keys, not display text. `act:` is a prefix, never part of
  // the identity, so short ids resolve against the id minus that prefix.
  const normId = (id) => String(id ?? '').replace(/^act:/, '');

  /**
   * Resolve an activation_id (full id or a unique short prefix, with or without the
   * `act:` lead) against the activations this process knows: its in-memory settled
   * results and its live host snapshots.
   */
  function resolveActivationId(input, knownIds) {
    const needle = normId(input);
    const full = knownIds.filter((k) => normId(k) === needle);
    if (full.length === 1) return { id: full[0] };
    const prefix = knownIds.filter((k) => normId(k).startsWith(needle));
    if (prefix.length === 1) return { id: prefix[0] };
    if (prefix.length > 1) return { ambiguous: prefix };
    return { unknown: true, candidates: [...knownIds] };
  }

  /** The owning tool for a live-but-unsettled state: steer while running, reply when
   * blocked on the coordinator, retry after a failure, resume a settled activation. */
  function nextToolFor(state) {
    switch (state) {
      case 'running':
      case 'starting':
        return 'specialist_steer';
      case 'needs_reply':
      case 'escalated':
      case 'waiting':
        return 'specialist_reply';
      case 'failed':
        return 'specialist_retry';
      case 'settled':
        return 'specialist_resume';
      default:
        return 'specialist_status';
    }
  }

  /** Every activation id the live host knows, tolerating a host whose listing throws. */
  function hostInspectIds(h) {
    try {
      return (h.list() ?? []).map((s) => s?.activationId).filter(Boolean);
    } catch {
      return [];
    }
  }

  /** One host snapshot by id, or undefined when absent/unreadable. */
  function hostSnapshotOf(h, id) {
    try {
      return h.inspect(id) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** The settled-result shape shared with the MCP frontend. Output is untruncated. */
  function settledResultView(result, h, id) {
    const snapshot = hostSnapshotOf(h, id);
    return {
      activation_id: result.activationId,
      specialist: snapshot?.specialist ?? String(result.participantId ?? '').replace(/^specialist::/, ''),
      bead_id: result.issueRef,
      issue_ref: result.issueRef,
      status: result.status,
      output: result.output ?? null,
      validation: result.validation,
      resolved_model: result.resolvedModel,
      completed_at: result.completedAt,
      source: 'memory',
    };
  }

  // ── specialist_result / specialist_feed bodies (local consts, not registry) ─
  //
  // The command handlers below call these directly. Looking the def up through
  // `pi.tools`/`pi.commands` would break on real Pi, whose ExtensionAPI exposes
  // only register/getters — the registry lives on the internal record, never on
  // the api (SPECIALISTS-4264 review blocker 1). The `pi.registerTool` calls
  // further down reference the same consts, so tool and command cannot drift.
  async function resultExecute(toolCallId, params = {}) {
    const input = String(params.activation_id ?? '').trim();
    const h = getHost();
    const knownIds = [...new Set([
      ...results.keys(),
      ...hostInspectIds(h),
    ])];
    const resolved = resolveActivationId(input, knownIds);
    if (resolved.ambiguous) {
      return resultOf({
        status: 'error',
        error: `ambiguous activation prefix '${input}' matches ${resolved.ambiguous.length} activations`,
        candidates: resolved.ambiguous,
      });
    }
    // Memory and live host cover this session; earlier sessions persist only in
    // observability.db, which the shared feed factory already reads
    // (SPECIALISTS-4264: the feed must answer for settled and earlier-session
    // activations alike, so a result miss there is worth one probe, not a guess).
    if (resolved.unknown) {
      const prior = await feedTool.execute({ activation_id: input, limit: 1 });
      if (!prior.status) {
        return resultOf({
          status: 'error',
          error: `unknown activation '${input}' on this coordinator — no settled result yet; try specialist_feed '${input}' for its event history`,
          candidates: resolved.candidates,
        });
      }
      return resultOf({
        status: 'error',
        error: `unknown activation '${input}' — no matching activation on this coordinator`,
        candidates: resolved.candidates,
      });
    }

    const id = resolved.id;
    const memory = results.get(id);
    if (memory) {
      return resultOf(settledResultView(memory, h, id));
    }

    const snapshot = hostSnapshotOf(h, id);
    if (snapshot) {
      return resultOf({
        activation_id: id,
        state: snapshot.state,
        next: nextToolFor(snapshot.state),
      });
    }

    return resultOf({
      status: 'error',
      error: `no result for activation '${id}' and it is no longer on this coordinator`,
      activation_id: id,
    });
  }

  async function feedExecute(toolCallId, params = {}) {
    // One shared formatter, never a second one: the factory IS the MCP tool's
    // input/output contract (SPECIALISTS-4264 constraint 1 — identical lines for
    // the same activation). `feedLine` correctness is covered by the shared
    // suite (tests/unit/tools/specialist-feed.test.ts); the Pi surface only
    // proves the wiring.
    const input = { activation_id: String(params.activation_id ?? '').trim() };
    if (params.view !== undefined) input.view = params.view;
    if (params.since_seq !== undefined) input.since_seq = params.since_seq;
    if (params.limit !== undefined) input.limit = params.limit;
    return resultOf(await feedTool.execute(input));
  }

  pi.registerTool({
    name: 'specialist_result',
    label: 'Specialist result',
    description: specialistToolDescription('specialist_result', 'pi'),
    promptSnippet: 'Read one Specialist result (specialist_result: activation_id)',
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_result,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      activation_id: Type.String({
        description: SPECIALIST_RESULT_PARAMS.activation_id,
      }),
    }),
    execute: resultExecute,
  });

  pi.registerTool({
    name: 'specialist_feed',
    label: 'Specialist feed',
    description: specialistToolDescription('specialist_feed', 'pi'),
    promptSnippet: 'Read one activation\'s event feed (specialist_feed: activation_id)',
    renderCall: humanCallOf((args) => `Feed ${args.activation_id ?? '?'}${args.view ? ` (${args.view})` : ''}`),
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_feed,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      activation_id: Type.String({
        description: SPECIALIST_FEED_PARAMS.activation_id,
      }),
      view: Type.Optional(Type.Union([Type.Literal('terminal'), Type.Literal('forensic')], {
        description: SPECIALIST_FEED_PARAMS.view,
      })),
      since_seq: Type.Optional(Type.Integer({
        minimum: 0,
        description: SPECIALIST_FEED_PARAMS.since_seq,
      })),
      limit: Type.Optional(Type.Integer({
        minimum: 1,
        maximum: FEED_MAX_LIMIT,
        description: specialistFeedLimitDescription(FEED_DEFAULT_LIMIT, FEED_MAX_LIMIT),
      })),
    }),
    execute: feedExecute,
  });

  pi.registerTool({
    name: 'specialist_reply',
    label: 'Specialist reply',
    description: specialistToolDescription('specialist_reply', 'pi'),
    promptSnippet: 'Answer a Specialist question (specialist_reply: message_id, body)',
    renderCall: humanCallOf((args) => `Reply to ${args.message_id ?? '?'}`),
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_reply,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      message_id: Type.String({
        description: SPECIALIST_REPLY_PARAMS.message_id,
      }),
      body: Type.String({ description: SPECIALIST_REPLY_PARAMS.body }),
    }),
    async execute(toolCallId, params) {
      const message = await getHost().answer(params.message_id, params.body);
      if (!message) {
        return resultOf({
              status: 'error',
              error: `No outstanding ask with message_id '${params.message_id}' — it may have been answered already, or its activation may have been disposed.`,
              message_id: params.message_id,
            })
      }
      return resultOf({
            status: 'answered',
            message_id: message.messageId,
            in_reply_to: message.inReplyTo ?? null,
            activation_id: message.activationId,
            attempt_id: message.attemptId,
          })
    },
  });

  // unitAI-rrdnt.33.1. `NativeActivationHost.resume()` existed, was unit-tested, and was
  // called by nothing — no MCP tool, no CLI, no extension command. A settled Specialist is
  // documented as "waiting and resumable" and the lease reacquisition path exists solely for
  // resume, so the whole resume half of the runtime was unreachable from any operator surface.
  // That is the epic's recurring shape: a module complete, tested, closed on the board, and
  // reachable by nobody.
  pi.registerTool({
    name: 'specialist_resume',
    label: 'Specialist resume',
    description: specialistToolDescription('specialist_resume', 'pi'),
    promptSnippet: 'Resume a settled Specialist (specialist_resume: activation_id, prompt)',
    renderCall: humanCallOf((args) => `Resume ${args.activation_id ?? '?'}`),
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_resume,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      activation_id: Type.String({ description: SPECIALIST_RESUME_PARAMS.activation_id }),
      prompt: Type.String({ description: SPECIALIST_RESUME_PARAMS.prompt }),
      full: Type.Optional(Type.Boolean({
        description: SPECIALIST_RESUME_PARAMS.full,
      })),
    }),
    async execute(toolCallId, params) {
      const h = getHost();
      const before = h.inspect(params.activation_id);
      // Capture the VALUE now. `inspect` hands back the host's live snapshot object, not a
      // copy, and `resume` mutates it in place — so reading `before.attemptId` when the
      // response is built returns the NEW attempt and previous_attempt_id always equals
      // attempt_id. Found live (act:25bc5ad5-cc3 reported att:...:2 for both); the unit test
      // missed it because the fake host returns a fresh object per call and so does not
      // alias the way the real one does.
      const previousAttemptId = before?.attemptId;
      if (!before) {
        return resultOf({
              status: 'error',
              error: `Unknown activation: ${params.activation_id}`,
              activation_id: params.activation_id,
            })
      }

      let handle;
      try {
        handle = await h.resume(params.activation_id, params.prompt);
      } catch (error) {
        // A refused resume is evidence, not a malfunction — the host refuses a disposed or
        // running activation, and a lease it can no longer reacquire.
        return resultOf({
              status: 'rejected',
              activation_id: params.activation_id,
              reason: error instanceof Error ? error.message : String(error),
            })
      }

      handle.result
        .then((result) => { results.set(handle.activationId, result); })
        .catch(() => { /* observed via specialist_status */ });

      const snapshot = h.inspect(handle.activationId);
      const full = params.full === true;
      const view = withIssuePair(snapshot
        ? full ? toActivationView(snapshot) : toActivationCompactView(snapshot)
        : { activation_id: handle.activationId }, handle.issueRef);
      return resultOf({
            status: 'resumed',
            previous_attempt_id: previousAttemptId,
            ...view,
          })
    },
  });

  // unitAI-3emr7: a failed activation is not dead — it is retryable in place. Resume
  // keeps a LIVE session going; retry re-runs a FAILED one (same activation, new attempt,
  // same lease). Without model_override the same session is re-prompted with its context
  // intact; with one a new session is built for the new model. An escalation or question
  // that CAN wait stays an ask answered with specialist_reply — retry is for runs that
  // already died, never a way to skip answering.
  pi.registerTool({
    name: 'specialist_retry',
    label: 'Specialist retry',
    description: specialistToolDescription('specialist_retry', 'pi'),
    promptSnippet: 'Re-run a failed Specialist (specialist_retry: activation_id, model_override?)',
    renderCall: humanCallOf((args) => `Retry ${args.activation_id ?? '?'}`),
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_retry,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      activation_id: Type.String({ description: SPECIALIST_RETRY_PARAMS.activation_id }),
      model_override: Type.Optional(Type.String({ description: SPECIALIST_RETRY_PARAMS.model_override })),
      prompt: Type.Optional(Type.String({ description: SPECIALIST_RETRY_PARAMS.prompt })),
      full: Type.Optional(Type.Boolean({
        description: SPECIALIST_RETRY_PARAMS.full,
      })),
    }),
    async execute(toolCallId, params) {
      const h = getHost();
      const before = h.inspect(params.activation_id);
      // Same aliasing trap as specialist_resume: `inspect` returns the live snapshot, so
      // the previous attempt id is captured before `retry` mutates it in place.
      const previousAttemptId = before?.attemptId;
      if (!before) {
        return resultOf({
              status: 'error',
              error: `Unknown activation: ${params.activation_id}`,
              activation_id: params.activation_id,
            })
      }

      let handle;
      try {
        handle = await h.retry(params.activation_id, {
          ...(params.model_override ? { modelOverride: params.model_override } : {}),
          ...(params.prompt ? { prompt: params.prompt } : {}),
        });
      } catch (error) {
        // A refused retry is evidence, not a malfunction — the host refuses a live
        // activation, an unavailable override, and a lease it can no longer reacquire.
        return resultOf({
              status: 'rejected',
              activation_id: params.activation_id,
              reason: error instanceof Error ? error.message : String(error),
            })
      }

      handle.result
        .then((result) => { results.set(handle.activationId, result); })
        .catch(() => { /* observed via specialist_status */ });

      const snapshot = h.inspect(handle.activationId);
      const full = params.full === true;
      const view = withIssuePair(snapshot
        ? full ? toActivationView(snapshot) : toActivationCompactView(snapshot)
        : { activation_id: handle.activationId }, handle.issueRef);
      return resultOf({
            status: 'retried',
            previous_attempt_id: previousAttemptId,
            ...view,
          })
    },
  });

  // SPECIALISTS-141: the channel a quiet executor was missing. `specialist_reply`
  // answers outstanding asks only and `specialist_resume` refuses running
  // activations — this delivers into the LIVE session (same session, same
  // attempt, no lease movement), so running work is redirectable, not just
  // stoppable.
  pi.registerTool({
    name: 'specialist_steer',
    label: 'Specialist steer',
    description: specialistToolDescription('specialist_steer', 'pi'),
    promptSnippet: 'Steer a running Specialist (specialist_steer: activation_id, message)',
    renderCall: humanCallOf((args) => `Steer ${args.activation_id ?? '?'}`),
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_steer,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      activation_id: Type.String({ description: SPECIALIST_STEER_PARAMS.activation_id }),
      message: Type.String({
        description: SPECIALIST_STEER_PARAMS.message,
      }),
      full: Type.Optional(Type.Boolean({
        description: SPECIALIST_STEER_PARAMS.full,
      })),
    }),
    async execute(toolCallId, params) {
      const h = getHost();
      const before = h.inspect(params.activation_id);
      if (!before) {
        return resultOf({
              status: 'error',
              error: `Unknown activation: ${params.activation_id}`,
              activation_id: params.activation_id,
            })
      }
      try {
        await h.steer(params.activation_id, params.message);
      } catch (error) {
        return resultOf({
              status: 'rejected',
              activation_id: params.activation_id,
              reason: error instanceof Error ? error.message : String(error),
            })
      }
      const snapshot = h.inspect(params.activation_id);
      const full = params.full === true;
      const view = withIssuePair(snapshot
        ? full ? toActivationView(snapshot) : toActivationCompactView(snapshot)
        : { activation_id: params.activation_id }, snapshot?.issueRef);
      return resultOf({ status: 'steered', ...view })
    },
  });

  pi.registerTool({
    name: 'specialist_stop_activation',
    label: 'Specialist stop',
    description: specialistToolDescription('specialist_stop_activation', 'pi'),
    promptSnippet: 'Stop a Specialist (specialist_stop_activation: activation_id)',
    renderCall: humanCallOf((args) => `Stop ${args.activation_id ?? '?'}`),
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_stop_activation,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      activation_id: Type.String({ description: SPECIALIST_STOP_PARAMS.activation_id }),
      reason: Type.Optional(Type.String({ description: SPECIALIST_STOP_PARAMS.reason })),
    }),
    async execute(toolCallId, params) {
      if (!getHost().inspect(params.activation_id)) {
        return resultOf({
              status: 'error',
              error: `Unknown activation: ${params.activation_id}`,
              activation_id: params.activation_id,
            })
      }
      await disposeActivation(params.activation_id, params.reason ?? 'pi operator request');
      // SPECIALISTS-4275: stopping must END the write claim. Otherwise the coordinator is
      // fenced by a worker that no longer exists, which is exactly what happened live.
      let lease_release;
      try {
        const view = getHost().inspect(params.activation_id);
        const scope = leaseScopeFor(view);
        if (scope?.worktreePath) {
          lease_release = releaseHolderLease(
            { worktreePath: scope.worktreePath, repositoryRoot: scope.worktreePath },
            { activationId: params.activation_id, actor: 'coordinator-stop' },
          );
        }
      } catch {
        lease_release = undefined; // never fail a stop because a lease could not be read
      }
      return resultOf({
            status: 'stopped',
            activation_id: params.activation_id,
            ...(lease_release ? { lease_release } : {}),
          })
    },
  });

  // SPECIALISTS-4275: the coordinator's lease affordances, native. This WRAPS the same tool
  // the MCP surface exposes rather than reimplementing recovery, so the two cannot disagree.
  const leaseReconcileTool = createSpecialistLeaseReconcileTool();
  pi.registerTool({
    name: 'specialist_lease_reconcile',
    label: 'Workspace lease reconcile',
    description: specialistToolDescription('specialist_lease_reconcile', 'pi'),
    promptSnippet: 'Inspect or resolve a workspace writer lease (specialist_lease_reconcile)',
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_lease_reconcile,
    namespace: TOOL_NAMESPACE,
    // TypeBox mirror of the MCP tool's zod schema: the two surfaces take different schema
    // dialects, so a parity test pins the field names rather than trusting a copy by eye.
    parameters: {
      type: 'object',
      properties: {
        action: Type.Optional(Type.Union([Type.Literal('list'), Type.Literal('reconcile')], { description: SPECIALIST_LEASE_PARAMS.action })),
        worktree: Type.Optional(Type.String({ description: SPECIALIST_LEASE_PARAMS.worktree })),
        outcome: Type.Optional(Type.Union([Type.Literal('safe_free'), Type.Literal('superseded'), Type.Literal('manual_attention_required')], { description: SPECIALIST_LEASE_PARAMS.outcome })),
        basis: Type.Optional(Type.Array(Type.String(), {
          description: SPECIALIST_LEASE_PARAMS.basis,
        })),
        superseded_by: Type.Optional(Type.String({
          description: SPECIALIST_LEASE_PARAMS.superseded_by,
        })),
        note: Type.Optional(Type.String({ description: SPECIALIST_LEASE_PARAMS.note })),
      },
    },
    async execute(toolCallId, params) {
      return resultOf(await leaseReconcileTool.execute(params));
    },
  });

  // unitAI-rrdnt.49: an sp-list equivalent inside the extension — awareness, not
  // surface area. One listing tool over the RESOLVED registry (repo + user layer
  // overrides merged by SpecialistLoader), marking what the native runtime can
  // actually dispatch. This extension is the dispatch surface; this tool is not a
  // replacement for it and deliberately does not reproduce run/feed/steer.
  pi.registerTool({
    name: 'specialist_list',
    label: 'Specialist registry',
    description: specialistToolDescription('specialist_list', 'pi'),
    promptSnippet: 'List configured Specialists (specialist_list; name= for detail)',
    renderResult: humanResultOf(),
    outputSchema: TOOL_OUTPUT_SCHEMAS.specialist_list,
    namespace: TOOL_NAMESPACE,
    parameters: Type.Object({
      name: Type.Optional(Type.String({
        description: SPECIALIST_LIST_PARAMS.name,
      })),
      detail: Type.Optional(Type.String({
        description: SPECIALIST_LIST_PARAMS.detail,
      })),
      full: Type.Optional(Type.Boolean({
        description: SPECIALIST_LIST_PARAMS.full,
      })),
    }),
    // Progressive disclosure (operator report 2026-09-08). The unconditional form returned
    // 32 specialists x 9 fields = 16,161 bytes across 357 lines, and 44% of that was
    // `description` prose — a field a coordinator needs when choosing ONE specialist and
    // never when scanning all of them. The compact form is 1,204 bytes, a 13x reduction.
    // Undispatchable rows keep their reason in every mode: that is the part with signal,
    // and it is what tells a reader why `bare` and `changelog-keeper` are excluded.
    async execute(_toolCallId, params = {}) {
      const loader = new SpecialistLoader({ projectDir: process.cwd() });
      const summaries = await loader.list();
      const rows = [];
      for (const summary of summaries) {
        const row = {
          ...specialistSummaryView(summary),
          access: WRITE_TIERS.has(summary.permission_required ?? 'READ_ONLY') ? 'write' : 'read',
        };
        // loader.get throws for specialists with no configured model — that IS the
        // undispatchable signal (the host rejects them with no_model_configured),
        // not a listing failure.
        let spec = null;
        try {
          spec = await loader.get(summary.name);
        } catch (error) {
          row.dispatchable = false;
          row.reason = error instanceof Error ? error.message : String(error);
        }
        if (spec) {
          const capability = await dispatchability(spec);
          row.dispatchable = capability.dispatchable;
          if (capability.reason) row.reason = capability.reason;
        }
        rows.push(row);
      }
      const wanted = params.name;
      if (wanted) {
        const one = rows.find((r) => r.name === wanted);
        return resultOf(one
          ? { specialist: one, note: NATIVE_ONLY_NOTE }
          : {
            error: `Unknown specialist: ${wanted}`,
            known: rows.map((r) => r.name),
            note: NATIVE_ONLY_NOTE,
          });
      }

      if (params.detail === 'full' || params.full === true) {
        return resultOf({ specialists: rows, detail: 'full', note: NATIVE_ONLY_NOTE });
      }

      const compact = rows.map((r) => ({
        name: r.name,
        tier: r.permission_required ?? 'READ_ONLY',
        access: r.access,
        ...(r.lease_waiver ? { lease_waiver: true } : {}),
        ...(r.category ? { category: r.category } : {}),
        // ALWAYS present, even when true. Omitting it to save bytes would make absence mean
        // "dispatchable", which is indistinguishable from the field going missing through a
        // bug — and dispatchability is the one thing this tool exists to report. Only the
        // `reason` is conditional, because there is no reason when nothing is wrong.
        dispatchable: r.dispatchable !== false,
        // The reason is TRUNCATED here and complete under `name=`. In an environment where
        // most specialists are undispatchable — CI, or a checkout with no model config —
        // untruncated reasons dominate the compact payload and undo the disclosure: measured
        // at 7,561 bytes compact against 16,283 full, versus 1,204 against 16,161 locally.
        // The first clause is what a scanner needs; the rest is drill-down like everything
        // else this tool now defers.
        ...(r.dispatchable === false ? { reason: shortReason(r.reason) } : {}),
      }));
      const undispatchable = compact.filter((r) => r.dispatchable === false).length;
      return resultOf({
        specialists: compact,
        count: compact.length,
        undispatchable,
        detail: 'compact',
        note: 'Pass name=<specialist> for one full record, or detail="full" for everything. '
          + NATIVE_ONLY_NOTE,
      });
    },
  });


  // ── Operator surface (unitAI-rrdnt.46) ─────────────────────────────────────
  //
  // Everything above this line is a MODEL surface: it exists only when the
  // coordinator decides to call a tool. An operator in an interactive TUI saw
  // nothing at all — no Fleet, no pending ask, no way to answer one. The PRD
  // says this extension owns a child viewport; it owned none.
  //
  // Measured against pi 0.85.1 before any of this was written (the SDK types at
  // dist/core/extensions/types.d.ts and @aliou/pi-processes as the worked
  // example), then proved in a live TUI: `pi.registerCommand` produces a real
  // slash command with argument completion, and `ctx.ui.setWidget` paints a
  // persistent panel above or below the editor. Neither needed a host change.
  //
  // The view is a PROJECTION and never a second source of state. Every repaint
  // reads `host.list()` and `host.pendingAsks()` afresh; nothing is cached
  // between ticks, because a cache would drift exactly when something
  // interesting happens. `toActivationView`/`toPendingAskView` are the same
  // projections the tools serialise, so the operator and the model are looking
  // at one vocabulary rather than two.
  //
  // Refresh is a poll, deliberately. `NativeActivationHost` is pull-only
  // (`list`, `pendingAsks`, `inspect`) and giving it an emitter whose only
  // subscriber is a widget would couple the host to a UI consumer for no
  // measured gain. A tick is a read of an in-memory Map. If the latency ever
  // shows in use, that is the evidence that justifies an emitter.

  // One capture of the live ExtensionContext, shared by every consumer in this
  // file (unitAI-rrdnt.45 wake-ups, unitAI-rrdnt.46 Fleet UI). Two independent
  // holders is how a stale ctx survives a session restart, so there is one.
  let capture = null;          // { ctx, generation, sessionId }
  let generation = 0;

  pi.on('session_start', (_event, ctx) => {
    capture = {
      ctx,
      generation: ++generation,
      sessionId: ctx.sessionManager.getSessionId(),
    };
  });
  pi.on('session_shutdown', () => { capture = null; });

  /**
   * The live context, or null. Null means "no UI right now", never an error:
   * every consumer must degrade rather than throw, because a context can go
   * stale mid-flight during a session switch or reload.
   */
  function liveContext({ requireUI = false } = {}) {
    const held = capture;
    if (!held || held.generation !== generation) return null;
    try {
      // A context that outlived its session reports a different id; one that is
      // torn down throws on property access. Both mean "not live".
      if (held.sessionId && held.ctx.sessionManager.getSessionId() !== held.sessionId) return null;
      if (requireUI && !held.ctx.hasUI) return null;
      return held.ctx;
    } catch {
      return null;
    }
  }

  const FLEET_WIDGET_KEY = 'specialist-fleet';

  /** Operator-facing toggle. The widget is shown by default; `/specialists hide` opts out. */
  let fleetVisible = true;

  /** Snapshot state and pending asks together — every caller needs both. */
  const readFleet = () => {
    // `host` stays null until the first tool use, and a null host is an empty
    // Fleet, not an error: creating one here would open the observability
    // database for a session that has not dispatched anything.
    if (!host) return { activations: [], asks: [], display: { header: 'idle', activations: [] } };
    // Canonical display (SPECIALISTS-4365): computed once from the snapshots so
    // every renderer styles the SAME strings the status payload carries.
    const snapshots = host.list();
    const asks = host.pendingAsks();
    return {
      // Arrow form, never bare `.map(toActivationView)`: Array.map passes the
      // element INDEX as nowMs, freezing every row at elapsed 0s (unitAI-d99hb).
      activations: snapshots.map((s) => withIssuePair(toActivationView(s), s?.issueRef)),
      asks: asks.map(toPendingAskView),
      display: buildFleetDisplay(snapshots, asks),
    };
  };

  /** Fleet view-model helper (projection-only; no cached state). */
  const renderFleetSection = (fleet, opts) => renderSectionLines(fleet, opts);

  // Operational fleet: the widget above the prompt (setWidget defaults to
  // aboveEditor) repaints on fleet change. Rows render expanded one row per
  // specialist by default; /specialists collapse opts out to the header alone.
  // The widget render reads live fleet at paint time (projection, nothing
  // cached); repaints are event-driven through the fleet-change loop below,
  // never a timer. Time-derived row parts (elapsed, spinner frame) refresh on
  // events; the overlay always renders the current instant on open.
  let fleetExpanded = true;

  // The ui surface the widget needs, captured from session_start and every
  // command report (tool executes carry no ctx). Absent on headless runs —
  // painting without one is a silent no-op.
  let fleetUi = null;
  const captureFleetUi = (ctx) => {
    try {
      if (ctx?.hasUI && typeof ctx?.ui?.setWidget === 'function') fleetUi = ctx.ui;
    } catch { /* a context that throws on property access is not live */ }
  };

  // Fleet header widget above the prompt (setWidget defaults to
  // aboveEditor): the separator + header ONLY. Rows live below the
  // statusline in the footer section — the two surfaces are separate by
  // operator directive, never one block. Reuses the section renderer in
  // collapsed form so header text can never drift from the text reports.
  const paintFleetWidget = () => {
    const ui = fleetUi;
    if (!ui) return;
    try {
      if (!fleetVisible) {
        ui.setWidget(FLEET_WIDGET_KEY, undefined);
        return;
      }
      const fleet = readFleet();
      if (fleet.activations.length === 0 && fleet.asks.length === 0) {
        ui.setWidget(FLEET_WIDGET_KEY, undefined);
        return;
      }
      ui.setWidget(FLEET_WIDGET_KEY, () => ({
        // Header AND rows, above the prompt (operator ruling 2026-11-03: the fleet is one
        // block above the editor, not a header here and rows below the statusline).
        render: (width) => renderFleetSection(readFleet(), { expanded: fleetExpanded, nowMs: Date.now() })
          .map((line) => fitOverlayWidth(line, Math.max(8, Math.floor(width) || 80))),
        invalidate: () => {},
        dispose: () => {},
      }), { placement: 'aboveEditor' });
    } catch {
      /* headless runtimes without widgets; the host stays the truth */
    }
  };

  // Fleet rows below the statusline: the footer-section half of the split
  // surface. Header never renders here (it lives in the widget above the
  // prompt); detail never renders here (it lives in the overlay). Collapsed
  // hides the rows, leaving the header widget alone. Renders on the footer's
  // own cycle, so repaints need no driver.
  // Inspector deferred with UI-4 (unitAI-nmxhg): /specialists inspect prints the
  // expanded text report instead of mounting a ui.custom pane.
  const openFleetInspector = async (ctx) => {
    report(ctx ?? { hasUI: false }, renderFleetSection(readFleet(), { expanded: true }).join('\n'));
    return false;
  };

  // ── Per-activation result/feed (SPECIALISTS-4264) ─────────────────────────
  //
  // The Claude /specialists pane opens a selected activation's result (r) or live
  // feed (f); the Pi twin is these two commands — which also select the
  // activation in the fleet section — plus the section detail itself.
  // specialist_result covers this session; the feed answers running, settled
  // AND earlier-session activations through observability.db, so the feed is
  // the fallback when the result names no id. Refresh is event-driven (ask and
  // settlement wakes, plus the fleet-change follow loop while a feed is live),
  // never a timer or background loop.
  const activationCommandCompletions = (prefix) => {
    const normalized = String(prefix ?? '').trim();
    if (normalized.includes(' ')) return null;
    const items = readFleet().activations
      .filter((view) => view.activation_id.startsWith(normalized))
      .map((view) => ({
        value: view.activation_id,
        label: view.activation_id,
        description: `${view.specialist} · ${view.state}`,
      }));
    return items.length > 0 ? items : null;
  };
  const resolveCommandActivation = (ref) => {
    const trimmed = String(ref ?? '').trim();
    if (!trimmed) return { error: 'missing activation id' };
    const fleet = readFleet();
    const needle = trimmed.startsWith('act:') ? trimmed : `act:${trimmed}`;
    // A live row wins when exactly one matches; an earlier-session id goes to
    // the tools as given — the feed resolves it through observability.db.
    const hits = fleet.activations.filter((a) => a.activation_id === trimmed || a.activation_id.startsWith(needle));
    if (hits.length > 1) return { error: `Ambiguous activation: ${trimmed}` };
    return { id: hits.length === 1 ? hits[0].activation_id : trimmed, fleet };
  };
  const resultFeedHandler = async (kind, args, ctx) => {
    const ref = String(args ?? '').trim().split(/\s+/, 1)[0] ?? '';
    if (!ref) {
      report(ctx, `Usage: /specialists:${kind} <activation_id>`, 'warning');
      return;
    }
    const resolved = resolveCommandActivation(ref);
    if (resolved.error) {
      report(ctx, resolved.error, 'warning');
      return;
    }
    const { id, fleet } = resolved;
    // Selecting through a command opens the fleet-section detail too: the
    // section then follows the same activation the command just read.
    fleetDetail = { kind, id };
    syncDetailRef();
    if (kind === 'result') {
      const out = await resultToolDef('cmd', { activation_id: id });
      const payload = out?.structuredContent ?? {};
      if (payload.status === 'error') {
        fleetDetailCache = { id, kind, lines: [`result unavailable · ${payload.error ?? 'unknown error'}`], lastSeq: null, settled: true };
        report(ctx, `specialist_result refused: ${payload.error ?? 'unknown error'}`, 'warning');
        return;
      }
      fleetDetailCache = { id, kind, lines: resultCommandLines(payload), lastSeq: null, settled: true, unadjudicated: true, issueRef: payload.issue_ref ?? payload.bead_id ?? null };
      report(ctx, resultCommandLines(payload).join('\n'));
      return;
    }
    // kind === 'feed': the newest lines; `truncated` says how many came before.
    const rest = String(args ?? '').trim().split(/\s+/).slice(1);
    const lines = Math.min(200, Math.max(1, Number(rest[0]) || FEED_COMMAND_LINES));
    const out = await feedToolDef('cmd', { activation_id: id, limit: lines });
    const payload = out?.structuredContent ?? {};
    if (payload.status === 'error') {
      fleetDetailCache = { id, kind, lines: [`feed unavailable · ${payload.error ?? 'unknown error'}`], lastSeq: null, settled: true };
      report(ctx, `specialist_feed refused: ${payload.error ?? 'unknown error'}`, 'warning');
      return;
    }
    const running = fleet.activations.some((a) => a.activation_id === (payload.activation_id ?? id) && isActiveStateFor(a.state));
    fleetDetailCache = { id: payload.activation_id ?? id, kind, lines: feedCommandLines(payload), lastSeq: payload.last_seq ?? null, settled: !running };
    // A freshly opened live feed starts the follow loop; the loop parks in
    // waitForFleetChange and refreshes on every Fleet change until the
    // activation settles (or the selection moves on).
    if (running) kickFollowLoop();
    const rendered = feedCommandLines(payload);
    report(ctx, [...rendered, ...(running ? [`… still ${fleet.activations.find((a) => a.activation_id === (payload.activation_id ?? id))?.state ?? 'running'} — re-run with last_seq ${payload.last_seq ?? '?'} as since_seq to follow`] : [])].join('\n'));
  };
  // Local defs, never the registry: the real Pi ExtensionAPI exposes only
  // registerTool/registerCommand/getAllTools()/getCommands() — `pi.tools` and
  // `pi.commands` exist on the internal record, never on the api (SPECIALISTS-4264
  // review). The commands below call these defs and handlers directly.
  const resultToolDef = resultExecute;
  const feedToolDef = feedExecute;

  // Fleet-change follow loop (SPECIALISTS-4264 review round 2, extended
  // SPECIALISTS-4325): park in the SAME host.waitForFleetChange the
  // specialist_status blocking wait uses. Every wake repaints the widget above
  // the prompt; a live feed selection additionally refreshes — the Claude
  // pane's refresh-on-status-change, without a timer and without polling.
  // Level-triggered, so a change landing between the liveness check and the
  // park resolves immediately (no lost wakeup, no spin). One loop per process,
  // idempotent across session restarts (followRunning guard); session_shutdown
  // sets followStopped, which unblocks the loop at its next park or refresh
  // boundary (extension lifecycle: no background work survives the session).
  // The loop never creates the host: it reads the live variable, and a null
  // host simply ends the pass — creation stays owned by getHost().
  const FOLLOW_WAIT_MS = 25_000;
  let followRunning = false;
  let followStopped = false;
  const followLoop = async () => {
    if (followRunning) return;
    followRunning = true;
    try {
      for (;;) {
        if (followStopped) return;
        // Every pass repaints the widget; the feed detail below advances only
        // while its selection is live.
        paintFleetWidget();
        const h = host;
        if (!h || typeof h.waitForFleetChange !== 'function' || typeof h.fleetChangeEpoch !== 'function') return;
        const sel = fleetDetail;
        const epoch = h.fleetChangeEpoch();
        const outcome = await h.waitForFleetChange(FOLLOW_WAIT_MS, epoch);
        if (followStopped) return;
        const live = sel?.kind === 'feed'
          && readFleet().activations.some((a) => a.activation_id === sel.id && isActiveStateFor(a.state));
        if (!live) continue;
        // Re-check liveness after the park: the selection may have settled or
        // changed while parked, and a settled feed must not re-read.
        const now = fleetDetail;
        if (!now || now.kind !== 'feed' || now.id !== sel.id) continue;
        if (!readFleet().activations.some((a) => a.activation_id === now.id && isActiveStateFor(a.state))) {
          await refreshFleetDetail();
          continue;
        }
        if (outcome === 'change') await refreshFleetDetail(fleetDetailCache?.lastSeq ?? null);
      }
    } finally {
      followRunning = false;
    }
  };
  const kickFollowLoop = () => { void followLoop(); };

  pi.on('session_start', (_event, ctx) => {
    // A restart must not leave a stale stop behind: a new session may select a
    // live feed again, and the loop is idempotent while one already runs.
    followStopped = false;
    captureFleetUi(ctx);
    paintFleetWidget();
    // Repark when a host already lives (never create one here: a null host is
    // an empty fleet, not an error); getHost() kicks on creation.
    if (host) kickFollowLoop();
  });

  /** Report to the operator on whichever surface the current mode actually has. */
  const report = (ctx, message, level = 'info') => {
    captureFleetUi(ctx);
    kickFollowLoop();
    if (ctx.hasUI) ctx.ui.notify(message, level);
    else console.log(message);
  };

  // Open the /specialists overlay on a TUI, or report the plain text anywhere
  // else. Returns true when the overlay mounted. A `ui.custom` stub that
  // records without mounting (RPC degrade, tests) resolves without invoking
  // the factory — the mounted flag catches that and falls back to text, so
  // scripts and print modes never lose the report.
  const openSpecialistsOverlay = async (ctx) => {
    const canOverlay = ctx?.mode === 'tui' && ctx?.hasUI === true && typeof ctx?.ui?.custom === 'function';
    if (!canOverlay) return false;
    const readResult = async (id) => {
      const out = await resultToolDef('overlay', { activation_id: id });
      const payload = out?.structuredContent ?? {};
      const fleet = readFleet();
      const resolvedId = payload.activation_id ?? id;
      const view = fleet.activations.find((a) => a.activation_id === resolvedId);
      const ask = fleet.asks.find((a) => a.activation_id === resolvedId);
      const issueTitle = readIssueTitle(view?.issue_ref ?? payload.issue_ref ?? id);
      const displayMetrics = displayEntryFor(fleet.display, resolvedId)?.metrics ?? null;
      if (payload.status === 'error') {
        return { head: buildOverlayDetailHead(view, ask, 'result', Date.now(), issueTitle, displayMetrics), lines: [`result unavailable · ${payload.error ?? 'unknown error'}`], lastSeq: null, running: false, settled: true };
      }
      return { head: buildOverlayDetailHead(view, ask, 'result', Date.now(), issueTitle, displayMetrics), lines: resultCommandLines(payload), lastSeq: null, running: false, settled: true };
    };
    const readFeed = async (id, since = null) => {
      const input = { activation_id: id, limit: FEED_COMMAND_LINES };
      if (since != null) input.since_seq = since;
      const out = await feedToolDef('overlay', input);
      const payload = out?.structuredContent ?? {};
      const fleet = readFleet();
      const resolvedId = payload.activation_id ?? id;
      const view = fleet.activations.find((a) => a.activation_id === resolvedId);
      const ask = fleet.asks.find((a) => a.activation_id === resolvedId);
      const issueTitle = readIssueTitle(view?.issue_ref ?? payload.issue_ref ?? id);
      const displayMetrics = displayEntryFor(fleet.display, resolvedId)?.metrics ?? null;
      if (payload.status === 'error') {
        return { head: buildOverlayDetailHead(view, ask, 'feed', Date.now(), issueTitle, displayMetrics), lines: [`feed unavailable · ${payload.error ?? 'unknown error'}`], lastSeq: null, running: false, settled: true };
      }
      const running = fleet.activations.some((a) => a.activation_id === resolvedId && isActiveStateFor(a.state));
      return { head: buildOverlayDetailHead(view, ask, 'feed', Date.now(), issueTitle, displayMetrics), lines: feedCommandLines(payload), lastSeq: payload.last_seq ?? null, running, settled: !running };
    };
    let overlay = null;
    let mounted = false;
    const factory = (tui, _theme, _keybindings, done) => {
      mounted = true;
      overlay = new SpecialistOverlay({
        readFleet,
        now: () => Date.now(),
        close: () => { try { done(undefined); } catch { /* already gone */ } },
        requestRender: () => { try { tui.requestRender(); } catch { /* best effort */ } },
        subscribeFleetChange: (cb) => { detailListeners.add(cb); return () => { detailListeners.delete(cb); }; },
        actions: {
          readResult,
          readFeed,
          stop: async (activationId) => {
            if (!getHost().inspect(activationId)) return `Unknown activation: ${activationId}`;
            await disposeActivation(activationId, 'pi operator request');
            return `Stopped ${activationId}.`;
          },
          retry: async (activationId) => {
            try {
              await getHost().retry(activationId, {});
            } catch (err) {
              return `Retry refused for ${activationId}: ${err?.message ?? err}`;
            }
            return `Retried ${activationId}.`;
          },
        },
      });
      return overlay;
    };
    try {
      await ctx.ui.custom(factory, { overlay: true, overlayOptions: { width: '100%', anchor: 'bottom-center', margin: { bottom: 4 } } });
    } catch {
      try { overlay?.dispose(); } catch { /* already gone */ }
      return false;
    }
    try { overlay?.dispose(); } catch { /* already gone */ }
    return mounted;
  };

  const specialistsHandler = async (args, ctx) => {
      const parts = args.trim().split(/\s+/);
      const action = parts[0] ?? '';
      if (action === 'hide') fleetVisible = false;
      else if (action === 'show') fleetVisible = true;
      else if (action === 'expand') fleetExpanded = true;
      else if (action === 'collapse') fleetExpanded = false;
      else if (action === 'inspect') { await openFleetInspector(ctx); return; }
      else if (action === 'result') { await resultFeedHandler('result', parts.slice(1).join(' '), ctx); return; }
      else if (action === 'feed') { await resultFeedHandler('feed', parts.slice(1).join(' '), ctx); return; }
      else if (action === 'status') {
        const ref = parts[1] ?? '';
        if (!ref) {
          report(ctx, renderFleetSection(readFleet(), { expanded: fleetExpanded }).join('\n'));
          paintFleetWidget();
          return;
        }
        const resolved = resolveCommandActivation(ref);
        if (resolved.error) {
          report(ctx, resolved.error, 'warning');
          return;
        }
        const row = resolved.fleet.activations.find((a) => a.activation_id === resolved.id);
        if (!row) {
          report(ctx, `Unknown activation: ${ref} — try /specialists:feed ${ref} for earlier-session history`, 'warning');
          return;
        }
        const ask = resolved.fleet.asks.find((a) => a.activation_id === row.activation_id);
        const nowMs = Date.now();
        const statusPurpose = formatPurposeShort(row.purpose);
        const statusDisplay = displayEntryFor(resolved.fleet.display, row.activation_id);
        report(ctx, [
          `${row.specialist} ${row.activation_id} · ${row.state ?? 'unknown'}`,
          `  ${formatWorkIdentity(row)}`,
          ...(statusPurpose ? [`  purpose: ${statusPurpose}`] : []),
          `  ${statusDisplay?.metrics ?? rowMetrics({ view: row, ask: ask ?? null, nowMs })}`,
          ...(ask ? [`  ${ask.kind ?? 'ask'} ${ask.message_id}: ${ask.body ?? ''}`] : []),
        ].join('\n'));
        return;
      }
      else if (action !== '') {
        report(ctx, 'Usage: /specialists [show|hide|inspect|expand|collapse|status <activation>|result <activation>|feed <activation> [lines]]', 'warning');
        return;
      }
      // Bare /specialists opens the interactive overlay where a TUI mount
      // exists; anywhere else it reports the same text as before.
      if (action === '') {
        if (await openSpecialistsOverlay(ctx)) return;
      }
      // The panel is only half the answer: in json/print mode there is no
      // widget at all, so the command always reports the Fleet in text too.
      report(ctx, renderFleetSection(readFleet(), { expanded: fleetExpanded }).join('\n'));
      paintFleetWidget();
    };
  const specialistsCompletions = (prefix) => {
      const normalized = prefix.trim().toLowerCase();
      const items = ['show', 'hide', 'inspect', 'expand', 'collapse', 'status', 'result', 'feed']
        .filter((value) => value.startsWith(normalized))
        .map((value) => ({
          value,
          label: value,
          description: value === 'show' ? 'Show the Fleet panel.' : value === 'hide' ? 'Hide the Fleet panel.' : value === 'inspect' ? 'Print the expanded Fleet report.' : value === 'expand' ? 'Expand the fleet rows below the statusline.' : value === 'collapse' ? 'Collapse to the header alone.' : value === 'status' ? 'Show one activation.' : value === 'result' ? 'Read one activation\'s result.' : 'Read one activation\'s event feed.',
        }));
      return items.length > 0 ? items : null;
  };
  pi.registerCommand('specialists', {
    description: 'Show the Specialist Fleet and any pending asks. Usage: /specialists [show|hide|inspect|expand|collapse|status|result|feed <activation>]',
    getArgumentCompletions: specialistsCompletions,
    handler: specialistsHandler,
  });
  pi.registerCommand('fleet', {
    description: 'Compat alias for /specialists. Usage: /specialists [show|hide|inspect|expand|collapse|status|result|feed <activation>]',
    getArgumentCompletions: specialistsCompletions,
    handler: specialistsHandler,
  });

  // Local handler/completions consts, shared by the command and its /fleet
  // alias: on real Pi `pi.commands` does not exist, so an alias that looks the
  // command up through the registry throws (pre-existing fleet:reply bug,
  // fixed here along with the new result/feed aliases — SPECIALISTS-4264).
  const replyCompletions = (prefix) => {
      // Completing the message id is the whole point — an operator cannot be
      // expected to retype one off the panel.
      const normalized = prefix.trim();
      if (normalized.includes(' ')) return null;
      const items = readFleet().asks
        .filter((ask) => ask.message_id.startsWith(normalized))
        .map((ask) => ({
          value: ask.message_id,
          label: ask.message_id,
          description: `${ask.kind} from ${ask.from}`,
        }));
      return items.length > 0 ? items : null;
  };
  const replyHandler = async (args, ctx) => {
      const trimmed = args.trim();
      const split = trimmed.indexOf(' ');
      if (split === -1) {
        report(ctx, 'Usage: /specialists:reply <message_id> <answer>', 'warning');
        return;
      }
      const messageId = trimmed.slice(0, split);
      const body = trimmed.slice(split + 1).trim();
      if (!body) {
        report(ctx, 'Usage: /specialists:reply <message_id> <answer>', 'warning');
        return;
      }
      const message = await getHost().answer(messageId, body);
      if (!message) {
        report(
          ctx,
          `No outstanding ask with message_id '${messageId}' — it may have been ` +
          'answered already, or its activation may have been disposed.',
          'warning',
        );
        return;
      }
      report(ctx, `Answered ${message.messageId} on activation ${message.activationId}.`);
  };
  pi.registerCommand('specialists:reply', {
    description:
      'Answer an outstanding Specialist question or escalation. ' +
      'Usage: /specialists:reply <message_id> <answer>',
    getArgumentCompletions: replyCompletions,
    handler: replyHandler,
  });
  pi.registerCommand('fleet:reply', {
    description:
      'Compat alias for /specialists:reply. ' +
      'Usage: /specialists:reply <message_id> <answer>',
    getArgumentCompletions: replyCompletions,
    handler: replyHandler,
  });

  const activationCompletions = (prefix) => {
    const normalized = prefix.trim();
    if (normalized.includes(' ')) return null;
    const items = readFleet().activations
      .filter((view) => view.activation_id.startsWith(normalized))
      .map((view) => ({
        value: view.activation_id,
        label: view.activation_id,
        description: `${view.specialist} · ${view.state}`,
      }));
    return items.length > 0 ? items : null;
  };
  const stopHandler = async (args, ctx) => {
      const trimmed = args.trim();
      if (!trimmed) {
        report(ctx, 'Usage: /specialists:stop <activation_id> [reason]', 'warning');
        return;
      }
      const split = trimmed.indexOf(' ');
      const activationId = split === -1 ? trimmed : trimmed.slice(0, split);
      const reason = split === -1 ? '' : trimmed.slice(split + 1).trim();
      if (!getHost().inspect(activationId)) {
        report(ctx, `Unknown activation: ${activationId}`, 'warning');
        return;
      }
      await disposeActivation(activationId, reason || 'pi operator request');
      report(ctx, `Stopped ${activationId}.`);
  };
  const resumeHandler = async (args, ctx) => {
    const trimmed = args.trim();
    const split = trimmed.indexOf(' ');
    if (split === -1) {
      report(ctx, 'Usage: /specialists:resume <activation_id> <prompt>', 'warning');
      return;
    }
    const activationId = trimmed.slice(0, split);
    const prompt = trimmed.slice(split + 1).trim();
    if (!prompt) {
      report(ctx, 'Usage: /specialists:resume <activation_id> <prompt>', 'warning');
      return;
    }
    if (!getHost().inspect(activationId)) {
      report(ctx, `Unknown activation: ${activationId}`, 'warning');
      return;
    }
    try {
      await getHost().resume(activationId, prompt);
    } catch (err) {
      report(ctx, `Resume refused for ${activationId}: ${err?.message ?? err}`, 'warning');
      return;
    }
    report(ctx, `Resumed ${activationId}.`);
  };
  pi.registerCommand('specialists:stop', {
    description: 'Stop and dispose a native activation. Usage: /specialists:stop <activation_id> [reason]',
    getArgumentCompletions: activationCompletions,
    handler: stopHandler,
  });
  pi.registerCommand('fleet:stop', {
    description: 'Compat alias for /specialists:stop. Usage: /specialists:stop <activation_id> [reason]',
    getArgumentCompletions: activationCompletions,
    handler: stopHandler,
  });
  pi.registerCommand('specialists:resume', {
    description: 'Resume a settled or waiting activation with a new prompt. Usage: /specialists:resume <activation_id> <prompt>',
    getArgumentCompletions: activationCompletions,
    handler: resumeHandler,
  });
  pi.registerCommand('fleet:resume', {
    description: 'Compat alias for /specialists:resume. Usage: /specialists:resume <activation_id> <prompt>',
    getArgumentCompletions: activationCompletions,
    handler: resumeHandler,
  });
  // Per-activation result/feed (SPECIALISTS-4264): the command twins of the
  // model tools above, reading an earlier-session id through observability.db
  // exactly as the Claude /specialists result|feed verbs do.
  pi.registerCommand('specialists:result', {
    description: "Read one activation's complete result. Usage: /specialists:result <activation_id>",
    getArgumentCompletions: activationCommandCompletions,
    handler: (args, ctx) => resultFeedHandler('result', args, ctx),
  });
  pi.registerCommand('fleet:result', {
    description: "Compat alias for /specialists:result. Usage: /specialists:result <activation_id>",
    getArgumentCompletions: activationCommandCompletions,
    handler: (args, ctx) => resultFeedHandler('result', args, ctx),
  });
  pi.registerCommand('specialists:feed', {
    description: "Read one activation's event feed. Usage: /specialists:feed <activation_id> [lines]",
    getArgumentCompletions: activationCommandCompletions,
    handler: (args, ctx) => resultFeedHandler('feed', args, ctx),
  });
  pi.registerCommand('fleet:feed', {
    description: "Compat alias for /specialists:feed. Usage: /specialists:feed <activation_id> [lines]",
    getArgumentCompletions: activationCommandCompletions,
    handler: (args, ctx) => resultFeedHandler('feed', args, ctx),
  });


  // A child must never outlive the coordinator process. Best-effort: stop and
  // dispose every live activation when the pi session shuts down.
  pi.on('session_shutdown', async () => {
    // Stop the follow loop first: no parked waiter or in-flight refresh may
    // touch the host while its activations are being disposed below.
    followStopped = true;
    closeAllSubstrateDb();
    if (!host) return;
    if (!host) return;
    for (const snapshot of host.list()) {
      try {
        await disposeActivation(snapshot.activationId, 'session shutdown');
      } catch {
        // Disposal during shutdown is best-effort.
      }
    }
  });
}