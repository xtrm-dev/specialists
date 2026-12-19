import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as nodeContract from '../../../src/specialist/node-contract.js';

/**
 * SPECIALISTS-1882 decision pin: node-coordinator deliberately declares NO
 * prompt.output_schema. The coordinator runs command-driven via sp node
 * (its system prompt forbids contract JSON as final output), and no runtime
 * consumer parses coordinator output as JSON — NodeSupervisor embeds the
 * result text verbatim. The structured-output schema + builder were removed
 * deliberately in b709d377 ("remove JSON schema parsing"); this test replaces
 * the obsolete expectation that they exist. If a future design reintroduces
 * structured coordinator output, this pin must be revisited deliberately.
 */
describe('node coordinator config contract', () => {
  it('declares a prompt block with no output_schema (deliberate, SPECIALISTS-1882)', () => {
    const raw = readFileSync('config/specialists/node-coordinator.specialist.json', 'utf8');
    const config = JSON.parse(raw);
    const prompt = config.specialist.prompt;

    expect(prompt.system).toBeTruthy();
    expect(prompt.task_template).toBeTruthy();
    expect(prompt.system_prompt_mode).toBeTruthy();
    expect(prompt.output_schema).toBeUndefined();
    // The builder the old schema was generated from stays removed (b709d377).
    expect('buildCoordinatorOutputJsonSchema' in nodeContract).toBe(false);
    expect('coordinatorOutputSchema' in nodeContract).toBe(false);
  });
});
