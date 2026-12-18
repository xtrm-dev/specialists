export type RuntimeDiagnosticsSink = (line: string) => void;
/** Install the process-wide sink. `null` discards runtime diagnostics. */
export declare function setRuntimeDiagnosticsSink(next: RuntimeDiagnosticsSink | null): void;
/** Restore the CLI default (stderr). Tests use this; production code does not. */
export declare function resetRuntimeDiagnosticsSink(): void;
/**
 * Redirect runtime diagnostics to the canonical file sink under `root`, once
 * per distinct path. This is the in-process boundary install: the native host
 * constructor calls it, and the Pi coordinator extension calls it at factory
 * load — BEFORE any tool handler can build a SpecialistLoader. (The gap this
 * closes: `specialist_list` builds its own loader without constructing the
 * host, so with the stderr default its claude_bridge shadow warnings painted
 * raw lines over the coordinator TUI, above the editor.) Re-installing the
 * same path is a no-op; installing a different root switches the file.
 */
export declare function installRuntimeDiagnosticsFileSink(root: string): string;
/** Canonical file sink location, beside the other `.specialists` runtime state. */
export declare function runtimeDiagnosticsSinkPath(root: string): string;
/**
 * A sink that appends to `path` and never throws: a diagnostics write must not abort
 * an activation, and an unwritable path must not degrade the run.
 */
export declare function createFileDiagnosticsSink(path: string): RuntimeDiagnosticsSink;
/** A runtime warning: emitted in CLI mode, redirected away from stdio in-process. */
export declare function runtimeWarn(tag: string, message: string, detail?: unknown): void;
/** A runtime debug line: emitted only under `DEBUG`, redirected in-process. */
export declare function runtimeDebug(tag: string, message: string, detail?: unknown): void;
//# sourceMappingURL=runtime-diagnostics.d.ts.map