import * as z from 'zod';
/** Bound for every collection in every payload (unitAI-aiwva.8 lesson). */
export declare const MAX_PROVENANCE_ENTRIES = 50;
export declare const substrateProvenanceSchema: z.ZodObject<{
    op: z.ZodEnum<{
        artifacts: "artifacts";
        bind_commit: "bind_commit";
        bindings: "bindings";
        bundle: "bundle";
        find_by_commit: "find_by_commit";
        find_by_pr: "find_by_pr";
        receipts: "receipts";
        trace: "trace";
    }>;
    issue_id: z.ZodOptional<z.ZodString>;
    receipt_id: z.ZodOptional<z.ZodString>;
    sha: z.ZodOptional<z.ZodString>;
    pr: z.ZodOptional<z.ZodString>;
    live_only: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strip>;
export type SubstrateProvenanceInput = z.infer<typeof substrateProvenanceSchema>;
/**
 * Structural mirror of the ProvenanceService methods this tool calls.
 * `unknown` payloads keep this file decoupled from Substrate domain types.
 */
export interface ProvenanceServiceLike {
    trace(issue_id: string): {
        bindings: unknown[];
        receipts: unknown[];
        checkpoints: unknown[];
        commits: unknown[];
        prs: unknown[];
        claims: unknown[];
        externalBindings: unknown[];
        [key: string]: unknown;
    };
    listBindings(issue_id: string): unknown[];
    listReceipts(issue_id: string): unknown[];
    findByCommit(sha: string): unknown[];
    findByPr(ref: string): unknown[];
    listArtifacts(receipt_id: string, opts?: {
        liveOnly?: boolean;
    }): unknown[];
    bindCommit(receipt_id: string, sha: string): unknown;
    generateBundle(issue_id: string): {
        path: string;
    };
}
export declare function createSubstrateProvenanceTool(getProvenance: () => ProvenanceServiceLike | null): {
    name: 'substrate_provenance';
    description: string;
    inputSchema: z.ZodObject<{
        op: z.ZodEnum<{
            artifacts: "artifacts";
            bind_commit: "bind_commit";
            bindings: "bindings";
            bundle: "bundle";
            find_by_commit: "find_by_commit";
            find_by_pr: "find_by_pr";
            receipts: "receipts";
            trace: "trace";
        }>;
        issue_id: z.ZodOptional<z.ZodString>;
        receipt_id: z.ZodOptional<z.ZodString>;
        sha: z.ZodOptional<z.ZodString>;
        pr: z.ZodOptional<z.ZodString>;
        live_only: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strip>;
    execute(input: SubstrateProvenanceInput): Promise<{
        error?: undefined;
        total?: undefined;
        truncated?: undefined;
        status: string;
        bindings: unknown[];
        bindingsTotal: number;
        bindingsTruncated: boolean;
        receipts: unknown[];
        receiptsTotal: number;
        receiptsTruncated: boolean;
        commits: unknown[];
        commitsTotal: number;
        prs: unknown[];
        prsTotal: number;
        checkpoints: unknown[];
        checkpointsTotal: number;
        claims: unknown[];
        claimsTotal: number;
        externalBindings: unknown[];
        externalBindingsTotal: number;
        matches?: undefined;
        artifacts?: undefined;
        receipt?: undefined;
        path?: undefined;
    } | {
        error?: undefined;
        status: string;
        bindings: unknown[];
        total: number;
        truncated: boolean;
        receipts?: undefined;
        matches?: undefined;
        artifacts?: undefined;
        receipt?: undefined;
        path?: undefined;
    } | {
        error?: undefined;
        bindings?: undefined;
        status: string;
        receipts: unknown[];
        total: number;
        truncated: boolean;
        matches?: undefined;
        artifacts?: undefined;
        receipt?: undefined;
        path?: undefined;
    } | {
        error?: undefined;
        bindings?: undefined;
        receipts?: undefined;
        status: string;
        matches: unknown[];
        total: number;
        truncated: boolean;
        artifacts?: undefined;
        receipt?: undefined;
        path?: undefined;
    } | {
        error?: undefined;
        bindings?: undefined;
        receipts?: undefined;
        matches?: undefined;
        status: string;
        artifacts: unknown[];
        total: number;
        truncated: boolean;
        receipt?: undefined;
        path?: undefined;
    } | {
        error?: undefined;
        total?: undefined;
        truncated?: undefined;
        bindings?: undefined;
        receipts?: undefined;
        matches?: undefined;
        artifacts?: undefined;
        status: string;
        receipt: unknown;
        path?: undefined;
    } | {
        error?: undefined;
        total?: undefined;
        truncated?: undefined;
        bindings?: undefined;
        receipts?: undefined;
        matches?: undefined;
        artifacts?: undefined;
        receipt?: undefined;
        status: string;
        path: string;
    } | {
        total?: undefined;
        truncated?: undefined;
        bindings?: undefined;
        receipts?: undefined;
        matches?: undefined;
        artifacts?: undefined;
        receipt?: undefined;
        path?: undefined;
        status: string;
        error: string;
    }>;
};
//# sourceMappingURL=provenance.tool.d.ts.map