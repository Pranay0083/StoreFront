import {
  capitalise,
  formatINR,
  PAYMENT_METHOD_LABELS,
  STORE_TIME_ZONE,
  STORE_TIME_ZONE_LABEL,
  type ActionSpec,
  type ConditionSpec,
  type CustomerSegment,
  type PaymentMethod,
} from '@storefront/contracts';
import { describeTierReward } from '../pricing/domain/actions';
import { buildCondition } from '../pricing/domain/condition.factory';
import { describeSelector } from '../pricing/domain/selector';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SEGMENTS: Record<CustomerSegment, string> = {
  guest: 'At guest checkout',
  signedIn: 'When you are signed in',
  firstOrder: 'On your first order',
  returning: 'For returning customers',
};
const METHODS: Record<PaymentMethod, string> = { ...PAYMENT_METHOD_LABELS, wallet: 'a wallet' };
const storeDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: STORE_TIME_ZONE });

const joinWords = (words: readonly string[], last = 'and') =>
  words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} ${last} ${words[words.length - 1]}`;
const hour = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;

function term(spec: ConditionSpec): string[] {
  switch (spec.type) {
    case 'all':
      return spec.conditions.flatMap(term);
    case 'minSubtotal':
      return [`On orders of ${formatINR(spec.amount)} or more`];
    case 'customerSegment':
      return [SEGMENTS[spec.segment]];
    case 'paymentMethod':
      return [
        `When you pay by ${joinWords(
          spec.methods.map(m => METHODS[m]),
          'or',
        )}`,
      ];
    case 'cartContains':
      return [`With at least ${spec.minQty} of ${describeSelector(spec.selector)} in the bag`];
    case 'dateWindow': {
      const out: string[] = [];
      if (spec.daysOfWeek) out.push(`Every ${joinWords(spec.daysOfWeek.map(d => DAYS[d]))}`);
      if (spec.hours) out.push(`From ${hour(spec.hours.start)} to ${hour(spec.hours.end)} ${STORE_TIME_ZONE_LABEL}`);
      if (spec.from) out.push(`From ${storeDate.format(new Date(spec.from))}`);
      if (spec.to) out.push(`Until ${storeDate.format(new Date(spec.to))}`);
      return out;
    }
    case 'any':
    case 'not':
      return [`Requires ${buildCondition(spec).describe()}`];
  }
}

/** The conditions as short sentences a shopper can act on. */
export function offerTerms(spec: ConditionSpec | null | undefined): string[] {
  return spec ? term(spec).map(capitalise) : [];
}

/** The conditions every shopper must meet: the rule itself, or the members of a top-level `all`. */
const required = (spec: ConditionSpec | null | undefined): ConditionSpec[] =>
  !spec ? [] : spec.type === 'all' ? spec.conditions.flatMap(required) : [spec];

const requiredOfType = <T extends ConditionSpec['type']>(spec: ConditionSpec | null | undefined, type: T) =>
  required(spec).filter((c): c is Extract<ConditionSpec, { type: T }> => c.type === type);

/** The segment the offer is limited to, if a required condition names one. */
export const segmentOf = (spec: ConditionSpec | null | undefined): CustomerSegment | undefined =>
  requiredOfType(spec, 'customerSegment')[0]?.segment;

/** The first payment method a required condition asks for, so the example can be priced with it. */
export const paymentMethodOf = (spec: ConditionSpec | null | undefined): PaymentMethod | undefined =>
  requiredOfType(spec, 'paymentMethod')[0]?.methods[0];

/** The highest minimum spend a required condition sets. */
export function minSpendOf(spec: ConditionSpec | null | undefined): number | undefined {
  const amounts = requiredOfType(spec, 'minSubtotal').map(c => c.amount);
  return amounts.length ? Math.max(...amounts) : undefined;
}

/** The reward in a few words, straight from the rule. */
export function offerHeadline(action: ActionSpec): string {
  switch (action.type) {
    case 'fixedBundle':
      return `The set for ${formatINR(action.price)}`;
    case 'mixAndMatch':
      return `Any ${action.quantity} for ${formatINR(action.price)}`;
    case 'buyXGetY':
      return `Buy ${action.buyQty}, get ${action.getQty} ${action.percentOff === 100 ? 'free' : `at ${action.percentOff}% off`}`;
    case 'tiered': {
      const top = action.tiers[action.tiers.length - 1];
      const reward = describeTierReward(top);
      return action.tiers.length > 1 ? `Up to ${reward}` : `${capitalise(reward)} over ${formatINR(top.minSubtotal)}`;
    }
    case 'percentOff':
      return `${action.percent}% off`;
    case 'flatOff':
      return `${formatINR(action.amount)} off`;
    case 'freeShipping':
      return 'Free delivery';
    case 'markdown':
    case 'clearance':
      return `${action.percentOff}% off`;
  }
}

/** The percentage the rule takes off, for actions that are stated as one. */
export function percentOffOf(action: ActionSpec): number | undefined {
  switch (action.type) {
    case 'percentOff':
      return action.percent;
    case 'markdown':
    case 'clearance':
    case 'buyXGetY':
      return action.percentOff;
    case 'fixedBundle':
    case 'mixAndMatch':
    case 'tiered':
    case 'flatOff':
    case 'freeShipping':
      return undefined;
  }
}
