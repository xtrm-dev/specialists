import * as z from 'zod';
import type { LeaseProcessProbe } from '../../activation/workspace-lease.js';
export declare const specialistLeaseReconcileSchema: z.ZodObject<{
    action: z.ZodDefault<z.ZodEnum<{
        list: "list";
        reconcile: "reconcile";
    }>>;
    worktree: z.ZodOptional<z.ZodString>;
    outcome: z.ZodOptional<z.ZodEnum<{
        superseded: "superseded";
        safe_free: "safe_free";
        manual_attention_required: "manual_attention_required";
    }>>;
    basis: z.ZodOptional<z.ZodArray<z.ZodString>>;
    superseded_by: z.ZodOptional<z.ZodString>;
    note: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
/**
 * List and reconcile uncertain writer leases. The caller states the outcome and basis;
 * reconcile() validates and records it, and a refusal is returned as a result.
 */
export declare function createSpecialistLeaseReconcileTool(probe?: LeaseProcessProbe): {
    name: "specialist_lease_reconcile";
    description: string;
    inputSchema: z.ZodObject<{
        action: z.ZodDefault<z.ZodEnum<{
            list: "list";
            reconcile: "reconcile";
        }>>;
        worktree: z.ZodOptional<z.ZodString>;
        outcome: z.ZodOptional<z.ZodEnum<{
            superseded: "superseded";
            safe_free: "safe_free";
            manual_attention_required: "manual_attention_required";
        }>>;
        basis: z.ZodOptional<z.ZodArray<z.ZodString>>;
        superseded_by: z.ZodOptional<z.ZodString>;
        note: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
    execute(input: z.infer<typeof specialistLeaseReconcileSchema>): Promise<{
        uncertain_workspaces: import("../../activation/workspace-reconcile.js").UncertainWorkspaceProjection[];
        status?: undefined;
        error?: undefined;
        applied?: undefined;
        outcome?: undefined;
        refusal_reason?: undefined;
        record?: undefined;
    } | {
        status: "error";
        error: string;
        uncertain_workspaces?: undefined;
        applied?: undefined;
        outcome?: undefined;
        refusal_reason?: undefined;
        record?: undefined;
    } | {
        applied: boolean;
        outcome: import("../../activation/workspace-reconcile.js").ReconciliationOutcome;
        refusal_reason: import("../../activation/workspace-reconcile.js").RefusalReason | null;
        record: import("../../activation/workspace-reconcile.js").ReconciliationRecord;
        uncertain_workspaces?: undefined;
        status?: undefined;
        error?: undefined;
    }>;
};
//# sourceMappingURL=specialist_lease_reconcile.tool.d.ts.map