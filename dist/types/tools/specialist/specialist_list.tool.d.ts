import * as z from 'zod';
import type { SpecialistLoader, SpecialistSummary } from '../../specialist/loader.js';
export declare const specialistListSchema: z.ZodObject<{
    name: z.ZodOptional<z.ZodString>;
    detail: z.ZodOptional<z.ZodEnum<{
        compact: "compact";
        full: "full";
    }>>;
    full: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strip>;
declare function specialistSummaryView(summary: SpecialistSummary): {
    name: string;
    category: string;
    description: string;
    scope: "default" | "home" | "package" | "user";
    source: "default-mirror" | "home" | "legacy" | "package-fallback" | "package-live" | "user";
    version: string;
    permission_required: "HIGH" | "LOW" | "MEDIUM" | "READ_ONLY";
    lease_waiver?: true | undefined;
};
type RegistryRow = ReturnType<typeof specialistSummaryView> & {
    access: 'write' | 'read';
    dispatchable?: boolean;
    reason?: string;
};
export declare function createSpecialistListTool(loader: SpecialistLoader): {
    name: 'specialist_list';
    description: string;
    inputSchema: z.ZodObject<{
        name: z.ZodOptional<z.ZodString>;
        detail: z.ZodOptional<z.ZodEnum<{
            compact: "compact";
            full: "full";
        }>>;
        full: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strip>;
    execute(input: z.infer<typeof specialistListSchema>): Promise<{
        error?: undefined;
        specialist: RegistryRow;
        note: string;
        known?: undefined;
        specialists?: undefined;
        count?: undefined;
        undispatchable?: undefined;
        detail?: undefined;
    } | {
        specialist?: undefined;
        error: string;
        known: string[];
        note: string;
        specialists?: undefined;
        count?: undefined;
        undispatchable?: undefined;
        detail?: undefined;
    } | {
        specialist?: undefined;
        error?: undefined;
        known?: undefined;
        specialists: RegistryRow[];
        detail: string;
        note: string;
        count?: undefined;
        undispatchable?: undefined;
    } | {
        specialist?: undefined;
        error?: undefined;
        known?: undefined;
        specialists: {
            name: string;
            tier: "HIGH" | "LOW" | "MEDIUM" | "READ_ONLY";
            access: "read" | "write";
            lease_waiver?: true | undefined;
            category?: string | undefined;
            dispatchable: boolean;
            reason?: string | undefined;
        }[];
        count: number;
        undispatchable: number;
        detail: string;
        note: string;
    }>;
};
export {};
//# sourceMappingURL=specialist_list.tool.d.ts.map