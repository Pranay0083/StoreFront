import { createServer } from 'node:http';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeHttpServer, GracefulShutdown } from './graceful-shutdown';

const silent = pino({ level: 'silent' });

afterEach(() => {
  vi.useRealTimers();
});

describe('GracefulShutdown', () => {
  it('runs hooks in order once, even if signalled twice, and exits cleanly', async () => {
    const order: string[] = [];
    const exit = vi.fn();
    const shutdown = new GracefulShutdown(silent, 1_000, exit)
      .onBegin(() => order.push('begin'))
      .add('http', async () => void order.push('http'))
      .add('workers', async () => void order.push('workers'));
    await Promise.all([shutdown.shutdown('SIGTERM'), shutdown.shutdown('SIGINT')]);
    expect(order).toEqual(['begin', 'http', 'workers']);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('keeps going after a failing step and exits non-zero', async () => {
    const exit = vi.fn();
    const later = vi.fn();
    await new GracefulShutdown(silent, 1_000, exit)
      .add('broken', () => Promise.reject(new Error('nope')))
      .add('later', later)
      .shutdown('test');
    expect(later).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('forces exit when a step hangs past the deadline', async () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    void new GracefulShutdown(silent, 1_000, exit).add('stuck', () => new Promise(() => undefined)).shutdown('test');
    await vi.advanceTimersByTimeAsync(999);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('closes an HTTP server after in-flight requests finish', async () => {
    let finish!: () => void;
    let arrived!: () => void;
    const inFlight = new Promise<void>(r => (arrived = r));
    const server = createServer((_req, res) => {
      finish = () => res.end('done');
      arrived();
    });
    await new Promise<void>(r => server.listen(0, r));
    const port = (server.address() as { port: number }).port;
    const response = fetch(`http://127.0.0.1:${port}/`).then(r => r.text());
    await inFlight;
    const closed = closeHttpServer(server);
    finish();
    expect(await response).toBe('done');
    await closed;
    expect(server.listening).toBe(false);
  });
});
