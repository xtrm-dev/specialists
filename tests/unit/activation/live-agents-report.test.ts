import { existsSync, readFileSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  LIVE_AGENTS_SCHEMA,
  createFileLiveAgentsReporter,
  liveAgentsDir,
} from '../../../src/activation/live-agents-report.js';
import { tempDir } from '../../utils/temp-dir.js';

/** The file is the contract with Core's `readLiveAgentReports` (cli/src/core/host-budget.ts). */
describe('live-agents report (CORE-2920)', () => {
  it('names the schema Core reads and the directory it scans', () => {
    expect(LIVE_AGENTS_SCHEMA).toBe('xtrm.live-agents.v1');
    expect(liveAgentsDir({}, '/home/u')).toBe('/home/u/.xtrm/state/live-agents');
    expect(liveAgentsDir({ XTRM_LIVE_AGENTS_DIR: '/x/y' }, '/home/u')).toBe('/x/y');
  });

  it('writes <pid>.json with the schema, the pid and the count', () => {
    const dir = tempDir('live-agents-');
    const reporter = createFileLiveAgentsReporter({ dir, pid: 4242 });
    reporter.update(3);
    const report = JSON.parse(readFileSync(join(dir, '4242.json'), 'utf8'));
    expect(report).toMatchObject({ schema: 'xtrm.live-agents.v1', pid: 4242, inProcessActivations: 3 });
    reporter.close();
  });

  it('rewrites on a change, leaves the file alone when the count is unchanged, removes it at zero', () => {
    const dir = tempDir('live-agents-');
    const file = join(dir, '7.json');
    const reporter = createFileLiveAgentsReporter({ dir, pid: 7 });
    reporter.update(2);
    const past = new Date(Date.now() - 60_000);
    utimesSync(file, past, past);
    reporter.update(2);
    expect(statSync(file).mtimeMs).toBeLessThan(Date.now() - 30_000);
    reporter.update(5);
    expect(JSON.parse(readFileSync(file, 'utf8')).inProcessActivations).toBe(5);
    reporter.update(0);
    expect(existsSync(file)).toBe(false);
    reporter.close();
  });

  it('close removes the report and leaves no temporary file', () => {
    const dir = tempDir('live-agents-');
    const reporter = createFileLiveAgentsReporter({ dir, pid: 9 });
    reporter.update(1);
    reporter.close();
    reporter.close();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a directory that cannot be written is a warning, not a throw', () => {
    const reporter = createFileLiveAgentsReporter({ dir: '/proc/definitely/not/writable', pid: 1 });
    expect(() => reporter.update(1)).not.toThrow();
    reporter.close();
  });
});
