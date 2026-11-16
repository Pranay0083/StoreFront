'use client';

import { useEffect, useRef, useState } from 'react';
import { REALTIME_EVENTS, type RealtimeEvent, type RealtimeStream } from '@storefront/contracts';

export interface LiveEvent<T = Record<string, unknown>> {
  event: RealtimeEvent;
  data: T & { channel: string };
}

const BASE = process.env.NEXT_PUBLIC_API_URL || '';

/**
 * Subscribes to the API's Server-Sent Events stream. EventSource reconnects on its own and sends
 * Last-Event-ID, so updates published while the connection was down are replayed by the server.
 */
export function useLiveEvents(streams: RealtimeStream[], onEvent: (e: LiveEvent) => void, enabled = true): boolean {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const [connected, setConnected] = useState(false);
  const key = streams.join(',');

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const source = new EventSource(`${BASE}/api/v1/realtime/stream?channels=${encodeURIComponent(key)}`, { withCredentials: true });
    const listener = (e: MessageEvent) => {
      try {
        handler.current({ event: e.type as RealtimeEvent, data: JSON.parse(e.data) });
      } catch {}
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
