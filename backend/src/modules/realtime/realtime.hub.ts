import type { RealtimeEvent, RealtimePayloads } from '@storefront/contracts';
import { moduleLogger } from '../../core/logger';
import type { PubSub } from '../../core/pubsub';

const log = moduleLogger('realtime.hub');

const REALTIME_PUBSUB_CHANNEL = 'realtime:events';
/** How long browsers wait before reconnecting a dropped stream. */
const RECONNECT_MS = 5_000;
/** Recent events kept per channel, so a reconnecting browser can replay what it missed. */
export const REALTIME_REPLAY_BUFFER = 100;

interface RealtimeMessage {
  /** `<epoch ms>-<seq>`, assigned by the publishing process so every instance replays the same ids. */
  id: string;
  channel: string;
  event: string;
  data: unknown;
}

interface RealtimeClient {
  write(chunk: string): void;
  end(): void;
}

interface Subscriber {
  client: RealtimeClient;
  channels: Set<string>;
  detach?: () => void;
}

const parseId = (id: string): [number, number] | null => {
  const m = /^(\d+)-(\d+)$/.exec(id);
  return m ? [Number(m[1]), Number(m[2])] : null;
};

const isAfter = (id: string, after: [number, number]) => {
  const parsed = parseId(id);
  return !!parsed && (parsed[0] > after[0] || (parsed[0] === after[0] && parsed[1] > after[1]));
};

const formatSse = (m: RealtimeMessage) =>
  `id: ${m.id}\nevent: ${m.event}\ndata: ${JSON.stringify({ channel: m.channel, ...((m.data as object) ?? {}) })}\n\n`;

/**
 * Fan-out hub for Server-Sent Events. Publishing goes through pub/sub so a message raised in any
 * process (API or worker) reaches clients connected to every API instance; each instance keeps a
 * short per-channel replay buffer so reconnecting clients resume from Last-Event-ID.
 */
export class RealtimeHub {
  private readonly subscribers = new Set<Subscriber>();
  private readonly buffers = new Map<string, RealtimeMessage[]>();
  private seq = 0;
  private listening?: Promise<void>;

  constructor(
    private readonly pubsub: PubSub,
    private readonly options: { bufferSize: number; heartbeatMs: number },
  ) {}

  /** Subscribes this instance to the shared channel on its first client; processes without clients never subscribe. */
  private listen(): Promise<void> {
    if (!this.listening) log.debug('Hub: first client on this instance, subscribing to the shared pub/sub channel');
    this.listening ??= this.pubsub.subscribe(REALTIME_PUBSUB_CHANNEL, raw => {
      try {
        this.deliver(JSON.parse(raw) as RealtimeMessage);
      } catch (err) {
        log.warn({ err }, 'Dropped a malformed realtime message');
      }
    });
    return this.listening;
  }

  async publish<E extends RealtimeEvent>(channel: string, event: E, data: RealtimePayloads[E]): Promise<void> {
    const message: RealtimeMessage = { id: `${Date.now()}-${this.seq++}`, channel, event, data };
    log.debug({ id: message.id, channel, event }, 'Publish: sending the message to every instance through pub/sub');
    await this.pubsub.publish(REALTIME_PUBSUB_CHANNEL, JSON.stringify(message));
  }

  get connections(): number {
    return this.subscribers.size;
  }

  /** Attaches a client, replays anything it missed since `lastEventId`, and returns a detach function. */
  async attach(client: RealtimeClient, channels: string[], lastEventId?: string): Promise<() => void> {
    await this.listen();
    const subscriber: Subscriber = { client, channels: new Set(channels) };
    client.write(`retry: ${RECONNECT_MS}\n\n`);
    const after = lastEventId ? parseId(lastEventId) : null;
    if (after) {
      const missed = channels
        .flatMap(c => this.buffers.get(c) ?? [])
        .filter(m => isAfter(m.id, after))
        .sort((a, b) => (isAfter(a.id, parseId(b.id)!) ? 1 : -1));
      log.debug({ channels, lastEventId, missed: missed.length }, 'Attach: replaying the messages the client missed');
      for (const m of missed) client.write(formatSse(m));
    }
    this.subscribers.add(subscriber);
    log.debug({ channels, connections: this.subscribers.size }, 'Attach: client connected');
    const heartbeat = setInterval(() => client.write(`: ping ${Date.now()}\n\n`), this.options.heartbeatMs);
    heartbeat.unref?.();
    const detach = () => {
      clearInterval(heartbeat);
      if (this.subscribers.delete(subscriber)) {
        log.debug({ channels, connections: this.subscribers.size }, 'Detach: client disconnected');
      }
    };
    subscriber.detach = detach;
    return detach;
  }

  /** Ends every open stream so the HTTP server can drain during shutdown; clients reconnect elsewhere. */
  close(): void {
    log.debug({ connections: this.subscribers.size }, 'Close: ending every open stream');
    for (const s of this.subscribers) {
      try {
        s.detach?.();
        s.client.end();
      } catch {
        // already closed
      }
    }
    this.subscribers.clear();
  }

  private deliver(message: RealtimeMessage): void {
    const buffer = this.buffers.get(message.channel) ?? [];
    buffer.push(message);
    if (buffer.length > this.options.bufferSize) buffer.splice(0, buffer.length - this.options.bufferSize);
    this.buffers.set(message.channel, buffer);
    const chunk = formatSse(message);
    let reached = 0;
    for (const s of this.subscribers) {
      if (!s.channels.has(message.channel)) continue;
      try {
        s.client.write(chunk);
        reached++;
      } catch (err) {
        log.debug({ err }, 'Realtime client write failed');
      }
    }
    log.debug(
      { id: message.id, channel: message.channel, event: message.event, reached },
      'Deliver: wrote the message to this instance’s clients',
    );
  }
}

let shared: RealtimeHub | undefined;

/** Stores this process's hub once at startup, like `outbox()`: it holds the open streams, so there is one per process. */
export function setRealtimeHub(hub: RealtimeHub): void {
  shared = hub;
}

export function realtimeHub(): RealtimeHub {
  if (!shared) throw new Error('Realtime hub not set: call setRealtimeHub() at startup');
  return shared;
}
