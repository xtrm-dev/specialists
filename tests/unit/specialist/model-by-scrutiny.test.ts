import { beforeEach, describe, expect, it } from 'vitest';
import {
  readContractScrutiny,
  resetModelByScrutinyWarnings,
  selectModelByScrutiny,
} from '../../../src/specialist/model-by-scrutiny.js';
import { ExecutionSchema } from '../../../src/specialist/schema.js';
import { resetRuntimeDiagnosticsSink, setRuntimeDiagnosticsSink } from '../../../src/utils/runtime-diagnostics.js';

const TABLE = {
  LOW: 'flash/model',
  MEDIUM: 'flash/model',
  HIGH: 'anthropic/claude-sonnet-5-5',
  CRITICAL: 'anthropic/claude-sonnet-5-5',
};

let warnings: string[] = [];
beforeEach(() => {
  resetModelByScrutinyWarnings();
  warnings = [];
  setRuntimeDiagnosticsSink((line: string) => {
    if (line.startsWith('[WARN]')) warnings.push(line);
  });
  return () => resetRuntimeDiagnosticsSink();
});

describe('readContractScrutiny', () => {
  it('reads the level the pinned revision carries', () => {
    expect(readContractScrutiny({ scrutiny: 'HIGH' })).toBe('HIGH');
    expect(readContractScrutiny({ scrutiny: ' critical ' })).toBe('CRITICAL');
  });

  it('returns undefined for anything that is not a known level', () => {
    expect(readContractScrutiny(undefined)).toBeUndefined();
    expect(readContractScrutiny('HIGH')).toBeUndefined();
    expect(readContractScrutiny({})).toBeUndefined();
    expect(readContractScrutiny({ scrutiny: 'EXTREME' })).toBeUndefined();
    expect(readContractScrutiny({ scrutiny: 3 })).toBeUndefined();
  });
});

describe('selectModelByScrutiny', () => {
  it.each([
    ['LOW', 'flash/model'],
    ['MEDIUM', 'flash/model'],
    ['HIGH', 'anthropic/claude-sonnet-5-5'],
    ['CRITICAL', 'anthropic/claude-sonnet-5-5'],
  ])('maps %s to %s', (level, model) => {
    expect(selectModelByScrutiny(TABLE, true, { scrutiny: level })).toEqual({ kind: 'selected', level, model });
  });

  it('does nothing without a table or without an Issue, and says nothing', () => {
    expect(selectModelByScrutiny(undefined, true, { scrutiny: 'HIGH' })).toEqual({ kind: 'none' });
    expect(selectModelByScrutiny({}, true, { scrutiny: 'HIGH' })).toEqual({ kind: 'none' });
    expect(selectModelByScrutiny(TABLE, false, undefined)).toEqual({ kind: 'none' });
    expect(warnings).toEqual([]);
  });

  it('falls back and warns ONCE when the scrutiny is unreadable', () => {
    expect(selectModelByScrutiny(TABLE, true, {})).toEqual({ kind: 'fallback', reason: 'scrutiny_unreadable' });
    expect(selectModelByScrutiny(TABLE, true, { scrutiny: 'nope' })).toEqual({ kind: 'fallback', reason: 'scrutiny_unreadable' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('SCRUTINY');
  });

  it('falls back when the table has no entry for the level', () => {
    expect(selectModelByScrutiny({ HIGH: 'm' }, true, { scrutiny: 'LOW' })).toEqual({
      kind: 'fallback', reason: 'level_unmapped', level: 'LOW',
    });
    expect(warnings).toHaveLength(1);
  });
});

describe('ExecutionSchema model_by_scrutiny', () => {
  const base = { model: 'a/b' };

  it('is optional, so a spec without the table parses unchanged', () => {
    expect(ExecutionSchema.parse(base).model_by_scrutiny).toBeUndefined();
  });

  it('accepts the four levels and rejects an unknown level key', () => {
    expect(ExecutionSchema.parse({ ...base, model_by_scrutiny: TABLE }).model_by_scrutiny).toEqual(TABLE);
    expect(() => ExecutionSchema.parse({ ...base, model_by_scrutiny: { SEVERE: 'x' } })).toThrow();
    expect(() => ExecutionSchema.parse({ ...base, model_by_scrutiny: { HIGH: '' } })).toThrow();
    // Whitespace-only is rejected at load time, not discovered as level_unmapped at dispatch.
    expect(() => ExecutionSchema.parse({ ...base, model_by_scrutiny: { HIGH: '   ' } })).toThrow();
  });
});
