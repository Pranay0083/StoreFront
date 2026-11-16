import type { Logger } from 'pino';
import type { OutboxRecord } from '../events/outbox.model';
import type { OutboxStore } from '../events/outbox.store';
import type { BackgroundPart, Wiring } from '../lifecycle';
import type { PubSub } from '../pubsub';

export interface RelayOptions {
  pollIntervalMs: number;
  leaseMs: number;
}

const DEFAULT_RELAY_OPTIONS: RelayOptions = { pollIntervalMs: 1_000, leaseMs: 30_000 };

const OUTBOX_NOTIFY_CHANNEL = 'outbox:notify';

/** Hands one claimed outbox record to its subscribers and settles the record. */
export interface OutboxDelivery {
  register?(wiring: Wiring): void;
  deliver(record: OutboxRecord, now: Date): Promise<void>;
}

/**
 * Claims committed outbox events one at a time and hands each to its delivery. It polls, and is
 * also woken whenever the store reports new due events, locally and over pub/sub, so an event
 * committed by one process is picked up promptly by whichever process runs the relay.
 */
export class OutboxRelay implements BackgroundPart {
  private timer?: NodeJS.Timeout;
  private running = false;
  private draining?: Promise<number>;
  private readonly options: RelayOptions;

  constructor(
    private readonly store: OutboxStore,
    private readonly delivery: OutboxDelivery,
    private readonly pubsub: PubSub,
    private readonly logger: Logger,
    options: Partial<RelayOptions> = {},
  ) {
    this.options = { ...DEFAULT_RELAY_OPTIONS, ...options };
    store.onDue(() => this.wake());
  }

  register(wiring: Wiring): void {
    this.delivery.register?.(wiring);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.pubsub.subscribe(OUTBOX_NOTIFY_CHANNEL, () => this.kick());
    this.timer = setInterval(() => this.kick(), this.options.pollIntervalMs);
    this.timer.unref();
    this.kick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    await this.draining;
  }

  private wake(): void {
    this.pubsub.publish(OUTBOX_NOTIFY_CHANNEL, '1').catch(err => this.logger.warn({ err }, 'Outbox notify publish failed'));
    this.kick();
  }

  /** Processes every event that is due at `now`; returns how many events were attempted. */
  drain(now?: Date): Promise<number> {
    if (this.draining) return this.draining.then(() => this.drain(now));
    this.draining = this.drainLoop(now).finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }

  private kick(): void {
    if (!this.running || this.draining) return;
    this.drain().catch(err => this.logger.error({ err }, 'Outbox relay drain failed'));
  }

  private async drainLoop(fixedNow?: Date): Promise<number> {
    let processed = 0;
    const claimedThisRun = new Set<string>();
    for (;;) {
      const now = fixedNow ?? new Date();
      const record = await this.store.claimNext(now, this.options.leaseMs, [...claimedThisRun]);
      if (!record) return processed;
      claimedThisRun.add(record._id);
      processed++;
      await this.delivery.deliver(record, now);
    }
  }
}
