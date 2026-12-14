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
}>;
/** Fix-round routing for a PR reviewer (SPECIALISTS-4544). Present means the host gives the
 *  activation the `dispatch_fix_round` tool: findings on a PARTIAL review go to the PR author or
 *  to ONE scoped `executor` on the PR branch, without a hop through the lead. The tool is the only
 *  dispatch path the reviewer has, so it cannot start any other Specialist or a free-form task. */
export declare const FixRoundSchema: z.ZodObject<{
    /** The Specialist the host may dispatch for a fix round. */
    executor: z.ZodString;
    /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
    max_rounds: z.ZodDefault<z.ZodNumber>;
}, "strict", z.ZodTypeAny, {
    executor: string;
    max_rounds: number;
}, {
    executor: string;
    max_rounds?: number | undefined;
}>;
export declare const ExecutionSchema: z.ZodObject<{
    mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
    model: z.ZodNullable<z.ZodString>;
    surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
    /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
     *  names an Issue takes the model for that revision's level, an explicit override still wins,
     *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
     *  same table through `sp view --raw`. */
    model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
    }>>;
    fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
    timeout_ms: z.ZodDefault<z.ZodNumber>;
    stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
    max_retries: z.ZodDefault<z.ZodNumber>;
    interactive: z.ZodDefault<z.ZodBoolean>;
    stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
    prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
    response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
    /** Semantic output archetype used for structured output contracts and schema extensions. */
    output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
    /** Controls which pi tools are available to the agent.
     *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
     *  LOW       : + bash                       (inspect/run, no file edits)
     *  MEDIUM    : + edit                       (can edit existing files)
     *  HIGH      : + write                      (full access — create new files)
     */
    permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
    /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
    requires_worktree: z.ZodDefault<z.ZodBoolean>;
    /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
     *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
     *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
     *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
     *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
     *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
    lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
     *  grant a Specialist the right to dispatch another one. */
    fix_round: z.ZodOptional<z.ZodObject<{
        /** The Specialist the host may dispatch for a fix round. */
        executor: z.ZodString;
        /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
        max_rounds: z.ZodDefault<z.ZodNumber>;
    }, "strict", z.ZodTypeAny, {
        executor: string;
        max_rounds: number;
    }, {
        executor: string;
        max_rounds?: number | undefined;
    }>>;
    /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
     *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
     *  subscription login. OFF by default and absent from every shipped definition: the flag is the
     *  operator's per-specialist permission for a route that spends subscription quota, and it must
     *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
     *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
     *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
     *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
     *  selection alone never enables the route. */
    claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    bare: z.ZodDefault<z.ZodBoolean>;
    /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
    thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
    auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
    /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
     *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
     *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
     *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
    extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
    /** Script-surface required JSON keys, independent of `response_format`.
     *  `sp script` and other `runScriptSpecialist` callers fail closed with
     *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
     *  `SpecialistRunner.run` path does not read this field. */
    expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
}, "passthrough", z.ZodTypeAny, z.objectOutputType<{
    mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
    model: z.ZodNullable<z.ZodString>;
    surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
    /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
     *  names an Issue takes the model for that revision's level, an explicit override still wins,
     *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
     *  same table through `sp view --raw`. */
    model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
    }>>;
    fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
    timeout_ms: z.ZodDefault<z.ZodNumber>;
    stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
    max_retries: z.ZodDefault<z.ZodNumber>;
    interactive: z.ZodDefault<z.ZodBoolean>;
    stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
    prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
    response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
    /** Semantic output archetype used for structured output contracts and schema extensions. */
    output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
    /** Controls which pi tools are available to the agent.
     *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
     *  LOW       : + bash                       (inspect/run, no file edits)
     *  MEDIUM    : + edit                       (can edit existing files)
     *  HIGH      : + write                      (full access — create new files)
     */
    permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
    /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
    requires_worktree: z.ZodDefault<z.ZodBoolean>;
    /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
     *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
     *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
     *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
     *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
     *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
    lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
     *  grant a Specialist the right to dispatch another one. */
    fix_round: z.ZodOptional<z.ZodObject<{
        /** The Specialist the host may dispatch for a fix round. */
        executor: z.ZodString;
        /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
        max_rounds: z.ZodDefault<z.ZodNumber>;
    }, "strict", z.ZodTypeAny, {
        executor: string;
        max_rounds: number;
    }, {
        executor: string;
        max_rounds?: number | undefined;
    }>>;
    /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
     *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
     *  subscription login. OFF by default and absent from every shipped definition: the flag is the
     *  operator's per-specialist permission for a route that spends subscription quota, and it must
     *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
     *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
     *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
     *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
     *  selection alone never enables the route. */
    claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    bare: z.ZodDefault<z.ZodBoolean>;
    /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
    thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
    auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
    /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
     *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
     *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
     *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
    extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
    /** Script-surface required JSON keys, independent of `response_format`.
     *  `sp script` and other `runScriptSpecialist` callers fail closed with
     *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
     *  `SpecialistRunner.run` path does not read this field. */
    expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
}, z.ZodTypeAny, "passthrough">, z.objectInputType<{
    mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
    model: z.ZodNullable<z.ZodString>;
    surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
    /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
     *  names an Issue takes the model for that revision's level, an explicit override still wins,
     *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
     *  same table through `sp view --raw`. */
    model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
    }>>;
    fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
    timeout_ms: z.ZodDefault<z.ZodNumber>;
    stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
    max_retries: z.ZodDefault<z.ZodNumber>;
    interactive: z.ZodDefault<z.ZodBoolean>;
    stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
    prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
    response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
    /** Semantic output archetype used for structured output contracts and schema extensions. */
    output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
    /** Controls which pi tools are available to the agent.
     *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
     *  LOW       : + bash                       (inspect/run, no file edits)
     *  MEDIUM    : + edit                       (can edit existing files)
     *  HIGH      : + write                      (full access — create new files)
     */
    permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
    /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
    requires_worktree: z.ZodDefault<z.ZodBoolean>;
    /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
     *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
     *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
     *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
     *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
     *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
    lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
     *  grant a Specialist the right to dispatch another one. */
    fix_round: z.ZodOptional<z.ZodObject<{
        /** The Specialist the host may dispatch for a fix round. */
        executor: z.ZodString;
        /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
        max_rounds: z.ZodDefault<z.ZodNumber>;
    }, "strict", z.ZodTypeAny, {
        executor: string;
        max_rounds: number;
    }, {
        executor: string;
        max_rounds?: number | undefined;
    }>>;
    /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
     *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
     *  subscription login. OFF by default and absent from every shipped definition: the flag is the
     *  operator's per-specialist permission for a route that spends subscription quota, and it must
     *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
     *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
     *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
     *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
     *  selection alone never enables the route. */
    claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    bare: z.ZodDefault<z.ZodBoolean>;
    /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
    thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
    auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
    /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
     *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
     *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
     *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
    extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
    /** Script-surface required JSON keys, independent of `response_format`.
     *  `sp script` and other `runScriptSpecialist` callers fail closed with
     *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
     *  `SpecialistRunner.run` path does not read this field. */
    expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
}, z.ZodTypeAny, "passthrough">>;
export declare const SpecialistSchema: z.ZodObject<{
    specialist: z.ZodObject<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, z.ZodTypeAny, "passthrough">>;
}, "passthrough", z.ZodTypeAny, z.objectOutputType<{
    specialist: z.ZodObject<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, z.ZodTypeAny, "passthrough">>;
}, z.ZodTypeAny, "passthrough">, z.objectInputType<{
    specialist: z.ZodObject<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
        metadata: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            name: z.ZodString;
            version: z.ZodString;
            description: z.ZodString;
            category: z.ZodString;
            updated: z.ZodOptional<z.ZodString>;
            tags: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        execution: z.ZodObject<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            mode: z.ZodDefault<z.ZodEnum<["tool", "skill", "auto"]>>;
            model: z.ZodNullable<z.ZodString>;
            surface_models: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
            /** Model per Issue SCRUTINY level (SPECIALISTS-4542). Opt-in per Specialist: a dispatch that
             *  names an Issue takes the model for that revision's level, an explicit override still wins,
             *  and a missing table or unreadable scrutiny keeps `model`. `xt pi|claude --issue` reads the
             *  same table through `sp view --raw`. */
            model_by_scrutiny: z.ZodOptional<z.ZodObject<{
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
            }>>;
            fallback_model: z.ZodOptional<z.ZodNullable<z.ZodString>>;
            fallback_models: z.ZodOptional<z.ZodNullable<z.ZodArray<z.ZodString, "many">>>;
            timeout_ms: z.ZodDefault<z.ZodNumber>;
            stall_timeout_ms: z.ZodOptional<z.ZodNumber>;
            max_retries: z.ZodDefault<z.ZodNumber>;
            interactive: z.ZodDefault<z.ZodBoolean>;
            stdout_limit_bytes: z.ZodOptional<z.ZodNumber>;
            prompt_limit_bytes: z.ZodOptional<z.ZodNumber>;
            response_format: z.ZodDefault<z.ZodEnum<["text", "json", "markdown"]>>;
            /** Semantic output archetype used for structured output contracts and schema extensions. */
            output_type: z.ZodDefault<z.ZodEnum<["codegen", "analysis", "review", "synthesis", "orchestration", "workflow", "research", "custom"]>>;
            /** Controls which pi tools are available to the agent.
             *  READ_ONLY : read, grep, find, ls        (+ bwrap-sandboxed bash unless opted out; no writes)
             *  LOW       : + bash                       (inspect/run, no file edits)
             *  MEDIUM    : + edit                       (can edit existing files)
             *  HIGH      : + write                      (full access — create new files)
             */
            permission_required: z.ZodDefault<z.ZodEnum<["READ_ONLY", "LOW", "MEDIUM", "HIGH"]>>;
            /** Whether specialist requires worktree isolation. Set false for workflow specialists that write shared state (.xtrm/memory.md) and should commit directly to master. */
            requires_worktree: z.ZodDefault<z.ZodBoolean>;
            /** Lease waiver: provision an isolated per-Issue worktree and acquire its lease despite a
             *  read tier, so self-sampling observers (watchers, durable monitors) can run bash without
             *  contending with writers. Explicit per-specialist trust grant: the lease still cannot tell
             *  read-only bash from mutating bash, so a waived activation's bash is unconstrained in its
             *  OWN worktree (never the shared checkout). Deliberately NOT in the override allowlists:
             *  full user-scope specs carry it, sparse overrides cannot waive a shipped specialist. */
            lease_waiver: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            /** See `FixRoundSchema`. Deliberately NOT in the override allowlists: a sparse override cannot
             *  grant a Specialist the right to dispatch another one. */
            fix_round: z.ZodOptional<z.ZodObject<{
                /** The Specialist the host may dispatch for a fix round. */
                executor: z.ZodString;
                /** Automatic rounds per PR before the next one escalates to the coordinator. Hard cap 2. */
                max_rounds: z.ZodDefault<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                executor: string;
                max_rounds: number;
            }, {
                executor: string;
                max_rounds?: number | undefined;
            }>>;
            /** Opt-in Claude Code route (SPECIALISTS-4405): serve this specialist's Claude models through
             *  pi-claude-bridge, i.e. the Claude Code CLI and the Claude Agent SDK on the operator's own
             *  subscription login. OFF by default and absent from every shipped definition: the flag is the
             *  operator's per-specialist permission for a route that spends subscription quota, and it must
             *  stay removable in one place. With it off, no part of the route is loaded and the bridge need
             *  not be installed. This field is only the SELECTOR: the route also needs the operator switch in
             *  the global user config (`~/.config/specialists/user.json`), which no repository can write.
             *  Override-ALLOWED so a per-Specialist selection can live in the operator's own layer, but a
             *  selection alone never enables the route. */
            claude_bridge: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
            bare: z.ZodDefault<z.ZodBoolean>;
            /** Pass --thinking <level> to pi. Models that don't support thinking ignore this. */
            thinking_level: z.ZodOptional<z.ZodEnum<["off", "minimal", "low", "medium", "high", "xhigh"]>>;
            auto_commit: z.ZodDefault<z.ZodEnum<["never", "checkpoint_on_waiting", "checkpoint_on_terminal"]>>;
            /** Optional per-session extension toggles. `false` disables legacy gitnexus injection.
             *  Arbitrary source-string keys with value `true` are passed to Pi as repeated `-e <source>` pairs.
             *  `serena` is DEPRECATED (K4 Serena retirement, unitAI-e67up.8): accepted for
             *  backward compatibility but ignored — Specialists no longer injects pi-serena-tools. */
            extensions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodBoolean>>;
            /** Script-surface required JSON keys, independent of `response_format`.
             *  `sp script` and other `runScriptSpecialist` callers fail closed with
             *  `error_type: 'invalid_json'` when a key is missing. `sp run` is inert: its
             *  `SpecialistRunner.run` path does not read this field. */
            expected_output_keys: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>;
        prompt: z.ZodObject<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            system: z.ZodOptional<z.ZodString>;
            system_prompt_mode: z.ZodOptional<z.ZodEnum<["append", "replace"]>>;
            task_template: z.ZodString;
            output_schema: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
            skill_inherit: z.ZodOptional<z.ZodString>;
        }, z.ZodTypeAny, "passthrough">>;
        skills: z.ZodOptional<z.ZodObject<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Skill folders/files passed as pi --skill; folder loads SKILL.md inside it */
            paths: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Pre/post scripts or commands run locally (not inside the agent session) */
            scripts: z.ZodOptional<z.ZodArray<z.ZodObject<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                run: z.ZodString;
                phase: z.ZodEnum<["pre", "post"]>;
                inject_output: z.ZodDefault<z.ZodBoolean>;
                /** `pre` only: nonzero exit aborts the run before the model session starts. Default false. */
                required: z.ZodOptional<z.ZodBoolean>;
                /** Human-readable label for `required_pre_script_failed` rejections (e.g. `service-knowledge scope+drift`).
                 *  Falls back to the derived shell first-token when omitted. */
                label: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        capabilities: z.ZodOptional<z.ZodObject<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** Pi tool names required by this specialist (validated pre-run against permission level). */
            required_tools: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** CLI binaries the agent depends on (validated at run-time before session starts). */
            external_commands: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        validation: z.ZodOptional<z.ZodObject<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** File paths to watch — if any mtime > metadata.updated, specialist is marked STALE */
            files_to_watch: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
            /** Days before STALE escalates to AGED */
            stale_threshold_days: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        stall_detection: z.ZodOptional<z.ZodObject<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            /** ms of silence while running before warn (default 60_000) */
            running_silence_warn_ms: z.ZodOptional<z.ZodNumber>;
            /** ms of silence while running before marking stale (default 300_000) */
            running_silence_error_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before emitting warning (default 3_600_000) */
            waiting_stale_ms: z.ZodOptional<z.ZodNumber>;
            /** ms in waiting state before attempting graceful auto-close (default disabled) */
            waiting_auto_close_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            /** ms a single tool execution may run before warning (default 120_000) */
            tool_duration_warn_ms: z.ZodOptional<z.ZodNumber>;
        }, z.ZodTypeAny, "passthrough">>>;
        mandatory_rules: z.ZodOptional<z.ZodObject<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
            template_sets: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
            disable_default_globals: z.ZodDefault<z.ZodBoolean>;
            inline_rules: z.ZodDefault<z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, "passthrough", z.ZodTypeAny, z.objectOutputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">, z.objectInputType<{
                id: z.ZodString;
                level: z.ZodDefault<z.ZodEnum<["error", "warn", "info"]>>;
                text: z.ZodString;
                when: z.ZodOptional<z.ZodString>;
            }, z.ZodTypeAny, "passthrough">>, "many">>;
        }, z.ZodTypeAny, "passthrough">>>;
        permissions: z.ZodOptional<z.ZodType<Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>, z.ZodTypeDef, Partial<Record<import("./manifest-resolver.js").ToolTier, ManifestPolicyTier>>>>;
        /** Write handoff output to this file path via unified job-file writer */
        output_file: z.ZodOptional<z.ZodString>;
        notes_mode: z.ZodDefault<z.ZodEnum<["full-trail", "final-only"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports a non-default value as a config note. */
        beads_integration: z.ZodDefault<z.ZodEnum<["auto", "always", "never"]>>;
        /** Legacy sp CLI only (SPECIALISTS-52): the native runtime ignores it and reports `false` as a config note. */
        beads_write_notes: z.ZodDefault<z.ZodBoolean>;
    }, z.ZodTypeAny, "passthrough">>;
}, z.ZodTypeAny, "passthrough">>;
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