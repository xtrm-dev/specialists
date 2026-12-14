import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resolveGlobalNodeModulesDirs } from '../../../src/pi/session.js';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { tempDir } from '../../utils/temp-dir.js';
import { resetDispatcherWarning } from '../../../src/activation/dispatcher-identity.js';
import { resetRuntimeDiagnosticsSink, setRuntimeDiagnosticsSink } from '../../../src/utils/runtime-diagnostics.js';
import {
  createWorkItemBoundary,
  findMissingSubstrateIssueMethods,
  missingSubstrateIssueMethodsIn,
  openSubstrateDb,
  openWorkItemBoundary,
  provenanceRecordingDispatcher,
  bindsDispatcherIdentity,
  dispatchRecordingDispatcher,
  resetDispatcherUnsupportedWarning,
  resolveSubstrateFromGlobalPrefix,
  resolveSubstrateModule,
  SUBSTRATE_REQUIRED_ISSUE_METHODS,
  type ActiveClaimView,
  type DispatchRequest,
  type WorkItemPorts,
} from '../../../src/activation/workitem-store.js';

/**
 * Defense-in-depth claim ownership (xtrm-6qu.7.2): the consumer boundary must
 * never inherit a foreign or cross-activation claim, regardless of what the
 * producer gate pins. These tests pin that refusal against stub ports — no
 * Substrate package required.
 */

function stubPorts(active: ActiveClaimView | null, released: Array<{ issueId: string; holder: string }> = []): WorkItemPorts {
  return {
    issues: {
      resolveRef: (ref) => ({ id: `iss_${ref}`, humanRef: ref }),
      getActiveClaim: () => active,
      releaseClaim: (issueId: string, holder: string) => { released.push({ issueId, holder }); return { id: 1 }; },
      getParent: () => null,
      getRevision: () => ({ contract: {} }),
      resolveProject: () => ({ projectId: 'proj-test' }),
      createIssue: () => ({ id: 'iss_new' }),
      claimReady: () => ({ claim: { id: 7 } }),
    },
    provenance: {},
    store: {
      get: (ref) => ({
        issue: { humanRef: ref, id: `iss_${ref}`, currentRevision: 1, currentContractHash: 'h', title: 'T', lifecycleState: 'open' },
        contract: {},
        readinessState: 'claimed',
        dispatchable: true,
        reasons: [],
      }),
      addJournal: () => {},
    },
    gate: {
      check: () => ({ issueId: 'iss', revision: 1, contractHash: 'h', report: {} }),
      dispatch: (_issues, _provenance, req: DispatchRequest) => ({
        binding: {
          id: 'exb_1', issueId: 'iss_X', issueRevision: 1, contractHash: 'h',
          claimId: req.claimId ?? null,
        },
      }),
    },
  };
}

const req = (overrides: Partial<DispatchRequest> = {}): DispatchRequest => ({
  ref: 'X', holder: 'holder-a', activationId: 'act-1', ...overrides,
});

describe('releaseInlineClaim ownership guard (SPECIALISTS-53)', () => {
  it('releases a claim this activation took, as its recorded holder', async () => {
    const released: Array<{ issueId: string; holder: string }> = [];
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: 'act-1' }, released));
    expect(await boundary.releaseInlineClaim?.('X', { activationId: 'act-1' })).toBe(true);
    // As the RECORDED holder, read from the claim, not from the caller.
    expect(released).toEqual([{ issueId: 'iss_X', holder: 'holder-a' }]);
  });

  it('refuses to release a claim another activation now holds', async () => {
    // The reason this guard exists: releasing "as the recorded holder" would otherwise release
    // whatever is live. If anything re-claimed between creation and refusal - a TTL edge, a
    // coordinator racing on created_ref - that holder is someone else, and releasing as them
    // destroys a claim that is not ours.
    const released: Array<{ issueId: string; holder: string }> = [];
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-b', activationId: 'act-OTHER' }, released));
    expect(await boundary.releaseInlineClaim?.('X', { activationId: 'act-1' })).toBe(false);
    expect(released).toEqual([]);
  });

  it('reports false when there is no live claim', async () => {
    const released: Array<{ issueId: string; holder: string }> = [];
    const boundary = createWorkItemBoundary(stubPorts(null, released));
    expect(await boundary.releaseInlineClaim?.('X', { activationId: 'act-1' })).toBe(false);
    expect(released).toEqual([]);
  });
});

describe('createWorkItemBoundary bind claim-ownership refusal', () => {
  it('delegates the caller claimId when no active claim exists', async () => {
    const boundary = createWorkItemBoundary(stubPorts(null));
    const binding = await boundary.bind(req({ claimId: 42 }));
    expect(binding.claimId).toBe(42);
  });

  it('binds the live claim when neither side carries an activation', async () => {
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: null }));
    const binding = await boundary.bind(req({ activationId: null }));
    expect(binding.claimId).toBe(9);
  });

  it('refuses a fabricated activation against an unbound claim', async () => {
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: null }));
    await expect(boundary.bind(req())).rejects.toThrow(/does not match/);
  });

  it('refuses a supplied claimId that is not the live claim', async () => {
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: null }));
    await expect(boundary.bind(req({ activationId: null, claimId: 42 }))).rejects.toThrow(/not the active claim/);
  });

  it('accepts a supplied claimId that matches the live claim', async () => {
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: null }));
    const binding = await boundary.bind(req({ activationId: null, claimId: 9 }));
    expect(binding.claimId).toBe(9);
  });

  it('binds the live claim when holder and activation both match', async () => {
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: 'act-1' }));
    const binding = await boundary.bind(req());
    expect(binding.claimId).toBe(9);
  });

  it('refuses a different holder inheriting the active claim (A-claim/B-dispatch)', async () => {
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: null }));
    await expect(boundary.bind(req({ holder: 'holder-b', activationId: 'act-2' }))).rejects.toThrow(/claimed by 'holder-a'/);
  });

  it('refuses a mismatched activation against a bound claim', async () => {
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: 'act-1' }));
    await expect(boundary.bind(req({ activationId: 'act-2' }))).rejects.toThrow(/does not match/);
  });

  it('refuses omitting activationId when the claim carries one', async () => {
    const boundary = createWorkItemBoundary(stubPorts({ id: 9, holder: 'holder-a', activationId: 'act-1' }));
    await expect(boundary.bind(req({ activationId: null }))).rejects.toThrow(/does not match/);
  });
});

describe('createWorkItemBoundary inline validation', () => {
  const boundary = createWorkItemBoundary(stubPorts(null));
  const contract = (extra = 'SCRUTINY\nLOW — routine.') =>
    ['PROBLEM', 'P.', '', 'SUCCESS', 'S.', '', 'SCOPE', 'Sc.', '', 'NON_GOALS', 'N.',
      '', 'CONSTRAINTS', 'C.', '', 'VALIDATION', 'V.', '', 'OUTPUT', 'O.', '', extra].join('\n');

  it('creates through the ports and returns the human ref', async () => {
    const out = await boundary.inlineCreate(contract(), { holder: 'h', activationId: 'a' });
    expect(out.claimId).toBe(7);
    expect(out.issueId).toBe('iss_new');
  });

  it('refuses contracts with missing sections before anything is created', async () => {
    await expect(boundary.inlineCreate('PROBLEM\nOnly this.')).rejects.toThrow(/missing or empty/);
  });

  it('refuses contracts without a SCRUTINY level', async () => {
    await expect(boundary.inlineCreate(contract(''))).rejects.toThrow(/SCRUTINY/);
  });
});

// unitAI-7co1i. "Nothing is installed" is now stated, not assumed. These cases used to pass
// only because the machine happened to lack @jaggerxtrm/substrate — true on CI, false the
// moment anyone installs it, which publishing the package made normal.
const NONE = () => null;

describe('openWorkItemBoundary package identity', () => {
  it('fails closed with no substrate directory configured', async () => {
    await expect(openWorkItemBoundary({ env: { ...process.env, XTRM_SUBSTRATE_DIR: '' }, resolveInstalled: NONE }))
      .rejects.toThrow(/work_item_store_unavailable/);
  });

  it('fails closed on a missing directory', async () => {
    await expect(openWorkItemBoundary({ substrateDir: join(tmpdir(), 'substrate-nope-missing') }))
      .rejects.toThrow(/work_item_store_unavailable/);
  });

  it('fails closed on a spoof directory with the wrong package name', async () => {
    const dir = tempDir('substrate-spoof-');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'totally-legit-substrate' }));
    await expect(openWorkItemBoundary({ substrateDir: dir }))
      .rejects.toThrow(/expected @jaggerxtrm\/substrate/);
  });

  it('fails closed on a directory without readable package identity', async () => {
    const dir = tempDir('substrate-noid-');
    await expect(openWorkItemBoundary({ substrateDir: dir }))
      .rejects.toThrow(/work_item_store_unavailable/);
  });

  // unitAI-ocnfk: XTRM_SUBSTRATE_DIR became an override rather than the only way in.
  // The identity check is what makes that safe to widen, so it is asserted on the
  // explicit path here and must never be skipped on the module-resolved one.
  it('names both remedies when nothing is configured and nothing is installed', async () => {
    await expect(openWorkItemBoundary({ env: { ...process.env, XTRM_SUBSTRATE_DIR: '' }, resolveInstalled: NONE }))
      .rejects.toThrow(/install @jaggerxtrm\/substrate.*XTRM_SUBSTRATE_DIR/s);
  });

  it('prefers an explicit checkout over module resolution', async () => {
    // A developer pointing at a working tree means it. If an installed copy could
    // shadow that, local Substrate changes would be untestable from here — which is
    // the confusion the variable exists to prevent. Proven by the error naming the
    // spoof directory: resolution stopped at the explicit path.
    const dir = tempDir('substrate-explicit-');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'not-substrate' }));
    await expect(openWorkItemBoundary({ env: { ...process.env, XTRM_SUBSTRATE_DIR: dir } }))
      .rejects.toThrow(new RegExp(`found "not-substrate"`));
  });

  it('uses an installed Substrate when no override is set', async () => {
    // The positive case the absent-only tests could never assert: with nothing in the
    // environment, resolution falls through to the installed package. Proven by the
    // identity check rejecting THIS directory by name.
    const dir = tempDir('substrate-installed-');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'pretend-installed' }));
    await expect(openWorkItemBoundary({
      env: { ...process.env, XTRM_SUBSTRATE_DIR: '' },
      resolveInstalled: () => dir,
    })).rejects.toThrow(/found "pretend-installed"/);
  });

  it('treats a whitespace-only override as unset rather than as a path', async () => {
    await expect(openWorkItemBoundary({ env: { ...process.env, XTRM_SUBSTRATE_DIR: '   ' }, resolveInstalled: NONE }))
      .rejects.toThrow(/no Substrate package configured/);
  });

  it('still fails closed on the untouched resolver when nothing is installed', async () => {
    // The seam must not be the thing under test: with it absent, the REAL lookup runs. On a
    // machine where Substrate resolves the opener succeeds; where it does not, it refuses.
    // Either way the failure mode is fail-closed, never a silent second authority.
    const outcome = await openWorkItemBoundary({ env: { ...process.env, XTRM_SUBSTRATE_DIR: '' } })
      .then(() => 'opened' as const, (error: unknown) => String(error));
    expect(['opened', 'Error: work_item_store_unavailable: no Substrate package configured (install @jaggerxtrm/substrate, or set XTRM_SUBSTRATE_DIR to a checkout of it)'])
      .toContain(outcome);
  });
});

// SPECIALISTS-59. The lookup has three failure points and only two of them were normalized.
// `openSubstrateDb` required `node:sqlite` OUTSIDE a try, and under bun that built-in does not
// exist — so whenever the bun driver failed to open the file, the caller got
// `ResolveMessage: No such built-in module: node:sqlite` instead of
// `work_item_store_unavailable`. The string names neither the store nor a remedy.
//
// The trigger is a store whose parent directory does not exist, which is what a bare HOME
// produces (`$HOME/.xtrm/state.db`). Reachable on containers, service accounts, systemd units,
// sudo with a different HOME — and invisible in CI, whose runner has a real HOME.
function stubSubstratePackage(): string {
  const dir = tempDir('substrate-stub-');
  const write = (rel: string, body: string): void => {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  };
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@jaggerxtrm/substrate', version: '0.0.0' }));
  write('src/store/migrations/runner.ts', 'export function migrate(): void {}\n');
  write('src/service/issue-service.ts', [
    'export class IssueService {',
    '  constructor(_db: unknown) {}',
    '  listActiveEdges() { return []; }',
    '  getIssue(id: string) { return { id, humanRef: id, title: \'t\', currentRevision: 1, lifecycleState: \'open\' }; }',
    '}',
  ].join('\n'));
  write('src/service/journal-service.ts', 'export class JournalService { constructor(_db: unknown, _issues: unknown) {} }\n');
  write('src/service/provenance-service.ts', 'export class ProvenanceService { constructor(_db: unknown, _issues: unknown, _journal: unknown) {} }\n');
  write('src/workitems/substrate-store.ts', 'export class SubstrateIssueStore { constructor(_issues: unknown, _journal: unknown) {} }\n');
  write('src/workitems/dispatch-gate.ts', [
    'export function checkDispatch(): never { throw new Error(\'not used\'); }',
    'export function dispatchToSpecialist(): never { throw new Error(\'not used\'); }',
  ].join('\n'));
  return dir;
}

describe('store-open refusal normalization (SPECIALISTS-59)', () => {
  it('reports an unopenable store by path and driver, never as a raw module-resolution error', () => {
    // The unit-level regression: the previous head threw `ResolveMessage: No such built-in
    // module: node:sqlite` here, naming neither the file nor a remedy.
    const missingParent = join(tmpdir(), `substrate-absent-${Date.now()}`, 'state.db');
    let thrown: unknown;
    try {
      openSubstrateDb(missingParent);
    } catch (error) {
      thrown = error;
    }
    expect(thrown, 'openSubstrateDb must throw on an unopenable path').toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toContain(missingParent);
    expect(message).toContain('bun:sqlite');
    expect((thrown as Error).name).not.toBe('ResolveMessage');
    // The bun driver's message is kept, so the real cause survives the fallback.
    expect(message).toMatch(/unable to open|no such file|ENOENT/i);
  });

  it('normalizes the same failure into work_item_store_unavailable, with both remedies', async () => {
    // The end-to-end requirement: a store whose parent directory does not exist — what a bare
    // HOME produces — must produce the documented refusal, not a raw driver error. The path is
    // passed explicitly rather than by mutating process.env.HOME, because `resolveWorkItemDbPath`
    // derives the DEFAULT from `os.homedir()` (the real environment) and a test that rewrote HOME
    // for the whole worker would leak into every other suite in the process.
    const bareHome = tempDir('bare-home-');
    const storePath = join(bareHome, '.xtrm', 'state.db');
    let thrown: unknown;
    try {
      await openWorkItemBoundary({ substrateDir: stubSubstratePackage(), dbPath: storePath });
    } catch (error) {
      thrown = error;
    }
    expect(thrown, 'a bare HOME has no store to open').toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toMatch(/^work_item_store_unavailable: /);
    expect((thrown as Error).name).not.toBe('ResolveMessage');
    // Both remedies, as the issue requires, and the store path, so the operator can act.
    expect(message).toContain(storePath);
    expect(message).toMatch(/SUBSTRATE_DB|XTRM_STATE_DB/);
    expect(message).toContain('install @jaggerxtrm/substrate');
  });

  it('still opens the store it can open', () => {
    // The normalization must not turn a working store into a refusal.
    const dir = tempDir('substrate-open-');
    const db = openSubstrateDb(join(dir, 'state.db'));
    expect(db).toBeTruthy();
    (db as unknown as { close(): void }).close();
  });
});

// §3 install contract, measured. The XTRM-managed layout Core's `xt init` produces is a
// SYMLINKED global install, and default resolution dereferences the symlink and walks the
// checkout's ancestors — never the npm prefix. These tests pin the fallback against that exact
// layout, because the machine that found the bug could not reproduce it (its repo-local
// node_modules/@jaggerxtrm/substrate symlink made plain resolution succeed).
describe('Substrate global-prefix resolution (§3)', () => {
  function syntheticPrefix(): { lib: string; substrate: string } {
    const root = tempDir('sb-prefix-');
    const lib = join(root, 'lib');
    const substrate = join(root, 'checkout', 'substrate');
    mkdirSync(join(lib, 'node_modules', '@jaggerxtrm'), { recursive: true });
    mkdirSync(substrate, { recursive: true });
    writeFileSync(join(substrate, 'package.json'), JSON.stringify({ name: '@jaggerxtrm/substrate', version: '0.1.2' }));
    // npm 7+ `install --global <folder>` symlinks; the resolver must see through this.
    symlinkSync(substrate, join(lib, 'node_modules', '@jaggerxtrm', 'substrate'), 'dir');
    return { lib, substrate };
  }

  it('finds Substrate behind a symlinked global install, where plain resolution cannot', async () => {
    const { lib, substrate } = syntheticPrefix();
    expect(resolveSubstrateFromGlobalPrefix([lib])).toBe(substrate);
  });

  it('returns null for a prefix that does not hold the package', () => {
    const empty = tempDir('sb-empty-');
    expect(resolveSubstrateFromGlobalPrefix([join(empty, 'lib')])).toBeNull();
  });

  it('resolves nothing when the candidate has a package.json under a different name', () => {
    // The name check happens in openWorkItemBoundary, which must be reached so the refusal can
    // name the wrong package. Resolution finding the file is what makes that possible.
    const root = tempDir('sb-wrongname-');
    const lib = join(root, 'lib');
    const impostor = join(root, 'impostor');
    mkdirSync(join(lib, 'node_modules', '@jaggerxtrm'), { recursive: true });
    mkdirSync(impostor, { recursive: true });
    writeFileSync(join(impostor, 'package.json'), JSON.stringify({ name: 'not-substrate' }));
    symlinkSync(impostor, join(lib, 'node_modules', '@jaggerxtrm', 'substrate'), 'dir');
    // Resolution returns it; `openWorkItemBoundary` then refuses it BY NAME, which is the
    // behaviour that must not be short-circuited here.
    expect(resolveSubstrateFromGlobalPrefix([lib])).toBe(impostor);
  });
});

// SPECIALISTS-54 reconciliation, against the PRODUCER's real entry shape. The previous version of
// this read matched a flat `entry.attemptId`, which `issue_journal` does not have (substrate
// src/domain/journal.ts:193-211) — so it evaluated `null === 'att:…'` and could never succeed, and
// a republish whose Journal append HAD landed appended a second result entry. Stubbing the read in
// the publication tests could not see that, which is why this test builds the real boundary.
describe('settlement reconciliation reads (SPECIALISTS-54)', () => {
  interface FakeJournalEntry {
    id: string;
    activationId: string | null;
    attemptId?: string | null;
    executionContext?: { specialist?: { attemptId?: string | null } | null } | null;
  }

  function boundaryWith(entries: FakeJournalEntry[], receipts: Array<{ id: string; executionBindingId: string }> = []) {
    return createWorkItemBoundary({
      issues: {
        resolveRef: (ref: string) => ({ id: `iss_${ref}`, humanRef: ref }),
        getActiveClaim: () => null,
        getParent: () => null,
        getRevision: () => ({ contract: {} }),
        resolveProject: () => ({ projectId: 'proj-test' }),
        createIssue: () => ({ id: 'iss_new' }),
        claimReady: () => ({ claim: { id: 7 } }),
      } as unknown as WorkItemPorts['issues'],
      provenance: {},
      store: {
        get: (ref: string) => ({
          issue: { humanRef: ref, id: `iss_${ref}`, currentRevision: 1, currentContractHash: 'h', title: 'T', lifecycleState: 'open' },
          contract: {},
          readinessState: 'claimed',
          dispatchable: true,
          reasons: [],
        }),
        addJournal: () => {},
      } as unknown as WorkItemPorts['store'],
      gate: {
        check: () => ({ issueId: 'iss', revision: 1, contractHash: 'h', report: {} }),
        dispatch: () => ({ binding: { id: 'exb_1', issueId: 'iss', issueRevision: 1, contractHash: 'h', claimId: null } }),
      } as unknown as WorkItemPorts['gate'],
      journalService: {
        appendEntry: () => ({ id: 'jrn_new', sequence: 1 }),
        listEntries: (_issueId: string, opts?: { kind?: string }) => entries.filter(() => opts?.kind === undefined || true),
      } as never,
      provenanceService: {
        allocateReceipt: () => ({ id: 'rcp_new', executionBindingId: 'exb_1', issueId: 'iss', issueRevision: 1, contractHash: 'h' }),
        attachArtifact: () => ({ receiptId: 'rcp_new', kind: 'artifact', value: 'v' }),
        listReceipts: () => receipts,
      } as never,
    });
  }

  it('finds an existing result through the ENVELOPE attempt id, which is where the producer keeps it', async () => {
    const boundary = boundaryWith([
      { id: 'jrn_1', activationId: 'act-1', executionContext: { specialist: { attemptId: 'att-1:1' } } },
    ]);
    expect(await boundary.findResultEntry!('X', { activationId: 'act-1', attemptId: 'att-1:1' }))
      .toEqual({ status: 'found', value: { entryId: 'jrn_1' } });
  });

  it('distinguishes attempts of one activation', async () => {
    const boundary = boundaryWith([
      { id: 'jrn_1', activationId: 'act-1', executionContext: { specialist: { attemptId: 'att-1:1' } } },
    ]);
    expect(await boundary.findResultEntry!('X', { activationId: 'act-1', attemptId: 'att-1:2' }))
      .toEqual({ status: 'absent' });
  });

  it('answers UNAVAILABLE rather than absent when an entry cannot be attributed to an attempt', async () => {
    // The exact producer shape that broke the old matcher: a result entry with no attempt column.
    // "Absent" here would license a second append for an activation that already has a result.
    const boundary = boundaryWith([{ id: 'jrn_1', activationId: 'act-1' }]);
    const lookup = await boundary.findResultEntry!('X', { activationId: 'act-1', attemptId: 'att-1:1' });
    expect(lookup.status).toBe('unavailable');
  });

  it('answers absent only when nothing exists for the activation at all', async () => {
    const boundary = boundaryWith([{ id: 'jrn_1', activationId: 'other-activation' }]);
    expect(await boundary.findResultEntry!('X', { activationId: 'act-1', attemptId: 'att-1:1' }))
      .toEqual({ status: 'absent' });
  });

  it('answers unavailable when the journal service cannot list at all', async () => {
    const boundary = createWorkItemBoundary({
      issues: {
        resolveRef: (ref: string) => ({ id: `iss_${ref}`, humanRef: ref }),
        getActiveClaim: () => null,
        getParent: () => null,
        getRevision: () => ({ contract: {} }),
        resolveProject: () => ({ projectId: 'proj-test' }),
        createIssue: () => ({ id: 'iss_new' }),
        claimReady: () => ({ claim: { id: 7 } }),
      } as unknown as WorkItemPorts['issues'],
      provenance: {},
      store: {
        get: (ref: string) => ({
          issue: { humanRef: ref, id: `iss_${ref}`, currentRevision: 1, currentContractHash: 'h', title: 'T', lifecycleState: 'open' },
          contract: {}, readinessState: 'claimed', dispatchable: true, reasons: [],
        }),
        addJournal: () => {},
      } as unknown as WorkItemPorts['store'],
      gate: {
        check: () => ({ issueId: 'iss', revision: 1, contractHash: 'h', report: {} }),
        dispatch: () => ({ binding: { id: 'exb_1', issueId: 'iss', issueRevision: 1, contractHash: 'h', claimId: null } }),
      } as unknown as WorkItemPorts['gate'],
      // An older Substrate build: allocation exists, listing does not.
      journalService: { appendEntry: () => ({ id: 'jrn_new', sequence: 1 }) } as never,
      provenanceService: {
        allocateReceipt: () => ({ id: 'rcp_new', executionBindingId: 'exb_1', issueId: 'iss', issueRevision: 1, contractHash: 'h' }),
        attachArtifact: () => ({ receiptId: 'rcp_new', kind: 'artifact', value: 'v' }),
      } as never,
    });
    expect((await boundary.findResultEntry!('X', { activationId: 'act-1', attemptId: 'att-1:1' })).status).toBe('unavailable');
    expect((await boundary.findReceiptForBinding!('X', 'exb_1')).status).toBe('unavailable');
  });

  it('finds a receipt already allocated over the binding', async () => {
    const boundary = boundaryWith([], [{ id: 'rcp_1', executionBindingId: 'exb_1' }]);
    expect(await boundary.findReceiptForBinding!('X', 'exb_1')).toEqual({ status: 'found', value: { receiptId: 'rcp_1' } });
    expect(await boundary.findReceiptForBinding!('X', 'exb_other')).toEqual({ status: 'absent' });
  });
});

describe('resolveSubstrateModule layouts', () => {
  const REL = 'src/store/migrations/runner.ts';
  const touch = (path: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, ''); };

  it('prefers the TypeScript source in a checkout', () => {
    const dir = tempDir('substrate-checkout-');
    touch(join(dir, REL));
    touch(join(dir, 'dist', 'src', 'store', 'migrations', 'runner.js'));
    expect(resolveSubstrateModule(dir, REL)).toBe(join(dir, REL));
  });

  it('falls back to dist/src/*.js in a published package', () => {
    const dir = tempDir('substrate-published-');
    touch(join(dir, 'dist', 'src', 'store', 'migrations', 'runner.js'));
    expect(resolveSubstrateModule(dir, REL)).toBe(join(dir, 'dist', 'src', 'store', 'migrations', 'runner.js'));
  });

  it('returns null when neither layout ships the module', () => {
    const dir = tempDir('substrate-empty-');
    expect(resolveSubstrateModule(dir, REL)).toBeNull();
  });
});

/**
 * Global-modules prefix enumeration (SPECIALISTS-4271).
 *
 * Root existence says nothing about a package being inside it. Bun's own roots exist on a box
 * where Substrate was installed under nvm, so stopping at the first existing root made
 * `@jaggerxtrm/substrate` unresolvable to the bun-spawned Claude plugin MCP server while the same
 * code resolved it under node. These pin the two properties that fix it: every existing root is
 * kept, and the nvm scan does not depend on the running interpreter's version string (bun reports
 * its own emulated version, so a `process.version`-derived path can name a directory that cannot
 * exist).
 */
describe('global modules prefix enumeration', () => {
  it('keeps every existing root, in precedence order', () => {
    const roots = resolveGlobalNodeModulesDirs({
      env: { PI_NPM_GLOBAL_DIR: '/explicit/node_modules', BUN_INSTALL: '/bun' },
      home: '/home/u',
      execPath: '/bun/bin/bun',
      exists: (path) =>
        [
          '/explicit/node_modules',
          '/bun/lib/node_modules',
          '/bun/install/global/node_modules',
          '/home/u/.nvm/versions/node/v24.15.0/lib/node_modules',
        ].includes(path),
      readDir: (path) => (path === '/home/u/.nvm/versions/node' ? ['v24.15.0'] : []),
    });

    expect(roots[0]).toBe('/explicit/node_modules'); // explicit override wins
    expect(roots).toContain('/bun/install/global/node_modules'); // bun's real global root
    // The durable part: found without any knowledge of which interpreter installed it.
    expect(roots).toContain('/home/u/.nvm/versions/node/v24.15.0/lib/node_modules');
  });

  it('finds a Substrate installed under fnm from a bun-spawned server', () => {
    const fnmRoot = '/home/u/.local/share/fnm';
    const roots = resolveGlobalNodeModulesDirs({
      env: {},
      home: '/home/u',
      execPath: '/home/u/.bun/bin/bun',
      exists: (path) =>
        [
          `${fnmRoot}/aliases/default/lib/node_modules`,
          `${fnmRoot}/node-versions/v24.19.0/installation/lib/node_modules`,
        ].includes(path),
      readDir: (path) => (path === `${fnmRoot}/node-versions` ? ['v22.1.0', 'v24.19.0', '.downloads'] : []),
    });

    expect(roots).toEqual([
      `${fnmRoot}/aliases/default/lib/node_modules`,
      `${fnmRoot}/node-versions/v24.19.0/installation/lib/node_modules`,
    ]);
  });

  it('honours FNM_DIR and the active fnm shell', () => {
    const roots = resolveGlobalNodeModulesDirs({
      env: { FNM_DIR: '/opt/fnm', FNM_MULTISHELL_PATH: '/run/fnm_multishells/42' },
      home: '/home/u',
      execPath: '/home/u/.bun/bin/bun',
      exists: (path) =>
        ['/run/fnm_multishells/42/lib/node_modules', '/opt/fnm/aliases/default/lib/node_modules'].includes(path),
      readDir: () => [],
    });

    expect(roots).toEqual(['/run/fnm_multishells/42/lib/node_modules', '/opt/fnm/aliases/default/lib/node_modules']);
  });

  it('scans nvm versions newest-first and ignores non-version entries', () => {
    const newestFirst = [
      '/home/u/.nvm/versions/node/v24.15.0/lib/node_modules',
      '/home/u/.nvm/versions/node/v22.1.0/lib/node_modules',
    ];
    const roots = resolveGlobalNodeModulesDirs({
      env: {},
      home: '/home/u',
      execPath: '/bun/bin/bun',
      exists: (path) => newestFirst.includes(path),
      readDir: (path) =>
        path === '/home/u/.nvm/versions/node' ? ['v22.1.0', 'v24.15.0', 'lts', '.cache'] : [],
    });

    expect(roots).toEqual(newestFirst); // v24 before v22; 'lts'/' .cache' never become candidates
  });
});

describe('createWorkItemBoundary resolvedContext', () => {
  it('fails closed when the Substrate port exposes no getResolvedContext', async () => {
    const boundary = createWorkItemBoundary(stubPorts(null));
    await expect(boundary.resolvedContext!('X')).rejects.toThrow(/no getResolvedContext/);
  });

  it('maps resolved entries to their source human ref and own/inherited rule', async () => {
    const ports = stubPorts(null);
    (ports.issues as unknown as Record<string, unknown>).getResolvedContext = () => ({
      hash: 'ctx-hash',
      entries: [
        { key: 'own', value: 'a', sourceIssueId: 'iss_X', sourceRevision: 2, resolutionRule: 'own' },
        { key: 'parent', value: 'b', sourceIssueId: 'iss_P', sourceRevision: 4, resolutionRule: 'inherited' },
      ],
    });
    const context = await createWorkItemBoundary(ports).resolvedContext!('X');
    expect(context).toEqual({
      hash: 'ctx-hash',
      entries: [
        { key: 'own', value: 'a', sourceRef: 'iss_X', sourceRevision: 2, inherited: false },
        { key: 'parent', value: 'b', sourceRef: 'iss_P', sourceRevision: 4, inherited: true },
      ],
    });
  });
});

describe('required IssueService methods', () => {
  it('names every port method the boundary relies on', () => {
    expect([...SUBSTRATE_REQUIRED_ISSUE_METHODS]).toEqual(['getResolvedContext']);
  });

  it('reports a class that lacks the method and accepts one that implements it', () => {
    class WithoutReader {}
    class WithReader {
      getResolvedContext() { return { entries: [], hash: 'h' }; }
    }
    expect(missingSubstrateIssueMethodsIn({ IssueService: WithoutReader })).toEqual(['getResolvedContext']);
    expect(missingSubstrateIssueMethodsIn({ IssueService: WithReader })).toEqual([]);
  });

  it('checks a Substrate directory through the same module resolver the loader uses', async () => {
    const write = (dir: string, source: string): string => {
      mkdirSync(join(dir, 'src', 'service'), { recursive: true });
      writeFileSync(join(dir, 'src', 'service', 'issue-service.ts'), source);
      return dir;
    };
    // A package that ships the module but not the method: the skew sp doctor reports.
    // Separate directories because an ESM import is cached by URL — rewriting a file in place
    // would silently re-check yesterday's module.
    const withoutReader = write(tempDir('substrate-methods-'), 'export class IssueService {}\n');
    expect(await findMissingSubstrateIssueMethods(withoutReader)).toEqual(['getResolvedContext']);

    const withReader = write(
      tempDir('substrate-methods-'),
      'export class IssueService { getResolvedContext() { return { entries: [], hash: "h" }; } }\n',
    );
    expect(await findMissingSubstrateIssueMethods(withReader)).toEqual([]);
    // An absent module is the module list's finding, not this check's, so it states nothing twice.
    expect(await findMissingSubstrateIssueMethods(tempDir('substrate-empty-'))).toEqual([]);
  });
});

describe('bind records the dispatcher on the binding (SPECIALISTS-4506)', () => {
  const UUID = '3f7c1a1e-9b2d-4c5e-8f60-1a2b3c4d5e6f';

  beforeEach(() => {
    resetDispatcherWarning();
    resetRuntimeDiagnosticsSink();
  });
  afterEach(() => { resetRuntimeDiagnosticsSink(); });

  function capturingPorts(seen: DispatchRequest[]): WorkItemPorts {
    const ports = stubPorts(null);
    ports.gate.dispatch = (_issues, _provenance, request) => {
      seen.push(request);
      return { binding: { id: 'exb_1', issueId: 'iss_X', issueRevision: 1, contractHash: 'h', claimId: request.claimId ?? null } };
    };
    return ports;
  }

  it('passes the value the env and lineage already carry to the gate', async () => {
    const seen: DispatchRequest[] = [];
    const boundary = createWorkItemBoundary(capturingPorts(seen));

    await boundary.bind(req({ dispatcherParticipantId: 'sp-lead-1', dispatcherSessionId: UUID }));

    expect(seen[0]?.dispatcherParticipantId).toBe('sp-lead-1');
    expect(seen[0]?.dispatcherSessionId).toBe(UUID);
  });

  it('keeps an unknown dispatcher absent, never a placeholder', async () => {
    const seen: DispatchRequest[] = [];
    const boundary = createWorkItemBoundary(capturingPorts(seen));

    await boundary.bind(req());

    expect(seen[0]?.dispatcherParticipantId).toBeNull();
    expect(seen[0]?.dispatcherSessionId).toBeNull();
  });

  it('drops a malformed label or session with one warning and still binds', async () => {
    const lines: string[] = [];
    setRuntimeDiagnosticsSink((line) => lines.push(line));
    const seen: DispatchRequest[] = [];
    const boundary = createWorkItemBoundary(capturingPorts(seen));

    // sb would refuse this binding outright; the dispatch must not lose to a provenance label.
    await expect(boundary.bind(req({
      dispatcherParticipantId: 'lead 1',
      dispatcherSessionId: 'not-a-uuid',
    }))).resolves.toBeTruthy();

    expect(seen[0]?.dispatcherParticipantId).toBeNull();
    expect(seen[0]?.dispatcherSessionId).toBeNull();
    expect(lines.filter((line) => line.includes('not a Substrate-safe label'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('not a UUID or a tmux session id'))).toHaveLength(1);
  });
});

describe('provenanceRecordingDispatcher — a substrate without the dispatcher input (SPECIALISTS-4506)', () => {
  const UUID = '3f7c1a1e-9b2d-4c5e-8f60-1a2b3c4d5e6f';
  const request = (): DispatchRequest => ({
    ref: 'X', holder: 'specialist::researcher', dispatcherParticipantId: 'sp-lead-1', dispatcherSessionId: UUID,
  });
  const service = (calls: Array<Record<string, unknown>>) => ({
    dispatch: (_issueId: string, input: Record<string, unknown>) => {
      calls.push(input);
      return { id: 'exb_1' };
    },
  });

  beforeEach(() => {
    resetDispatcherWarning();
    resetRuntimeDiagnosticsSink();
  });
  afterEach(() => { resetRuntimeDiagnosticsSink(); });

  // A real ProvenanceService is a class: dispatch reads this.*, and the gate (or a later version of it)
  // may call its other methods. The arrow-function double above cannot see either.
  class ClassService {
    readonly calls: Array<Record<string, unknown>> = [];
    private readonly tag = 'svc';
    dispatch(_issueId: string, input: Record<string, unknown>) {
      this.calls.push({ ...input, via: this.tag });
      return { id: 'exb_1' };
    }
    allocate(ref: string) { return `${this.tag}:${ref}`; }
  }

  it('keeps every other method of the real service reachable and bound to it', () => {
    const real = new ClassService();
    const wrapped = provenanceRecordingDispatcher(real, request(), true) as ClassService;

    wrapped.dispatch('iss_X', { ref: 'X' });

    expect(real.calls).toEqual([expect.objectContaining({ via: 'svc', dispatcherParticipantId: 'sp-lead-1', dispatcherSessionId: UUID })]);
    expect(wrapped.allocate('exb_1')).toBe('svc:exb_1');
  });

  it('merges the dispatcher into the producer input once the store can record it', () => {
    const calls: Array<Record<string, unknown>> = [];
    const wrapped = provenanceRecordingDispatcher(service(calls), request(), true) as {
      dispatch: (issueId: string, input: Record<string, unknown>) => unknown;
    };

    wrapped.dispatch('iss_X', { participantId: 'specialist::researcher' });

    expect(calls[0]).toMatchObject({
      participantId: 'specialist::researcher',
      dispatcherParticipantId: 'sp-lead-1',
      dispatcherSessionId: UUID,
    });
  });

  it('leaves an unknown dispatcher out of the producer input', () => {
    const calls: Array<Record<string, unknown>> = [];
    const wrapped = provenanceRecordingDispatcher(
      service(calls),
      { ref: 'X', holder: 'specialist::researcher' },
      true,
    ) as { dispatch: (issueId: string, input: Record<string, unknown>) => unknown };

    wrapped.dispatch('iss_X', { participantId: 'specialist::researcher' });

    expect(calls[0]).not.toHaveProperty('dispatcherParticipantId');
    expect(calls[0]).not.toHaveProperty('dispatcherSessionId');
  });

  it('skips the fields and warns once per process when the store predates migration 017', () => {
    const lines: string[] = [];
    setRuntimeDiagnosticsSink((line) => lines.push(line));
    resetDispatcherUnsupportedWarning();
    const calls: Array<Record<string, unknown>> = [];
    // The warning fires when the wrapper decision is made, so two dispatches through ONE decision
    // cannot see a missing once-guard: build the decision twice, as two dispatches do.
    const first = provenanceRecordingDispatcher(service(calls), request(), false) as {
      dispatch: (issueId: string, input: Record<string, unknown>) => unknown;
    };
    const second = provenanceRecordingDispatcher(service(calls), request(), false) as {
      dispatch: (issueId: string, input: Record<string, unknown>) => unknown;
    };

    first.dispatch('iss_X', { participantId: 'specialist::researcher' });
    second.dispatch('iss_X', { participantId: 'specialist::researcher' });

    expect(calls[0]).not.toHaveProperty('dispatcherParticipantId');
    expect(calls[1]).not.toHaveProperty('dispatcherParticipantId');
    expect(lines.filter((line) => line.includes('migration 017'))).toHaveLength(1);

    resetDispatcherUnsupportedWarning();
    provenanceRecordingDispatcher(service(calls), request(), false);
    expect(lines.filter((line) => line.includes('migration 017'))).toHaveLength(2);
  });

  it('says nothing about migration 017 when no dispatcher value is known', () => {
    const lines: string[] = [];
    setRuntimeDiagnosticsSink((line) => lines.push(line));
    resetDispatcherUnsupportedWarning();
    provenanceRecordingDispatcher(service([]), { ref: 'X', holder: 'h' } as DispatchRequest, false);
    expect(lines).toEqual([]);
  });
});

// Found in review of #586 (Opus pr-reviewer, mutants M8 M9 M13 survived): the migration-017
// detection and the gate wiring had no test at all.
describe('bindsDispatcherIdentity: does the store have the migration 017 column (SPECIALISTS-4506)', () => {
  const dbWith = (names: string[]) => ({ prepare: () => ({ all: () => names.map((name) => ({ name })) }) }) as never;

  it('is true only when execution_bindings has dispatcher_participant_id', () => {
    expect(bindsDispatcherIdentity(dbWith(['id', 'issue_id', 'dispatcher_participant_id', 'dispatcher_session_id']))).toBe(true);
    expect(bindsDispatcherIdentity(dbWith(['id', 'issue_id', 'participant_id']))).toBe(false);
    expect(bindsDispatcherIdentity(dbWith(['dispatcher_session_id']))).toBe(false);
  });

  it('asks the execution_bindings table and nothing else', () => {
    const asked: string[] = [];
    const db = { prepare: (sql: string) => { asked.push(sql); return { all: () => [] }; } } as never;
    bindsDispatcherIdentity(db);
    expect(asked).toEqual(['PRAGMA table_info(execution_bindings)']);
  });

  it('is false, never a throw, when the table cannot be read', () => {
    const db = { prepare: () => { throw new Error('no such table'); } } as never;
    expect(bindsDispatcherIdentity(db)).toBe(false);
  });
});

describe('dispatchRecordingDispatcher: the producer gate receives the recording wrapper (SPECIALISTS-4506)', () => {
  const UUID = '3f7c1a1e-9b2d-4c5e-8f60-1a2b3c4d5e6f';
  class Svc {
    readonly calls: Array<Record<string, unknown>> = [];
    dispatch(_issueId: string, input: Record<string, unknown>) { this.calls.push(input); return { id: 'exb_1' }; }
  }
  const req = (): DispatchRequest => ({ ref: 'X', holder: 'h', dispatcherParticipantId: 'sp-lead-1', dispatcherSessionId: UUID });

  it('hands the gate a provenance whose dispatch merges the fields, and the request unchanged', () => {
    const svc = new Svc();
    const seen: Array<{ provenance: unknown; req: DispatchRequest }> = [];
    const gate = (_issues: unknown, provenance: unknown, r: DispatchRequest) => { seen.push({ provenance, req: r }); return 'bound'; };

    expect(dispatchRecordingDispatcher(gate, null, svc, req(), true)).toBe('bound');
    (seen[0]!.provenance as Svc).dispatch('iss_X', { participantId: 'p' });

    expect(seen[0]!.provenance).not.toBe(svc);
    expect(seen[0]!.req).toEqual(req());
    expect(svc.calls[0]).toMatchObject({ participantId: 'p', dispatcherParticipantId: 'sp-lead-1', dispatcherSessionId: UUID });
  });

  it('hands the gate the untouched service when the store cannot record', () => {
    resetDispatcherUnsupportedWarning();
    const svc = new Svc();
    let received: unknown;
    dispatchRecordingDispatcher((_i, provenance) => { received = provenance; return null; }, null, svc, req(), false);
    expect(received).toBe(svc);
  });
});

describe('listEntrySummaries reads the newest entries (SPECIALISTS-4544 review F7)', () => {
  type Entry = { id: string; kind: string; sequence: number; semantic: { summary: string } };
  const entries = (count: number): Entry[] =>
    Array.from({ length: count }, (_, i) => ({ id: `e${i + 1}`, kind: 'finding', sequence: i + 1, semantic: { summary: `finding ${i + 1}` } }));

  /** A service that honours `before`/`limit` like the real JournalService.listEntries. */
  function pagedService(all: Entry[], calls: Array<{ before?: number; limit?: number }>) {
    return {
      appendEntry: async () => ({ id: 'x', sequence: 0 }),
      listEntries: async (_issue: string, opts?: { kind?: string; limit?: number; before?: number }) => {
        calls.push({ before: opts?.before, limit: opts?.limit });
        let rows = all.filter((entry) => opts?.kind === undefined || entry.kind === opts.kind);
        if (opts?.before !== undefined) {
          rows = rows.filter((entry) => entry.sequence < opts.before!).sort((a, b) => b.sequence - a.sequence).slice(0, opts.limit).reverse();
        } else if (opts?.limit !== undefined) {
          rows = rows.slice(0, opts.limit);
        }
        return rows;
      },
    };
  }

  const boundaryWith = (service: ReturnType<typeof pagedService>) =>
    createWorkItemBoundary({ ...stubPorts(null), journalService: service as never });

  it('returns every entry of a Journal longer than one page, oldest first, reading newest-first', async () => {
    const calls: Array<{ before?: number; limit?: number }> = [];
    const boundary = boundaryWith(pagedService(entries(450), calls));
    const rows = await boundary.listEntrySummaries!('X', 'finding');
    expect(rows).toHaveLength(450);
    expect(rows[0]).toEqual({ sequence: 1, summary: 'finding 1' });
    expect(rows.at(-1)).toEqual({ sequence: 450, summary: 'finding 450' });
    expect(rows.map((row) => row.sequence)).toEqual([...rows.map((row) => row.sequence)].sort((a, b) => a - b));
    // Newest page first: each call starts below the oldest sequence the previous one returned.
    expect(calls.map((call) => call.before!).slice(1)).toEqual([251, 51]);
    expect(calls.every((call) => call.limit === 200)).toBe(true);
  });

  it('does not lose the newest entries the way a forward LIMIT does', async () => {
    const calls: Array<{ before?: number; limit?: number }> = [];
    const service = pagedService(entries(600), calls);
    const forward = await service.listEntries('iss_X', { kind: 'finding', limit: 500 });
    expect(forward.at(-1)!.sequence).toBe(500); // the defect: entries 501-600 are invisible
    const rows = await boundaryWith(service).listEntrySummaries!('X', 'finding');
    expect(rows.at(-1)!.sequence).toBe(600);
  });

  it('stops when the service ignores `before`, instead of looping on one page', async () => {
    const all = entries(300);
    const calls: Array<{ before?: number; limit?: number }> = [];
    const ignoring = {
      appendEntry: async () => ({ id: 'x', sequence: 0 }),
      listEntries: async (_i: string, opts?: { limit?: number }) => { calls.push({ limit: opts?.limit }); return all.slice(0, opts?.limit); },
    };
    const rows = await boundaryWith(ignoring as never).listEntrySummaries!('X', 'finding');
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(rows.length).toBeLessThanOrEqual(200);
  });

  it('refuses rather than under-reading a Journal beyond the page budget', async () => {
    const huge = entries(50 * 200 + 5);
    await expect(boundaryWith(pagedService(huge, [])).listEntrySummaries!('X', 'finding')).rejects.toThrow(/cannot be proven/);
  });
});
