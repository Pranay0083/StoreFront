import { paiseToRupees, STORE_TIME_ZONE, type Paise } from '@storefront/contracts';

/*
 * Display formats for figures and dates. A price as the shop prints it is contracts' `formatINR`
 * (the API's notifications and the agent print the same); these are the screen's other formats.
 */

const COUNT = new Intl.NumberFormat('en-IN');
const WHOLE_RUPEES = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const TWO_DECIMALS = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COMPACT = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });

/** A count with Indian grouping, e.g. 1,23,456. */
export const fmtCount = (n: number) => COUNT.format(n);

/** 12_400 → "12.4K", for counts where the order of magnitude is the point. */
export const fmtCompact = (n: number) => COMPACT.format(n);

export const plural = (n: number, one: string, many = `${one}s`) => `${fmtCount(n)} ${n === 1 ? one : many}`;

/** Sums and averages in whole rupees, so a column of totals keeps one number of decimals. */
export const fmtRupees = (paise: Paise) => `₹${WHOLE_RUPEES.format(Math.round(paiseToRupees(paise)))}`;

/** Money in a column: always two decimals, so the paise line up digit for digit. */
export const fmtMoney = (paise: Paise) => `₹${TWO_DECIMALS.format(paiseToRupees(paise))}`;

/** A price as a plain decimal string, e.g. 249900 → "2499.00", for structured data. */
export const fmtDecimal = (paise: Paise) => paiseToRupees(paise).toFixed(2);

/** A ratio as a percentage: 0.1234 → "12.3%". */
export const fmtPct = (ratio: number, digits = 1) => `${(ratio * 100).toFixed(digits)}%`;

/** A change as a signed percentage: 0.052 → "+5.2%", -0.01 → "−1.0%". */
export const fmtSignedPct = (ratio: number, digits = 1) =>
  `${ratio > 0 ? '+' : ratio < 0 ? '−' : ''}${Math.abs(ratio * 100).toFixed(digits)}%`;

/** Matches a calendar day (`2024-11-05`) as the API's per-day series key it. */
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar day is that day wherever it is read; a moment is read on the store's clock. */
const asDate = (d: string | Date) => (typeof d === 'string' && CALENDAR_DAY.test(d) ? new Date(`${d}T00:00:00Z`) : new Date(d));
const zoneFor = (d: string | Date) => (typeof d === 'string' && CALENDAR_DAY.test(d) ? 'UTC' : STORE_TIME_ZONE);

/** "5 Nov". */
export const fmtDay = (d: string | Date) => asDate(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: zoneFor(d) });

/** "5 Nov 2024". */
export const fmtDate = (d: string | Date) =>
  asDate(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: zoneFor(d) });

/** "5 Nov, 02:30 pm". */
export const fmtDateTime = (d: string | Date) =>
  new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: STORE_TIME_ZONE });

/** "14:32", on the 24-hour clock. */
export const fmtTime = (d: string | Date) =>
  new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: STORE_TIME_ZONE });

/** A calendar day in the store's time zone, as `YYYY-MM-DD`. */
const storeDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: STORE_TIME_ZONE });

/** "Today 14:32", "Yesterday 09:10", "3 Oct 18:05": recency in words, the time always shown. */
export function fmtWhen(d: string | Date) {
  const date = new Date(d);
  const days = Math.round((Date.parse(storeDay(new Date())) - Date.parse(storeDay(date))) / 86_400_000);
  const time = fmtTime(date);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${fmtDay(date)} ${time}`;
}

/** "4 min", "3 h", "2 days": how long ago, for queues where age is the point. */
export function fmtAge(d: string | Date) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60_000));
  if (mins < 60) return `${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** A moment as a `datetime-local` input's value, on the browser's clock as the input shows it. */
export function toDateTimeInput(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** A `datetime-local` value (read on the browser's clock) as an ISO moment. */
export const fromDateTimeInput = (value: string) => (value ? new Date(value).toISOString() : undefined);

interface SchemaIssues {
  issues: Array<{ path: (string | number)[]; message: string }>;
}

/** A schema's problems, one line each: "action.price: Expected number". `subject` names a problem with the whole value. */
export const formatIssues = (error: SchemaIssues, subject = 'input') =>
  error.issues.map(i => `${i.path.join('.') || subject}: ${i.message}`);

/** The first problem with each field, for a form to show under that field. */
export function firstIssuePerField<K extends string>(error: SchemaIssues): Partial<Record<K, string>> {
  const errors: Partial<Record<K, string>> = {};
  for (const issue of error.issues) errors[issue.path[0] as K] ??= issue.message;
  return errors;
}
