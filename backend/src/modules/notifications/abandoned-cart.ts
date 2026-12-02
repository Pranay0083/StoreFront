import { config } from '../../core/config/env';
import type { BackgroundPart, Wiring } from '../../core/lifecycle';
import { moduleLogger } from '../../core/logger';
import { jobQueue } from '../../core/queue/job-queue';
import * as users from '../auth/user.repository';
import * as carts from '../cart/cart.repository';
import * as products from '../catalog/product.repository';
import { notify } from './notification.service';

/*
 * Repeatable job that reminds signed-in shoppers about carts they stopped touching. The reminder
 * key includes the cart's last-modified time, so each version of a cart is reminded about at most
 * once and editing the cart re-arms the reminder.
 */

const log = moduleLogger('notifications.abandoned-cart');

const SCAN_ABANDONED_CARTS_JOB = 'notifications.scan-abandoned-carts';
/** Carts older than this are stale; reminding about them reads as spam. */
const MAX_AGE_DAYS = 7;
const BATCH_SIZE = 500;

export function registerAbandonedCartJob({ jobs }: Wiring): void {
  jobs.register({ name: SCAN_ABANDONED_CARTS_JOB, queue: 'maintenance', attempts: 1, handler: () => scan().then(() => undefined) });
}

function start(): void {
  const everyMs = config().ABANDONED_CART_SCAN_INTERVAL_MS;
  log.debug({ everyMs }, 'Scheduling the abandoned-cart scan');
  jobQueue()
    .schedule(SCAN_ABANDONED_CARTS_JOB, {}, { everyMs })
    .catch(err => log.error({ err }, 'Could not schedule the abandoned-cart scan'));
}

export const abandonedCartReminder: BackgroundPart = { register: registerAbandonedCartJob, start };

/** Queues one reminder per idle cart version; returns how many it queued. */
export async function scan(now = new Date()): Promise<number> {
  const env = config();
  const updatedBefore = new Date(now.getTime() - env.ABANDONED_CART_HOURS * 3_600_000);
  const updatedAfter = new Date(now.getTime() - MAX_AGE_DAYS * 86_400_000);
  log.debug({ updatedBefore, updatedAfter }, 'Scan: looking for carts idle in this window');
  const idle = await carts.findIdle({ updatedBefore, updatedAfter }, BATCH_SIZE);
  let queued = 0;
  for (const cart of idle) {
    const user = await users.findProfile(String(cart.userId));
    if (!user?.email || !cart.updatedAt) {
      log.debug({ cartId: String(cart._id) }, 'Scan: skipping a cart whose owner has no email');
      continue;
    }
    const found = await products.findManyByIds(cart.items.map(i => String(i.productId)));
    const titles = new Map(found.map(p => [String(p._id), p.title]));
    const items = cart.items
      .filter(i => titles.has(String(i.productId)))
      .map(i => ({ title: titles.get(String(i.productId))!, qty: i.qty, size: i.size }));
    if (!items.length) {
      log.debug({ cartId: String(cart._id) }, 'Scan: skipping a cart whose products are all gone');
      continue;
    }
    await notify({
      key: `abandoned-cart:${cart._id}:${cart.updatedAt.getTime()}`,
      template: 'abandonedCart',
      data: { name: user.name, items, cartUrl: `${env.FRONTEND_URL}/cart` },
      to: { email: user.email },
    });
    queued++;
  }
  log.debug({ carts: idle.length, queued }, 'Scan: done');
  if (queued) log.info({ queued }, 'Abandoned-cart reminders queued');
  return queued;
}
