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
/** A loaded python-kernel factory plus its env-overlay capability. */
export interface LoadedPythonKernel {
    factory: PythonKernelExtensionFactory;
    /**
     * True only when the loaded build exports PYTHON_KERNEL_ENV_OVERLAY_SUPPORT
     * (core >= the envOverlay release). Older installs ignore the option and
     * spawn from the host env — callers must keep the visible fallback for them.
     */
    supportsEnvOverlay: boolean;
}
/**
 * Load the python-kernel factory from its resolved entry path. Returns
 * undefined when the module cannot load or exports no factory (e.g. a Node host
 * that cannot import the TS entrypoint) — callers fall back to path loading.
 */
export declare function loadPythonKernelFactory(path: string): Promise<LoadedPythonKernel | undefined>;
export declare function getServiceKnowledgeExtensionPath(): string | null;
/** Alias used by session.ts injection site. */
export declare function resolveServiceKnowledgeExtensionPath(): string | null;
/** Test-only reset for the service-knowledge path cache. */
export declare function __resetServiceKnowledgeExtensionPathCacheForTest(): void;
//# sourceMappingURL=python-kernel-extension.d.ts.map