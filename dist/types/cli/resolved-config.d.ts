import { SpecialistLoader, type SpecialistSummary } from '../specialist/loader.js';
import { type Specialist } from '../specialist/schema.js';
export declare const RESOLVED_CONFIG_SCHEMA = "xtrm.specialists.config.v1";
export declare const RESOLVED_CONFIG_VERSION = 1;
export type ResolvedSourceLayer = 'package' | 'global' | 'home' | 'user' | 'claude-bridge-block' | 'merged';
export interface ResolvedFieldRow {
    path: string;
    value: unknown;
    sourceLayer: ResolvedSourceLayer;
    inherited: boolean;
    allowedHint: string;
    isEnum: boolean;
    enumValues?: string[];
    blockedByLayer?: {
        global?: string;
        user?: string;
    };
}
export interface ResolvedConfigView {
    schema: typeof RESOLVED_CONFIG_SCHEMA;
    version: typeof RESOLVED_CONFIG_VERSION;
    kind: 'resolved';
    name: string;
    resolved: Specialist['specialist'];
    fields: ResolvedFieldRow[];
    blocked_warnings: Array<{
        field: string;
        source: string;
        severity: string;
    }>;
}
export interface CatalogEntry {
    name: string;
    scope: SpecialistSummary['scope'];
    source: SpecialistSummary['source'];
    permission_required: SpecialistSummary['permission_required'];
    model: string | null;
}
export interface CatalogView {
    schema: typeof RESOLVED_CONFIG_SCHEMA;
    version: typeof RESOLVED_CONFIG_VERSION;
    kind: 'catalog';
    specialists: CatalogEntry[];
}
/**
 * Build the resolved-config view for one specialist: the loader-merged spec
 * plus per-field provenance computed against the SAME layer files the merge
 * reads (listLayerFiles + the global user.json entry), in merge order
 * (package → global → home → repo user → claude-bridge block).
 */
export declare function buildResolvedConfigView(loader: SpecialistLoader, name: string): Promise<ResolvedConfigView | null>;
export declare function buildCatalogView(summaries: readonly SpecialistSummary[]): CatalogView;
//# sourceMappingURL=resolved-config.d.ts.map