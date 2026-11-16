import type { ConditionSpec } from '@storefront/contracts';
import { buildCondition } from './condition.factory';
import { storeTime } from './conditions';
import { GUEST } from './pricing-line';

const HOUR_MS = 3_600_000;
/** How far ahead changes are looked for; a later one is found again when this horizon passes. */
export const SCHEDULE_HORIZON_MS = 8 * 24 * HOUR_MS;

export interface Scheduled {
  startsAt?: Date | null;
  endsAt?: Date | null;
  conditions?: ConditionSpec | null;
}

type DateWindowSpec = Extract<ConditionSpec, { type: 'dateWindow' }>;

const isTemporal = (spec: ConditionSpec): boolean => {
  switch (spec.type) {
    case 'dateWindow':
      return true;
    case 'all':
    case 'any':
      return spec.conditions.every(isTemporal);
    case 'not':
      return isTemporal(spec.condition);
    case 'cartContains':
    case 'minSubtotal':
    case 'customerSegment':
    case 'paymentMethod':
      return false;
  }
};

/**
 * The time parts of a condition tree at `now`. Other leaves (spend, segment, payment) depend on the
 * shopper's bag, so they count as satisfiable: a promotion is closed only if the clock alone rules it out.
 */
export function scheduleAllows(spec: ConditionSpec | null | undefined, now: Date): boolean {
  if (!spec) return true;
  switch (spec.type) {
    case 'all':
      return spec.conditions.every(c => scheduleAllows(c, now));
    case 'any':
      return spec.conditions.some(c => scheduleAllows(c, now));
    case 'not':
      return isTemporal(spec.condition) ? !scheduleAllows(spec.condition, now) : true;
    case 'dateWindow':
      return buildCondition(spec).isSatisfiedBy({ now, lines: [], merchandiseSubtotal: 0, customer: GUEST });
    case 'cartContains':
    case 'minSubtotal':
    case 'customerSegment':
    case 'paymentMethod':
      return true;
  }
}

/** Why the clock alone keeps the promotion closed at `now`: before its start, after its end, or outside a date window. */
export function closedReason(p: Scheduled, now: Date): string | undefined {
  if (p.startsAt && now < p.startsAt) return 'This offer has not started yet';
  if (p.endsAt && now >= p.endsAt) return 'This offer has expired';
  if (!scheduleAllows(p.conditions, now)) return 'This offer is not active right now';
  return undefined;
}

function windows(spec: ConditionSpec | null | undefined): DateWindowSpec[] {
  if (!spec) return [];
  switch (spec.type) {
    case 'dateWindow':
      return [spec];
    case 'all':
    case 'any':
      return spec.conditions.flatMap(windows);
    case 'not':
      return windows(spec.condition);
    case 'cartContains':
    case 'minSubtotal':
    case 'customerSegment':
    case 'paymentMethod':
      return [];
  }
}

function nextStoreHour(after: Date): number {
  const { minute, second } = storeTime(after);
  return after.getTime() - ((minute * 60 + second) * 1000 + after.getUTCMilliseconds()) + HOUR_MS;
}

/**
 * The first moment after `now` (within the horizon) at which the promotion opens or closes by the
 * clock: its start or end, a date window's edge, or the turn of a store hour inside a recurring
 * window (days of the week, hours of the day). Undefined when nothing changes in time.
 */
export function nextChangeAt(p: Scheduled, now: Date, horizonMs = SCHEDULE_HORIZON_MS): Date | undefined {
  const limit = now.getTime() + horizonMs;
  const dated = windows(p.conditions);
  const candidates = new Set<number>();
  for (const d of [p.startsAt, p.endsAt, ...dated.flatMap(w => [w.from, w.to].map(v => (v ? new Date(v) : undefined)))]) {
    if (d && d.getTime() > now.getTime() && d.getTime() <= limit) candidates.add(d.getTime());
  }
  if (dated.some(w => w.daysOfWeek || w.hours)) {
    for (let t = nextStoreHour(now); t <= limit; t += HOUR_MS) candidates.add(t);
  }
  const open = !closedReason(p, now);
  for (const t of [...candidates].sort((a, b) => a - b)) {
    if (!closedReason(p, new Date(t)) !== open) return new Date(t);
  }
  return undefined;
}
