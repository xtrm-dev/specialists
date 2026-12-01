import { describe, it, expect } from 'vitest';
import { loadToolCatalogIndex, SPECIALIST_TOOL_PRECEDENCE } from '../../../src/specialist/tool-catalog.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const EXPECTED_CONFLICT_SEMANTICS = '(1) most restrictive wins for tool inclusion\n * (2) exception: runtime health degradation or catalog incompatibility restores native fallbacks\n * (3) hard-deny in specialist override does not override runtime health downgrade';

const EXPECTED_NATIVE = {
  READ_ONLY: ['read', 'grep', 'find', 'ls', 'codemode'],
  LOW: ['read', 'grep', 'find', 'ls', 'bash', 'codemode'],
  MEDIUM: ['read', 'grep', 'find', 'ls', 'bash', 'edit', 'codemode'],
  HIGH: ['read', 'grep', 'find', 'ls', 'bash', 'edit', 'write', 'codemode'],
};

// GitNexus MCP retired 2026-12-01: the CLI remains, the MCP tools do not. The catalog entry
// stays as a tombstone so historical configs keep parsing, but it grants nothing. Empty tiers
// are also what stops the native grep/find/ls hard-deny from activating (manifest-resolver
// only enforces it while the extension is enabled and healthy).
const EXPECTED_GITNEXUS = {
  READ_ONLY: [],
  LOW: [],
  MEDIUM: [],
  HIGH: [],
};

function readCatalog(path: string) {
  return readFile(join(process.cwd(), path), 'utf8').then(loadToolCatalogIndex);
}

describe('tool catalog foundation', () => {
  it('encodes precedence order', async () => {
    const index = await readCatalog('config/catalog/index.json');
    expect(index.precedence_order).toEqual(SPECIALIST_TOOL_PRECEDENCE);
    // Serena catalog retired (unitAI-e67up.8): native + gitnexus + python-kernel layers ship.
    expect(index.catalogs.map(c => c.catalog)).toEqual(['native', 'gitnexus', 'python-kernel', 'service-knowledge']);
  });

  it('documents conflict resolution semantics', async () => {
    const content = await readFile(join(process.cwd(), 'src/specialist/tool-catalog.ts'), 'utf8');
    expect(content).toContain(EXPECTED_CONFLICT_SEMANTICS);
  });

  it('validates native catalog content', async () => {
    const index = await readCatalog('config/catalog/index.json');
    const native = index.catalogs.find(c => c.catalog === 'native');
    expect(native?.package).toBe('specialists');
    expect(native?.version).toBe('3.11.0');
    expect(native?.source_tiers).toEqual(EXPECTED_NATIVE);
  });

  it('validates gitnexus catalog content', async () => {
    const index = await readCatalog('config/catalog/index.json');
    const gitnexus = index.catalogs.find(c => c.catalog === 'gitnexus');
    expect(gitnexus?.package).toBe('pi-gitnexus');
    // The pin is a compatibility BASELINE, not a fixture value (SPECIALISTS-42). Asserting the
    // literal '0.6.1' here is what locked in a pin that three releases outgrew, and asserting
    // '0.6.4' would do the same to the next stale value. So this asserts the shape, not the
    // number.
    expect(gitnexus?.version).toMatch(/^\d+\.\d+\.\d+$/);
    // Retired MCP: the entry must grant nothing. A non-empty tier here would re-add MCP tools
    // that no longer resolve, and would re-arm the native grep/find/ls hard-deny.
    expect(gitnexus?.source_tiers).toEqual(EXPECTED_GITNEXUS);
    const allClaimed = Object.values(gitnexus?.source_tiers ?? {}).flat();
    expect(allClaimed.filter(t => t.startsWith('gitnexus_'))).toEqual([]);
  });
});
