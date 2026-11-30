// `sp control` — reach a native activation host the way `xt` reaches a tmux worker.
//
// The Fleet tool list is a projection the dispatcher's model reads. This verb is for the
// operator: list what a specific host process really holds, and stop / resume / retry /
// reply without going through the dispatcher's next turn. It talks to the host's unix
// socket (src/activation/control/server.ts) and therefore reports the host's own state,
// not a reconstruction from transcripts.
//
// Exit codes are part of the contract, because a script needs to distinguish "the verb was
// refused" from "no host is running":
//   0  the verb succeeded
//   1  the host refused (bad request, not found, invalid state)
//   2  usage error, or no live host / ambiguous host selection

import { bold, cyan, dim, green, red, yellow } from './format-helpers.js';
import { callControl, listControlHosts, type ControlHost } from '../activation/control/client.js';
import type { ControlActivation, ControlAsk } from '../activation/control/protocol.js';
import { activationDisplayEntry, fleetDisplayHeader } from '../tools/specialist/specialist-display.js';

export const CONTROL_USAGE = [
  'Usage: specialists control <verb> [options]',
  '',
  'Talk to a running native activation host (the process that owns the activations).',
  '',
  'Verbs:',
  '  status [--json]              List live hosts and the activations each one holds',
  '  stop <activation-id> [--reason <text>]',
  '                               Stop and dispose one activation',
  '  resume <activation-id> <prompt>',
  '                               Resume a settled activation with a new instruction',
  '  retry <activation-id> [--model <name>] [--prompt <text>]',
  '                               Re-run a failed activation',
  '  reply <message-id> <body>    Answer one outstanding ask',
  '',
  'Host selection:',
  '  --host <pid>                 Talk to one host (default: the single live host)',
  '  --socket <path>              Talk to an explicit socket',
  '',
  'Examples:',
  '  specialists control status',
  '  specialists control stop act:9a61d0c4-341 --reason "operator: wrong issue"',
  '  specialists control reply msg:612982c6-5b7 "use the 5199 preview"',
  '',
].join('\n');

interface ControlArgs {
  verb: string;
  positional: string[];
  host?: number;
  socket?: string;
  reason?: string;
  model?: string;
  prompt?: string;
  json: boolean;
}

function parseArgs(argv: readonly string[]): ControlArgs {
  const args: ControlArgs = { verb: '', positional: [], json: false };
  const rest = [...argv];
  args.verb = rest.shift() ?? '';
  while (rest.length > 0) {
    const token = rest.shift() as string;
    if (token === '--json') { args.json = true; continue; }
    if (token === '--host') { args.host = Number(rest.shift()); continue; }
    if (token === '--socket') { args.socket = rest.shift(); continue; }
    if (token === '--reason') { args.reason = rest.shift(); continue; }
    if (token === '--model') { args.model = rest.shift(); continue; }
    if (token === '--prompt') { args.prompt = rest.shift(); continue; }
    if (token.startsWith('--')) throw new Error(`Unknown option: ${token}`);
    args.positional.push(token);
  }
  return args;
}

/** Pick the host to talk to: an explicit socket, an explicit pid, or the only live one. */
function selectHost(args: ControlArgs): { socket: string; host?: ControlHost } {
  const hosts = listControlHosts();
  if (args.socket) return { socket: args.socket };
  if (args.host !== undefined) {
    const match = hosts.find((host) => host.pid === args.host);
    if (!match) throw new Error(`No control host with pid ${args.host}`);
    if (!match.live) throw new Error(`Control host ${args.host} is not reachable (${match.socket})`);
    return { socket: match.socket, host: match };
  }
  const live = hosts.filter((host) => host.live);
  if (live.length === 0) throw new Error('No live activation host found. Is a dispatcher running with the native runtime?');
  if (live.length > 1) {
    const list = live.map((host) => `  ${host.pid}  ${host.cwd}`).join('\n');
    throw new Error(`More than one live host; choose one with --host <pid>:\n${list}`);
  }
  return { socket: (live[0] as ControlHost).socket, host: live[0] };
}

function stateColour(state: string): (text: string) => string {
  if (state === 'failed') return red;
  if (state === 'needs_reply' || state === 'escalated' || state === 'uncertain') return yellow;
  if (state === 'running' || state === 'starting') return green;
  return dim;
}

function printStatus(
  hosts: ControlHost[],
  payloads: Array<{ host: ControlHost; activations: ControlActivation[]; asks: ControlAsk[] }>,
): void {
  if (hosts.length === 0) {
    console.log(dim('No activation hosts are running.'));
    return;
  }
  for (const { host, activations, asks } of payloads) {
    // The display helpers accept the wire names directly, so no translation table and no
    // cast: a rename in either shape is a type error here rather than a blank row. The only
    // rewrite is `token_usage: null` ("no usage yet") to an absent field, which is what the
    // display type means by absent.
    const rows = activations.map((row) => {
      const { token_usage, ...wire } = row;
      return { row, view: { ...wire, ...(token_usage ? { token_usage } : {}) } };
    });
    const header = fleetDisplayHeader(rows.map(({ view }) => view), asks);
    console.log(`${bold(String(host.pid))} ${dim(host.cwd)} ${dim(`· ${header}`)}`);
    for (const { row, view } of rows) {
      const ask = asks.find((candidate) => candidate.activation_id === row.activation_id);
      const entry = activationDisplayEntry(view, ask);
      const verb = stateColour(String(row.state))(entry.state_verb.padEnd(12));
      const id = cyan(`${row.specialist}:${row.activation_id}`);
      console.log(`  ${entry.marker} ${id} ${verb} ${entry.work} ${dim(entry.metrics)}`);
    }
  }
}

export async function run(): Promise<void> {
  let args: ControlArgs;
  try {
    args = parseArgs(process.argv.slice(3));
  } catch (error) {
    console.error((error as Error).message);
    console.error(CONTROL_USAGE);
    process.exit(2);
  }

  try {
    if (args.verb === 'status' || args.verb === '') {
      const hosts = listControlHosts();
      const live = hosts.filter((host) => host.live);
      if (args.json) {
        const rows = await Promise.all(hosts.map(async (host) => {
          if (!host.live) return { host, activations: [], asks: [], reachable: false };
          const response = await callControl(host.socket, { op: 'status' });
          return { host, reachable: response.ok, ...(response.ok ? (response.data as object) : { activations: [], asks: [] }) };
        }));
        console.log(JSON.stringify({ hosts: rows }, null, 2));
        // The contract gives no-live-host and an unreachable live host exit 2, and --json
        // must not turn that into success for a script that ignores the payload.
        if (live.length === 0 || rows.some((row) => row.host.live && !row.reachable)) process.exit(2);
        return;
      }
      const payloads: Array<{ host: ControlHost; activations: ControlActivation[]; asks: ControlAsk[] }> = [];
      let unreachable = 0;
      for (const host of live) {
        const response = await callControl(host.socket, { op: 'status' });
        if (!response.ok) {
          console.error(`${red('unreachable')} ${host.pid} ${host.socket}: ${response.error.message}`);
          unreachable += 1;
          continue;
        }
        const data = response.data as { activations?: ControlActivation[]; asks?: ControlAsk[] };
        payloads.push({ host, activations: data.activations ?? [], asks: data.asks ?? [] });
      }
      printStatus(live, payloads);
      const dead = hosts.filter((host) => !host.live);
      if (dead.length > 0) console.log(dim(`${dead.length} stale host record(s) not shown`));
      if (live.length === 0 || unreachable > 0) process.exit(2);
      return;
    }

    const { socket } = selectHost(args);
    const respond = async (request: Parameters<typeof callControl>[1]) => {
      const response = await callControl(socket, request);
      if (response.ok) {
        console.log(JSON.stringify(response.data));
        return;
      }
      console.error(`${red(response.error.code)} ${response.error.message}`);
      // A dead or unresponsive socket is "no live host", not a refusal by the host.
      process.exit(response.error.transport ? 2 : 1);
    };

    if (args.verb === 'stop') {
      const id = args.positional[0];
      if (!id) throw new Error('stop requires an activation id');
      return respond({ op: 'stop', activation_id: id, ...(args.reason ? { reason: args.reason } : {}) });
    }
    if (args.verb === 'resume') {
      const [id, ...rest] = args.positional;
      const prompt = (args.prompt ?? rest.join(' ')).trim();
      if (!id) throw new Error('resume requires an activation id');
      if (!prompt) throw new Error('resume requires a prompt');
      return respond({ op: 'resume', activation_id: id, prompt });
    }
    if (args.verb === 'retry') {
      const id = args.positional[0];
      if (!id) throw new Error('retry requires an activation id');
      return respond({
        op: 'retry',
        activation_id: id,
        ...(args.model ? { model_override: args.model } : {}),
        ...(args.prompt ? { prompt: args.prompt } : {}),
      });
    }
    if (args.verb === 'reply') {
      const [messageId, ...rest] = args.positional;
      const body = rest.join(' ').trim();
      if (!messageId) throw new Error('reply requires a message id');
      if (!body) throw new Error('reply requires a body');
      return respond({ op: 'reply', message_id: messageId, body });
    }

    console.error(`Unknown control verb: ${args.verb}`);
    console.error(CONTROL_USAGE);
    process.exit(2);
  } catch (error) {
    console.error(red((error as Error).message));
    process.exit(2);
  }
}
