import * as z from 'zod';
export declare const stopSpecialistSchema: z.ZodObject<{
    job_id: z.ZodString;
}, z.core.$strip>;
export declare function createStopSpecialistTool(): {
    name: 'stop_specialist';
    description: string;
    inputSchema: z.ZodObject<{
        job_id: z.ZodString;
    }, z.core.$strip>;
    execute(input: z.infer<typeof stopSpecialistSchema>): Promise<{
        error?: undefined;
        status: string;
        job_id: string;
        pid: number;
    } | {
        pid?: undefined;
        status: string;
        error: any;
        job_id: string;
    }>;
};
//# sourceMappingURL=stop_specialist.tool.d.ts.map