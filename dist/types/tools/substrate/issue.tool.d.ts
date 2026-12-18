import * as z from 'zod';
export declare const substrateIssueSchema: z.ZodObject<{
    op: z.ZodEnum<{
        create: "create";
        get: "get";
        resolve: "resolve";
        update_contract: "update_contract";
        project_resolve: "project_resolve";
        project_create: "project_create";
        link_checkout: "link_checkout";
        list_links: "list_links";
    }>;
    ref: z.ZodOptional<z.ZodString>;
    issue_id: z.ZodOptional<z.ZodString>;
    contract: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
    title: z.ZodOptional<z.ZodString>;
    project_id: z.ZodOptional<z.ZodString>;
    prefix: z.ZodOptional<z.ZodString>;
    name: z.ZodOptional<z.ZodString>;
    git_root: z.ZodOptional<z.ZodString>;
    idempotency_key: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
interface IssueServiceLike {
    resolveRef(ref: string): unknown;
    getIssue(id: string): unknown;
    createIssue(input: unknown, opts?: {
        idempotencyKey?: string;
    }): unknown;
    updateContract(id: string, contract: unknown): unknown;
    resolveProject(input: {
        explicit?: string;
        gitRoot?: string;
    }): unknown;
    createProject(input: {
        prefix: string;
        name: string;
    }): unknown;
    linkCheckout(gitRoot: string, projectId?: string): unknown;
    listLinks(): readonly unknown[];
}
export declare function createSubstrateIssueTool(getIssues?: () => IssueServiceLike | null): {
    name: string;
    description: string;
    execute(raw: unknown): Promise<unknown>;
};
export {};
//# sourceMappingURL=issue.tool.d.ts.map