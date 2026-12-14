/**
 * CORE-2920: the live-agents report a specialists host publishes for the host budget gate.
 *
 * `xt budget check` counts agent processes. A Pi-runtime activation runs INSIDE its host (the
 * `bun` MCP server, or the Pi process itself) and has no process of its own, so activation
 * fan-out would be invisible to the agent cap. Each host therefore writes one small file,
 * `<dir>/<host pid>.json`, holding how many in-process activations it keeps alive; the gate sums
 * the files whose pid is still a live process of the user and ignores the rest.
 *
 * The contract is owned by Core (`cli/src/core/host-budget.ts`, `xtrm.live-agents.v1`; directory
 * `~/.xtrm/state/live-agents`, override `XTRM_LIVE_AGENTS_DIR`). An activation routed through
 * the Claude bridge already has a child `claude` process that the process count sees, so it is
 * NOT reported here: nothing is counted twice.
 */

import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isBridgedModel } from '../pi/claude-bridge.js';
import { runtimeWarn } from '../utils/runtime-diagnostics.js';
import type { ActivationSnapshot } from './types.js';

export const LIVE_AGENTS_SCHEMA = 'xtrm.live-agents.v1';

export function liveAgentsDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const override = env.XTRM_LIVE_AGENTS_DIR?.trim();
  return override ? override : join(home, '.xtrm', 'state', 'live-agents');
}

/** States in which an activation holds no live session: they are not agents. */
const NOT_LIVE = new Set<string>(['stopped', 'failed']);

/**
 * Activations that cost this host a session and have no process of their own: every
 * non-terminal activation that did not run through the Claude bridge. A settled activation keeps
 * its session (kept alive, resumable) and counts, as the doctrine counts idle sessions.
 */
export function countInProcessActivations(snapshots: readonly Pick<ActivationSnapshot, 'state' | 'resolvedModel'>[]): number {
  return snapshots.filter((s) => !NOT_LIVE.has(s.state) && !isBridgedModel(s.resolvedModel)).length;
}

export interface LiveAgentsReporter {
  /** Publish the current count. Cheap and idempotent: an unchanged count writes nothing. */
  update(count: number): void;
  /** Remove this host's report. Safe to call twice. */
  close(): void;
}

export const NULL_LIVE_AGENTS_REPORTER: LiveAgentsReporter = { update() {}, close() {} };

const open = new Set<LiveAgentsReporter>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const reporter of open) reporter.close();
  });
}

/** One file per host process; best effort, and a write failure is said once. */
export function createFileLiveAgentsReporter(input: { dir?: string; pid?: number } = {}): LiveAgentsReporter {
  const dir = input.dir ?? liveAgentsDir();
  const pid = input.pid ?? process.pid;
  const file = join(dir, `${pid}.json`);
  let last = 0;
  let warned = false;
  const warn = (error: unknown): void => {
    if (warned) return;
    warned = true;
    runtimeWarn('live-agents', `cannot publish the live-agents report ${file}: ${error instanceof Error ? error.message : String(error)}; the host budget cap will not see this host's in-process activations`);
  };
  const reporter: LiveAgentsReporter = {
    update(count) {
      if (count === last) return;
      try {
        if (count === 0) {
          rmSync(file, { force: true });
        } else {
          mkdirSync(dir, { recursive: true });
          const temporary = `${file}.${pid}.tmp`;
          writeFileSync(temporary, JSON.stringify({ schema: LIVE_AGENTS_SCHEMA, pid, inProcessActivations: count, updatedAt: new Date().toISOString() }));
          renameSync(temporary, file);
        }
        last = count;
      } catch (error) {
        warn(error);
      }
    },
    close() {
      open.delete(reporter);
      try {
        rmSync(file, { force: true });
      } catch {
        // Nothing to clean up; a stale file is ignored by the reader once the pid is gone.
      }
      last = 0;
    },
  };
  open.add(reporter);
  installExitHook();
  return reporter;
}
