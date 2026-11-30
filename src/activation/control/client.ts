/**
 * Client side of the operator control channel: find the hosts that are running and call one.
 *
 * Discovery is a directory scan, not a daemon registry. The directory holds one `<pid>.json`
 * + `<pid>.sock` pair per live host, and a candidate is trusted only when its PID is alive
 * AND its recorded `proc_start` still matches — PID reuse would otherwise hand a caller a
 * stranger's socket. That is the same check the peer roster makes, for the same reason.
 */

import { connect } from 'node:net';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

import { controlDir, procStartOf } from './server.js';
import {
  CONTROL_DEFAULT_TIMEOUT_MS,
  CONTROL_PROTOCOL_VERSION,
  type ControlHostMeta,
  type ControlRequest,
  type ControlResponse,
} from './protocol.js';

export interface ControlHost extends ControlHostMeta {
  /** True when the process is alive and its start tick still matches the record. */
  live: boolean;
}

/** Every host the directory knows about, live first. Dead records are reported, not hidden. */
export function listControlHosts(dir: string = controlDir()): ControlHost[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const hosts: ControlHost[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    let meta: ControlHostMeta;
    try {
      meta = JSON.parse(readFileSync(`${dir}/${name}`, 'utf8')) as ControlHostMeta;
    } catch {
      continue;
    }
    if (typeof meta.pid !== 'number' || typeof meta.socket !== 'string') continue;
    const start = procStartOf(meta.pid);
    const live = start !== 0 && start === meta.proc_start && existsSync(meta.socket);
    hosts.push({ ...meta, live });
  }
  return hosts.sort((a, b) => Number(b.live) - Number(a.live) || b.started_at - a.started_at);
}

/** Find the host that owns `pid`. Used by the viewer to bind a pane to its dispatcher process. */
export function controlHostForPid(pid: number, dir: string = controlDir()): ControlHost | undefined {
  return listControlHosts(dir).find((host) => host.pid === pid && host.live);
}

/**
 * Send one request over one connection and read one response.
 *
 * The timeout is a hard deadline on the whole exchange, not per chunk: a host that accepted
 * the connection and then stalled must not hold an operator's click hostage.
 */
export function callControl(
  socketPath: string,
  request: Omit<ControlRequest, 'v'> & { v?: typeof CONTROL_PROTOCOL_VERSION },
  timeoutMs: number = CONTROL_DEFAULT_TIMEOUT_MS,
): Promise<ControlResponse> {
  const payload = JSON.stringify({ v: CONTROL_PROTOCOL_VERSION, ...request }) + '\n';
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    let settled = false;
    let buffer = '';
    const finish = (response: ControlResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(response);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, op: request.op, error: { code: 'internal', transport: true, message: `control call timed out after ${timeoutMs} ms` } });
    }, timeoutMs);
    timer.unref?.();

    socket.on('connect', () => socket.write(payload));
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
    });
    socket.on('end', () => {
      const text = buffer.trim();
      if (!text) {
        finish({ ok: false, op: request.op, error: { code: 'internal', transport: true, message: 'control host closed without a response' } });
        return;
      }
      try {
        finish(JSON.parse(text) as ControlResponse);
      } catch {
        finish({ ok: false, op: request.op, error: { code: 'internal', transport: true, message: 'control host returned malformed JSON' } });
      }
    });
    socket.on('error', (error: Error) => {
      finish({ ok: false, op: request.op, error: { code: 'internal', transport: true, message: error.message } });
    });
  });
}
