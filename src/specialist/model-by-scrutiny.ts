import { SCRUTINY_LEVELS } from '../activation/contract-sections.js';
import { runtimeWarn } from '../utils/runtime-diagnostics.js';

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
  | { kind: 'none' }
  /** The table named a model for the pinned revision's level. */
  | { kind: 'selected'; level: ScrutinyLevel; model: string }
  /** The table exists but cannot answer; the spec model stands and the reason is warned once. */
  | { kind: 'fallback'; reason: 'scrutiny_unreadable' | 'level_unmapped'; level?: ScrutinyLevel };

/** The SCRUTINY level a pinned revision's contract carries, or undefined when absent or unknown. */
export function readContractScrutiny(contract: unknown): ScrutinyLevel | undefined {
  if (typeof contract !== 'object' || contract === null) return undefined;
  const raw = (contract as { scrutiny?: unknown }).scrutiny;
  if (typeof raw !== 'string') return undefined;
  const upper = raw.trim().toUpperCase();
  return (SCRUTINY_LEVELS as readonly string[]).includes(upper) ? (upper as ScrutinyLevel) : undefined;
}

const warned = new Set<string>();

/** Warn once per process per reason: a degraded table must be visible without flooding a fleet. */
function warnOnce(reason: string, message: string): void {
  if (warned.has(reason)) return;
  warned.add(reason);
  runtimeWarn('model-by-scrutiny', message);
}

/** Test seam: forget which warnings were already given. */
export function resetModelByScrutinyWarnings(): void {
  warned.clear();
}

/**
 * Choose the model for one dispatch. Pure apart from the once-only warning.
 *
 * Never throws and never blocks a dispatch: an unreadable scrutiny or an unmapped level returns a
 * `fallback` the caller treats as "use the spec model". `contract` is the pinned revision's
 * contract; pass `undefined` when the dispatch has no Issue.
 */
export function selectModelByScrutiny(
  table: ModelByScrutiny | null | undefined,
  hasIssue: boolean,
  contract: unknown,
): ScrutinySelection {
  if (!hasIssue || !table || Object.keys(table).length === 0) return { kind: 'none' };
  const level = readContractScrutiny(contract);
  if (!level) {
    warnOnce('scrutiny_unreadable', 'model_by_scrutiny: the Issue contract carries no readable SCRUTINY level; using the specialist model');
    return { kind: 'fallback', reason: 'scrutiny_unreadable' };
  }
  const model = table[level]?.trim();
  if (!model) {
    warnOnce(`level_unmapped:${level}`, `model_by_scrutiny: no model is mapped for ${level}; using the specialist model`);
    return { kind: 'fallback', reason: 'level_unmapped', level };
  }
  return { kind: 'selected', level, model };
}
