import * as z from 'zod';
export declare const feedSpecialistSchema: z.ZodObject<{
    job_id: z.ZodString;
    cursor: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
}, z.core.$strip>;
export declare function createFeedSpecialistTool(jobsDir: string): {
    name: 'feed_specialist';
    description: string;
    inputSchema: z.ZodObject<{
        job_id: z.ZodString;
        cursor: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
        limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    }, z.core.$strip>;
    execute(input: z.infer<typeof feedSpecialistSchema>): Promise<{
        error: string;
        job_id: string;
    } | {
        error?: undefined;
        job_id: string;
        specialist: string;
        specialist_model: string;
        model?: string | undefined;
        status: string;
        is_dead: boolean;
        bead_id?: string | undefined;
        issue_ref?: string | undefined;
        metrics?: Record<string, unknown> | undefined;
        events: import("../../specialist/timeline-events.ts").TimelineEvent[];
        cursor: number;
        next_cursor: number;
        has_more: boolean;
        is_complete: boolean;
    }>;
};
//# sourceMappingURL=feed_specialist.tool.d.ts.map