import { z } from 'zod';
import type { JobRegistry } from '../../specialist/jobRegistry.js';
export declare const steerSpecialistSchema: z.ZodObject<{
    job_id: z.ZodString;
    message: z.ZodString;
}, z.core.$strip>;
export declare function createSteerSpecialistTool(registry: JobRegistry): {
    name: 'steer_specialist';
    description: string;
    inputSchema: z.ZodObject<{
        job_id: z.ZodString;
        message: z.ZodString;
    }, z.core.$strip>;
    execute(input: z.infer<typeof steerSpecialistSchema>): Promise<{
        error?: undefined;
        status: string;
        job_id: string;
        message: string;
    } | {
        message?: undefined;
        status: string;
        error: string | undefined;
        job_id: string;
    }>;
};
//# sourceMappingURL=steer_specialist.tool.d.ts.map