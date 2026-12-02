import type { Logger } from 'pino';
import type { Wiring } from '../../core/lifecycle';
import type { JobQueue } from '../../core/queue/job-queue';
import type { UserDirectory } from '../auth/user.repository';
import type * as cartRepository from '../cart/cart.repository';
import type * as productRepository from '../catalog/product.repository';
import type { NotificationDispatcher } from './notification.service';

// Transitional: this class still receives the cart repository (now a function module) through its constructor.
type CartRepository = typeof cartRepository;

// Transitional: this class still receives the product repository (now a function module) as a dependency.
type ProductRepository = typeof productRepository;

const SCAN_ABANDONED_CARTS_JOB = 'notifications.scan-abandoned-carts';
/** Carts older than this are stale; reminding about them reads as spam. */
const MAX_AGE_DAYS = 7;
const BATCH_SIZE = 500;

interface AbandonedCartOptions {
  idleHours: number;
  scanIntervalMs: number;
  frontendUrl: string;
}

/**
 * Repeatable job that reminds signed-in shoppers about carts they stopped touching. The reminder
 * key includes the cart's last-modified time, so each version of a cart is reminded about at most
 * once and editing the cart re-arms the reminder.
 */
export class AbandonedCartReminder {
  constructor(
    private readonly carts: CartRepository,
    private readonly users: Pick<UserDirectory, 'findProfile'>,
    private readonly products: ProductRepository,
    private readonly dispatcher: NotificationDispatcher,
    private readonly jobs: JobQueue,
    private readonly logger: Logger,
    private readonly options: AbandonedCartOptions,
  ) {}

  register({ jobs }: Wiring): void {
    jobs.register({ name: SCAN_ABANDONED_CARTS_JOB, queue: 'maintenance', attempts: 1, handler: () => this.scan().then(() => undefined) });
  }

  start(): void {
    this.jobs
      .schedule(SCAN_ABANDONED_CARTS_JOB, {}, { everyMs: this.options.scanIntervalMs })
      .catch(err => this.logger.error({ err }, 'Could not schedule the abandoned-cart scan'));
  }

  async scan(now = new Date()): Promise<number> {
    const updatedBefore = new Date(now.getTime() - this.options.idleHours * 3_600_000);
    const updatedAfter = new Date(now.getTime() - MAX_AGE_DAYS * 86_400_000);
    const carts = await this.carts.findIdle({ updatedBefore, updatedAfter }, BATCH_SIZE);
    let queued = 0;
    for (const cart of carts) {
      const user = await this.users.findProfile(String(cart.userId));
      if (!user?.email || !cart.updatedAt) continue;
      const products = await this.products.findManyByIds(cart.items.map(i => String(i.productId)));
      const titles = new Map(products.map(p => [String(p._id), p.title]));
      const items = cart.items
        .filter(i => titles.has(String(i.productId)))
        .map(i => ({ title: titles.get(String(i.productId))!, qty: i.qty, size: i.size }));
      if (!items.length) continue;
      await this.dispatcher.notify({
        key: `abandoned-cart:${cart._id}:${cart.updatedAt.getTime()}`,
        template: 'abandonedCart',
        data: { name: user.name, items, cartUrl: `${this.options.frontendUrl}/cart` },
        to: { email: user.email },
      });
      queued++;
    }
    if (queued) this.logger.info({ queued }, 'Abandoned-cart reminders queued');
    return queued;
  }
}
