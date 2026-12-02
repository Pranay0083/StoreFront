import { randomUUID } from 'node:crypto';
import { moduleLogger } from '../../core/logger';
import type { PubSub } from '../../core/pubsub';
import { CompiledPromotion, type PromotionDefinition } from './domain/promotion';
import { nextChangeAt } from './domain/schedule';
import type { SelectableProduct } from './domain/selector';
import type { PromotionRecord } from './promotion.model';
import { toDefinition } from './promotion.repository';

const PROMOTIONS_CHANGED_CHANNEL = 'pricing:promotions-changed';

const log = moduleLogger('pricing.cache');

/** A promotion that can apply right now, as other modules read it. */
export interface LivePromotion extends Readonly<PromotionDefinition> {
  /** The rule in one line, from the engine's own description of the action. */
  summary: string;
}

interface LivePromotionsAt {
  /** Highest priority first. */
  promotions: LivePromotion[];
  /** The next moment an active promotion opens or closes by the clock alone (within the schedule horizon). */
  nextChangeAt?: Date;
}

/** The one read other modules use for what is on offer; liveness (status, dates, time windows, usage) is decided here. */
export type LivePromotions = Pick<PromotionCache, 'liveAt'>;

/** Lookup structure: which active promotions could possibly touch a given product or code. */
export interface PromotionIndex {
  /** In priority order. */
  readonly promotions: readonly CompiledPromotion[];
  /**
   * Cart-wide promotions, promotions whose selectors reference any of the products, and the
   * promotions behind any supplied (upper-case) codes; preserves priority order.
   */
  candidatesFor(products: readonly SelectableProduct[], codes?: readonly string[]): CompiledPromotion[];
  liveAt(now: Date): LivePromotionsAt;
}

/** Builds the lookup maps once per load; `promotions` must already be in priority order. */
export function indexPromotions(promotions: readonly CompiledPromotion[]): PromotionIndex {
  const global = new Set<CompiledPromotion>();
  const byProductId = new Map<string, Set<CompiledPromotion>>();
  const bySlug = new Map<string, Set<CompiledPromotion>>();
  const byCategory = new Map<string, Set<CompiledPromotion>>();
  const byCode = new Map<string, CompiledPromotion>();
  const add = (map: Map<string, Set<CompiledPromotion>>, key: string, p: CompiledPromotion) =>
    map.set(key, (map.get(key) ?? new Set()).add(p));
  for (const p of promotions) {
    if (p.def.code) byCode.set(p.def.code, p);
    const selectors = p.action.selectors();
    if (!selectors.length) global.add(p);
    for (const s of selectors) {
      s.productIds?.forEach(id => add(byProductId, id, p));
      s.slugs?.forEach(slug => add(bySlug, slug, p));
      s.categories?.forEach(c => add(byCategory, c, p));
    }
  }

  return {
    promotions,
    candidatesFor(products, codes = []) {
      const hit = new Set(global);
      for (const code of codes) {
        const p = byCode.get(code);
        if (p) hit.add(p);
      }
      for (const product of products) {
        for (const p of byProductId.get(product.productId) ?? []) hit.add(p);
        for (const p of bySlug.get(product.slug) ?? []) hit.add(p);
        for (const p of byCategory.get(product.category) ?? []) hit.add(p);
      }
      return promotions.filter(p => hit.has(p));
    },
    liveAt(now) {
      const changes = promotions.flatMap(p => nextChangeAt(p.def, now)?.getTime() ?? []);
      return {
        promotions: promotions.filter(p => p.isLive(now)).map(p => ({ ...p.def, summary: p.action.summary() })),
        ...(changes.length && { nextChangeAt: new Date(Math.min(...changes)) }),
      };
    },
  };
}

/**
 * Read-through cache of compiled active promotions with a short TTL, held in each API instance's
 * memory. `invalidate()` drops this instance's copy and broadcasts, so every other instance drops
 * its copy too instead of serving the old price until its TTL runs out. (Outbox events reach one
 * consumer only, so they cannot clear every instance's memory.) A generation counter stops an
 * in-flight load from resurrecting stale data after invalidation.
 *
 * A class because it holds state between calls: the snapshot, the in-flight load and the subscription.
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
    private readonly ttlMs = 30_000,
    private readonly clock: () => number = Date.now,
  ) {
    this.ready = pubsub
      .subscribe(PROMOTIONS_CHANGED_CHANNEL, origin => {
        if (origin === this.origin) return;
        log.debug('Cache: another instance changed promotions, dropping this copy');
        this.drop();
      })
      .catch(err => log.error({ err }, 'Could not subscribe to promotion invalidations'));
  }

  async index(): Promise<PromotionIndex> {
    if (this.snapshot && this.clock() - this.snapshot.loadedAt < this.ttlMs) {
      log.debug({ promotions: this.snapshot.index.promotions.length }, 'Cache: hit, using the loaded promotions');
      return this.snapshot.index;
    }
    log.debug({ alreadyLoading: !!this.inflight }, 'Cache: miss or expired, loading the active promotions');
    this.inflight ??= this.load();
    return this.inflight;
  }

  async liveAt(now: Date): Promise<LivePromotionsAt> {
    return (await this.index()).liveAt(now);
  }

  invalidate(): void {
    log.debug('Cache: promotions changed here, dropping this copy and telling the other instances');
    this.drop();
    this.pubsub.publish(PROMOTIONS_CHANGED_CHANNEL, this.origin).catch(err => log.warn({ err }, 'Promotion invalidation broadcast failed'));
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
      const index = indexPromotions(records.map(r => new CompiledPromotion(toDefinition(r))).sort(CompiledPromotion.compare));
      const current = generation === this.generation;
      if (current) this.snapshot = { loadedAt: this.clock(), index };
      log.debug({ promotions: index.promotions.length, kept: current }, 'Cache: loaded and compiled the active promotions');
      return index;
    } finally {
      if (generation === this.generation) this.inflight = undefined;
    }
  }
}

let shared: PromotionCache | undefined;

/** Stores this process's promotion cache once at startup, like `outbox()`: its snapshot is per process. */
export function setPromotionCache(cache: PromotionCache): void {
  shared = cache;
}

export function promotionCache(): PromotionCache {
  if (!shared) throw new Error('Promotion cache not set: call setPromotionCache() at startup');
  return shared;
}
