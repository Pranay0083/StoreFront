import { describe, expect, it } from 'vitest';
import { runsJobsInProcess } from './infrastructure';

describe('runsJobsInProcess', () => {
  it('runs jobs in the API only when there is no shared queue, unless overridden', () => {
    expect(runsJobsInProcess({ JOBS_IN_PROCESS: 'auto' }, { sharedQueue: false })).toBe(true);
    expect(runsJobsInProcess({ JOBS_IN_PROCESS: 'auto' }, { sharedQueue: true })).toBe(false);
    expect(runsJobsInProcess({ JOBS_IN_PROCESS: 'true' }, { sharedQueue: true })).toBe(true);
    expect(runsJobsInProcess({ JOBS_IN_PROCESS: 'false' }, { sharedQueue: false })).toBe(false);
  });
});
