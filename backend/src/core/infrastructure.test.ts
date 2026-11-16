import { describe, expect, it } from 'vitest';
import { runsJobsInProcess } from './infrastructure';

describe('runsJobsInProcess', () => {
  it('runs jobs in the API only when there is no shared queue, unless overridden', () => {
    expect(runsJobsInProcess({ JOBS_IN_PROCESS: 'auto' }, { kind: 'memory' })).toBe(true);
    expect(runsJobsInProcess({ JOBS_IN_PROCESS: 'auto' }, { kind: 'redis' })).toBe(false);
    expect(runsJobsInProcess({ JOBS_IN_PROCESS: 'true' }, { kind: 'redis' })).toBe(true);
    expect(runsJobsInProcess({ JOBS_IN_PROCESS: 'false' }, { kind: 'memory' })).toBe(false);
  });
});
