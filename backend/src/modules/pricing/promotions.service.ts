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
import { domainEvent, type DomainEventMap } from '../../core/events/domain-events';
import { outbox } from '../../core/events/outbox.store';
import { BadRequestError, ConflictError, NotFoundError } from '../../core/errors';
import { moduleLogger } from '../../core/logger';
import { inTransaction, type Session } from '../../core/persistence/transaction';
import * as pricing from './pricing.service';
import { promotionCache } from './promotion.cache';
import type { PromotionRecord } from './promotion.model';
import * as repo from './promotion.repository';
import { toDefinition } from './promotion.repository';

/*
 * The back office's promotions: list, create, edit (as new versions) and archive, plus simulating a cart.
 */

const log = moduleLogger('pricing.promotions');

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

/** Every saved version is announced through the outbox, in the same transaction as the write. */
function announce(record: PromotionRecord, change: DomainEventMap['PromotionChanged']['change'], session: Session) {
  const promotionId = String(record._id);
  log.debug({ promotionId, version: record.version, change }, 'Outbox: queueing PromotionChanged for this version');
  return outbox().append(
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

export async function list(status?: PromotionStatus): Promise<Promotion[]> {
  return (await repo.list(status)).map(toPromotion);
}

export async function get(id: string): Promise<Promotion> {
  return toPromotion(await requirePromotion(id));
}

export async function versions(id: string): Promise<PromotionVersion[]> {
  await requirePromotion(id);
  return (await repo.versions(id)).map(v => ({
    version: v.version,
    changedBy: v.changedBy,
    createdAt: v.createdAt.toISOString(),
    snapshot: v.snapshot as Record<string, unknown>,
  }));
}

export async function create(input: PromotionInput, adminId: string): Promise<Promotion> {
  log.debug({ adminId, promotionName: input.name, status: input.status, activation: input.activation }, 'Create: got a new promotion');
  if (input.code && (await repo.codeTaken(input.code))) {
    log.debug({ code: input.code }, 'Create: rejected, the code is already in use');
    throw new ConflictError(`Code ${input.code} is already in use`);
  }
  const record = await inTransaction(async session => {
    const created = await repo.create(input, staffActor(adminId), session);
    await announce(created, 'created', session);
    return created;
  });
  promotionCache().invalidate();
  log.info({ adminId, promotionId: record._id, name: record.name }, 'Promotion created');
  return toPromotion(record);
}

export async function update(id: string, patch: PromotionUpdate, adminId: string, expectedVersion?: number): Promise<Promotion> {
  log.debug(
    { adminId, promotionId: id, fields: Object.keys(patch), expectedVersion: expectedVersion ?? null },
    'Update: got a promotion edit',
  );
  const existing = await requirePromotion(id);
  const activation = patch.activation ?? existing.activation;
  const dropCode = activation === 'auto' && patch.code === undefined && Boolean(existing.code);
  const code = dropCode ? undefined : (patch.code ?? existing.code);
  if (!activationMatchesCode({ activation, code })) throw new BadRequestError(ACTIVATION_CODE_MESSAGE);
  if (!windowIsOrdered({ startsAt: patch.startsAt ?? existing.startsAt, endsAt: patch.endsAt ?? existing.endsAt }))
    throw new BadRequestError(WINDOW_ORDER_MESSAGE);
  if (patch.code && (await repo.codeTaken(patch.code, id))) {
    log.debug({ promotionId: id, code: patch.code }, 'Update: rejected, the code is already in use');
    throw new ConflictError(`Code ${patch.code} is already in use`);
  }
  // Switching between automatic and code resets visibility to the new activation's default unless
  // the admin chose one, so turning an advertised offer into a code never publishes the code.
  const visibility =
    patch.showOnStorefront === undefined && patch.activation !== undefined && patch.activation !== existing.activation
      ? { showOnStorefront: defaultShowOnStorefront(patch.activation) }
      : {};
  const onlyStatus = Object.keys(patch).every(k => k === 'status');
  log.debug(
    { promotionId: id, dropCode, resetVisibility: 'showOnStorefront' in visibility, onlyStatus },
    'Update: checks passed, saving a new version',
  );

  const record = await inTransaction(async session => {
    const updated = await repo.update(id, { ...patch, ...visibility }, staffActor(adminId), session, {
      expectedVersion,
      unset: dropCode ? ['code'] : [],
    });
    if (updated) await announce(updated, onlyStatus ? 'status' : 'updated', session);
    return updated;
  });
  if (!record) {
    log.debug({ promotionId: id, expectedVersion: expectedVersion ?? null }, 'Update: rejected, someone else saved a newer version first');
    throw new ConflictError('This promotion was changed by someone else. Reload it and try again.');
  }
  promotionCache().invalidate();
  log.info({ adminId, promotionId: id, version: record.version }, 'Promotion updated');
  return toPromotion(record);
}

export function archive(id: string, adminId: string): Promise<Promotion> {
  log.debug({ adminId, promotionId: id }, 'Archive: archiving the promotion as a status-only edit');
  return update(id, { status: 'archived' }, adminId);
}

/** Prices an arbitrary cart as a given kind of customer at a given moment, optionally including drafts. */
export function simulate(input: PromotionSimulationInput): Promise<PriceBreakdown> {
  log.debug(
    { items: input.items.length, segment: input.segment ?? null, at: input.at ?? null, includeDrafts: input.includeDrafts ?? false },
    'Simulate: pricing the cart as the chosen customer and moment',
  );
  return pricing.price(
    { items: input.items, codes: input.codes, paymentMethod: input.paymentMethod },
    {},
    { segment: input.segment, includeDrafts: input.includeDrafts, ...(input.at && { now: new Date(input.at) }) },
  );
}

async function requirePromotion(id: string): Promise<PromotionRecord> {
  const record = await repo.findById(id);
  if (!record) {
    log.debug({ promotionId: id }, 'Promotion not found');
    throw new NotFoundError('Promotion not found');
  }
  return record;
}
