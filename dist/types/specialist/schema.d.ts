import * as z from 'zod';
import type { ManifestPolicyTier } from './manifest-resolver.js';
export declare const KebabCase: z.ZodString;
export declare const ExtensionToggleSchema: z.ZodBoolean;
/** One entry per Issue SCRUTINY level. `.trim().min(1)` so a whitespace-only value fails at load
 *  time instead of surfacing as an unmapped level at dispatch (SPECIALISTS-4542). */
export declare const ModelByScrutinySchema: z.ZodObject<{
    LOW: z.ZodOptional<z.ZodString>;
    MEDIUM: z.ZodOptional<z.ZodString>;
    HIGH: z.ZodOptional<z.ZodString>;
    CRITICAL: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
/** Fix-round routing for a PR reviewer (SPECIALISTS-4544). Present means the host gives the
 *  activation the `dispatch_fix_round` tool: findings on a PARTIAL review go to the PR author or
 *  to ONE scoped `executor` on the PR branch, without a hop through the lead. The tool is the only
 *  dispatch path the reviewer has, so it cannot start any other Specialist or a free-form task. */
export declare const FixRoundSchema: z.ZodObject<{
    executor: z.ZodString;
    max_rounds: z.ZodDefault<z.ZodNumber>;
}, z.core.$strict>;
export declare const ExecutionSchema: z.ZodObject<{
    mode: z.ZodDefault<z.ZodEnum<{
        tool: "tool";
        skill: "skill";
        auto: "auto";
    }>>;
    model: z.ZodNullable<z.ZodString>;
    surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
    model_by_scrutiny: z.ZodOptional<z.ZodObject<{
        LOW: z.ZodOptional<z.ZodString>;
        MEDIUM: z.ZodOptional<z.ZodString>;
        HIGH: z.ZodOptional<z.ZodString>;
        CRITICAL: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>>;
    fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
    timeout_ms: z.ZodDefault<z.ZodNumber>;
    stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
    max_retries: z.ZodDefault<z.ZodNumber>;
    interactive: z.ZodDefault<z.ZodBoolean>;
    stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
    prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
    response_format: z.ZodDefault<z.ZodEnum<{
        text: "text";
        json: "json";
        markdown: "markdown";
    }>>;
    output_type: z.ZodDefault<z.ZodEnum<{
        custom: "custom";
        codegen: "codegen";
        analysis: "analysis";
        review: "review";
        synthesis: "synthesis";
        orchestration: "orchestration";
        workflow: "workflow";
        research: "research";
    }>>;
    permission_required: z.ZodDefault<z.ZodEnum<{
        READ_ONLY: "READ_ONLY";
        LOW: "LOW";
        MEDIUM: "MEDIUM";
        HIGH: "HIGH";
    }>>;
    requires_worktree: z.ZodDefault<z.ZodBoolean>;
    lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    fix_round: z.ZodOptional<z.ZodObject<{
        executor: z.ZodString;
        max_rounds: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strict>>;
    claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    bare: z.ZodDefault<z.ZodBoolean>;
    thinking_level: z.ZodOptional<z.ZodEnum<{
        off: "off";
        minimal: "minimal";
        low: "low";
        medium: "medium";
        high: "high";
        xhigh: "xhigh";
    }>>;
    auto_commit: z.ZodDefault<z.ZodEnum<{
        never: "never";
        checkpoint_on_waiting: "checkpoint_on_waiting";
        checkpoint_on_terminal: "checkpoint_on_terminal";
    }>>;
    extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
    expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$loose>;
export declare const SpecialistSchema: z.ZodObject<{
    specialist: z.ZodObject<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString>>;
        }, z.core.$loose>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<{
                tool: "tool";
                skill: "skill";
                auto: "auto";
            }>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
                LOW: z.ZodOptional<z.ZodString>;
                MEDIUM: z.ZodOptional<z.ZodString>;
                HIGH: z.ZodOptional<z.ZodString>;
                CRITICAL: z.ZodOptional<z.ZodString>;
            }, z.core.$strict>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString>>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<{
                text: "text";
                json: "json";
                markdown: "markdown";
            }>>;
            output_type: z.ZodDefault<z.ZodEnum<{
                custom: "custom";
                codegen: "codegen";
                analysis: "analysis";
                review: "review";
                synthesis: "synthesis";
                orchestration: "orchestration";
                workflow: "workflow";
                research: "research";
            }>>;
            permission_required: z.ZodDefault<z.ZodEnum<{
                READ_ONLY: "READ_ONLY";
                LOW: "LOW";
                MEDIUM: "MEDIUM";
                HIGH: "HIGH";
            }>>;
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            fix_round: z.ZodOptional<z.ZodObject<{
                executor: z.ZodString;
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, z.core.$strict>>;
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            thinking_level: z.ZodOptional<z.ZodEnum<{
                off: "off";
                minimal: "minimal";
                low: "low";
                medium: "medium";
                high: "high";
                xhigh: "xhigh";
            }>>;
            auto_commit: z.ZodDefault<z.ZodEnum<{
                never: "never";
                checkpoint_on_waiting: "checkpoint_on_waiting";
                checkpoint_on_terminal: "checkpoint_on_terminal";
            }>>;
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString>>;
        }, z.core.$loose>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<{
                replace: "replace";
                append: "append";
            }>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.core.$loose>;
        skills: z.ZodOptional<z.ZodObject<{
            paths: z.ZodOptional<z.ZodArray<z.ZodString>>;
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<{
                    pre: "pre";
                    post: "post";
                }>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                required: z.ZodOptional<z.ZodBoolean>;
                label: z.ZodOptional<z.ZodString>;
            }, z.core.$loose>>>;
        }, z.core.$loose>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString>>;
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString>>;
        }, z.core.$loose>>;
        validation: z.ZodOptional<z.ZodObject<{
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString>>;
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.core.$loose>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.core.$loose>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString>>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<{
                    error: "error";
                    warn: "warn";
                    info: "info";
                }>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.core.$loose>>>;
        }, z.core.$loose>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, unknown, z.core.$ZodTypeInternals<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, unknown>>>;
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<{
            "full-trail": "full-trail";
            "final-only": "final-only";
        }>>;
        beads_integration: z.ZodDefault<z.ZodEnum<{
            never: "never";
            auto: "auto";
            always: "always";
        }>>;
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, z.core.$loose>;
}, z.core.$loose>;
export type Specialist = z.infer<typeof SpecialistSchema>;
export type SpecialistPermissions = NonNullable<Specialist['specialist']['permissions']>;
export type ScriptEntry = {
    run: string;
    phase: 'pre' | 'post';
    inject_output: boolean;
    required?: boolean;
    label?: string;
};
/** Flat execution sub-fields an override layer may set. */
export declare const OVERRIDE_ALLOWED_EXECUTION_FIELDS: readonly ["model", "fallback_model", "fallback_models", "model_by_scrutiny", "timeout_ms", "stall_timeout_ms", "interactive", "thinking_level", "lease_waiver", "claude_bridge", "max_retries", "prompt_limit_bytes", "stdout_limit_bytes"];
/** Nested execution leaf paths an override layer may set. Relative to `specialist.execution`.
 *  `extensions.serena` stays allowlisted so legacy overrides keep validating; the
 *  runtime ignores it (Serena retired, unitAI-e67up.8). */
export declare const OVERRIDE_ALLOWED_NESTED_EXECUTION_PATHS: readonly ["extensions"];
/** Nested stall-detection leaf paths an override layer may set. Relative to `specialist.stall_detection`. */
export declare const OVERRIDE_ALLOWED_STALL_DETECTION_PATHS: readonly ["waiting_auto_close_ms"];
/** Prompt sub-fields an override layer may set. Relative to `specialist.prompt`. */
export declare const OVERRIDE_ALLOWED_PROMPT_FIELDS: readonly ["system_prompt_mode"];
/**
 * Flat mandatory-rules sub-fields an override layer may set. Relative to
 * `specialist.mandatory_rules`. Only `template_sets` is overridable: the
 * global layer must never inject inline rule text or disable required/default
 * index policy, so `inline_rules` and `disable_default_globals` stay in
 * BLOCKED_OVERRIDE_FIELDS.
 */
export declare const OVERRIDE_ALLOWED_MANDATORY_RULES_FIELDS: readonly ["template_sets"];
/** Top-level specialist fields an override layer may set. */
export declare const OVERRIDE_ALLOWED_TOP_FIELDS: readonly ["beads_write_notes", "notes_mode", "output_file"];
/**
 * Fields an override layer may NOT change. Dotted paths are schema-accurate.
 * `skills.paths` is exempt (append+dedup); `skills.scripts` is blocked.
 */
export declare const BLOCKED_OVERRIDE_FIELDS: readonly ["execution.permission_required", "execution.auto_commit", "prompt.system", "prompt.output_schema", "skills.scripts", "mandatory_rules.inline_rules", "mandatory_rules.disable_default_globals", "capabilities"];
export type BlockedFieldSeverity = 'strip' | 'warn';
/**
 * Recorded when an override layer attempts to set a blocked field.
 * - `strip` (global layer): value removed, NOT applied.
 * - `warn` (repo layer, v1): value ignored and reported to the doctor command.
 */
export interface BlockedFieldWarning {
    specialist: string;
    field: string;
    source: 'global' | 'default' | 'user';
    severity: BlockedFieldSeverity;
    value: unknown;
}
export interface ValidationError {
    path: string;
    message: string;
    code: string;
}
export interface ValidationResult {
    valid: boolean;
    errors: ValidationError[];
    warnings: string[];
}
/**
 * Validate specialist JSON content and return structured results.
 * Use this for CLI validation and friendly error messages.
 */
export declare function validateSpecialist(jsonContent: string): Promise<ValidationResult>;
export declare function parseSpecialist(jsonContent: string): Promise<Specialist>;
//# sourceMappingURL=schema.d.ts.map