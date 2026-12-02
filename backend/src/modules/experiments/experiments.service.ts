import { randomUUID } from 'node:crypto';
import {
  EXPERIMENT_INITIAL_STATUSES,
  EXPERIMENT_TRANSITIONS,
  type Evaluation,
  type Experiment,
  type ExperimentInput,
  type ExperimentResults,
  type ExperimentStatus,
  type ExperimentUpdate,
  type FeatureFlag,
  type FlagInput,
  type FlagUpdate,
  type VariantComparison,
  type VariantResult,
} from '@storefront/contracts';
import { cacheNamespace } from '../../core/cache/cache';
import { ConflictError, NotFoundError } from '../../core/errors';
import type { AuthUser } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import { inRollout, matchesAudience, pickVariant } from './bucketing';
import type { ExperimentRecord, FlagRecord } from './experiments.model';
import * as repo from './experiments.repository';
import { twoProportionZTest } from './stats';

/*
 * Feature flags and A/B experiments: who sees what, exposures, conversions and the results maths.
 */

const log = moduleLogger('experiments');

/** Cache lifetime of flag and experiment definitions; admin edits invalidate them at once. */
const DEFINITIONS_TTL_SECONDS = 30;
const definitionsCache = cacheNamespace('experiments', DEFINITIONS_TTL_SECONDS);

const ALPHA = 0.05;
const SRM_TOLERANCE = 0.05;
const SRM_MIN_VISITORS = 500;

/** The only status in which an experiment may be deleted. */
const DELETABLE_STATUS: ExperimentStatus = 'draft';

/**
 * Checks a move into `to` (from `from`, or as a new experiment) and returns the timestamps it sets:
 * the first start, and the end.
 */
function enterStatus(
  from: Pick<ExperimentRecord, 'status' | 'startedAt'> | undefined,
  to: ExperimentStatus,
  now = new Date(),
): { startedAt?: Date; endedAt?: Date } {
  const allowed = from ? EXPERIMENT_TRANSITIONS[from.status] : EXPERIMENT_INITIAL_STATUSES;
  if (!allowed.includes(to)) {
    throw new ConflictError(
      from
        ? `Illegal experiment transition: ${from.status} → ${to}`
        : `New experiments start as ${EXPERIMENT_INITIAL_STATUSES.join(' or ')}`,
    );
  }
  return { ...(to === 'running' && !from?.startedAt && { startedAt: now }), ...(to === 'completed' && { endedAt: now }) };
}

/** A signed-in user's own subject id, which assignments made on their account are keyed on. */
const userSubject = (userId: string) => `user:${userId}`;

interface Definitions {
  flags: FlagRecord[];
  experiments: ExperimentRecord[];
}

type Viewer = Pick<AuthUser, 'id' | 'role'> | undefined;

const toFlag = (f: FlagRecord): FeatureFlag => ({
  key: f.key,
  description: f.description,
  enabled: f.enabled,
  rolloutPercent: f.rolloutPercent,
  audience: f.audience ?? {},
  updatedBy: f.updatedBy,
  updatedAt: new Date(f.updatedAt).toISOString(),
});

const toExperiment = (e: ExperimentRecord): Experiment => ({
  key: e.key,
  name: e.name,
  hypothesis: e.hypothesis,
  status: e.status,
  variants: e.variants.map(v => ({ key: v.key, weight: v.weight, description: v.description ?? '' })),
  audience: e.audience ?? {},
  minSamplePerVariant: e.minSamplePerVariant,
  startedAt: e.startedAt ? new Date(e.startedAt).toISOString() : undefined,
  endedAt: e.endedAt ? new Date(e.endedAt).toISOString() : undefined,
  updatedBy: e.updatedBy,
  updatedAt: new Date(e.updatedAt).toISOString(),
});

function definitions(): Promise<Definitions> {
  return definitionsCache().getOrLoad('definitions', async () => {
    log.debug('Definitions: cache miss, loading flags and running experiments');
    return { flags: await repo.allFlags(), experiments: await repo.runningExperiments() };
  });
}

export function invalidate(): Promise<void> {
  log.debug('Definitions: invalidating the cached flags and experiments');
  return definitionsCache().invalidate();
}

/**
 * Anonymous visitors are keyed on their client id; signing in links that id to the user so the
 * assignment survives login. Without a client id a signed-in user is keyed on their account.
 */
function subjectFor(viewer: Viewer, anonymousId?: string): string {
  return anonymousId ?? (viewer ? userSubject(viewer.id) : `anon_${randomUUID().replace(/-/g, '')}`);
}

export async function evaluate(viewer: Viewer, anonymousId?: string): Promise<Evaluation> {
  const subjectId = subjectFor(viewer, anonymousId);
  log.debug({ userId: viewer?.id ?? null, hasAnonymousId: !!anonymousId }, 'Evaluate: got the request, loading definitions');
  const { flags, experiments } = await definitions();
  if (viewer && anonymousId) await repo.linkToUser(anonymousId, viewer.id);

  const rolloutSubject = viewer ? userSubject(viewer.id) : subjectId;
  const flagValues: Record<string, boolean> = {};
  for (const flag of flags) {
    flagValues[flag.key] =
      flag.enabled && matchesAudience(flag.audience, viewer ?? {}) && inRollout(flag.key, rolloutSubject, flag.rolloutPercent);
  }

  const eligible = experiments.filter(e => matchesAudience(e.audience, viewer ?? {}));
  log.debug(
    { flags: flags.length, running: experiments.length, eligible: eligible.length },
    'Evaluate: flags decided, assigning eligible experiments',
  );
  const assignments: Record<string, string> = {};
  if (eligible.length) {
    const existing = await repo.findAssignments(
      eligible.map(e => e.key),
      [{ subjectId }, ...(viewer ? [{ userId: viewer.id }, { subjectId: userSubject(viewer.id) }] : [])],
    );
    for (const a of existing) assignments[a.experimentKey] ??= a.variant;
    for (const experiment of eligible) {
      if (assignments[experiment.key]) continue;
      const variant = pickVariant(experiment.key, subjectId, experiment.variants);
      log.debug({ experiment: experiment.key, variant }, 'Evaluate: new subject, bucketed into a variant');
      assignments[experiment.key] = (await repo.assignIfAbsent(experiment.key, subjectId, variant, viewer?.id)) ?? variant;
    }
  }
  const anonymous = viewer ? anonymousId : subjectId;
  log.debug({ flagsOn: Object.values(flagValues).filter(Boolean).length, assignments }, 'Evaluate: done');
  return { subjectId, ...(anonymous && { anonymousId: anonymous }), flags: flagValues, experiments: assignments };
}

/** Counts the subject as a visitor only once a variant was actually rendered to them. */
export async function recordExposure(experimentKey: string, viewer: Viewer, anonymousId?: string): Promise<boolean> {
  log.debug({ experimentKey, userId: viewer?.id ?? null, hasAnonymousId: !!anonymousId }, 'Exposure: got the report');
  const subjects = [
    ...(anonymousId ? [{ subjectId: anonymousId }] : []),
    ...(viewer ? [{ userId: viewer.id }, { subjectId: userSubject(viewer.id) }] : []),
  ];
  if (!subjects.length) {
    log.debug({ experimentKey }, 'Exposure: nothing to record, no subject to attribute it to');
    return false;
  }
  return repo.recordExposure(experimentKey, subjects, new Date());
}

/** Attributes a paid order to every running experiment the buyer was exposed to before paying. Idempotent per order. */
export async function recordConversion(order: { orderId: string; userId: string; total: number }, at: Date): Promise<number> {
  const running = (await definitions()).experiments.map(e => e.key);
  log.debug({ orderId: order.orderId, running: running.length }, 'Conversion: attributing the paid order to running experiments');
  if (!running.length) return 0;
  const exposed = await repo.exposedBefore(running, order.userId, userSubject(order.userId), at);
  const firstPerExperiment = new Map(exposed.reverse().map(a => [a.experimentKey, a]));
  let recorded = 0;
  for (const a of firstPerExperiment.values()) {
    const inserted = await repo.recordConversion({
      experimentKey: a.experimentKey,
      orderId: order.orderId,
      variant: a.variant,
      subjectId: a.subjectId,
      revenue: order.total,
      convertedAt: at,
    });
    if (inserted) recorded++;
  }
  log.debug({ orderId: order.orderId, recorded }, 'Conversion: done');
  return recorded;
}

export async function results(key: string): Promise<ExperimentResults> {
  log.debug({ key }, 'Results: computing the experiment results');
  const experiment = await requireExperiment(key);
  const [visitorRows, conversionRows] = await Promise.all([repo.visitorsByVariant(key), repo.conversionsByVariant(key)]);
  const visitors = new Map(visitorRows.map(r => [r._id, r.visitors]));
  const conversions = new Map(conversionRows.map(r => [r._id, r]));

  const variants: VariantResult[] = experiment.variants.map(v => {
    const n = visitors.get(v.key) ?? 0;
    const c = conversions.get(v.key);
    const converted = Math.min(n, c?.subjects.length ?? 0);
    const revenue = c?.revenue ?? 0;
    return {
      variant: v.key,
      visitors: n,
      conversions: converted,
      conversionRate: n ? converted / n : 0,
      revenue,
      revenuePerVisitor: n ? Math.round(revenue / n) : 0,
    };
  });

  const warnings: string[] = [];
  const underpowered = variants.filter(v => v.visitors < experiment.minSamplePerVariant);
  if (underpowered.length) {
    warnings.push(
      `Below the minimum sample of ${experiment.minSamplePerVariant} visitors per variant: ${underpowered.map(v => `${v.variant} (${v.visitors})`).join(', ')}. Results are not conclusive yet.`,
    );
  }
  const total = variants.reduce((s, v) => s + v.visitors, 0);
  if (total >= SRM_MIN_VISITORS) {
    for (const v of experiment.variants) {
      const observed = (visitors.get(v.key) ?? 0) / total;
      if (Math.abs(observed - v.weight / 100) > SRM_TOLERANCE) {
        warnings.push(`Sample ratio mismatch: ${v.key} received ${(observed * 100).toFixed(1)}% of visitors but is weighted ${v.weight}%.`);
      }
    }
  }

  const [control, ...treatments] = variants;
  const comparisons: VariantComparison[] = treatments.map(t => {
    const { zScore, pValue } = twoProportionZTest(control.conversions, control.visitors, t.conversions, t.visitors);
    const absoluteLift = t.conversionRate - control.conversionRate;
    return {
      variant: t.variant,
      control: control.variant,
      absoluteLift,
      relativeLift: control.conversionRate > 0 ? absoluteLift / control.conversionRate : null,
      zScore,
      pValue,
      significant: pValue !== null && pValue < ALPHA && underpowered.length === 0,
    };
  });

  log.debug({ key, visitors: total, warnings: warnings.length }, 'Results: done');
  return { experiment: key, status: experiment.status, variants, comparisons, warnings, alpha: ALPHA };
}

export async function listFlags(): Promise<FeatureFlag[]> {
  return (await repo.allFlags('byKey')).map(toFlag);
}

export async function createFlag(input: FlagInput, actor: string): Promise<FeatureFlag> {
  log.debug({ key: input.key, actor }, 'Create flag: got the request');
  if (await repo.flagExists(input.key)) throw new ConflictError(`Flag ${input.key} already exists`);
  const flag = await repo.createFlag({ ...input, updatedBy: actor });
  await invalidate();
  return toFlag(flag);
}

export async function updateFlag(key: string, patch: FlagUpdate, actor: string): Promise<FeatureFlag> {
  log.debug({ key, actor, fields: Object.keys(patch) }, 'Update flag: got the request');
  const flag = await repo.updateFlag(key, { ...patch, updatedBy: actor });
  if (!flag) throw new NotFoundError('Flag not found');
  await invalidate();
  return toFlag(flag);
}

export async function deleteFlag(key: string): Promise<void> {
  log.debug({ key }, 'Delete flag: got the request');
  if (!(await repo.deleteFlag(key))) throw new NotFoundError('Flag not found');
  await invalidate();
}

export async function listExperiments(): Promise<Experiment[]> {
  return (await repo.allExperiments()).map(toExperiment);
}

export async function getExperiment(key: string): Promise<Experiment> {
  return toExperiment(await requireExperiment(key));
}

export async function createExperiment(input: ExperimentInput, actor: string): Promise<Experiment> {
  log.debug({ key: input.key, status: input.status, actor }, 'Create experiment: got the request');
  if (await repo.experimentExists(input.key)) throw new ConflictError(`Experiment ${input.key} already exists`);
  const experiment = await repo.createExperiment({ ...input, ...enterStatus(undefined, input.status), updatedBy: actor });
  await invalidate();
  return toExperiment(experiment);
}

export async function updateExperiment(key: string, patch: ExperimentUpdate, actor: string): Promise<Experiment> {
  log.debug({ key, actor, fields: Object.keys(patch) }, 'Update experiment: got the request');
  const current = await requireExperiment(key);
  const set: Record<string, unknown> = { ...patch, updatedBy: actor };
  if (patch.variants && current.startedAt) {
    const before = current.variants.map(v => `${v.key}:${v.weight}`).join(',');
    const after = patch.variants.map(v => `${v.key}:${v.weight}`).join(',');
    if (before !== after) {
      log.debug({ key }, 'Update experiment: refused, variants are locked once it has started');
      throw new ConflictError('Variants and weights are locked once an experiment has started');
    }
  }
  if (patch.status && patch.status !== current.status) {
    log.debug({ key, from: current.status, to: patch.status }, 'Update experiment: checking the status transition');
    Object.assign(set, enterStatus(current, patch.status));
  }
  const updated = await repo.updateExperiment(key, set);
  if (!updated) throw new NotFoundError('Experiment not found');
  await invalidate();
  return toExperiment(updated);
}

export async function deleteExperiment(key: string): Promise<void> {
  log.debug({ key }, 'Delete experiment: got the request');
  const current = await requireExperiment(key);
  if (current.status !== DELETABLE_STATUS) {
    log.debug({ key, status: current.status }, 'Delete experiment: refused, only drafts can be deleted');
    throw new ConflictError(`Only ${DELETABLE_STATUS} experiments can be deleted; complete it instead`);
  }
  await repo.deleteExperiment(key);
  await invalidate();
}

async function requireExperiment(key: string): Promise<ExperimentRecord> {
  const experiment = await repo.findExperiment(key);
  if (!experiment) throw new NotFoundError('Experiment not found');
  return experiment;
}
