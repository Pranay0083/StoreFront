import type { Paise } from './money';

/** The back-office dashboard's figures. */
export interface DashboardStats {
  revenue: Paise;
  paidOrders: number;
  avgOrderValue: Paise;
  totalOrders: number;
  customers: number;
  /** Paid orders the warehouse still has to ship. */
  pendingOrders: number;
}

export interface DayRevenue {
  /** `YYYY-MM-DD`. */
  date: string;
  revenue: Paise;
  orders: number;
}

export interface FunnelStage {
  stage: string;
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
