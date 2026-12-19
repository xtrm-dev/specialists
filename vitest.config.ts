import { defineConfig } from 'vitest/config';

// Refuse to run the suite under Node. bun:sqlite is a Bun builtin; without it,
// createObservabilitySqliteClient() returns null and product code throws deep
// inside supervisor.writeStatusFile with a message that names neither the runner
// nor the workaround (bead xtrm-wiy5n.4.34).
if (typeof (globalThis as { Bun?: unknown }).Bun === 'undefined') {
  console.error('specialists: test suite requires bun. Run: bun --bun vitest run');
  process.exit(1);
}

const quarantined = [
  'tests/integration/chat/control.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/chat/launch.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/chat/mailbox-routing.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/doctor.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/edit.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/end.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/epic-flows.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/epic.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/init.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/merge.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/node.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/run.integration.test.ts', // ISSUE: SPECIALISTS-4564 — CI full-lane tmux-cleanup determinism: 10s and 30s cleanup waits both expired in consecutive CI runs (b79f59b1, run 50423027178). Exit condition: root cause of the >30s cleanup lag under full-suite load fixed, then two green CI full-lane runs before removing this entry.
  'tests/integration/cli/validate.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/cli/worktree.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/docs/ownership-guidance.integration.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/node-actions.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/node-bootstrap.test.ts', // ISSUE: SPECIALISTS-121
  'tests/integration/sp-script.test.ts', // ISSUE: SPECIALISTS-121
  'tests/smoke/sp-chat.smoke.test.ts', // ISSUE: SPECIALISTS-4567 — needs real bd + pi provider auth provisioned in the running lane (course: hermetic BEADS_DIR + auth seeded into the PI_CODING_AGENT_DIR-resolved agent dir; missing prerequisites fail loudly in beforeAll, never skip-green). Exit condition: bd+auth provisioned in the lane that runs the default suite and two consecutive green runs with exit 0 (incl. CORE-2612 TMPDIR teardown), then remove this entry.
  'tests/smoke/telemetry-readiness.smoke.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/chat-feed.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/console-bead-view.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/console-e2e-smoke.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/console-key-gating.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/console-perf.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/console-view-model.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/doctor-drift.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/finalize.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/list-rules.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/list.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/log.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/cli/run.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/specialist/changelog-drafter.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/specialist/changelog-keeper.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/specialist/node-contract.consistency.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/specialist/node-coordinator-contract.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/specialist/node-supervisor-recovery.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/specialist/supervisor-sigterm-append.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/specialist/supervisor-waiting-auto-close.test.ts', // ISSUE: SPECIALISTS-121
  'tests/unit/specialist/supervisor.test.ts', // ISSUE: SPECIALISTS-121 — FIFO hang in worktree context (fix SPECIALISTS-479, done; re-enablement owned by SPECIALISTS-121), run in isolation via `bun run test:supervisor`
];

const runQuarantined = process.env.SPECIALISTS_TEST_QUARANTINED === '1';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Every test file gets its own observability database. Without this the resolver
    // falls back to <gitRoot>/.specialists/db and tests operate on the repository's
    // authoritative forensic store. See tests/setup/isolate-observability.ts.
    setupFiles: ['tests/setup/isolate-observability.ts'],
    // CORE-2612: sweep scratch directories a killed file could not remove.
    globalSetup: ['tests/setup/tmp-registry.ts'],
    server: {
      deps: {
        // Keep the pi runtime packages out of the vite pipeline. Both names are listed: the runtime
        // loads @earendil-works/pi-coding-agent (src/activation/pi-sdk.ts PI_SDK_PACKAGE), and the
        // older @mariozechner name is still referenced by historical fixtures (SPECIALISTS-50).
        external: [/^bun:/, /^@mariozechner\/pi/, /^@earendil-works\/pi/],
      },
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/**',
        'dist/**',
        '**/*.d.ts',
        '**/*.config.*',
        '**/mockData.ts',
        'tests/utils/**'
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80
      }
    },
    include: runQuarantined ? quarantined : ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    exclude: [
      'node_modules',
      'dist',
      // bun:sqlite tests — run via `bun test` not vitest (bun: protocol unsupported in Node)
      'tests/unit/specialist/observability-sqlite.test.ts',
      'tests/unit/specialist/observability-sqlite-pr-refresh.test.ts',
      'tests/unit/specialist/observability-db.test.ts',
      'tests/unit/cli/db.test.ts',
      // FIFO hang in worktree context — run in isolation (reachable via `bun run test:supervisor`).
      // ISSUE: SPECIALISTS-121 (FIFO fix SPECIALISTS-479, done). See tests/unit/specialist/supervisor.test.ts header warning.
      ...(runQuarantined ? [] : ['tests/unit/specialist/supervisor.test.ts']),
      ...(runQuarantined ? [] : quarantined),
    ],
    testTimeout: 30000
  }
});
