import { defaultShowOnStorefront, type PromotionInput, type PromotionStatus, type PromotionUpdate } from '@storefront/contracts';
import type { ClientSession } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import type { PromotionDefinition } from './domain/promotion';
import { PromotionModel, type PromotionRecord, PromotionVersionModel, type PromotionVersionRecord } from './promotion.model';

const log = moduleLogger('pricing.promotions.db');

type Persisted = Omit<PromotionInput, 'startsAt' | 'endsAt'> & { startsAt?: Date; endsAt?: Date };

const toPersisted = <T extends Partial<PromotionInput>>(input: T) => {
  const { startsAt, endsAt, ...rest } = input;
  return {
    ...rest,
    ...(startsAt !== undefined && { startsAt: new Date(startsAt) }),
    ...(endsAt !== undefined && { endsAt: new Date(endsAt) }),
  } as Partial<Persisted>;
};

/** Documents written before migration 090 (or inserted raw, like the demo seed) take their activation's default. */
const isAdvertised = (r: Pick<PromotionRecord, 'activation' | 'showOnStorefront'>): boolean =>
  r.showOnStorefront ?? defaultShowOnStorefront(r.activation as PromotionDefinition['activation']);

export function toDefinition(r: PromotionRecord): PromotionDefinition {
  return {
    id: String(r._id),
    version: r.version,
    name: r.name,
    description: r.description ?? '',
    status: r.status as PromotionStatus,
    activation: r.activation as PromotionDefinition['activation'],
    priority: r.priority,
    exclusive: r.exclusive,
    action: r.action,
    usedCount: r.usedCount,
    showOnStorefront: isAdvertised(r),
    ...(r.code && { code: r.code }),
    ...(r.stackGroup && { stackGroup: r.stackGroup }),
    ...(r.conditions && { conditions: r.conditions }),
    ...(r.startsAt && { startsAt: r.startsAt }),
    ...(r.endsAt && { endsAt: r.endsAt }),
    ...(r.usageLimit != null && { usageLimit: r.usageLimit }),
  };
}

export async function findActive(): Promise<PromotionRecord[]> {
  log.debug('DB promotions.find: loading the active promotions');
  const records = await PromotionModel.find({ status: 'active' }).lean<PromotionRecord[]>();
  log.debug({ found: records.length }, 'DB promotions.find: done');
  return records;
}

export async function findByStatuses(statuses: readonly PromotionStatus[]): Promise<PromotionRecord[]> {
  log.debug({ statuses }, 'DB promotions.find: loading the promotions with these statuses');
  const records = await PromotionModel.find({ status: { $in: statuses } }).lean<PromotionRecord[]>();
  log.debug({ found: records.length }, 'DB promotions.find: done');
  return records;
}

export async function list(status?: PromotionStatus): Promise<PromotionRecord[]> {
  log.debug({ status: status ?? 'any' }, 'DB promotions.find: listing promotions, most recently updated first');
  const records = await PromotionModel.find(status ? { status } : {})
    .sort({ updatedAt: -1 })
    .lean<PromotionRecord[]>();
  log.debug({ found: records.length }, 'DB promotions.find: done');
  return records;
}

export async function findById(id: string): Promise<PromotionRecord | null> {
  log.debug({ promotionId: id }, 'DB promotions.findById: loading the promotion');
  const record = await PromotionModel.findById(id).lean<PromotionRecord>();
  log.debug({ promotionId: id, found: !!record, version: record?.version ?? null }, 'DB promotions.findById: done');
  return record;
}

export async function codeTaken(code: string, exceptId?: string): Promise<boolean> {
  log.debug({ code, exceptId: exceptId ?? null }, 'DB promotions.exists: checking whether another promotion uses the code');
  const taken = (await PromotionModel.exists({ code, ...(exceptId && { _id: { $ne: exceptId } }) })) !== null;
  log.debug({ code, taken }, 'DB promotions.exists: done');
  return taken;
}

/** Creates the promotion and its version-1 snapshot inside the caller's transaction. */
export async function create(input: PromotionInput, by: string, session: ClientSession): Promise<PromotionRecord> {
  const showOnStorefront = input.showOnStorefront ?? defaultShowOnStorefront(input.activation);
  log.debug({ promotionName: input.name, status: input.status, by }, 'DB promotions.create: inserting the promotion at version 1');
  const [doc] = await PromotionModel.create([{ ...toPersisted(input), showOnStorefront, version: 1, createdBy: by, updatedBy: by }], {
    session,
  });
  const record = doc.toObject() as PromotionRecord;
  log.debug({ promotionId: String(record._id) }, 'DB promotions.create: done');
  await snapshot(record, by, session);
  return record;
}

/**
 * Applies a patch as a new version. With `expectedVersion`, the write only succeeds if nobody
 * else changed the promotion first (optimistic concurrency); returns null when that check fails
 * or the promotion does not exist.
 */
export async function update(
  id: string,
  patch: PromotionUpdate,
  by: string,
  session: ClientSession,
  { expectedVersion, unset = [] }: { expectedVersion?: number; unset?: readonly string[] } = {},
): Promise<PromotionRecord | null> {
  log.debug(
    { promotionId: id, fields: Object.keys(patch), unset, expectedVersion: expectedVersion ?? null, by },
    'DB promotions.findOneAndUpdate: saving the patch as a new version',
  );
  const record = await PromotionModel.findOneAndUpdate(
    { _id: id, ...(expectedVersion !== undefined && { version: expectedVersion }) },
    {
      $set: { ...toPersisted(patch), updatedBy: by },
      $inc: { version: 1 },
      ...(unset.length && { $unset: Object.fromEntries(unset.map(f => [f, 1])) }),
    },
    { new: true, session, runValidators: true },
  ).lean<PromotionRecord>();
  log.debug({ promotionId: id, saved: !!record, version: record?.version ?? null }, 'DB promotions.findOneAndUpdate: done');
  if (record) await snapshot(record, by, session);
  return record;
}

export async function versions(id: string): Promise<PromotionVersionRecord[]> {
  log.debug({ promotionId: id }, 'DB promotion_versions.find: loading the version history, newest first');
  const records = await PromotionVersionModel.find({ promotionId: id }).sort({ version: -1 }).lean<PromotionVersionRecord[]>();
  log.debug({ promotionId: id, versions: records.length }, 'DB promotion_versions.find: done');
  return records;
}

/** Counts one redemption unless that would exceed the usage limit. */
export async function tryRedeem(id: string, session?: ClientSession): Promise<boolean> {
  log.debug({ promotionId: id }, 'DB promotions.updateOne: counting one use if the usage limit allows it');
  const result = await PromotionModel.updateOne(
    {
      _id: id,
      $or: [{ usageLimit: { $exists: false } }, { usageLimit: null }, { $expr: { $lt: ['$usedCount', '$usageLimit'] } }],
    },
    { $inc: { usedCount: 1 } },
    { session },
  );
  const counted = result.modifiedCount === 1;
  log.debug({ promotionId: id, counted }, 'DB promotions.updateOne: done');
  return counted;
}

export async function releaseRedemption(id: string, session?: ClientSession): Promise<void> {
  log.debug({ promotionId: id }, 'DB promotions.updateOne: giving one use back');
  await PromotionModel.updateOne({ _id: id, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } }, { session });
}

/** Stores the immutable copy of this version that the history and audits read. */
async function snapshot(record: PromotionRecord, by: string, session: ClientSession): Promise<void> {
  const { _id, usedCount: _usedCount, createdAt: _c, updatedAt: _u, ...copy } = record as PromotionRecord & { __v?: number };
  delete (copy as { __v?: number }).__v;
  log.debug({ promotionId: String(_id), version: record.version }, 'DB promotion_versions.create: storing the version snapshot');
  await PromotionVersionModel.create([{ promotionId: _id, version: record.version, snapshot: copy, changedBy: by }], { session });
}
