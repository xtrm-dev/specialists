/**
 * The host-side end of the operator control channel: one unix socket per host process.
 *
 * Started by the frontends (Pi extension, Claude MCP server) after they construct the host,
 * never by the constructor itself — tests construct hosts freely and must not litter the
 * user's home directory with sockets, and an embedder that does not want a control surface
 * should not get one by accident.
 *
 * Lifetime rules, all learned from the peer-registration module's approval conditions:
 *
 *   - **One socket per PROCESS, never per activation.** Activations come and go underneath
 *     it; the socket's identity is the host process.
 *   - **Cleanup only touches files this module wrote.** The directory is ours, the naming is
 *     ours (`<pid>.sock`, `<pid>.json`), and stale cleanup only removes pairs whose PID is
 *     dead or whose `proc_start` no longer matches — a live host is never unlinked.
 *   - **The socket never keeps the process alive.** `unref()` plus an `exit` hook: a host
 *     with no activations can still exit on its own terms.
 *   - **Mutating verbs run one at a time.** stop/resume/retry/reply change the fleet; two
 *     concurrent resumes of one activation would race inside the host's own state machine,
 *     so the server serializes them and refuses nothing on that account — it queues.
 */

import { chmodSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { DispatchRefusalReason } from '../rejection.js';
import type { ActivationId, ActivationSnapshot } from '../types.js';
import type { MessageId, PendingAsk } from '../interaction.js';
import type { ActivationStopOutcome } from '../native-host.js';
import {
  CONTROL_MAX_REQUEST_BYTES,
  CONTROL_PROTOCOL_VERSION,
  controlError,
  type ControlActivation,
  type ControlAsk,
  type ControlErrorCode,
  type ControlHostMeta,
  type ControlOp,
  type ControlRequest,
  type ControlResponse,
} from './protocol.js';

/**
 * The host operations the channel exposes. Narrow on purpose: the socket must not become a
 * second runtime API that can outrun the tools the dispatcher already has.
 */
export interface ControlTarget {
  list(): ActivationSnapshot[];
  inspect(activationId: ActivationId): ActivationSnapshot | undefined;
  pendingAsks(): PendingAsk[];
  stop(activationId: ActivationId, reason?: string): Promise<ActivationStopOutcome>;
  resume(activationId: ActivationId, prompt: string): Promise<unknown>;
  retry(activationId: ActivationId, opts?: { modelOverride?: string; prompt?: string }): Promise<unknown>;
  answer(messageId: MessageId, body: string): Promise<unknown>;
}

export interface ControlServerOptions {
  target: ControlTarget;
  /** Overrides the directory (tests, or an operator running several hosts deliberately). */
  dir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  packageVersion?: string;
}

export interface ControlServerHandle {
  meta: ControlHostMeta;
  path: string;
  close(): Promise<void>;
}

/** `$SPECIALISTS_CONTROL_DIR`, else `$XDG_STATE_HOME/specialists/control`, else `~/.local/state/...`. */
export function controlDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SPECIALISTS_CONTROL_DIR) return env.SPECIALISTS_CONTROL_DIR;
  const stateHome = env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state');
  return join(stateHome, 'specialists', 'control');
}

/** Raw `/proc/<pid>/stat` field 22, or 0 when unreadable. The same value the roster compares. */
export function procStartOf(pid: number): number {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const tail = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = Number(tail[19]);
    return Number.isFinite(start) ? start : 0;
  } catch {
    return 0;
  }
}

/**
 * The running package version, read from the package root beside `src/` and beside `dist/`.
 * A control client may want it to tell two builds apart; a failure to read it is not an error.
 */
function packageVersion(): string {
  try {
    const parsed = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function socketPathFor(dir: string, pid: number): string {
  return join(dir, `${pid}.sock`);
}

function metaPathFor(dir: string, pid: number): string {
  return join(dir, `${pid}.json`);
}

/**
 * Remove socket/meta pairs left by dead hosts. Runs at start only, and only inside the
 * control directory, with the naming this module owns.
 */
export function reapStaleControlFiles(dir: string): string[] {
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!name.endsWith('.sock') && !name.endsWith('.json')) continue;
    const pid = Number(name.replace(/\.(sock|json)$/, ''));
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const socket = socketPathFor(dir, pid);
    const meta = metaPathFor(dir, pid);
    const alive = procStartOf(pid) !== 0;
    let matches = alive;
    if (alive) {
      try {
        const recorded = JSON.parse(readFileSync(meta, 'utf8')) as Partial<ControlHostMeta>;
        matches = recorded.proc_start === procStartOf(pid);
      } catch {
        // A socket whose meta cannot be read still belongs to a live PID; keep the pair and
        // let the next host with a readable record decide. Erring towards live is the rule
        // this reaper documents: a live host must never lose its control surface here.
        matches = true;
      }
    }
    if (matches) continue;
    for (const file of [socket, meta]) {
      try {
        unlinkSync(file);
        removed.push(file);
      } catch {
        /* already gone */
      }
    }
  }
  return removed;
}

function projectActivation(snapshot: ActivationSnapshot): ControlActivation {
  return {
    activation_id: snapshot.activationId,
    specialist: snapshot.specialist,
    state: snapshot.state,
    access: snapshot.access,
    issue_ref: snapshot.issueRef,
    issue_id: snapshot.issueId,
    issue_revision: snapshot.issueRevision,
    attempt_id: snapshot.attemptId,
    pi_session_id: snapshot.piSessionId ?? null,
    worktree: snapshot.workspace.worktreePath,
    model: snapshot.resolvedModel,
    thinking_level: snapshot.thinkingLevel ?? null,
    turn_count: snapshot.turnCount ?? 0,
    token_usage: snapshot.tokenUsage
      ? {
          input_tokens: snapshot.tokenUsage.input_tokens ?? 0,
          output_tokens: snapshot.tokenUsage.output_tokens ?? 0,
          cache_creation_tokens: snapshot.tokenUsage.cache_creation_tokens ?? 0,
          cache_read_tokens: snapshot.tokenUsage.cache_read_tokens ?? 0,
        }
      : null,
    started_at: snapshot.startedAt,
    last_activity_at: snapshot.lastActivityAt,
    purpose: snapshot.purpose ?? null,
  };
}

function projectAsk(ask: PendingAsk): ControlAsk {
  return {
    message_id: ask.message.messageId,
    activation_id: ask.message.activationId,
    attempt_id: ask.message.attemptId,
    kind: ask.message.kind,
    asked_at: ask.askedAt,
    body: ask.message.body,
  };
}

/**
 * Accept a parsed request only when the envelope is the versioned shape the protocol
 * declares. Anything else is refused as `bad_request` before a handler sees it: an
 * unchecked cast would let a non-string activation_id or a non-numeric v reach the verbs.
 * Optional fields are checked too, because every verb calls `.trim()` on them outside its
 * own try; a wrong-typed field would otherwise reject the request promise unobserved.
 */
const OPTIONAL_STRING_FIELDS = ['activation_id', 'reason', 'prompt', 'model_override', 'message_id', 'body'] as const;

function toControlRequest(value: unknown): ControlRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.v !== 'number' || typeof record.op !== 'string' || record.op.length === 0) return null;
  for (const field of OPTIONAL_STRING_FIELDS) {
    const fieldValue = record[field];
    if (fieldValue !== undefined && typeof fieldValue !== 'string') return null;
  }
  return record as unknown as ControlRequest;
}

/**
 * Map a thrown host error onto a protocol code. The host's own messages are kept verbatim in
 * `message`, so a caller never has to guess what happened; the code only classifies.
 */
function classify(error: unknown): ControlResponse {
  const message = error instanceof Error ? error.message : String(error);
  // The host's own dispatch refusal is the real wrong-state answer for resume/retry; the
  // message is prose, so classify by the structured reason, not by a regex over it.
  const name = error instanceof Error ? error.name : '';
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (name === 'DispatchRejectedError' && typeof reason === 'string') {
    const code = dispatchReasonCode(reason);
    if (code) return controlError(code, message);
    // An unclassified dispatch reason is a host-side failure of a request the envelope
    // accepted; `internal` is the honest answer, and it keeps a new reason from silently
    // telling an operator their correctly formed request was malformed. The totality test
    // below is what keeps this default rare.
    return controlError('internal', message);
  }
  if (/not found|unknown activation|no such|no activation/i.test(message)) {
    return controlError('not_found', message);
  }
  if (/not (settled|waiting|running|resumable)|already|cannot|only .* (can|may)/i.test(message)) {
    return controlError('invalid_state', message);
  }
  return controlError('internal', message);
}

// One code for every wire refusal reason, keyed by the canonical union in ../rejection.ts.
// The compiler proves totality: add a reason to DISPATCH_REFUSAL_REASONS and this file fails
// to typecheck until the reason has a code. Do not go back to a hand-written subset — four
// review rounds found this map incomplete exactly that way (a guessed set, then a missed
// workspace_held_by_another_writer, then two throw wrappers the scan could not see).
//
// Most reasons are dispatch-time refusals that a control verb never produces; they still
// need an answer because resume/retry re-enter dispatch. The grouping is what the request
// can fix: a malformed or unserviceable request is bad_request, a state or lease conflict is
// invalid_state, a missing work item is not_found, and a host fault is internal.
export const DISPATCH_REASON_CODES: Readonly<Record<DispatchRefusalReason, ControlErrorCode>> = {
  unknown_specialist: 'not_found',
  work_item_store_unavailable: 'internal',
  parent_ref_and_ref: 'bad_request',
  kind_and_ref: 'bad_request',
  parent_ref_without_contract: 'bad_request',
  kind_without_contract: 'bad_request',
  contract_and_ref: 'bad_request',
  unknown_kind: 'bad_request',
  parent_unresolvable: 'not_found',
  parent_terminal: 'invalid_state',
  issue_not_dispatchable: 'invalid_state',
  no_work_ref: 'bad_request',
  issue_unresolvable: 'not_found',
  issue_revision_diverged: 'invalid_state',
  empty_tool_contract: 'bad_request',
  required_pre_script_failed: 'internal',
  pi_sdk_resource_loader_unavailable: 'internal',
  invalid_thinking_override: 'bad_request',
  no_model_configured: 'bad_request',
  model_unavailable: 'bad_request',
  claude_bridge_unavailable: 'bad_request',
  claude_bridge_route_model_mismatch: 'bad_request',
  extension_tool_shadowed: 'internal',
  extension_discovery_failed: 'internal',
  context_unresolvable: 'not_found',
  mandatory_rules_unavailable: 'internal',
  preflight_failed: 'internal',
  unguardable_mutating_tools: 'internal',
  permission_guard_unavailable: 'internal',
  tool_contract_unsatisfied: 'internal',
  system_prompt_not_applied: 'internal',
  issue_binding_failed: 'internal',
  context_changed: 'invalid_state',
  workspace_isolation_unavailable: 'internal',
  workspace_held_by_another_writer: 'invalid_state',
  workspace_lease_uncertain: 'invalid_state',
  workspace_lease_not_held_by_caller: 'invalid_state',
  unknown_activation: 'not_found',
  not_resumable: 'invalid_state',
  not_steerable: 'invalid_state',
  review_params_unsupported: 'bad_request',
  invalid_pr_ref: 'bad_request',
  invalid_head_sha: 'bad_request',
  review_family_required: 'bad_request',
  reviewer_family_busy: 'invalid_state',
  review_head_unchanged: 'invalid_state',
  review_pr_required: 'bad_request',
  host_budget_exceeded: 'invalid_state',
  fix_round_requires_writer: 'bad_request',
  fix_round_head_moved: 'invalid_state',
  fix_round_file_missing: 'bad_request',
  fix_round_workspace_dirty: 'invalid_state',
};

/**
 * The code for a structured dispatch reason, or undefined when no throw site uses it.
 * Exported for the totality test: every literal under src/activation/ must answer here.
 */
export function dispatchReasonCode(reason: string): ControlErrorCode | undefined {
  return Object.prototype.hasOwnProperty.call(DISPATCH_REASON_CODES, reason)
    ? DISPATCH_REASON_CODES[reason as DispatchRefusalReason]
    : undefined;
}

function requireActivation(request: ControlRequest): ActivationId | null {
  const id = request.activation_id?.trim();
  return id ? (id as ActivationId) : null;
}

/**
 * Handle one parsed request. Exported for tests: the socket path is trivial, the verbs are
 * the part worth pinning.
 */
export async function handleControlRequest(
  target: ControlTarget,
  request: ControlRequest,
): Promise<ControlResponse> {
  if (request.v !== CONTROL_PROTOCOL_VERSION) {
    return controlError('unsupported_version', `protocol version ${String(request.v)} is not ${CONTROL_PROTOCOL_VERSION}`);
  }
  const op: ControlOp | undefined = request.op;
  if (!op) return controlError('bad_request', 'op is required');

  switch (op) {
    case 'ping':
      return { ok: true, op, data: { pong: true } };

    case 'status': {
      const asks = target.pendingAsks();
      return {
        ok: true,
        op,
        data: { activations: target.list().map(projectActivation), asks: asks.map(projectAsk) },
      };
    }

    case 'stop': {
      const id = requireActivation(request);
      if (!id) return controlError('bad_request', 'activation_id is required for stop');
      if (target.inspect(id) === undefined) return controlError('not_found', `no activation ${id}`);
      try {
        const outcome = await target.stop(id, request.reason?.trim() || 'operator request');
        return { ok: true, op, data: { activation_id: id, cancelled_asks: outcome.cancelledAskIds, abort_timed_out: outcome.abortTimedOut } };
      } catch (error) {
        return classify(error);
      }
    }

    case 'resume': {
      const id = requireActivation(request);
      if (!id) return controlError('bad_request', 'activation_id is required for resume');
      const prompt = request.prompt?.trim();
      if (!prompt) return controlError('bad_request', 'prompt is required for resume');
      if (target.inspect(id) === undefined) return controlError('not_found', `no activation ${id}`);
      try {
        await target.resume(id, prompt);
        return { ok: true, op, data: { activation_id: id } };
      } catch (error) {
        return classify(error);
      }
    }

    case 'retry': {
      const id = requireActivation(request);
      if (!id) return controlError('bad_request', 'activation_id is required for retry');
      if (target.inspect(id) === undefined) return controlError('not_found', `no activation ${id}`);
      try {
        await target.retry(id, {
          modelOverride: request.model_override?.trim() || undefined,
          prompt: request.prompt?.trim() || undefined,
        });
        return { ok: true, op, data: { activation_id: id } };
      } catch (error) {
        return classify(error);
      }
    }

    case 'reply': {
      const messageId = request.message_id?.trim();
      const body = request.body?.trim();
      if (!messageId) return controlError('bad_request', 'message_id is required for reply');
      if (!body) return controlError('bad_request', 'body is required for reply');
      try {
        const answered = await target.answer(messageId as MessageId, body);
        if (!answered) return controlError('not_found', `no outstanding ask ${messageId}`);
        return { ok: true, op, data: { message_id: messageId } };
      } catch (error) {
        return classify(error);
      }
    }

    default:
      return controlError('bad_request', `unknown op ${String(op)}`);
  }
}

/**
 * Read exactly one request.
 *
 * The protocol is newline-delimited, so the first newline is the end of the request: the
 * server must not wait for the peer to half-close, because a client keeps its socket open
 * expecting a response on it (the Rust/`socat` shape). A peer that sends no newline and
 * closes is still accepted, which keeps `printf '{"…"}' | nc -U` working.
 */
function readRequest(socket: Socket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let pending = '';
    let done = false;
    const settle = (result: { ok: true; value: unknown } | { ok: false; message: string }) => {
      if (done) return;
      done = true;
      if (result.ok) resolve(result.value);
      else reject(Object.assign(new Error(result.message), { code: 'bad_request' }));
    };
    const parse = (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return settle({ ok: false, message: 'empty request' });
      try {
        settle({ ok: true, value: JSON.parse(trimmed) });
      } catch {
        settle({ ok: false, message: 'request is not JSON' });
      }
    };
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > CONTROL_MAX_REQUEST_BYTES) {
        settle({ ok: false, message: 'request too large' });
        socket.destroy();
        return;
      }
      pending += chunk.toString('utf8');
      const newline = pending.indexOf('\n');
      if (newline >= 0 && !done) parse(pending.slice(0, newline));
    });
    socket.on('end', () => {
      if (!done) parse(pending);
    });
    socket.on('error', reject);
  });
}

/**
 * Start the control socket for one host process. Idempotent per process only in the sense
 * that a second call fails on `EADDRINUSE` — a host has one control surface, and a second
 * one would be a second answer to the same question.
 */
export async function startControlServer(options: ControlServerOptions): Promise<ControlServerHandle> {
  const now = options.now ?? (() => Date.now());
  const env = options.env ?? process.env;
  const dir = options.dir ?? controlDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* a directory we cannot chmod is one we also cannot protect; the socket mode still applies */
  }
  reapStaleControlFiles(dir);

  const pid = process.pid;
  const path = socketPathFor(dir, pid);
  const meta: ControlHostMeta = {
    v: CONTROL_PROTOCOL_VERSION,
    pid,
    proc_start: procStartOf(pid),
    cwd: process.cwd(),
    started_at: now(),
    package_version: options.packageVersion ?? packageVersion(),
    socket: path,
  };

  // Mutating verbs are serialized; reads are not, so status answers even while a stop runs.
  let mutations: Promise<unknown> = Promise.resolve();

  const server: Server = createServer((socket) => {
    void (async () => {
      let request: ControlRequest;
      try {
        const parsed = toControlRequest(await readRequest(socket));
        if (!parsed) {
          throw Object.assign(new Error('request must carry a numeric v, a string op, and string fields'), { code: 'bad_request' });
        }
        request = parsed;
      } catch (error) {
        const code = (error as { code?: string }).code === 'bad_request' ? 'bad_request' : 'internal';
        socket.end(JSON.stringify(controlError(code, error instanceof Error ? error.message : String(error))) + '\n');
        return;
      }
      // Nothing below may reject unobserved: a stray throw here would kill the host process
      // (and every activation in it), and the peer would wait for a reply that never comes.
      let response: ControlResponse;
      try {
        const op = (request as { op?: ControlOp }).op;
        const run = () => handleControlRequest(options.target, request);
        response = op && op !== 'status' && op !== 'ping'
          ? await (mutations = mutations.then(run, run))
          : await run();
      } catch (error) {
        response = controlError('internal', error instanceof Error ? error.message : String(error));
      }
      socket.end(JSON.stringify(response) + '\n');
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => resolve());
  });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* best effort; the directory mode is the primary boundary */
  }
  writeFileSync(metaPathFor(dir, pid), JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
  server.unref();

  const cleanup = () => {
    for (const file of [path, metaPathFor(dir, pid)]) {
      try {
        unlinkSync(file);
      } catch {
        /* already gone */
      }
    }
  };
  process.once('exit', cleanup);

  return {
    meta,
    path,
    async close() {
      process.removeListener('exit', cleanup);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    },
  };
}
