import type { Paise } from './money';

/** The back-office dashboard's figures. */
export interface DashboardStats {
  revenue: Paise;
  paidOrders: number;
  avgOrderValue: Paise;
  totalOrders: number;
  customers: number;
  /** Paid orders still waiting to be packed. */
  toPack: number;
  /** When the longest-waiting of those was paid (ISO). */
  oldestToPackSince?: string;
}

export interface DayRevenue {
  /** `YYYY-MM-DD`. */
  date: string;
  revenue: Paise;
  orders: number;
}

/** The dashboard funnel, in order: carts started, orders placed, orders ever paid, delivered. */
export const FUNNEL_STAGES = ['carts', 'placed', 'paid', 'delivered'] as const;
export type FunnelStageId = (typeof FUNNEL_STAGES)[number];

export interface FunnelStage {
  stage: FunnelStageId;
  count: number;
}

export interface TopProduct {
  _id: string;
  title: string;
  image?: string;
  units: number;
  revenue: Paise;
}

/** One size of a product that is running out. */
export interface LowStockRow {
  _id: string;
  title: string;
  slug: string;
  image?: string;
  size: string;
  stock: number;
}
