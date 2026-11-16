'use client';

import { useEffect, useRef, useState } from 'react';
import { REALTIME_EVENTS, type RealtimeEvent, type RealtimeStream } from '@storefront/contracts';
import { apiUrl } from '@/lib/api';

export interface LiveEvent<T = Record<string, unknown>> {
  event: RealtimeEvent;
  data: T & { channel: string };
}

/**
 * Subscribes to the API's Server-Sent Events stream. EventSource reconnects on its own and sends
 * Last-Event-ID, so updates published while the connection was down are replayed by the server.
 */
export function useLiveEvents<T = Record<string, unknown>>(
  streams: RealtimeStream[],
  onEvent: (e: LiveEvent<T>) => void,
  enabled = true,
): boolean {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const [connected, setConnected] = useState(false);
  const key = streams.join(',');

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const source = new EventSource(apiUrl(`/realtime/stream?channels=${encodeURIComponent(key)}`), { withCredentials: true });
    const listener = (e: MessageEvent) => {
      let data: LiveEvent<T>['data'];
      try {
        data = JSON.parse(e.data);
      } catch {
        // A malformed frame is skipped; the next update carries the current state.
        return;
      }
      handler.current({ event: e.type as RealtimeEvent, data });
    };
    for (const name of REALTIME_EVENTS) source.addEventListener(name, listener);
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    return () => {
      source.close();
      setConnected(false);
    };
  }, [key, enabled]);

  return connected;
}
