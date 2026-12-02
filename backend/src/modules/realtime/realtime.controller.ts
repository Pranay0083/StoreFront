import { REALTIME_STREAMS, type Permission, type RealtimeStream } from '@storefront/contracts';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ForbiddenError } from '../../core/errors';
import type { AuthedReq, AuthUser } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import { ADMIN_ORDERS_CHANNEL, STOCK_CHANNEL, userOrdersChannel } from './realtime.channels';
import { realtimeHub } from './realtime.hub';

const log = moduleLogger('realtime.http');

/** Each stream a client may ask for: who may open it and the hub channel it reads. */
const STREAMS: Record<RealtimeStream, { permission?: Permission; channel: (user: AuthUser) => string }> = {
  orders: { channel: user => userOrdersChannel(user.id) },
  'admin-orders': { permission: 'orders:read', channel: () => ADMIN_ORDERS_CHANNEL },
  stock: { permission: 'catalog:write', channel: () => STOCK_CHANNEL },
};

export const StreamQuerySchema = z.object({
  channels: z
    .string()
    .default('orders')
    .transform(v => [...new Set(v.split(',').map(s => s.trim()))])
    .pipe(z.array(z.enum(REALTIME_STREAMS)).min(1)),
  lastEventId: z.string().max(40).optional(),
});
type StreamQuery = z.infer<typeof StreamQuerySchema>;

export const stream = async (req: AuthedReq<unknown, StreamQuery>, res: Response) => {
  log.debug({ userId: req.user.id, streams: req.query.channels }, 'HTTP GET /realtime/stream: request received');
  const channels = req.query.channels.map(name => {
    const { permission, channel } = STREAMS[name];
    if (permission && !req.user.permissions.includes(permission)) {
      log.debug({ userId: req.user.id, stream: name, permission }, 'HTTP GET /realtime/stream: refused, missing permission');
      throw new ForbiddenError(`Missing permission: ${permission}`);
    }
    return channel(req.user);
  });
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const lastEventId = (req as Request).header('last-event-id') ?? req.query.lastEventId;
  log.debug({ userId: req.user.id, channels, resumingFrom: lastEventId ?? null }, 'HTTP GET /realtime/stream: opening the event stream');
  const detach = await realtimeHub().attach({ write: chunk => res.write(chunk), end: () => res.end() }, channels, lastEventId);
  req.on('close', detach);
};
