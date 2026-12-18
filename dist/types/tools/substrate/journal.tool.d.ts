import * as z from 'zod';
export declare const substrateJournalSchema: z.ZodObject<{
    op: z.ZodEnum<{
        append: "append";
        checkpoint: "checkpoint";
        get: "get";
        latest_checkpoint: "latest_checkpoint";
        list: "list";
        since: "since";
    }>;
    issue_id: z.ZodOptional<z.ZodString>;
    entry_id: z.ZodOptional<z.ZodString>;
    kind: z.ZodOptional<z.ZodEnum<{
        blocker: "blocker";
        checkpoint: "checkpoint";
        compaction: "compaction";
        decision: "decision";
        finding: "finding";
        handoff: "handoff";
        milestone: "milestone";
        note: "note";
    }>>;
    cursor: z.ZodOptional<z.ZodNumber>;
    limit: z.ZodOptional<z.ZodNumber>;
    summary: z.ZodOptional<z.ZodString>;
    run_id: z.ZodOptional<z.ZodString>;
    participant_id: z.ZodOptional<z.ZodString>;
    session_id: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
type JournalInput = z.infer<typeof substrateJournalSchema>;
export interface JournalServiceLike {
    appendEntry(issue_id: string, input: Record<string, unknown>): unknown;
    getEntry(id: string): unknown;
    listEntries(issue_id: string, opts?: {
        kind?: string;
        limit?: number;
    }): unknown[];
    since(issue_id: string, cursor: number): {
        issue_id: string;
        afterSequence: number;
        entries: unknown[];
        nextCursor: number;
    };
    latestCheckpoint(issue_id: string): unknown;
    collectMechanical(issue_id: string, input?: Record<string, unknown>): Record<string, unknown>;
}
export type GetJournal = () => JournalServiceLike | null;
export declare function createSubstrateJournalTool(getJournal: GetJournal): {
    name: 'substrate_journal';
    description: string;
    inputSchema: z.ZodObject<{
        op: z.ZodEnum<{
            append: "append";
            checkpoint: "checkpoint";
            get: "get";
            latest_checkpoint: "latest_checkpoint";
            list: "list";
            since: "since";
        }>;
        issue_id: z.ZodOptional<z.ZodString>;
        entry_id: z.ZodOptional<z.ZodString>;
        kind: z.ZodOptional<z.ZodEnum<{
            blocker: "blocker";
            checkpoint: "checkpoint";
            compaction: "compaction";
            decision: "decision";
            finding: "finding";
            handoff: "handoff";
            milestone: "milestone";
            note: "note";
        }>>;
        cursor: z.ZodOptional<z.ZodNumber>;
        limit: z.ZodOptional<z.ZodNumber>;
        summary: z.ZodOptional<z.ZodString>;
        run_id: z.ZodOptional<z.ZodString>;
        participant_id: z.ZodOptional<z.ZodString>;
        session_id: z.ZodOptional<z.ZodString>;
    }, z.core.$strip>;
    execute(input: JournalInput): Promise<{
        readonly status: 'error';
        readonly error: string;
    } | {
        error?: undefined;
        count?: undefined;
        status: string;
        entry: unknown;
        capped?: undefined;
        issue_id?: undefined;
        afterSequence?: undefined;
        entries?: undefined;
        nextCursor?: undefined;
        degraded?: undefined;
    } | {
        error?: undefined;
        status: string;
        entries: unknown[];
        count: number;
        capped: boolean;
        issue_id?: undefined;
        afterSequence?: undefined;
        nextCursor?: undefined;
        entry?: undefined;
        degraded?: undefined;
    } | {
        error?: undefined;
        count?: undefined;
        capped?: undefined;
        status: string;
        issue_id: string;
        afterSequence: number;
        entries: unknown[];
        nextCursor: number;
        entry?: undefined;
        degraded?: undefined;
    } | {
        error?: undefined;
        count?: undefined;
        capped?: undefined;
        issue_id?: undefined;
        afterSequence?: undefined;
        entries?: undefined;
        nextCursor?: undefined;
        status: string;
        entry: unknown;
        degraded: boolean;
    } | {
        count?: undefined;
        capped?: undefined;
        issue_id?: undefined;
        afterSequence?: undefined;
        entries?: undefined;
        nextCursor?: undefined;
        entry?: undefined;
        degraded?: undefined;
        status: string;
        error: string;
    }>;
};
export {};
//# sourceMappingURL=journal.tool.d.ts.map