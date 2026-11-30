/**
 * Client side of the operator control channel: find the hosts that are running and call one.
 *
 * Discovery is a directory scan, not a daemon registry. The directory holds one `<pid>.json`
 * + `<pid>.sock` pair per live host, and a candidate is trusted only when its PID is alive
 * AND its recorded `proc_start` still matches — PID reuse would otherwise hand a caller a
 * stranger's socket. That is the same check the peer roster makes, for the same reason.
 */
import { CONTROL_PROTOCOL_VERSION, type ControlHostMeta, type ControlRequest, type ControlResponse } from './protocol.js';
export interface ControlHost extends ControlHostMeta {
    /** True when the process is alive and its start tick still matches the record. */
    live: boolean;
}
/** Every host the directory knows about, live first. Dead records are reported, not hidden. */
export declare function listControlHosts(dir?: string): ControlHost[];
/** Find the host that owns `pid`. Used by the viewer to bind a pane to its dispatcher process. */
export declare function controlHostForPid(pid: number, dir?: string): ControlHost | undefined;
/**
 * Send one request over one connection and read one response.
 *
 * The timeout is a hard deadline on the whole exchange, not per chunk: a host that accepted
 * the connection and then stalled must not hold an operator's click hostage.
 */
export declare function callControl(socketPath: string, request: Omit<ControlRequest, 'v'> & {
    v?: typeof CONTROL_PROTOCOL_VERSION;
}, timeoutMs?: number): Promise<ControlResponse>;
//# sourceMappingURL=client.d.ts.map