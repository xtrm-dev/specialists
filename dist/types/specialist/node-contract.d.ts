import * as z from 'zod';
export declare const BARRIER_TYPES: readonly ["all_members_terminal"];
export declare const NODE_COMPLETION_STRATEGIES: readonly ["pr", "manual"];
export declare const NODE_BASE_BRANCH_DEFAULT = "master";
export declare const NODE_SUPERVISOR_MAX_RETRIES_DEFAULT = 3;
export declare const phaseKindSchema: z.ZodEnum<{
    custom: "custom";
    review: "review";
    impl: "impl";
    fix: "fix";
    design: "design";
    explore: "explore";
    re_review: "re_review";
}>;
export declare const PHASE_KINDS: {
    custom: "custom";
    review: "review";
    impl: "impl";
    fix: "fix";
    design: "design";
    explore: "explore";
    re_review: "re_review";
};
export declare const actionTypeSchema: z.ZodEnum<{
    spawn_member: "spawn_member";
    create_bead: "create_bead";
    complete_node: "complete_node";
}>;
export declare const ACTION_TYPES: {
    readonly SPAWN_MEMBER: "spawn_member";
    readonly CREATE_BEAD: "create_bead";
    readonly COMPLETE_NODE: "complete_node";
};
export declare const completionStrategySchema: z.ZodEnum<{
    pr: "pr";
    manual: "manual";
}>;
export declare const memberSpawnSchema: z.ZodObject<{
    member_key: z.ZodString;
    role: z.ZodString;
    bead_id: z.ZodString;
    scope: z.ZodObject<{
        paths: z.ZodArray<z.ZodString>;
        mutates: z.ZodBoolean;
    }, z.core.$strip>;
    depends_on: z.ZodDefault<z.ZodArray<z.ZodString>>;
    failure_policy: z.ZodEnum<{
        blocking: "blocking";
        non_blocking: "non_blocking";
    }>;
    isolated: z.ZodDefault<z.ZodBoolean>;
    retry_of: z.ZodDefault<z.ZodNullable<z.ZodString>>;
}, z.core.$strip>;
export declare const phaseSchema: z.ZodObject<{
    phase_id: z.ZodString;
    phase_kind: z.ZodEnum<{
        custom: "custom";
        review: "review";
        impl: "impl";
        fix: "fix";
        design: "design";
        explore: "explore";
        re_review: "re_review";
    }>;
    barrier: z.ZodLiteral<"all_members_terminal">;
    members: z.ZodDefault<z.ZodArray<z.ZodObject<{
        member_key: z.ZodString;
        role: z.ZodString;
        bead_id: z.ZodString;
        scope: z.ZodObject<{
            paths: z.ZodArray<z.ZodString>;
            mutates: z.ZodBoolean;
        }, z.core.$strip>;
        depends_on: z.ZodDefault<z.ZodArray<z.ZodString>>;
        failure_policy: z.ZodEnum<{
            blocking: "blocking";
            non_blocking: "non_blocking";
        }>;
        isolated: z.ZodDefault<z.ZodBoolean>;
        retry_of: z.ZodDefault<z.ZodNullable<z.ZodString>>;
    }, z.core.$strip>>>;
}, z.core.$strip>;
export declare const createBeadActionSchema: z.ZodObject<{
    type: z.ZodEnum<{
        create_bead: "create_bead";
    }>;
    title: z.ZodString;
    description: z.ZodString;
    bead_type: z.ZodEnum<{
        task: "task";
        decision: "decision";
        bug: "bug";
        epic: "epic";
        feature: "feature";
        chore: "chore";
    }>;
    priority: z.ZodNumber;
    parent_bead_id: z.ZodOptional<z.ZodString>;
    depends_on: z.ZodDefault<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export declare const completeNodeActionSchema: z.ZodObject<{
    type: z.ZodEnum<{
        complete_node: "complete_node";
    }>;
    gate_results: z.ZodDefault<z.ZodArray<z.ZodObject<{
        gate: z.ZodString;
        status: z.ZodEnum<{
            pass: "pass";
            fail: "fail";
            skip: "skip";
        }>;
        details: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>>;
    report_payload_ref: z.ZodString;
    force_draft_pr: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strip>;
export declare const coordinatorActionSchema: z.ZodDiscriminatedUnion<[z.ZodObject<{
    type: z.ZodEnum<{
        create_bead: "create_bead";
    }>;
    title: z.ZodString;
    description: z.ZodString;
    bead_type: z.ZodEnum<{
        task: "task";
        decision: "decision";
        bug: "bug";
        epic: "epic";
        feature: "feature";
        chore: "chore";
    }>;
    priority: z.ZodNumber;
    parent_bead_id: z.ZodOptional<z.ZodString>;
    depends_on: z.ZodDefault<z.ZodArray<z.ZodString>>;
}, z.core.$strip>, z.ZodObject<{
    type: z.ZodEnum<{
        complete_node: "complete_node";
    }>;
    gate_results: z.ZodDefault<z.ZodArray<z.ZodObject<{
        gate: z.ZodString;
        status: z.ZodEnum<{
            pass: "pass";
            fail: "fail";
            skip: "skip";
        }>;
        details: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>>>;
    report_payload_ref: z.ZodString;
    force_draft_pr: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strip>], "type">;
export declare const coordinatorMemoryPatchEntrySchema: z.ZodObject<{
    entry_type: z.ZodEnum<{
        fact: "fact";
        question: "question";
        decision: "decision";
    }>;
    entry_id: z.ZodOptional<z.ZodString>;
    summary: z.ZodString;
    source_member_id: z.ZodString;
    confidence: z.ZodNumber;
    provenance: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
}, z.core.$strip>;
export interface CoordinatorOutputContract {
    summary: string;
    node_status: 'in_progress' | 'complete' | 'blocked' | 'aborted';
    phases: z.infer<typeof phaseSchema>[];
    memory_patch: z.infer<typeof coordinatorMemoryPatchEntrySchema>[];
    actions: z.infer<typeof coordinatorActionSchema>[];
    validation: {
        ok?: boolean;
        issues?: string[];
        notes?: string;
        [key: string]: unknown;
    };
}
export type CoordinatorAction = z.infer<typeof coordinatorActionSchema>;
export type MemberSpawn = z.infer<typeof memberSpawnSchema>;
export type NodeCompletionStrategy = z.infer<typeof completionStrategySchema>;
export declare const NODE_STATES: readonly ["created", "starting", "running", "waiting", "degraded", "awaiting_merge", "fixing_after_review", "failed", "error", "done", "stopped"];
export type NodeState = (typeof NODE_STATES)[number];
export declare const VALID_STATE_TRANSITIONS: Record<NodeState, NodeState[]>;
export interface FirstTurnContext {
    nodeId: string;
    nodeName: string;
    sourceBeadId: string | null;
    beadGoal: string;
    memberRegistry: Array<{
        memberId: string;
        specialist: string;
        role: string | null;
        generation: number;
        status: string;
        enabled: boolean;
        member_key?: string;
        retry_of?: string | null;
        worktree?: string | null;
    }>;
    availableSpecialists: string[];
    qualityGates: string[];
    nodeConfigSnapshot: Record<string, unknown>;
    completionStrategy: NodeCompletionStrategy;
    maxRetries: number;
    baseBranch: string;
    coordinatorGoal: string;
}
export interface ResumePayloadContext {
    nodeId: string;
    stateMachine: {
        state: string;
        allowed_next: string[];
    };
    memberUpdates: unknown[];
    registrySnapshot: unknown[];
    memoryPatchSummary: unknown[];
    unresolvedDecisions: unknown[];
    actionLedgerSummary: unknown[];
    stateDigest: Record<string, unknown>;
}
export declare function renderForSystemPrompt(): string;
export declare function renderForFirstTurnContext(ctx: FirstTurnContext): string;
export declare function renderForResumePayload(update: ResumePayloadContext): string;
export declare function renderForDocs(): string;
//# sourceMappingURL=node-contract.d.ts.map