import type { EventBus } from './events/event-bus';
import type { JobQueue } from './queue/job-queue';

/** Where a module plugs in its asynchronous work. */
export interface Wiring {
  bus: EventBus;
  jobs: JobQueue;
}

/**
 * A module's share of background work. `register` subscribes event handlers and defines jobs; it
 * runs in every process, because a process that only enqueues still needs every job definition.
 * `start` arms schedules and timers, and runs only where work is consumed; `stop` undoes it.
 * Dependencies come through the constructor: `register` uses the wiring, it does not keep it.
 */
export interface BackgroundPart {
  register?(wiring: Wiring): void;
  start?(): void | Promise<void>;
  stop?(): void | Promise<void>;
  /** Does every piece of work that is due now and returns how many it did. */
  drain?(): Promise<number>;
}

/** A part that only subscribes or defines jobs. */
type Registration = (wiring: Wiring) => void;

/**
 * Registers every part on construction, so every handler and job exists before the queue can
 * start consuming. Parts start in order, then the queue; they stop in reverse. The queue itself is
 * closed with the infrastructure, which also covers processes that never start background work.
 */
export class Background {
  private readonly parts: readonly BackgroundPart[];

  constructor(
    private readonly wiring: Wiring,
    parts: ReadonlyArray<BackgroundPart | Registration | undefined>,
  ) {
    this.parts = parts.filter(p => p !== undefined).map(p => (typeof p === 'function' ? { register: p } : p));
    for (const part of this.parts) part.register?.(wiring);
  }

  async start(): Promise<void> {
    for (const part of this.parts) await part.start?.();
    await this.wiring.jobs.start();
  }

  async stop(): Promise<void> {
    for (const part of [...this.parts].reverse()) await part.stop?.();
  }

  /** Repeats every part's and the queue's due work until a round finds none; for tests and scripts. */
  async drain(maxRounds = 20): Promise<void> {
    for (let round = 0; round < maxRounds; round++) {
      let done = 0;
      for (const part of this.parts) done += (await part.drain?.()) ?? 0;
      done += (await this.wiring.jobs.drain?.()) ?? 0;
      if (!done) return;
    }
    throw new Error('Background work did not settle');
  }
}
