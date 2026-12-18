import { Database } from 'bun:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActivationForensicSink } from '../../../src/activation/forensic-sink.js';
import {
  NATIVE_LIFECYCLE_OBSERVABILITY_GAPS,
  NATIVE_SESSION_OBSERVABILITY_GAPS,
  captureNativeSessionStats,
  mapNativeLifecycleEvent,
  mapNativeSessionEvent,
  nativeSessionTokenUsage,
} from '../../../src/specialist/native-activation-observability.js';
import { createObservabilitySqliteClientAtPath } from '../../../src/specialist/observability-sqlite.js';

interface JobIdentityRow {
  job_id: string;
  participant_id: string | null;
  pi_session_id: string | null;
  workspace_id: string | null;
  attempt_no: number;
  attempt_id: string | null;
}

interface EventIdentityRow {
  seq: number;
  type: string;
  attempt_id: string | null;
}

interface ForensicIdentityRow {
  seq: number;
  participant_id: string | null;
  attempt_id: string | null;
  event_json: string;
}

describe('native activation observability parity', () => {
  let tempRoot: string;
  let dbPath: string;
  let client: ReturnType<typeof createObservabilitySqliteClientAtPath> | null;
  let raw: Database | null;

  // Worktree-local scratch, not /tmp: the shared box has a 2GB /tmp limit other
  // sessions keep hitting. Each test owns its subdir and removes it afterwards.
  const scratchRoot = join(import.meta.dirname, '..', '..', '.phase7-test-scratch');

  beforeEach(() => {
    tempRoot = join(scratchRoot, `native-observability-${crypto.randomUUID()}`);
    mkdirSync(tempRoot, { recursive: true });
    dbPath = join(tempRoot, 'observability.db');
    client = null;
    raw = null;
  });

  afterEach(() => {
    try { client?.close(); } catch { /* ignore */ }
    try { raw?.close(); } catch { /* ignore */ }
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('stores native and legacy jobs under one Bead query with full v15 lineage', () => {
    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const observability = client!;
    const beadId = 'unitAI-parity';
    const worktreePath = join(tempRoot, 'worktree');
    mkdirSync(worktreePath);

    // Existing legacy path: no identity override and canonical job-derived attempt ID.
    observability.upsertStatus({
      id: 'legacy-job', specialist: 'researcher', status: 'done', bead_id: beadId,
      session_id: 'legacy-pi', worktree_path: worktreePath, started_at_ms: Date.now(),
    });
    observability.appendEvent('legacy-job', 'researcher', beadId, {
      t: Date.now(), type: 'run_start', specialist: 'researcher', bead_id: beadId,
    });

    // Native path: lifecycle + public Pi AgentSession events use the same writer.
    const sink = createActivationForensicSink(observability);
    const base = {
      activationId: 'act:native', attemptId: 'att:native:1',
      participantId: 'specialist::researcher', specialist: 'researcher', beadId,
    };
    sink.emit({ ...base, name: 'activation_requested' });
    sink.emit({ ...base, name: 'activation_admitted', payload: {
      workspace: worktreePath, resolved_model: 'provider/model',
    } });
    sink.emit({ ...base, name: 'activation_started', payload: { pi_session_id: 'native-pi' } });

    const sessionBase = {
      ...base,
      piSessionId: 'native-pi',
      workspacePath: worktreePath,
    };
    sink.sessionEvent?.({ ...sessionBase, event: { type: 'turn_start' } });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'message_start', message: { role: 'assistant', provider: 'provider', model: 'model', content: [] },
    } });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'message_end', message: {
        role: 'assistant', provider: 'provider', model: 'model', stopReason: 'stop',
        usage: { input: 10, output: 4, totalTokens: 14 },
        content: [{ type: 'text', text: 'native answer' }],
      },
    } });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'tool_execution_start', toolCallId: 'tool-1', toolName: 'read', args: { path: 'README.md' },
    } });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'tool_execution_end', toolCallId: 'tool-1', toolName: 'read',
      result: { content: [{ type: 'text', text: 'ok' }] }, isError: false,
    } });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: 'retry one',
    } });
    sink.sessionEvent?.({ ...sessionBase, event: { type: 'auto_retry_end', attempt: 1, success: true } });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'auto_retry_start', attempt: 2, maxAttempts: 3, delayMs: 1, errorMessage: 'retry two',
    } });
    sink.sessionEvent?.({ ...sessionBase, event: { type: 'turn_end' } });
    sink.emit({ ...base, name: 'activation_completed', payload: { pi_session_id: 'native-pi' } });

    observability.close();
    client = null;
    raw = new Database(dbPath);

    // The query has no native/legacy branch: bead_id is the shared key.
    const jobs = raw.query(`
      SELECT job_id, participant_id, pi_session_id, workspace_id, attempt_no, attempt_id
      FROM specialist_jobs WHERE bead_id = ? ORDER BY job_id
    `).all(beadId) as JobIdentityRow[];
    expect(jobs.map(row => row.job_id)).toEqual(['act:native', 'legacy-job']);

    const nativeJob = jobs[0];
    expect(nativeJob).toEqual({
      job_id: 'act:native',
      participant_id: 'specialist::researcher',
      pi_session_id: 'native-pi',
      workspace_id: normalize(resolve(worktreePath)),
      attempt_no: 1,
      attempt_id: base.attemptId,
    });
    expect(jobs[1]?.attempt_id).toBe('legacy-job::attempt::1');
    expect((raw.query(
      'SELECT DISTINCT job_id FROM specialist_events WHERE bead_id = ? ORDER BY job_id',
    ).all(beadId) as Array<{ job_id: string }>).map(row => row.job_id)).toEqual(['act:native', 'legacy-job']);

    const events = raw.query(`
      SELECT seq, type, attempt_id FROM specialist_events
      WHERE job_id = 'act:native' ORDER BY seq
    `).all() as EventIdentityRow[];
    expect(events.map(row => row.type)).toEqual([
      // SPECIALISTS-123: activation_admitted now maps onto the shared `control_signal`
      // carrier, so the admission row is durable. It precedes run_start (the activation
      // is admitted before a session exists).
      'control_signal',
      'run_start', 'turn', 'meta', 'message', 'text', 'message', 'token_usage',
      'finish_reason', 'turn_summary', 'tool', 'tool', 'retry', 'retry', 'retry',
      'turn', 'run_complete',
    ]);
    // Pi auto-retries count activity within the host's attempt; they never mint identity.
    expect(events.every(row => row.attempt_id === base.attemptId)).toBe(true);
    const status = raw.query("SELECT status_json FROM specialist_jobs WHERE job_id = 'act:native'")
      .get() as { status_json: string };
    expect(JSON.parse(status.status_json).metrics.auto_retries).toBe(2);

    const forensic = raw.query(`
      SELECT seq, participant_id, attempt_id, event_json
      FROM specialist_forensic_events WHERE job_id = 'act:native' ORDER BY seq
    `).all() as ForensicIdentityRow[];
    expect(forensic).toHaveLength(events.length);
    // SPECIALISTS-123: activation_admitted is durable now, and it is emitted BEFORE
    // activation_started creates the session (admission is deliberately fail-closed before
    // any real session exists). It is therefore the ONE native row that legitimately carries
    // no pi_session_id. The exemption is scoped by IDENTITY, not by a blanket skip: the set of
    // rows omitting pi_session_id must be EXACTLY the single admission row, and every other
    // row must still be checked. A future pre-session row cannot slip under this exemption.
    const correlationOf = (row: ForensicIdentityRow): Record<string, unknown> =>
      (JSON.parse(row.event_json) as { correlation: Record<string, unknown> }).correlation;
    const sessionExemptRows = forensic.filter((row) => !('pi_session_id' in correlationOf(row)));
    expect(sessionExemptRows, 'exactly one pre-session row may omit pi_session_id').toHaveLength(1);
    expect(sessionExemptRows[0]).toBe(forensic[0]);
    const admissionEvent = JSON.parse(forensic[0]!.event_json) as {
      body?: { legacy_timeline_event?: Record<string, unknown> };
    };
    expect(admissionEvent.body?.legacy_timeline_event).toMatchObject({
      type: 'control_signal',
      action: 'activation_admitted',
    });
    expect(correlationOf(forensic[0]!)).toMatchObject({
      participant_id: 'specialist::researcher',
      attempt_id: base.attemptId,
      workspace_id: normalize(resolve(worktreePath)),
    });
    // Every non-exempt row (all rows from run_start onward) still adopts the session identity.
    for (let index = 1; index < forensic.length; index += 1) {
      const row = forensic[index]!;
      const event = JSON.parse(row.event_json) as { correlation: Record<string, unknown> };
      expect(row.attempt_id).toBe(events[index]?.attempt_id);
      expect(row.participant_id).toBe('specialist::researcher');
      expect(event.correlation).toMatchObject({
        participant_id: 'specialist::researcher',
        attempt_id: row.attempt_id,
        pi_session_id: 'native-pi',
        workspace_id: normalize(resolve(worktreePath)),
      });
    }
  });

  it('adopts each session and lifecycle identity while the job pointer stays latest', () => {
    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const sink = createActivationForensicSink(client);
    const base = {
      activationId: 'act:adopt', attemptId: 'att:adopt:1',
      participantId: 'specialist::researcher', specialist: 'researcher',
    };
    sink.emit({ ...base, name: 'activation_started' });
    sink.sessionEvent?.({
      ...base, attemptId: 'att:adopt:2', piSessionId: 'pi-adopt', workspacePath: tempRoot,
      event: { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1 },
    });
    // A late leg-of-origin event keeps its own identity, not the latest job pointer.
    sink.emit({ ...base, name: 'activation_settled' });
    sink.sessionEvent?.({
      ...base, piSessionId: 'pi-adopt', workspacePath: tempRoot, event: { type: 'turn_start' },
    });
    raw = new Database(dbPath);
    expect(raw.query('SELECT attempt_id FROM specialist_events ORDER BY seq').all()).toEqual([
      { attempt_id: base.attemptId }, { attempt_id: 'att:adopt:2' },
      { attempt_id: base.attemptId }, { attempt_id: base.attemptId },
    ]);
    expect(raw.query('SELECT attempt_no, attempt_id FROM specialist_jobs').get()).toEqual({
      attempt_no: 2, attempt_id: 'att:adopt:2',
    });
  });

  it('never lets a blank session identity clear the projected pi_session_id', () => {
    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const observability = client!;
    const sink = createActivationForensicSink(observability);
    const base = {
      activationId: 'act:blank', attemptId: 'att:blank:1',
      participantId: 'specialist::researcher', specialist: 'researcher', beadId: 'unitAI-blank',
    };
    sink.emit({ ...base, name: 'activation_started', payload: { pi_session_id: 'pi-real' } });
    // The host passes `snapshot.piSessionId ?? ''`; a blank must not clobber the row.
    sink.sessionEvent?.({ ...base, piSessionId: '', workspacePath: tempRoot, event: { type: 'turn_start' } });
    observability.close();
    client = null;
    raw = new Database(dbPath);
    expect(raw.query("SELECT pi_session_id FROM specialist_jobs WHERE job_id = 'act:blank'").get()).toEqual({
      pi_session_id: 'pi-real',
    });
  });

  it('accumulates token_usage across messages instead of replacing it (unitAI-beqby.15)', () => {
    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const observability = client!;
    const sink = createActivationForensicSink(observability);
    const base = {
      activationId: 'act:spend', attemptId: 'att:spend:1',
      participantId: 'specialist::researcher', specialist: 'researcher', beadId: 'unitAI-spend',
    };
    const assistantEnd = (usage: Record<string, number>) => ({
      type: 'message_end', message: {
        role: 'assistant', stopReason: 'stop', usage,
        content: [{ type: 'text', text: 'answer' }],
      },
    });
    sink.emit({ ...base, name: 'activation_started', payload: { pi_session_id: 'pi-spend' } });
    // Reset shape (Spark symptom 1): the old replace showed 206 after 293.
    sink.sessionEvent?.({ ...base, piSessionId: 'pi-spend', workspacePath: tempRoot, event: assistantEnd({ input: 293, output: 739 }) });
    sink.sessionEvent?.({ ...base, piSessionId: 'pi-spend', workspacePath: tempRoot, event: assistantEnd({ input: 206, output: 204 }) });
    // Cumulative growth shape (Spark symptom 2): add the growth, not the counter.
    sink.sessionEvent?.({ ...base, piSessionId: 'pi-spend', workspacePath: tempRoot, event: assistantEnd({ input: 500, output: 300 }) });
    observability.close();
    client = null;
    raw = new Database(dbPath);
    const row = raw.query("SELECT status_json FROM specialist_jobs WHERE job_id = 'act:spend'").get() as { status_json: string };
    const metrics = (JSON.parse(row.status_json) as { metrics?: { token_usage?: Record<string, number> } }).metrics;
    expect(metrics?.token_usage?.input_tokens).toBe(293 + 206 + (500 - 206));
    expect(metrics?.token_usage?.output_tokens).toBe(739 + 204 + (300 - 204));
  });

  it('persists settle output to last_output and results, surviving dispose (unitAI-u3mqu)', () => {    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const observability = client!;
    const sink = createActivationForensicSink(observability);
    const base = {
      activationId: 'act:settle', attemptId: 'att:settle:1',
      participantId: 'specialist::researcher', specialist: 'researcher', beadId: 'unitAI-settle',
    };
    const output = 'SETTLE OUTPUT unitAI-u3mqu';
    sink.emit({ ...base, name: 'activation_started', payload: { pi_session_id: 'pi-settle' } });
    sink.sessionEvent?.({ ...base, piSessionId: 'pi-settle', workspacePath: tempRoot, event: {
      type: 'message_end', message: {
        role: 'assistant', stopReason: 'stop',
        content: [{ type: 'text', text: output }],
      },
    } });
    // Authoritative host payload, byte-equal to ActivationResult.output.
    sink.emit({ ...base, name: 'activation_completed', payload: { pi_session_id: 'pi-settle', output } });
    sink.emit({ ...base, name: 'activation_disposed', payload: { reason: 'operator request' } });
    observability.close();
    client = null;
    raw = new Database(dbPath);
    expect(raw.query("SELECT last_output FROM specialist_jobs WHERE job_id = 'act:settle'").get()).toEqual({
      last_output: output,
    });
    expect(raw.query("SELECT output FROM specialist_results WHERE job_id = 'act:settle'").get()).toEqual({
      output,
    });
    // Redaction path unchanged: the forensic row stays marked redacted.
    const forensic = raw.query(
      "SELECT redaction_status FROM specialist_forensic_events WHERE job_id = 'act:settle' AND event_name = 'job.completed'",
    ).get() as { redaction_status: string } | undefined;
    expect(forensic?.redaction_status).toBe('redacted');
  });

  it('renumbers duplicate seqs instead of failing the batch (unitAI-dd52z supersedes rollback-on-duplicate)', () => {
    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const status = {
      id: 'act:atomic', specialist: 'researcher', status: 'running' as const,
      bead_id: 'unitAI-atomic', session_id: 'pi-atomic', worktree_path: tempRoot,
      started_at_ms: Date.now(),
    };

    // Retried jobs and second writers reuse seqs; the writer renumbers (dd52z)
    // instead of throwing, so the batch commits with distinct seqs. The old
    // rollback-on-duplicate expectation predates that design and cannot hold.
    expect(() => client!.upsertStatusWithEvents(status, [
      { t: Date.now(), seq: 1, type: 'turn', phase: 'start' },
      { t: Date.now(), seq: 1, type: 'turn', phase: 'end' },
    ], { attemptId: 'att:atomic:1', attemptNo: 1 })).not.toThrow();

    client!.close();
    client = null;
    raw = new Database(dbPath);
    expect(raw.query("SELECT COUNT(*) AS count FROM specialist_jobs WHERE job_id = 'act:atomic'").get()).toEqual({ count: 1 });
    const seqs = raw.query("SELECT seq AS seq FROM specialist_events WHERE job_id = 'act:atomic' ORDER BY seq").all() as Array<{ seq: number }>;
    expect(seqs.map((r) => r.seq)).toEqual([1, 2]);
  });

  it('uses only shared event kinds and names every intentional native gap', () => {
    expect(mapNativeSessionEvent({ type: 'turn_start' }).map(event => event.type)).toEqual(['turn']);
    expect(mapNativeSessionEvent({
      type: 'tool_execution_start', toolCallId: '1', toolName: 'read', args: {},
    }).map(event => event.type)).toEqual(['tool']);
    expect(mapNativeSessionEvent({ type: 'auto_retry_start', attempt: 1 }).map(event => event.type)).toEqual(['retry']);
    expect(mapNativeSessionEvent({ type: 'queue_update' })).toEqual([]);

    const lifecycleContext = { startedAtMs: Date.now() };
    const lifecycleBase = { activationId: 'act:dedup', specialist: 'researcher' };
    for (const alias of [
      'turn_started', 'turn_completed', 'retry_started', 'retry_completed',
      'compaction_started', 'compaction_completed',
    ]) {
      expect(mapNativeLifecycleEvent({ ...lifecycleBase, name: alias }, lifecycleContext)).toBeNull();
    }
    expect(mapNativeLifecycleEvent(
      { ...lifecycleBase, name: 'activation_settled' }, lifecycleContext,
    )?.type).toBe('status_change');
    // XTRM-93 N3: the resume boundary re-enters running (defect 2 fix).
    expect(mapNativeLifecycleEvent(
      { ...lifecycleBase, name: 'activation_resumed' }, lifecycleContext,
    )).toMatchObject({ type: 'status_change', status: 'running' });

    expect(Object.keys(NATIVE_LIFECYCLE_OBSERVABILITY_GAPS)).toEqual(expect.arrayContaining([
      'activation_requested', 'step_contract_compiled',
      'activation_starting', 'output_validation_started',
      'output_validation_passed', 'output_validation_failed', 'activation_disposed',
      // lease_acquired, lease_denied, lease_uncertain and tool_blocked were listed here and
      // are now MAPPED as control_signal rows (unitAI-rrdnt.58): a blocked write has to leave
      // a durable trace, and "no legacy equivalent" makes them uncomparable rather than
      // unimportant. lease_released and lease_reconciled stay gaps — teardown of a lease that
      // was granted is already implied by the activation's terminal event.
      // activation_resumed was listed here and is now MAPPED to status_change
      // running (XTRM-93 N3): resume re-enters running, and the old "re-enters
      // at turn_start" rationale was false for phase accounting — the
      // accumulator's turn branch never touches phase.
      'lease_released', 'lease_reconciled',
      'clarification_requested', 'clarification_answered',
      'escalation_raised', 'escalation_resolved',
      'turn_started', 'turn_completed',
      'retry_started', 'retry_completed', 'compaction_started', 'compaction_completed',
    ]));
    expect(Object.keys(NATIVE_SESSION_OBSERVABILITY_GAPS)).toEqual(expect.arrayContaining([
      'agent_start', 'agent_end', 'agent_settled', 'message_update', 'message_user', 'queue_update',
      'entry_appended', 'session_info_changed', 'thinking_level_changed',
      'summarization_retry_scheduled', 'summarization_retry_attempt_start',
      'summarization_retry_finished', 'bash_execution_update',
    ]));
  });
});

// ── SPECIALISTS-120: native settlement capture and reconciliation ─────────────
describe('skipped fallback durability (SPECIALISTS-4425)', () => {
  it('keeps `skipped` and names the never-started model, instead of looking like a cycle', () => {
    const row = mapNativeLifecycleEvent({
      activationId: 'act:test',
      attemptId: 'att:test',
      name: 'model_fallback',
      payload: {
        from_model: 'claude-bridge/claude-sonnet-5-5',
        to_model: 'commandcode/deepseek/deepseek-v4.1-flash',
        not_started_model: 'commandcode/deepseek/deepseek-v4.1-flash',
        error_class: 'transient',
        terminal: true,
        skipped: true,
        note: 'fallback skipped: the primary is served by the Claude Code route',
        resolved_model: 'claude-bridge/claude-sonnet-5-5',
      },
    }, 1_700_000_000_000);

    expect(row).toMatchObject({
      type: 'model_change',
      action: 'cycle_model',
      // The model that RAN, not the one that was not started.
      model: 'claude-bridge/claude-sonnet-5-5',
      previous_model: 'claude-bridge/claude-sonnet-5-5',
      skipped: true,
      not_started_model: 'commandcode/deepseek/deepseek-v4.1-flash',
      terminal: true,
      resolved_model: 'claude-bridge/claude-sonnet-5-5',
    });
  });

  it('leaves a real cycle unmarked', () => {
    const row = mapNativeLifecycleEvent({
      activationId: 'act:test',
      attemptId: 'att:test',
      name: 'model_fallback',
      payload: {
        from_model: 'primaryprov/primary-model',
        to_model: 'fallbackprov/fallback-model',
        error_class: 'transient',
        terminal: false,
      },
    }, 1_700_000_000_000);

    expect(row).toMatchObject({ model: 'fallbackprov/fallback-model', terminal: false });
    expect((row as Record<string, unknown>).skipped).toBeUndefined();
    expect((row as Record<string, unknown>).not_started_model).toBeUndefined();
  });
});

describe('native Pi usage telemetry (SPECIALISTS-120)', () => {
  const CONTEXT = { startedAtMs: 1_000 };

  it('nativeSessionTokenUsage carries provider fields verbatim and marks provider provenance', () => {
    const usage = nativeSessionTokenUsage({
      type: 'message_end',
      message: {
        role: 'assistant',
        usage: {
          input: 100, output: 50, cacheRead: 1000, cacheWrite: 2000, cacheWrite1h: 1500,
          reasoning: 30, totalTokens: 3150,
          cost: { input: 0.001, output: 0.002, cacheRead: 0.003, cacheWrite: 0.004, total: 0.01 },
        },
      },
    });
    expect(usage?.cache_write_1h_tokens).toBe(1500);
    expect(usage?.reasoning_tokens).toBe(30);
    expect(usage?.total_tokens).toBe(3150);
    expect(usage?.cost?.total).toBe(0.01);
    expect(usage?.usage_source).toBe('provider_usage');
    expect(usage?.pi_usage).toMatchObject({ cacheWrite1h: 1500 });
  });

  it('nativeSessionTokenUsage reads toolResult usage too, so the summed side can match Pi', () => {
    const usage = nativeSessionTokenUsage({ type: 'message_end', message: { role: 'toolResult', usage: { input: 7, output: 3 } } });
    expect(usage?.input_tokens).toBe(7);
    expect(nativeSessionTokenUsage({ type: 'message_end', message: { role: 'user' } })).toBeUndefined();
    expect(nativeSessionTokenUsage({ type: 'message_end', message: { role: 'assistant' } })).toBeUndefined();
  });

  it('maps session_stats_captured onto its own terminal timeline type', () => {
    const event = mapNativeLifecycleEvent({
      activationId: 'act:120', specialist: 'executor', beadId: 'bd-120', name: 'session_stats_captured',
      payload: {
        session_stats: {
          sessionId: 'sess-120',
          tokens: { input: 2142, output: 16, cacheRead: 0, cacheWrite: 0, total: 2158 },
          cost: 0.00016465,
          contextUsage: { tokens: 2158, contextWindow: 1_000_000, percent: 0.2158 },
        },
      },
    }, CONTEXT, 2_000);

    expect(event?.type).toBe('session_stats');
    expect((event as { session_stats?: { tokens?: { total?: number } } }).session_stats?.tokens?.total).toBe(2158);
    expect((event as { source?: string }).source).toBe('settlement');
  });

  it('maps a capture failure to an explicit error event rather than dropping it', () => {
    const event = mapNativeLifecycleEvent({
      activationId: 'act:120', specialist: 'executor', name: 'session_stats_failed',
      payload: { error: 'get_session_stats did not answer within 25ms', timeout_ms: 25 },
    }, CONTEXT, 2_000);

    expect(event?.type).toBe('session_stats_error');
    expect((event as { error_message?: string }).error_message).toMatch(/did not answer/);
    expect((event as { timeout_ms?: number }).timeout_ms).toBe(25);
  });

  it('run_complete carries cost, the session snapshot, the reconciliation and the Pi version', () => {
    const event = mapNativeLifecycleEvent({
      activationId: 'act:120', specialist: 'executor', beadId: 'bd-120', name: 'activation_completed',
    }, {
      ...CONTEXT,
      resolvedModel: 'zai/glm-5.3-flash',
      tokenUsage: {
        input_tokens: 2142, output_tokens: 16, cache_read_tokens: 0, cache_creation_tokens: 0,
        total_tokens: 2158, cost: { total: 0.00016465 },
      },
      sessionStats: {
        tokens: { input: 2142, output: 16, cacheRead: 0, cacheWrite: 0, total: 2158 },
        cost: 0.00016465,
      },
      piVersion: '0.85.1',
    }, 3_000);

    expect(event?.type).toBe('run_complete');
    const complete = event as { pi_version?: string; metrics?: { cost?: { total?: number }; reconciliation?: { reconciled: boolean; fields: Record<string, { delta: number }> }; pi_version?: string } };
    expect(complete.pi_version).toBe('0.85.1');
    expect(complete.metrics?.cost?.total).toBeCloseTo(0.00016465, 10);
    expect(complete.metrics?.pi_version).toBe('0.85.1');
    expect(complete.metrics?.reconciliation?.reconciled).toBe(true);
    expect(complete.metrics?.reconciliation?.fields.total.delta).toBe(0);
  });

  it('captureNativeSessionStats is bounded and reports a non-answering session instead of hanging', async () => {
    const start = Date.now();
    const result = await captureNativeSessionStats({ getSessionStats: (() => new Promise(() => {})) as never }, 25);
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(result.stats).toBeUndefined();
    expect(result.error).toMatch(/did not answer within 25ms/);
  });

  it('captureNativeSessionStats reports a session double without the accessor', async () => {
    const result = await captureNativeSessionStats({} as never, 25);
    expect(result.stats).toBeUndefined();
    expect(result.error).toMatch(/does not expose getSessionStats/);
  });

  it('captureNativeSessionStats normalizes a live-shaped SessionStats', async () => {
    const result = await captureNativeSessionStats({
      getSessionStats: () => ({
        sessionId: 'sess-live',
        userMessages: 1,
        assistantMessages: 1,
        totalMessages: 2,
        tokens: { input: 2142, output: 16, cacheRead: 0, cacheWrite: 0, total: 2158 },
        cost: 0.00016465,
        contextUsage: { tokens: 2158, contextWindow: 1_000_000, percent: 0.2158 },
      }),
    } as never, 1_000);
    expect(result.error).toBeUndefined();
    expect(result.stats?.tokens?.total).toBe(2158);
    expect(result.stats?.contextUsage?.percent).toBe(0.2158);
    expect(result.stats?.sessionFile).toBeUndefined();
  });
});

// ── SPECIALISTS-120 F1: both native accumulators must agree on a compacted run ────────────
describe('native compacted-run reconciliation (SPECIALISTS-120 F1)', () => {
  let tempRoot: string;
  let dbPath: string;
  let client: ReturnType<typeof createObservabilitySqliteClientAtPath> | null;

  // Worktree-local scratch, not /tmp: the shared box has a 2GB /tmp limit other
  // sessions keep hitting. Each test owns its subdir and removes it afterwards.
  const scratchRoot = join(import.meta.dirname, '..', '..', '.phase7-test-scratch');

  beforeEach(() => {
    tempRoot = join(scratchRoot, `native-compacted-${crypto.randomUUID()}`);
    mkdirSync(tempRoot, { recursive: true });
    dbPath = join(tempRoot, 'observability.db');
    client = null;
  });

  afterEach(() => {
    try { client?.close(); } catch { /* ignore */ }
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('a compacted native run folds the summarization usage, so it reconciles with Pi (F1)', () => {
    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const observability = client!;
    const sink = createActivationForensicSink(observability);

    const base = {
      activationId: 'act:compact',
      attemptId: 'att:compact:1',
      participantId: 'specialist::executor',
      specialist: 'executor',
      beadId: 'bd-compact',
    };
    sink.emit({ ...base, name: 'activation_requested' });
    sink.emit({ ...base, name: 'activation_admitted', payload: { resolved_model: 'zai/glm-5.3-flash' } });
    sink.emit({ ...base, name: 'activation_started', payload: { pi_session_id: 'pi-compact' } });
    const sessionBase = { ...base, piSessionId: 'pi-compact', workspacePath: join(tempRoot, 'worktree') };

    // One assistant message, then a compaction. Pi bills the summarization call and counts it
    // in its session totals, but it never arrives as a `message_end` — it rides on
    // `compaction_end.result.usage`. Both are provider reports.
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'message_end',
      message: {
        role: 'assistant',
        usage: { input: 1_000, output: 20, totalTokens: 1_020, cost: { total: 0.4 } },
      },
    } });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'compaction_end',
      reason: 'threshold',
      aborted: false,
      willRetry: false,
      result: {
        tokensBefore: 5_000,
        estimatedTokensAfter: 900,
        usage: { input: 800, output: 12, totalTokens: 812, cost: { total: 0.1 } },
      },
    } });

    // Pi's own session totals include that summarization call: 1_020 + 812 tokens, 0.4 + 0.1.
    sink.emit({ ...base, name: 'session_stats_captured', payload: {
      session_stats: {
        sessionId: 'pi-compact',
        tokens: { input: 1_800, output: 32, cacheRead: 0, cacheWrite: 0, total: 1_832 },
        cost: 0.5,
        contextUsage: { tokens: 1_832, contextWindow: 1_000_000, percent: 21.58 },
      },
      pi_version: '0.85.1',
    } });
    sink.emit({ ...base, name: 'activation_completed', payload: { pi_session_id: 'pi-compact' } });

    const status = observability.readStatus('act:compact');
    expect(status).not.toBeNull();
    const metrics = status!.metrics;

    // The F1 symptom: folding only the mapped TOKEN_USAGE rows left the summed side exactly one
    // summarization call short (1_020 of 1_832), so the projection said `reconciled: false` with
    // a delta equal to that call. Both native accumulators must agree with Pi here.
    expect(metrics?.token_usage?.total_tokens).toBe(1_832);
    expect(metrics?.token_usage?.input_tokens).toBe(1_800);
    expect(metrics?.reconciliation?.reconciled).toBe(true);
    expect(metrics?.reconciliation?.fields.total).toEqual({ summed: 1_832, session_stats: 1_832, delta: 0 });
    expect(metrics?.reconciliation?.fields.input.delta).toBe(0);
    expect(metrics?.reconciliation?.fields.cost?.delta).toBe(0);

    // F4: the native status row carries Pi's own context reading with its provenance, using the
    // same vocabulary the legacy supervisor publishes.
    expect(status!.context_pct).toBe(21.58);
    expect(status!.context_pct_source).toBe('pi_session_stats');

    // The terminal timeline row carries the same reconciliation, not just the status row.
    const complete = observability.readEvents('act:compact').find((event) => event.type === 'run_complete');
    const completeMetrics = (complete as { metrics?: { reconciliation?: { reconciled?: boolean; fields?: { total?: { delta?: number } } } } })?.metrics;
    expect(completeMetrics?.reconciliation?.reconciled).toBe(true);
    expect(completeMetrics?.reconciliation?.fields?.total?.delta).toBe(0);
  });

  // SPECIALISTS-120 validation 3, unit-level: the F1 leg above covers one message plus
  // compaction. This extends the same reconciliation across TWO turns, where the summed side
  // must accumulate per-message usage over the compaction boundary (assistant + toolResult in
  // turn 1, the summarization call, then turn 2's post-compaction message) and still match
  // Pi's session totals exactly at settlement.
  it('a two-turn native run accumulates usage across the compaction and reconciles with Pi (SPECIALISTS-120)', () => {
    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const observability = client!;
    const sink = createActivationForensicSink(observability);

    const base = {
      activationId: 'act:two-turn',
      attemptId: 'att:two-turn:1',
      participantId: 'specialist::executor',
      specialist: 'executor',
      beadId: 'bd-two-turn',
    };
    sink.emit({ ...base, name: 'activation_requested' });
    sink.emit({ ...base, name: 'activation_admitted', payload: { resolved_model: 'zai/glm-5.3-flash' } });
    sink.emit({ ...base, name: 'activation_started', payload: { pi_session_id: 'pi-two-turn' } });
    const sessionBase = { ...base, piSessionId: 'pi-two-turn', workspacePath: join(tempRoot, 'worktree') };

    const assistantEnd = (input: number, output: number, cost: number) => ({
      type: 'message_end',
      message: {
        role: 'assistant',
        usage: { input, output, totalTokens: input + output, cost: { total: cost } },
      },
    });

    // Turn 1: an assistant reply and its tool-reported usage.
    sink.sessionEvent?.({ ...sessionBase, event: { type: 'turn_start' } });
    sink.sessionEvent?.({ ...sessionBase, event: assistantEnd(2_000, 30, 0.2) });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'message_end',
      message: { role: 'toolResult', usage: { input: 1_200, output: 10, totalTokens: 1_210, cost: { total: 0.08 } } },
    } });
    sink.sessionEvent?.({ ...sessionBase, event: { type: 'turn_end' } });

    // Compaction between the turns: Pi bills the summarization call here, never as a message.
    sink.sessionEvent?.({ ...sessionBase, event: { type: 'compaction_start', reason: 'threshold' } });
    sink.sessionEvent?.({ ...sessionBase, event: {
      type: 'compaction_end',
      reason: 'threshold',
      aborted: false,
      willRetry: false,
      result: {
        tokensBefore: 5_000,
        estimatedTokensAfter: 900,
        usage: { input: 1_100, output: 12, totalTokens: 1_112, cost: { total: 0.07 } },
      },
    } });

    // Turn 2, after the compaction: a fresh assistant reply.
    sink.sessionEvent?.({ ...sessionBase, event: { type: 'turn_start' } });
    sink.sessionEvent?.({ ...sessionBase, event: assistantEnd(900, 25, 0.15) });
    sink.sessionEvent?.({ ...sessionBase, event: { type: 'turn_end' } });

    // Pi's own totals cover all four reports: input 2,000+1,200+1,100+900, output 30+10+12+25,
    // total 2,030+1,210+1,112+925, cost 0.2+0.08+0.07+0.15.
    sink.emit({ ...base, name: 'session_stats_captured', payload: {
      session_stats: {
        sessionId: 'pi-two-turn',
        tokens: { input: 5_200, output: 77, cacheRead: 0, cacheWrite: 0, total: 5_277 },
        cost: 0.5,
        contextUsage: { tokens: 5_277, contextWindow: 1_000_000, percent: 0.5277 },
      },
      pi_version: '0.85.1',
    } });
    sink.emit({ ...base, name: 'activation_completed', payload: { pi_session_id: 'pi-two-turn' } });

    const status = observability.readStatus('act:two-turn');
    expect(status).not.toBeNull();
    const metrics = status!.metrics;

    // The run really was two turns with one compaction.
    expect(metrics?.turns).toBe(2);
    expect(metrics?.auto_compactions).toBe(1);

    // Per-message usage accumulated across BOTH turns, including the toolResult and the
    // summarization call — not replaced by the last message, not double-counted.
    expect(metrics?.token_usage?.input_tokens).toBe(5_200);
    expect(metrics?.token_usage?.output_tokens).toBe(77);
    expect(metrics?.token_usage?.total_tokens).toBe(5_277);
    expect(metrics?.token_usage?.cost?.total).toBeCloseTo(0.5, 10);

    // The terminal snapshot reconciles: every field's delta is zero.
    expect(metrics?.reconciliation?.reconciled).toBe(true);
    expect(metrics?.reconciliation?.fields.total).toEqual({ summed: 5_277, session_stats: 5_277, delta: 0 });
    expect(metrics?.reconciliation?.fields.input.delta).toBe(0);
    expect(metrics?.reconciliation?.fields.output.delta).toBe(0);
    expect(metrics?.reconciliation?.fields.cost?.delta).toBe(0);

    // run_complete carries the summed totals and the same reconciliation.
    const complete = observability.readEvents('act:two-turn').find((event) => event.type === 'run_complete');
    const completeMetrics = (complete as { metrics?: { token_usage?: { total_tokens?: number; input_tokens?: number }; reconciliation?: { reconciled?: boolean } } })?.metrics;
    expect(completeMetrics?.token_usage?.total_tokens).toBe(5_277);
    expect(completeMetrics?.token_usage?.input_tokens).toBe(5_200);
    expect(completeMetrics?.reconciliation?.reconciled).toBe(true);

    // Each turn's assistant usage also survives as its own timeline row; the summarization
    // call rides on the compaction_end row, so every report stays individually inspectable.
    const events = observability.readEvents('act:two-turn');
    expect(events.filter((event) => event.type === 'token_usage')
      .map((event) => (event as { token_usage?: { total_tokens?: number } }).token_usage?.total_tokens))
      .toEqual([2_030, 925]);
    const compactionUsage = events.find((event) => event.type === 'compaction' && event.phase === 'end') as { token_usage?: { total_tokens?: number } } | undefined;
    expect(compactionUsage?.token_usage?.total_tokens).toBe(1_112);
    // SPECIALISTS-114: the manual/threshold/overflow distinction rides both canonical rows.
    const compactionStart = events.find((event) => event.type === 'compaction' && event.phase === 'start') as { reason?: string } | undefined;
    expect(compactionStart?.reason).toBe('threshold');
    expect((compactionUsage as { reason?: string } | undefined)?.reason).toBe('threshold');
  });

  it('lease_released and activation_disposed reasons persist on the status row, never on status.error (SPECIALISTS-114)', () => {
    client = createObservabilitySqliteClientAtPath(dbPath);
    expect(client).not.toBeNull();
    const observability = client!;
    const sink = createActivationForensicSink(observability);
    const base = {
      activationId: 'act:alias-reasons',
      attemptId: 'att:alias-reasons:1',
      participantId: 'specialist::executor',
      specialist: 'executor',
      beadId: 'bd-alias-reasons',
    };
    sink.emit({ ...base, name: 'activation_started', payload: { pi_session_id: 'pi-alias' } });
    sink.emit({ ...base, name: 'lease_released', payload: { workspace: '/w', reason: 'settled' } });
    let status = observability.readStatus('act:alias-reasons');
    expect(status).not.toBeNull();
    expect((status!.metrics as Record<string, unknown>).lease_release_reason).toBe('settled');
    // De-pollution intact (ec69c6c5): a lifecycle reason is not an error.
    expect(status!.error).toBeUndefined();

    sink.emit({ ...base, name: 'activation_disposed', payload: { reason: 'operator request' } });
    status = observability.readStatus('act:alias-reasons');
    expect(status).not.toBeNull();
    const metrics = status!.metrics as Record<string, unknown>;
    expect(metrics.disposal_reason).toBe('operator request');
    // The earlier lease reason survives later projection writes.
    expect(metrics.lease_release_reason).toBe('settled');
    expect(status!.error).toBeUndefined();
  });
});
