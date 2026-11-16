import type { PillTone } from '@/components/admin/ledger';
import type { PromotionActivation, PromotionStatus } from '@storefront/contracts';

export const STATUS: Record<PromotionStatus, { label: string; tone: PillTone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  active: { label: 'Live', tone: 'positive' },
  paused: { label: 'Paused', tone: 'warning' },
  archived: { label: 'Archived', tone: 'neutral' },
};

export const ACTIVATION_LABEL: Record<PromotionActivation, string> = {
  auto: 'Automatically',
  code: 'With a promo code',
};
