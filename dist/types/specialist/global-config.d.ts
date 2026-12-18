import * as z from 'zod';
declare const CONFIG_FILENAME = "user.json";
declare const SPECIALISTS_SUBDIR = "specialists";
export declare const GLOBAL_USER_CONFIG_DOC = "./overrides-guide.md";
export type GlobalConfigSource = 'xdg' | 'config-home' | 'legacy';
export interface GlobalUserConfigPath {
    /** Absolute path to user.json (may not exist yet). */
    path: string;
    /** Whether the resolved path currently exists on disk. */
    exists: boolean;
    /** Which resolution rule produced this path. */
    source: GlobalConfigSource;
}
/**
 * Resolve the global user-config path. Resolution order:
 *   1. $XDG_CONFIG_HOME/specialists/user.json      -> source: 'xdg'
 *   2. $HOME/.config/specialists/user.json         -> source: 'config-home'
 *   3. $HOME/.specialists/user.json (read-only)    -> source: 'legacy'
 *
 * When $XDG_CONFIG_HOME is set it always wins (write target).
 * When unset, config-home is the write target; legacy is a read-only
 * fallback surfaced only when config-home is absent but legacy exists.
 */
/**
 * The Specialist names an operator layer actually holds. The reserved switch key is not a
 * Specialist, so it must never be offered as one: `sp edit --global nope.execution.model` used to
 * list `claude_bridge` under "Available", which reads as an editable definition named that.
 */
export declare function listGlobalSpecialistNames(config: Record<string, unknown>): string[];
export declare function getGlobalUserConfigPath(): GlobalUserConfigPath;
export declare const OverrideExecutionSchema: z.ZodObject<{
    model: z.ZodNullable<z.ZodString>;
    fallback_model: z.ZodNullable<z.ZodString>;
    fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
    /**
     * Model per Issue SCRUTINY level (SPECIALISTS-4542). Listed in `OVERRIDE_ALLOWED_EXECUTION_FIELDS`
     * (a model-selection field, like `model` and `fallback_models`), so it is settable here too.
     * Not in the seeded template: a table is opt-in, and a null placeholder in every entry would only
     * add churn to `sp init --global` and `sp doctor`.
     */
    model_by_scrutiny: z.ZodOptional<z.ZodNullable<z.ZodObject<{
        LOW: z.ZodOptional<z.ZodString>;
        MEDIUM: z.ZodOptional<z.ZodString>;
        HIGH: z.ZodOptional<z.ZodString>;
        CRITICAL: z.ZodOptional<z.ZodString>;
    }, "strict", z.ZodTypeAny, {
        LOW?: string | undefined;
        MEDIUM?: string | undefined;
        HIGH?: string | undefined;
        CRITICAL?: string | undefined;
    }, {
        LOW?: string | undefined;
        MEDIUM?: string | undefined;
        HIGH?: string | undefined;
        CRITICAL?: string | undefined;
    }>>>;
    timeout_ms: z.ZodNullable<z.ZodNumber>;
    stall_timeout_ms: z.ZodNullable<z.ZodNumber>;
    interactive: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
    thinking_level: z.ZodNullable<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
    max_retries: z.ZodNullable<z.ZodNumber>;
    /** Workspace-lease waiver for read-tier observers (mirrors specialist `execution.lease_waiver`). */
    lease_waiver: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
    /**
     * Opt-in Claude Code route (SPECIALISTS-4405). Listed in
     * `OVERRIDE_ALLOWED_EXECUTION_FIELDS`, so it belongs here too: a field the allowlist advertises
     * must be settable, or the CLI rejects a route the docs say is configurable.
     */
    claude_bridge: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
    prompt_limit_bytes: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    stdout_limit_bytes: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodNullable<z.ZodBoolean>>>;
}, "strict", z.ZodTypeAny, {
    model: string | null;
    fallback_model: string | null;
    timeout_ms: number | null;
    stall_timeout_ms: number | null;
    max_retries: number | null;
    thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
    model_by_scrutiny?: {
        LOW?: string | undefined;
        MEDIUM?: string | undefined;
        HIGH?: string | undefined;
        CRITICAL?: string | undefined;
    } | null | undefined;
    fallback_models?: string[] | null | undefined;
    interactive?: boolean | null | undefined;
    stdout_limit_bytes?: number | null | undefined;
    prompt_limit_bytes?: number | null | undefined;
    lease_waiver?: boolean | null | undefined;
    claude_bridge?: boolean | null | undefined;
    extensions?: Record<string, boolean | null> | undefined;
}, {
    model: string | null;
    fallback_model: string | null;
    timeout_ms: number | null;
    stall_timeout_ms: number | null;
    max_retries: number | null;
    thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
    model_by_scrutiny?: {
        LOW?: string | undefined;
        MEDIUM?: string | undefined;
        HIGH?: string | undefined;
        CRITICAL?: string | undefined;
    } | null | undefined;
    fallback_models?: string[] | null | undefined;
    interactive?: boolean | null | undefined;
    stdout_limit_bytes?: number | null | undefined;
    prompt_limit_bytes?: number | null | undefined;
    lease_waiver?: boolean | null | undefined;
    claude_bridge?: boolean | null | undefined;
    extensions?: Record<string, boolean | null> | undefined;
}>;
/**
 * Reserved top-level key in `~/.config/specialists/user.json` for switches that apply to the
 * operator's machine rather than to one Specialist (SPECIALISTS-4405).
 *
 * It is NOT a specialist name: the record schema below filters it out before validation, exactly
 * like the `_` metadata keys, or a single switch would invalidate every override in the file.
 */
export declare const CLAUDE_BRIDGE_SWITCH_KEY = "claude_bridge";
/** The provider prefix every selectable bridge model must carry. */
export declare const CLAUDE_BRIDGE_MODEL_PREFIX = "claude-bridge/";
/** A model the bridge route can serve. A non-bridged string is refused at write time. */
export declare const ClaudeBridgeModelSchema: z.ZodEffects<z.ZodString, string, string>;
/**
 * The operator's whole Claude Code route selection (SPECIALISTS-4442, Option A).
 *
 * This block is the ONLY operator-side selector: `enabled` is machine consent, `specialists` is
 * the explicit allow list, and `default_model`/`models` name the bridged models. When
 * `specialists` is present it is authoritative both ways for `execution.claude_bridge` and
 * `execution.model` — the loader applies it after every other layer, so no repository layer can
 * enable the route or redirect a listed Specialist.
 *
 * Absent `specialists` keeps the legacy rule (the merged definition flag decides) so the change
 * is a rollout, not a flag day. `specialists: []` means "no Specialist", never "all".
 */
export declare const ClaudeBridgeBlockSchema: z.ZodEffects<z.ZodObject<{
    enabled: z.ZodDefault<z.ZodBoolean>;
    default_model: z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>;
    specialists: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodEffects<z.ZodString, string, string>>>;
}, "strict", z.ZodTypeAny, {
    enabled: boolean;
    specialists?: string[] | undefined;
    default_model?: string | undefined;
    models?: Record<string, string> | undefined;
}, {
    specialists?: string[] | undefined;
    enabled?: boolean | undefined;
    default_model?: string | undefined;
    models?: Record<string, string> | undefined;
}>, {
    enabled: boolean;
    specialists?: string[] | undefined;
    default_model?: string | undefined;
    models?: Record<string, string> | undefined;
}, {
    specialists?: string[] | undefined;
    enabled?: boolean | undefined;
    default_model?: string | undefined;
    models?: Record<string, string> | undefined;
}>;
export type ClaudeBridgeBlock = z.infer<typeof ClaudeBridgeBlockSchema>;
/** @deprecated Use {@link ClaudeBridgeBlockSchema}: the switch is now the whole route selection. */
export declare const ClaudeBridgeSwitchSchema: z.ZodEffects<z.ZodObject<{
    enabled: z.ZodDefault<z.ZodBoolean>;
    default_model: z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>;
    specialists: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodEffects<z.ZodString, string, string>>>;
}, "strict", z.ZodTypeAny, {
    enabled: boolean;
    specialists?: string[] | undefined;
    default_model?: string | undefined;
    models?: Record<string, string> | undefined;
}, {
    specialists?: string[] | undefined;
    enabled?: boolean | undefined;
    default_model?: string | undefined;
    models?: Record<string, string> | undefined;
}>, {
    enabled: boolean;
    specialists?: string[] | undefined;
    default_model?: string | undefined;
    models?: Record<string, string> | undefined;
}, {
    specialists?: string[] | undefined;
    enabled?: boolean | undefined;
    default_model?: string | undefined;
    models?: Record<string, string> | undefined;
}>;
export interface ClaudeBridgeBlockRead {
    /** The file holds a `claude_bridge` key. */
    present: boolean;
    /** The validated block, or null when absent or invalid. */
    block: ClaudeBridgeBlock | null;
    /** Structured reason the block could not be used; null when absent or valid. */
    error: string | null;
    /**
     * Names the raw block appears to list, even when it fails validation. Lets the route refusal
     * name a Specialist the operator asked for instead of routing it off silently.
     */
    listedNames: string[];
    /** Absolute path of the file that was read. */
    path: string;
}
/**
 * Read + validate the reserved block. Deliberately separate from the sparse-layer read: this one
 * follows `operatorClaudeBridgeEnabled` and NEVER throws, so the loader, the route reader and
 * `sp doctor` all observe the same failure instead of two different ones (SPECIALISTS-4442, Q5.3).
 */
export declare function readClaudeBridgeBlock(location?: GlobalUserConfigPath, readFile?: (path: string) => string): ClaudeBridgeBlockRead;
export declare const GlobalSpecialistOverrideSchema: z.ZodObject<{
    execution: z.ZodObject<{
        model: z.ZodNullable<z.ZodString>;
        fallback_model: z.ZodNullable<z.ZodString>;
        fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
        /**
         * Model per Issue SCRUTINY level (SPECIALISTS-4542). Listed in `OVERRIDE_ALLOWED_EXECUTION_FIELDS`
         * (a model-selection field, like `model` and `fallback_models`), so it is settable here too.
         * Not in the seeded template: a table is opt-in, and a null placeholder in every entry would only
         * add churn to `sp init --global` and `sp doctor`.
         */
        model_by_scrutiny: z.ZodOptional<z.ZodNullable<z.ZodObject<{
            LOW: z.ZodOptional<z.ZodString>;
            MEDIUM: z.ZodOptional<z.ZodString>;
            HIGH: z.ZodOptional<z.ZodString>;
            CRITICAL: z.ZodOptional<z.ZodString>;
        }, "strict", z.ZodTypeAny, {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        }, {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        }>>>;
        timeout_ms: z.ZodNullable<z.ZodNumber>;
        stall_timeout_ms: z.ZodNullable<z.ZodNumber>;
        interactive: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
        thinking_level: z.ZodNullable<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
        max_retries: z.ZodNullable<z.ZodNumber>;
        /** Workspace-lease waiver for read-tier observers (mirrors specialist `execution.lease_waiver`). */
        lease_waiver: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
        /**
         * Opt-in Claude Code route (SPECIALISTS-4405). Listed in
         * `OVERRIDE_ALLOWED_EXECUTION_FIELDS`, so it belongs here too: a field the allowlist advertises
         * must be settable, or the CLI rejects a route the docs say is configurable.
         */
        claude_bridge: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
        prompt_limit_bytes: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
        stdout_limit_bytes: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
        extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodNullable<z.ZodBoolean>>>;
    }, "strict", z.ZodTypeAny, {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    }, {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    }>;
    prompt: z.ZodOptional<z.ZodObject<{
        system_prompt_mode: z.ZodNullable<z.ZodEnum<["append", "replace"]>>;
    }, "strict", z.ZodTypeAny, {
        system_prompt_mode: "replace" | "append" | null;
    }, {
        system_prompt_mode: "replace" | "append" | null;
    }>>;
    stall_detection: z.ZodOptional<z.ZodObject<{
        waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    }, "strict", z.ZodTypeAny, {
        waiting_auto_close_ms?: number | null | undefined;
    }, {
        waiting_auto_close_ms?: number | null | undefined;
    }>>;
    /**
     * Legacy sp CLI only: native activations ignore it (SPECIALISTS-52).
     * OPTIONAL since SPECIALISTS-4400: requiring a legacy-only field in the
     * override layer made every whole-document global write fail on entries
     * that omit it. Still accepted under `.strict()` (existing entries keep
     * validating); an absent key inherits the base default via the loader's
     * skip-if-absent merge. Removal from the base schema follows the
     * convergence ADR once no consumer survives.
     */
    beads_write_notes: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
    notes_mode: z.ZodOptional<z.ZodNullable<z.ZodEnum<["full-trail", "final-only"]>>>;
    output_file: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    skills: z.ZodObject<{
        paths: z.ZodArray<z.ZodString, "many">;
    }, "strict", z.ZodTypeAny, {
        paths: string[];
    }, {
        paths: string[];
    }>;
    mandatory_rules: z.ZodOptional<z.ZodObject<{
        template_sets: z.ZodNullable<z.ZodArray<z.ZodString, "many">>;
    }, "strict", z.ZodTypeAny, {
        template_sets: string[] | null;
    }, {
        template_sets: string[] | null;
    }>>;
}, "strict", z.ZodTypeAny, {
    execution: {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    };
    skills: {
        paths: string[];
    };
    prompt?: {
        system_prompt_mode: "replace" | "append" | null;
    } | undefined;
    stall_detection?: {
        waiting_auto_close_ms?: number | null | undefined;
    } | undefined;
    mandatory_rules?: {
        template_sets: string[] | null;
    } | undefined;
    output_file?: string | null | undefined;
    notes_mode?: "full-trail" | "final-only" | null | undefined;
    beads_write_notes?: boolean | null | undefined;
}, {
    execution: {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    };
    skills: {
        paths: string[];
    };
    prompt?: {
        system_prompt_mode: "replace" | "append" | null;
    } | undefined;
    stall_detection?: {
        waiting_auto_close_ms?: number | null | undefined;
    } | undefined;
    mandatory_rules?: {
        template_sets: string[] | null;
    } | undefined;
    output_file?: string | null | undefined;
    notes_mode?: "full-trail" | "final-only" | null | undefined;
    beads_write_notes?: boolean | null | undefined;
}>;
export type GlobalSpecialistOverride = z.infer<typeof GlobalSpecialistOverrideSchema>;
/** Every required leaf dot-path of `schema` (optional subtrees contribute none). */
export declare function requiredLeafPaths(schema: z.ZodTypeAny, prefix?: string): string[];
/**
 * Dot-paths present in `value` but not declared by `schema`, recursing through
 * declared object keys. Record-typed subtrees (e.g. `execution.extensions`)
 * accept free keys and contribute none. Used for strict `unknown` keys on the
 * override layer and informational `passthrough` keys on specialist files.
 */
export declare function unknownKeyPaths(schema: z.ZodTypeAny, value: unknown, prefix?: string, out?: string[]): string[];
/** The override layer's full required-leaf manifest, derived from the schema. */
export declare const GLOBAL_OVERRIDE_REQUIRED_LEAVES: readonly string[];
export interface OverrideEntryCompleteness {
    valid: boolean;
    missing: string[];
    unknown: string[];
}
/**
 * Completeness of one override entry in one pass (SPECIALISTS-4401): every
 * missing required leaf (not just the first parse error), every strict-schema
 * key the entry does not allow, and whether the entry parses at all.
 */
export declare function analyzeOverrideEntry(raw: unknown): OverrideEntryCompleteness;
export declare function getGlobalSpecialistOverrideLeafPaths(): readonly string[];
/** Top-level shape: { "<specialist-name>": GlobalSpecialistOverride }. Underscore keys are metadata sentinels. */
export declare const GlobalUserConfigSchema: z.ZodEffects<z.ZodRecord<z.ZodString, z.ZodObject<{
    execution: z.ZodObject<{
        model: z.ZodNullable<z.ZodString>;
        fallback_model: z.ZodNullable<z.ZodString>;
        fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
        /**
         * Model per Issue SCRUTINY level (SPECIALISTS-4542). Listed in `OVERRIDE_ALLOWED_EXECUTION_FIELDS`
         * (a model-selection field, like `model` and `fallback_models`), so it is settable here too.
         * Not in the seeded template: a table is opt-in, and a null placeholder in every entry would only
         * add churn to `sp init --global` and `sp doctor`.
         */
        model_by_scrutiny: z.ZodOptional<z.ZodNullable<z.ZodObject<{
            LOW: z.ZodOptional<z.ZodString>;
            MEDIUM: z.ZodOptional<z.ZodString>;
            HIGH: z.ZodOptional<z.ZodString>;
            CRITICAL: z.ZodOptional<z.ZodString>;
        }, "strict", z.ZodTypeAny, {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        }, {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        }>>>;
        timeout_ms: z.ZodNullable<z.ZodNumber>;
        stall_timeout_ms: z.ZodNullable<z.ZodNumber>;
        interactive: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
        thinking_level: z.ZodNullable<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
        max_retries: z.ZodNullable<z.ZodNumber>;
        /** Workspace-lease waiver for read-tier observers (mirrors specialist `execution.lease_waiver`). */
        lease_waiver: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
        /**
         * Opt-in Claude Code route (SPECIALISTS-4405). Listed in
         * `OVERRIDE_ALLOWED_EXECUTION_FIELDS`, so it belongs here too: a field the allowlist advertises
         * must be settable, or the CLI rejects a route the docs say is configurable.
         */
        claude_bridge: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
        prompt_limit_bytes: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
        stdout_limit_bytes: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
        extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodNullable<z.ZodBoolean>>>;
    }, "strict", z.ZodTypeAny, {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    }, {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    }>;
    prompt: z.ZodOptional<z.ZodObject<{
        system_prompt_mode: z.ZodNullable<z.ZodEnum<["append", "replace"]>>;
    }, "strict", z.ZodTypeAny, {
        system_prompt_mode: "replace" | "append" | null;
    }, {
        system_prompt_mode: "replace" | "append" | null;
    }>>;
    stall_detection: z.ZodOptional<z.ZodObject<{
        waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    }, "strict", z.ZodTypeAny, {
        waiting_auto_close_ms?: number | null | undefined;
    }, {
        waiting_auto_close_ms?: number | null | undefined;
    }>>;
    /**
     * Legacy sp CLI only: native activations ignore it (SPECIALISTS-52).
     * OPTIONAL since SPECIALISTS-4400: requiring a legacy-only field in the
     * override layer made every whole-document global write fail on entries
     * that omit it. Still accepted under `.strict()` (existing entries keep
     * validating); an absent key inherits the base default via the loader's
     * skip-if-absent merge. Removal from the base schema follows the
     * convergence ADR once no consumer survives.
     */
    beads_write_notes: z.ZodOptional<z.ZodNullable<z.ZodBoolean>>;
    notes_mode: z.ZodOptional<z.ZodNullable<z.ZodEnum<["full-trail", "final-only"]>>>;
    output_file: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    skills: z.ZodObject<{
        paths: z.ZodArray<z.ZodString, "many">;
    }, "strict", z.ZodTypeAny, {
        paths: string[];
    }, {
        paths: string[];
    }>;
    mandatory_rules: z.ZodOptional<z.ZodObject<{
        template_sets: z.ZodNullable<z.ZodArray<z.ZodString, "many">>;
    }, "strict", z.ZodTypeAny, {
        template_sets: string[] | null;
    }, {
        template_sets: string[] | null;
    }>>;
}, "strict", z.ZodTypeAny, {
    execution: {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    };
    skills: {
        paths: string[];
    };
    prompt?: {
        system_prompt_mode: "replace" | "append" | null;
    } | undefined;
    stall_detection?: {
        waiting_auto_close_ms?: number | null | undefined;
    } | undefined;
    mandatory_rules?: {
        template_sets: string[] | null;
    } | undefined;
    output_file?: string | null | undefined;
    notes_mode?: "full-trail" | "final-only" | null | undefined;
    beads_write_notes?: boolean | null | undefined;
}, {
    execution: {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    };
    skills: {
        paths: string[];
    };
    prompt?: {
        system_prompt_mode: "replace" | "append" | null;
    } | undefined;
    stall_detection?: {
        waiting_auto_close_ms?: number | null | undefined;
    } | undefined;
    mandatory_rules?: {
        template_sets: string[] | null;
    } | undefined;
    output_file?: string | null | undefined;
    notes_mode?: "full-trail" | "final-only" | null | undefined;
    beads_write_notes?: boolean | null | undefined;
}>>, Record<string, {
    execution: {
        model: string | null;
        fallback_model: string | null;
        timeout_ms: number | null;
        stall_timeout_ms: number | null;
        max_retries: number | null;
        thinking_level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
        model_by_scrutiny?: {
            LOW?: string | undefined;
            MEDIUM?: string | undefined;
            HIGH?: string | undefined;
            CRITICAL?: string | undefined;
        } | null | undefined;
        fallback_models?: string[] | null | undefined;
        interactive?: boolean | null | undefined;
        stdout_limit_bytes?: number | null | undefined;
        prompt_limit_bytes?: number | null | undefined;
        lease_waiver?: boolean | null | undefined;
        claude_bridge?: boolean | null | undefined;
        extensions?: Record<string, boolean | null> | undefined;
    };
    skills: {
        paths: string[];
    };
    prompt?: {
        system_prompt_mode: "replace" | "append" | null;
    } | undefined;
    stall_detection?: {
        waiting_auto_close_ms?: number | null | undefined;
    } | undefined;
    mandatory_rules?: {
        template_sets: string[] | null;
    } | undefined;
    output_file?: string | null | undefined;
    notes_mode?: "full-trail" | "final-only" | null | undefined;
    beads_write_notes?: boolean | null | undefined;
}>, unknown>;
export type GlobalUserConfig = Record<string, GlobalSpecialistOverride | string> & {
    _doc?: string;
};
export interface GlobalConfigValidationResult {
    valid: boolean;
    errors: Array<{
        path: string;
        message: string;
    }>;
}
/**
 * Build the override template for a single specialist (all fields defaulted to
 * null / [] = inherit). Used by sp init --global to seed each specialist entry.
 */
export declare function buildSpecialistOverrideTemplate(): GlobalSpecialistOverride;
/**
 * Build the full global config template keyed by specialist name.
 * @param specialistNames - every specialist currently visible to SpecialistLoader.list()
 */
export declare function buildGlobalUserConfigTemplate(specialistNames: ReadonlyArray<string>): GlobalUserConfig;
export interface GlobalConfigMergeResult {
    config: GlobalUserConfig;
    added: string[];
    extended: string[];
    /** Entries whose definition cannot be resolved on this machine. Kept, and backfilled. */
    notInstalledHere: string[];
    /** Existing entries that gained missing override fields during the merge (SPECIALISTS-4401). */
    backfilled: string[];
    /**
     * @deprecated Always empty now: an unresolvable entry is backfilled and kept, never treated as
     * removed (SPECIALISTS-4448). Retained so callers compiling against the old shape keep working.
     */
    removed: string[];
}
/**
 * Idempotent merge: extend an existing global config with newly-shipped
 * specialists and fill any missing override fields with defaults.
 * NEVER clobbers a user-filled value. Removed specialists STAY in the file.
 *
 * @param existing - parsed existing config (may be empty)
 * @param template - fresh template built from SpecialistLoader.list()
 */
export declare function mergeGlobalUserConfig(existing: Readonly<Record<string, unknown>>, template: GlobalUserConfig): GlobalConfigMergeResult;
export interface GlobalConfigDriftReport {
    /** Per specialist: dotted template paths absent from the user's entry. */
    missingFields: Record<string, string[]>;
    /** `execution.extensions` keys the runtime ignores by name (retired extensions). */
    retiredExtensions: Array<{
        specialist: string;
        source: string;
    }>;
    /**
     * Extension sources set to anything but `true` that no lower layer enables. Only `true`
     * loads a source and only `gitnexus` honours `false` (resolveExecutionExtensionSelection);
     * a `false` still matters when it turns off a source the canonical spec enables, so that
     * case is not reported.
     */
    inertExtensions: Array<{
        specialist: string;
        source: string;
        value: unknown;
    }>;
    /** Local-path extension sources enabled with `true` whose path does not exist. */
    missingPathExtensions: Array<{
        specialist: string;
        source: string;
    }>;
}
/**
 * Read-only drift report for an existing global user config (SPECIALISTS-52): the
 * template fields `sp init --global` would add, and extension keys that look like
 * configuration but are ignored or broken. Never mutates `existing`; user-added
 * sources that are enabled and resolvable are not reported.
 */
export declare function analyzeGlobalUserConfigDrift(existing: Readonly<Record<string, unknown>>, template: GlobalUserConfig, options?: {
    pathExists?: (path: string) => boolean;
    /** True when a layer below user.json enables `source` for `specialist`. */
    enabledBelow?: (specialist: string, source: string) => boolean;
}): GlobalConfigDriftReport;
/**
 * Validate a raw JSON string against the global user-config schema.
 * Returns structured errors; never throws on invalid input.
 */
export declare function validateGlobalUserConfig(jsonContent: string): GlobalConfigValidationResult;
/**
 * Read and parse the global user config. Returns null if the file does not
 * exist. Throws on invalid JSON. Callers validating before use should prefer
 * {@link validateGlobalUserConfig}.
 */
export declare function readGlobalUserConfig(location: GlobalUserConfigPath): GlobalUserConfig | null;
export interface ValidatedGlobalUserConfigResult {
    /** Parsed config when the file exists AND passes GlobalUserConfigSchema; null otherwise. */
    config: GlobalUserConfig | null;
    /** Human-readable reason when the file exists but is invalid; null when absent or valid. */
    invalidReason: string | null;
}
/**
 * Read + schema-validate the global user config WITHOUT throwing on malformed
 * content (unitAI-klo6k). Shared fail-safe for introspection CLIs (doctor,
 * list-rules): invalid JSON or schema violations yield
 * `{ config: null, invalidReason }` so the caller can warn and degrade, while
 * valid files yield the parsed config. Keeps the raw parse
 * ({@link readGlobalUserConfig}) untouched for runtime callers that already
 * handle parse failures themselves.
 */
export declare function readValidatedGlobalUserConfig(location: GlobalUserConfigPath): ValidatedGlobalUserConfigResult;
/**
 * Write the global user config, creating parent directories as needed.
 *
 * Atomic-write semantics: serialize JSON, write to a sibling temp file in
 * the same directory, then renameSync over the destination. POSIX rename
 * is atomic within the same filesystem, so a crash between truncate +
 * write can no longer leave user.json empty or half-written.
 *
 * If the rename fails (e.g. cross-filesystem mount, no permission), fall
 * back to a direct writeFileSync so we still update the file rather than
 * leaving the user without a way to persist their override.
 */
export declare function writeGlobalUserConfig(location: GlobalUserConfigPath, config: GlobalUserConfig): void;
export { SPECIALISTS_SUBDIR, CONFIG_FILENAME };
//# sourceMappingURL=global-config.d.ts.map