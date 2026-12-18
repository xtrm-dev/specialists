export declare function getPiExtensionsPythonKernelPath(): string | null;
/** Alias used by session.ts injection site (kept short for the diff). */
export declare function resolvePiExtensionsPythonKernelPath(): string | null;
/** Test-only reset for the module-level cache. */
export declare function __resetPiExtensionsPythonKernelPathCacheForTest(): void;
/**
 * The python-kernel extension factory shape (SPECIALISTS-4487): pi instantiates
 * the default export with `(pi, opts?)`; the native host supplies it inline via
 * `extensionFactories` so it can pass the per-activation `envOverlay` a
 * path-loaded extension can never receive.
 */
export type PythonKernelExtensionFactory = (pi: unknown, opts?: {
    envOverlay?: Record<string, string | undefined>;
}) => void;
/**
 * Load the python-kernel factory from its resolved entry path. Returns
 * undefined when the module cannot load or exports no factory (e.g. a Node host
 * that cannot import the TS entrypoint) — callers fall back to path loading.
 */
export declare function loadPythonKernelFactory(path: string): Promise<PythonKernelExtensionFactory | undefined>;
export declare function getServiceKnowledgeExtensionPath(): string | null;
/** Alias used by session.ts injection site. */
export declare function resolveServiceKnowledgeExtensionPath(): string | null;
/** Test-only reset for the service-knowledge path cache. */
export declare function __resetServiceKnowledgeExtensionPathCacheForTest(): void;
//# sourceMappingURL=python-kernel-extension.d.ts.map