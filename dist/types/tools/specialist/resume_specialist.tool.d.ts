import { z } from 'zod';
import type { JobRegistry } from '../../specialist/jobRegistry.js';
export declare const resumeSpecialistSchema: z.ZodObject<{
    job_id: z.ZodString;
    task: z.ZodString;
}, z.core.$strip>;
export declare function createResumeSpecialistTool(registry: JobRegistry): {
    name: 'resume_specialist';
    description: string;
    inputSchema: z.ZodObject<{
        job_id: z.ZodString;
        task: z.ZodString;
    }, z.core.$strip>;
    execute(input: z.infer<typeof resumeSpecialistSchema>): Promise<{
        error?: undefined;
        status: string;
        job_id: string;
        output: string | undefined;
        task?: undefined;
    } | {
        output?: undefined;
        status: string;
        error: string | undefined;
        job_id: string;
        task?: undefined;
    } | {
        error?: undefined;
        output?: undefined;
        status: string;
        job_id: string;
        task: string;
    }>;
};
//# sourceMappingURL=resume_specialist.tool.d.ts.map