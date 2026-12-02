import type { FlagInput } from '@storefront/contracts';
import type { FilterQuery } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import {
  ExperimentAssignmentModel,
  ExperimentConversionModel,
  ExperimentModel,
  FeatureFlagModel,
  type AssignmentRecord,
  type ExperimentRecord,
  type FlagRecord,
} from './experiments.model';

/*
 * The only file that talks to the four experiment collections: feature_flags, experiments,
 * experiment_assignments and experiment_conversions.
 */

const log = moduleLogger('experiments.db');

type AssignmentSubject = FilterQuery<AssignmentRecord>;

// ── feature_flags ────────────────────────────────────────────────────────────

export async function allFlags(sort?: 'byKey'): Promise<FlagRecord[]> {
  log.debug({ sort: sort ?? null }, 'DB feature_flags.find: loading every flag');
  const flags = await (sort ? FeatureFlagModel.find().sort({ key: 1 }) : FeatureFlagModel.find()).lean<FlagRecord[]>();
  log.debug({ found: flags.length }, 'DB feature_flags.find: done');
  return flags;
}

export async function flagExists(key: string): Promise<boolean> {
  log.debug({ key }, 'DB feature_flags.exists: checking the key is free');
  return !!(await FeatureFlagModel.exists({ key }));
}

export async function createFlag(flag: FlagInput & { updatedBy: string }): Promise<FlagRecord> {
  log.debug({ key: flag.key }, 'DB feature_flags.create: inserting the flag');
  const doc = await FeatureFlagModel.create(flag);
  return doc.toObject();
}

export async function updateFlag(key: string, set: Record<string, unknown>): Promise<FlagRecord | null> {
  log.debug({ key, fields: Object.keys(set) }, 'DB feature_flags.findOneAndUpdate: updating the flag');
  const flag = await FeatureFlagModel.findOneAndUpdate({ key }, { $set: set }, { new: true }).lean<FlagRecord>();
  log.debug({ key, found: !!flag }, 'DB feature_flags.findOneAndUpdate: done');
  return flag;
}

export async function deleteFlag(key: string): Promise<boolean> {
  log.debug({ key }, 'DB feature_flags.deleteOne: deleting the flag');
  const { deletedCount } = await FeatureFlagModel.deleteOne({ key });
  log.debug({ key, deleted: deletedCount > 0 }, 'DB feature_flags.deleteOne: done');
  return deletedCount > 0;
}

// ── experiments ──────────────────────────────────────────────────────────────

export async function runningExperiments(): Promise<ExperimentRecord[]> {
  log.debug('DB experiments.find: loading the running experiments');
  const experiments = await ExperimentModel.find({ status: 'running' }).lean<ExperimentRecord[]>();
  log.debug({ found: experiments.length }, 'DB experiments.find: done');
  return experiments;
}

export async function allExperiments(): Promise<ExperimentRecord[]> {
  log.debug('DB experiments.find: loading every experiment, newest first');
  return ExperimentModel.find().sort({ createdAt: -1 }).lean<ExperimentRecord[]>();
}

export async function findExperiment(key: string): Promise<ExperimentRecord | null> {
  log.debug({ key }, 'DB experiments.findOne: loading the experiment');
  const experiment = await ExperimentModel.findOne({ key }).lean<ExperimentRecord>();
  log.debug({ key, found: !!experiment, status: experiment?.status ?? null }, 'DB experiments.findOne: done');
  return experiment;
}

export async function experimentExists(key: string): Promise<boolean> {
  log.debug({ key }, 'DB experiments.exists: checking the key is free');
  return !!(await ExperimentModel.exists({ key }));
}

export async function createExperiment(experiment: Record<string, unknown>): Promise<ExperimentRecord> {
  log.debug({ key: experiment.key, status: experiment.status }, 'DB experiments.create: inserting the experiment');
  const doc = await ExperimentModel.create(experiment);
  return doc.toObject();
}

export async function updateExperiment(key: string, set: Record<string, unknown>): Promise<ExperimentRecord | null> {
  log.debug({ key, fields: Object.keys(set) }, 'DB experiments.findOneAndUpdate: updating the experiment');
  const experiment = await ExperimentModel.findOneAndUpdate({ key }, { $set: set }, { new: true }).lean<ExperimentRecord>();
  log.debug({ key, found: !!experiment }, 'DB experiments.findOneAndUpdate: done');
  return experiment;
}

export async function deleteExperiment(key: string): Promise<void> {
  log.debug({ key }, 'DB experiments.deleteOne: deleting the experiment');
  await ExperimentModel.deleteOne({ key });
}

// ── experiment_assignments ───────────────────────────────────────────────────

/** Links a visitor's anonymous assignments to the account they just signed in with. */
export async function linkToUser(anonymousId: string, userId: string): Promise<void> {
  log.debug({ userId }, 'DB experiment_assignments.updateMany: linking the visitor’s assignments to the account');
  const res = await ExperimentAssignmentModel.updateMany({ subjectId: anonymousId, userId: { $exists: false } }, { $set: { userId } });
  log.debug({ userId, linked: res.modifiedCount }, 'DB experiment_assignments.updateMany: done');
}

/** Existing assignments to these experiments for any of the subjects, oldest first. */
export async function findAssignments(experimentKeys: string[], subjects: AssignmentSubject[]): Promise<AssignmentRecord[]> {
  log.debug({ experiments: experimentKeys }, 'DB experiment_assignments.find: loading the subject’s existing assignments');
  const found = await ExperimentAssignmentModel.find({ experimentKey: { $in: experimentKeys }, $or: subjects })
    .sort({ assignedAt: 1 })
    .lean<AssignmentRecord[]>();
  log.debug({ found: found.length }, 'DB experiment_assignments.find: done');
  return found;
}

/** Stores the assignment unless the subject already has one (a concurrent request may have won); returns the stored variant. */
export async function assignIfAbsent(
  experimentKey: string,
  subjectId: string,
  variant: string,
  userId?: string,
): Promise<string | undefined> {
  log.debug({ experimentKey, variant }, 'DB experiment_assignments.findOneAndUpdate: storing the assignment if the subject has none');
  const stored = await ExperimentAssignmentModel.findOneAndUpdate(
    { experimentKey, subjectId },
    { $setOnInsert: { variant, assignedAt: new Date(), exposures: 0, ...(userId && { userId }) } },
    { upsert: true, new: true },
  ).lean<AssignmentRecord>();
  log.debug({ experimentKey, stored: stored?.variant ?? null }, 'DB experiment_assignments.findOneAndUpdate: done');
  return stored?.variant;
}

/** Counts one render on the subject's oldest assignment to the experiment; false when there is none. */
export async function recordExposure(experimentKey: string, subjects: AssignmentSubject[], now: Date): Promise<boolean> {
  log.debug({ experimentKey }, 'DB experiment_assignments.findOneAndUpdate: counting an exposure');
  const assignment = await ExperimentAssignmentModel.findOneAndUpdate(
    { experimentKey, $or: subjects },
    { $inc: { exposures: 1 }, $set: { lastExposedAt: now }, $min: { firstExposedAt: now } },
    { sort: { assignedAt: 1 } },
  ).lean();
  log.debug({ experimentKey, recorded: assignment !== null }, 'DB experiment_assignments.findOneAndUpdate: done');
  return assignment !== null;
}

/** The buyer's assignments that had been shown by `at`, for these experiments, oldest exposure first. */
export async function exposedBefore(experimentKeys: string[], userId: string, subjectId: string, at: Date): Promise<AssignmentRecord[]> {
  log.debug({ userId, experiments: experimentKeys }, 'DB experiment_assignments.find: loading the buyer’s exposures before the payment');
  const found = await ExperimentAssignmentModel.find({
    experimentKey: { $in: experimentKeys },
    exposures: { $gt: 0 },
    firstExposedAt: { $lte: at },
    $or: [{ userId }, { subjectId }],
  })
    .sort({ firstExposedAt: 1 })
    .lean<AssignmentRecord[]>();
  log.debug({ userId, found: found.length }, 'DB experiment_assignments.find: done');
  return found;
}

export async function visitorsByVariant(experimentKey: string): Promise<Array<{ _id: string; visitors: number }>> {
  log.debug({ experimentKey }, 'DB experiment_assignments.aggregate: counting exposed visitors per variant');
  return ExperimentAssignmentModel.aggregate<{ _id: string; visitors: number }>([
    { $match: { experimentKey, exposures: { $gt: 0 } } },
    { $group: { _id: '$variant', visitors: { $sum: 1 } } },
  ]);
}

// ── experiment_conversions ───────────────────────────────────────────────────

/** Records the order once per experiment; returns whether this call inserted it. */
export async function recordConversion(conversion: {
  experimentKey: string;
  orderId: string;
  variant: string;
  subjectId: string;
  revenue: number;
  convertedAt: Date;
}): Promise<boolean> {
  const { experimentKey, orderId, ...rest } = conversion;
  log.debug({ experimentKey, orderId, variant: rest.variant }, 'DB experiment_conversions.updateOne: recording the conversion once');
  const res = await ExperimentConversionModel.updateOne({ experimentKey, orderId }, { $setOnInsert: rest }, { upsert: true });
  log.debug({ experimentKey, orderId, inserted: res.upsertedCount > 0 }, 'DB experiment_conversions.updateOne: done');
  return res.upsertedCount > 0;
}

export async function conversionsByVariant(experimentKey: string): Promise<Array<{ _id: string; subjects: string[]; revenue: number }>> {
  log.debug({ experimentKey }, 'DB experiment_conversions.aggregate: summing converting subjects and revenue per variant');
  return ExperimentConversionModel.aggregate<{ _id: string; subjects: string[]; revenue: number }>([
    { $match: { experimentKey } },
    { $group: { _id: '$variant', subjects: { $addToSet: '$subjectId' }, revenue: { $sum: '$revenue' } } },
  ]);
}
