import type { DeadLetterSource, DeadLetterView, JobsOverview } from '@storefront/contracts';
import { NotFoundError } from '../../core/errors';
import { outbox } from '../../core/events/outbox.store';
import { moduleLogger } from '../../core/logger';
import { deadLetterStore } from '../../core/queue/dead-letter.store';
import { jobQueue } from '../../core/queue/job-queue';

/*
 * Operator view over both places work can get stuck: queue jobs that exhausted their retries and
 * outbox events the relay gave up on. Retrying puts the work back with a fresh budget.
 */

const log = moduleLogger('operations.jobs');

export async function overview(): Promise<JobsOverview> {
  log.debug('Jobs: loading queue counts, outbox counts and the dead-letter total');
  const queue = jobQueue();
  const [queues, outboxCounts, jobs] = await Promise.all([queue.counts(), outbox().countByStatus(), deadLetterStore().count()]);
  log.debug({ backend: queue.kind, queues: queues.length, deadJobs: jobs, deadEvents: outboxCounts.dead ?? 0 }, 'Jobs: overview ready');
  return { backend: queue.kind, queues, outbox: outboxCounts, deadLetters: { jobs, events: outboxCounts.dead ?? 0 } };
}

/** Dead-lettered jobs and events, newest failure first. The payloads are returned to the operator, never logged. */
export async function list(filter: { source?: DeadLetterSource; limit: number }): Promise<DeadLetterView<Date>[]> {
  log.debug({ source: filter.source ?? 'all', limit: filter.limit }, 'Dead letters: loading jobs and events');
  const [jobs, events] = await Promise.all([
    filter.source === 'event' ? [] : deadLetterStore().list({ limit: filter.limit }),
    filter.source === 'job' ? [] : outbox().listDead(filter.limit),
  ]);
  const views: DeadLetterView<Date>[] = [
    ...jobs.map(j => ({
      source: 'job' as const,
      id: String(j._id),
      name: j.name,
      queue: j.queue,
      error: j.error,
      attempts: j.attempts,
      failedAt: j.failedAt,
      ...(j.requestId && { requestId: j.requestId }),
      data: j.data,
    })),
    ...events.map(e => ({
      source: 'event' as const,
      id: e._id,
      name: e.name,
      queue: 'outbox',
      error: e.lastError ?? 'unknown error',
      attempts: e.attempts,
      failedAt: e.processedAt ?? null,
      ...(e.requestId && { requestId: e.requestId }),
      data: e.payload,
    })),
  ];
  log.debug({ jobs: jobs.length, events: events.length }, 'Dead letters: merged and sorted');
  return views.sort((a, b) => (b.failedAt?.getTime() ?? 0) - (a.failedAt?.getTime() ?? 0)).slice(0, filter.limit);
}

export async function retry(source: DeadLetterSource, id: string, actorId: string): Promise<void> {
  log.debug({ source, id, actorId }, 'Retry: putting dead-lettered work back');
  if (source === 'event') {
    if (!(await outbox().revive(id))) throw new NotFoundError('Dead-lettered event not found');
  } else {
    const entry = await deadLetterStore().find(id);
    if (!entry) throw new NotFoundError('Dead-lettered job not found');
    log.debug({ id, name: entry.name }, 'Retry: re-queueing the job and removing its dead letter');
    await jobQueue().enqueue(entry.name, entry.data);
    await deadLetterStore().remove(id);
  }
  log.info({ source, id, actorId }, 'Dead-lettered work re-queued');
}

export async function discard(source: DeadLetterSource, id: string, actorId: string): Promise<void> {
  log.debug({ source, id, actorId }, 'Discard: dropping dead-lettered work');
  const removed = source === 'event' ? await outbox().discard(id) : await deadLetterStore().remove(id);
  if (!removed) throw new NotFoundError('Dead-lettered item not found');
  log.warn({ source, id, actorId }, 'Dead-lettered work discarded');
}
