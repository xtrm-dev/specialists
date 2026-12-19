// ISSUE: SPECIALISTS-121 — quarantined from the default test baseline.
import { readFileSync } from 'node:fs';
import {
  renderForDocs,
  renderForFirstTurnContext,
  renderForSystemPrompt,
  PHASE_KINDS,
} from '../../../src/specialist/node-contract.js';
import * as nodeContract from '../../../src/specialist/node-contract.js';

describe('node contract consistency', () => {
  it('config embeds exact system prompt contract block', () => {
    const raw = readFileSync('config/specialists/node-coordinator.specialist.json', 'utf8');
    const config = JSON.parse(raw);
    const system = String(config.specialist.prompt.system);

    expect(system).toContain(renderForSystemPrompt());
    // SPECIALISTS-1882: no output_schema by deliberate decision (see
    // node-coordinator-contract.test.ts); the JSON-schema builder was
    // removed in b709d377 and stays removed.
    expect(config.specialist.prompt.output_schema).toBeUndefined();
    expect('buildCoordinatorOutputJsonSchema' in nodeContract).toBe(false);
  });

  it('first-turn context includes required sections', () => {
    const context = renderForFirstTurnContext({
      nodeId: 'node-1',
      nodeName: 'test',
      sourceBeadId: 'bd-1',
      beadGoal: 'Goal',
      memberRegistry: [],
      availableSpecialists: ['explorer'],
      qualityGates: ['npm run lint', 'npx tsc --noEmit'],
      nodeConfigSnapshot: { completion_strategy: 'pr' },
      completionStrategy: 'pr',
      maxRetries: 2,
      baseBranch: 'master',
      coordinatorGoal: 'Route work',
    });

    expect(context).toContain('action_vocabulary');
    expect(context).toContain('state_machine');
    expect(context).toContain('available_specialists');
    expect(context).toContain('quality_gates');
    expect(context).toContain('node_config_snapshot');
  });

  it('using-nodes skill contains generated contract section unchanged', () => {
    const skill = readFileSync('config/skills/using-nodes/SKILL.md', 'utf8');
    const expected = renderForDocs();
    expect(skill).toContain(expected);
  });

  it('structured coordinator output schema stays removed (SPECIALISTS-1882)', () => {
    expect('coordinatorOutputSchema' in nodeContract).toBe(false);
    expect('buildCoordinatorOutputJsonSchema' in nodeContract).toBe(false);
  });

  it('wave 2b events are registered in NodeEventType', () => {
    const observabilitySource = readFileSync('src/specialist/observability-sqlite.ts', 'utf8');
    const expectedEvents = [
      'bead_created',
      'worktree_provisioned',
      'member_spawned_dynamic',
      'member_replaced',
      'coordinator_restarted',
      'phase_started',
      'phase_completed',
      'pr_created',
      'pr_updated',
      'node_completed',
    ];

    for (const eventName of expectedEvents) {
      expect(observabilitySource).toContain(`'${eventName}'`);
    }
  });

  it('validator rules are represented by schema or explicit rejection paths', () => {
    const supervisorSource = readFileSync('src/specialist/node-supervisor.ts', 'utf8');
    const expectedRuntimeChecks = [
      'Nested nodes are forbidden',
      'overlapping mutating scopes',
      'Unknown specialist role',
      'exceeded max_retries',
      'quality gates failing',
      'State transition blocked',
    ];

    for (const snippet of expectedRuntimeChecks) {
      expect(supervisorSource).toContain(snippet);
    }

    expect('buildCoordinatorOutputJsonSchema' in nodeContract).toBe(false);
  });
});
