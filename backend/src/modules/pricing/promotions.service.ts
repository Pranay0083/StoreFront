import {
  ACTIVATION_CODE_MESSAGE,
  activationMatchesCode,
  defaultShowOnStorefront,
  staffActor,
  WINDOW_ORDER_MESSAGE,
  windowIsOrdered,
  type PriceBreakdown,
  type Promotion,
  type PromotionInput,
  type PromotionSimulationInput,
  type PromotionStatus,
  type PromotionUpdate,
  type PromotionVersion,
} from '@storefront/contracts';
import type { Logger } from 'pino';
import { domainEvent, type DomainEventMap } from '../../core/events/domain-events';
import type { OutboxStore } from '../../core/events/outbox.store';
import { BadRequestError, ConflictError, NotFoundError } from '../../core/errors';
import type { Session, TransactionRunner } from '../../core/persistence/transaction';
import type * as pricingModule from './pricing.service';
import type { PromotionCache } from './promotion.cache';
import type { PromotionRecord } from './promotion.model';
import type * as promotionRepository from './promotion.repository';
import { toDefinition } from './promotion.repository';

// Transitional: this class still receives the promotion repository and pricing (now function modules) as dependencies.
type PromotionRepository = typeof promotionRepository;
type PricingEngine = typeof pricingModule;

function toPromotion(r: PromotionRecord): Promotion {
  const { id, startsAt, endsAt, ...definition } = toDefinition(r);
  return {
    _id: id,
    ...definition,
    ...(startsAt && { startsAt: startsAt.toISOString() }),
    ...(endsAt && { endsAt: endsAt.toISOString() }),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export class PromotionsService {
  constructor(
    private readonly repo: PromotionRepository,
    private readonly cache: Pick<PromotionCache, 'invalidate'>,
    private readonly pricing: Pick<PricingEngine, 'price'>,
    private readonly tx: TransactionRunner,
    private readonly outbox: OutboxStore,
    private readonly logger: Pick<Logger, 'info'>,
  ) {}

  /** Every saved version is announced through the outbox, in the same transaction as the write. */
  private changed(record: PromotionRecord, change: DomainEventMap['PromotionChanged']['change'], session: Session) {
    const promotionId = String(record._id);
    return this.outbox.append(
      [
        domainEvent(
          'PromotionChanged',
          promotionId,
          { promotionId, version: record.version, change, status: record.status as PromotionStatus },
          `promotion-changed:${promotionId}:${record.version}`,
        ),
      ],
      session,
    );
  }

  async list(status?: PromotionStatus): Promise<Promotion[]> {
    return (await this.repo.list(status)).map(toPromotion);
  }

  async get(id: string): Promise<Promotion> {
    return toPromotion(await this.require(id));
  }

  async versions(id: string): Promise<PromotionVersion[]> {
    await this.require(id);
    return (await this.repo.versions(id)).map(v => ({
      version: v.version,
      changedBy: v.changedBy,
      createdAt: v.createdAt.toISOString(),
      snapshot: v.snapshot as Record<string, unknown>,
    }));
  }

  async create(input: PromotionInput, adminId: string): Promise<Promotion> {
    if (input.code && (await this.repo.codeTaken(input.code))) throw new ConflictError(`Code ${input.code} is already in use`);
    const record = await this.tx.run(async session => {
      const created = await this.repo.create(input, staffActor(adminId), session);
      await this.changed(created, 'created', session);
      return created;
    });
    this.cache.invalidate();
    this.logger.info({ adminId, promotionId: record._id, name: record.name }, 'Promotion created');
    return toPromotion(record);
  }

  async update(id: string, patch: PromotionUpdate, adminId: string, expectedVersion?: number): Promise<Promotion> {
    const existing = await this.require(id);
    const activation = patch.activation ?? existing.activation;
    const dropCode = activation === 'auto' && patch.code === undefined && Boolean(existing.code);
    const code = dropCode ? undefined : (patch.code ?? existing.code);
    if (!activationMatchesCode({ activation, code })) throw new BadRequestError(ACTIVATION_CODE_MESSAGE);
    if (!windowIsOrdered({ startsAt: patch.startsAt ?? existing.startsAt, endsAt: patch.endsAt ?? existing.endsAt }))
      throw new BadRequestError(WINDOW_ORDER_MESSAGE);
    if (patch.code && (await this.repo.codeTaken(patch.code, id))) throw new ConflictError(`Code ${patch.code} is already in use`);
    // Switching between automatic and code resets visibility to the new activation's default unless
    // the admin chose one, so turning an advertised offer into a code never publishes the code.
    const visibility =
      patch.showOnStorefront === undefined && patch.activation !== undefined && patch.activation !== existing.activation
        ? { showOnStorefront: defaultShowOnStorefront(patch.activation) }
        : {};
    const onlyStatus = Object.keys(patch).every(k => k === 'status');

    const record = await this.tx.run(async session => {
      const updated = await this.repo.update(id, { ...patch, ...visibility }, staffActor(adminId), session, {
        expectedVersion,
        unset: dropCode ? ['code'] : [],
      });
      if (updated) await this.changed(updated, onlyStatus ? 'status' : 'updated', session);
      return updated;
    });
    if (!record) throw new ConflictError('This promotion was changed by someone else. Reload it and try again.');
    this.cache.invalidate();
    this.logger.info({ adminId, promotionId: id, version: record.version }, 'Promotion updated');
    return toPromotion(record);
  }

  archive(id: string, adminId: string): Promise<Promotion> {
    return this.update(id, { status: 'archived' }, adminId);
  }

  /** Prices an arbitrary cart as a given kind of customer at a given moment, optionally including drafts. */
  simulate(input: PromotionSimulationInput): Promise<PriceBreakdown> {
    return this.pricing.price(
      { items: input.items, codes: input.codes, paymentMethod: input.paymentMethod },
      {},
      { segment: input.segment, includeDrafts: input.includeDrafts, ...(input.at && { now: new Date(input.at) }) },
    );
  }

  private async require(id: string): Promise<PromotionRecord> {
    const record = await this.repo.findById(id);
    if (!record) throw new NotFoundError('Promotion not found');
    return record;
  }
}
