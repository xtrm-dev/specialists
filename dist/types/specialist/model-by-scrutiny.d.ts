import { SCRUTINY_LEVELS } from '../activation/contract-sections.js';
export type ScrutinyLevel = (typeof SCRUTINY_LEVELS)[number];
/**
 * `execution.model_by_scrutiny`: the one table that maps an Issue's SCRUTINY level to a model
 * (SPECIALISTS-4542). It is opt-in per Specialist, so a Specialist without the table keeps its
 * `execution.model`. The xt launcher reads the same table out of `sp view <role> --raw`; no other
 * mapping exists.
 */
export type ModelByScrutiny = Partial<Record<ScrutinyLevel, string>>;
export type ScrutinySelection =
/** No table or no Issue: the spec model stands and nothing is reported. */
{
    kind: 'none';
}
/** The table named a model for the pinned revision's level. */
 | {
    kind: 'selected';
    level: ScrutinyLevel;
    model: string;
}
/** The table exists but cannot answer; the spec model stands and the reason is warned once. */
 | {
    kind: 'fallback';
    reason: 'scrutiny_unreadable' | 'level_unmapped';
    level?: ScrutinyLevel;
};
/** The SCRUTINY level a pinned revision's contract carries, or undefined when absent or unknown. */
export declare function readContractScrutiny(contract: unknown): ScrutinyLevel | undefined;
/** Test seam: forget which warnings were already given. */
export declare function resetModelByScrutinyWarnings(): void;
/**
 * Choose the model for one dispatch. Pure apart from the once-only warning.
 *
 * Never throws and never blocks a dispatch: an unreadable scrutiny or an unmapped level returns a
 * `fallback` the caller treats as "use the spec model". `contract` is the pinned revision's
 * contract; pass `undefined` when the dispatch has no Issue.
 */
export declare function selectModelByScrutiny(table: ModelByScrutiny | null | undefined, hasIssue: boolean, contract: unknown): ScrutinySelection;
//# sourceMappingURL=model-by-scrutiny.d.ts.map