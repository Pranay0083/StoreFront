import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { PubSub } from '../../core/pubsub';
import { CompiledPromotion, type PromotionDefinition } from './domain/promotion';
import { nextChangeAt } from './domain/schedule';
import type { SelectableProduct } from './domain/selector';
import type { PromotionRecord } from './promotion.model';
import { toDefinition } from './promotion.repository';

export const PROMOTIONS_CHANGED_CHANNEL = 'storefront:pricing:promotions-changed';

/** A promotion that can apply right now, as other modules read it. */
export interface LivePromotion extends Readonly<PromotionDefinition> {
  /** The rule in one line, from the engine's own description of the action. */
  summary: string;
}

export interface LivePromotionsAt {
  /** Highest priority first. */
  promotions: LivePromotion[];
  /** The next moment an active promotion opens or closes by the clock alone (within the schedule horizon). */
  nextChangeAt?: Date;
}

/** The one read other modules use for what is on offer; liveness (status, dates, time windows, usage) is decided here. */
export type LivePromotions = Pick<PromotionCache, 'liveAt'>;

/** Lookup structure: which active promotions could possibly touch a given product or code. */
export class PromotionIndex {
  private readonly global = new Set<CompiledPromotion>();
  private readonly byProductId = new Map<string, Set<CompiledPromotion>>();
  private readonly bySlug = new Map<string, Set<CompiledPromotion>>();
  private readonly byCategory = new Map<string, Set<CompiledPromotion>>();
  private readonly byCode = new Map<string, CompiledPromotion>();

  /** `promotions` must already be in priority order. */
  constructor(readonly promotions: readonly CompiledPromotion[]) {
    const add = (map: Map<string, Set<CompiledPromotion>>, key: string, p: CompiledPromotion) =>
      map.set(key, (map.get(key) ?? new Set()).add(p));
    for (const p of promotions) {
      if (p.def.code) this.byCode.set(p.def.code, p);
      const selectors = p.action.selectors();
      if (!selectors.length) this.global.add(p);
      for (const s of selectors) {
        s.productIds?.forEach(id => add(this.byProductId, id, p));
        s.slugs?.forEach(slug => add(this.bySlug, slug, p));
        s.categories?.forEach(c => add(this.byCategory, c, p));
      }
    }
  }

  /**
   * Cart-wide promotions, promotions whose selectors reference any of the products, and the
   * promotions behind any supplied (upper-case) codes; preserves priority order.
   */
  candidatesFor(products: readonly SelectableProduct[], codes: readonly string[] = []): CompiledPromotion[] {
    const hit = new Set(this.global);
    for (const code of codes) {
      const p = this.byCode.get(code);
      if (p) hit.add(p);
    }
    for (const product of products) {
      for (const p of this.byProductId.get(product.productId) ?? []) hit.add(p);
      for (const p of this.bySlug.get(product.slug) ?? []) hit.add(p);
      for (const p of this.byCategory.get(product.category) ?? []) hit.add(p);
    }
    return this.promotions.filter(p => hit.has(p));
  }

  liveAt(now: Date): LivePromotionsAt {
    const changes = this.promotions.flatMap(p => nextChangeAt(p.def, now)?.getTime() ?? []);
    return {
      promotions: this.promotions.filter(p => p.isLive(now)).map(p => ({ ...p.def, summary: p.action.summary() })),
      ...(changes.length && { nextChangeAt: new Date(Math.min(...changes)) }),
    };
  }
}

/**
 * Read-through cache of compiled active promotions with a short TTL, held in each API instance's
 * memory. `invalidate()` drops this instance's copy and broadcasts, so every other instance drops
 * its copy too instead of serving the old price until its TTL runs out. (Outbox events reach one
 * consumer only, so they cannot clear every instance's memory.) A generation counter stops an
 * in-flight load from resurrecting stale data after invalidation.
 */
export class PromotionCache {
  private snapshot?: { loadedAt: number; index: PromotionIndex };
  private inflight?: Promise<PromotionIndex>;
  private generation = 0;
  private readonly origin = randomUUID();
  /** Resolves once this instance is subscribed and will hear peers' invalidations. */
  readonly ready: Promise<void>;

  constructor(
    private readonly source: { findActive(): Promise<PromotionRecord[]> },
    private readonly pubsub: PubSub,
    private readonly logger: Pick<Logger, 'error' | 'warn'>,
    private readonly ttlMs = 30_000,
    private readonly clock: () => number = Date.now,
  ) {
    this.ready = pubsub
      .subscribe(PROMOTIONS_CHANGED_CHANNEL, origin => {
        if (origin !== this.origin) this.drop();
      })
      .catch(err => this.logger.error({ err }, 'Could not subscribe to promotion invalidations'));
  }

  async index(): Promise<PromotionIndex> {
    if (this.snapshot && this.clock() - this.snapshot.loadedAt < this.ttlMs) return this.snapshot.index;
    this.inflight ??= this.load();
    return this.inflight;
  }

  async liveAt(now: Date): Promise<LivePromotionsAt> {
    return (await this.index()).liveAt(now);
  }

  invalidate(): void {
    this.drop();
    this.pubsub
      .publish(PROMOTIONS_CHANGED_CHANNEL, this.origin)
      .catch(err => this.logger.warn({ err }, 'Promotion invalidation broadcast failed'));
  }

  private drop(): void {
    this.generation += 1;
    this.snapshot = undefined;
    this.inflight = undefined;
  }

  private async load(): Promise<PromotionIndex> {
    const generation = this.generation;
    try {
      const records = await this.source.findActive();
      const index = new PromotionIndex(records.map(r => new CompiledPromotion(toDefinition(r))).sort(CompiledPromotion.compare));
      if (generation === this.generation) this.snapshot = { loadedAt: this.clock(), index };
      return index;
    } finally {
      if (generation === this.generation) this.inflight = undefined;
    }
  }
}
