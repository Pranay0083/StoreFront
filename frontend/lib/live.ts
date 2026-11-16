'use client';

import { useEffect, useRef, useState } from 'react';
import { REALTIME_STREAM_EVENTS, type RealtimePayloads, type RealtimeStream } from '@storefront/contracts';
import { apiUrl } from '@/lib/api';

type StreamEvent<S extends RealtimeStream> = (typeof REALTIME_STREAM_EVENTS)[S][number];

type LiveEvent<E extends keyof RealtimePayloads = keyof RealtimePayloads> = {
  [K in E]: { event: K; data: RealtimePayloads[K] & { channel: string } };
}[E];

/**
 * Subscribes to the API's Server-Sent Events stream. EventSource reconnects on its own and sends
 * Last-Event-ID, so updates published while the connection was down are replayed by the server.
 */
export function useLiveEvents<S extends RealtimeStream>(
  streams: S[],
  onEvent: (e: LiveEvent<StreamEvent<S>>) => void,
  enabled = true,
): boolean {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const [connected, setConnected] = useState(false);
  const key = streams.join(',');

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const channels = key.split(',') as S[];
    const source = new EventSource(apiUrl(`/realtime/stream?channels=${encodeURIComponent(key)}`), { withCredentials: true });
    const listener = (e: MessageEvent) => {
      let data: unknown;
      try {
        data = JSON.parse(e.data);
      } catch {
        // A malformed frame is skipped; the next update carries the current state.
        return;
      }
      handler.current({ event: e.type, data } as LiveEvent<StreamEvent<S>>);
    };
    const events = new Set(channels.flatMap(s => REALTIME_STREAM_EVENTS[s]));
    for (const name of events) source.addEventListener(name, listener);
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    return () => {
      source.close();
      setConnected(false);
    };
  }, [key, enabled]);

  return connected;
}
