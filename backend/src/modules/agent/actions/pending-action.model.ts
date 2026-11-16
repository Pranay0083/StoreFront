import {
  AGENT_ACTION_STATUSES,
  AGENT_ACTION_TYPES,
  type AgentActionStatus,
  type AgentActionType,
  type PendingActionView,
} from '@storefront/contracts';
import mongoose, { Schema, type Types } from 'mongoose';

export interface AddToCartPayload {
  productId: string;
  slug: string;
  title: string;
  size: string;
  qty: number;
}

export interface OrderActionPayload {
  orderId: string;
  orderNumber: string;
  reason?: string;
  lines?: Array<{ productId: string; size: string; qty: number }>;
}

export interface ActionPayloads {
  add_to_cart: AddToCartPayload;
  cancel_order: OrderActionPayload;
  request_refund: OrderActionPayload;
}

export interface PendingActionRecord {
  _id: Types.ObjectId;
  type: AgentActionType;
  userId: Types.ObjectId;
  sessionId?: string;
  summary: string;
  payload: ActionPayloads[AgentActionType];
  status: AgentActionStatus;
  result?: Record<string, unknown>;
  error?: string;
  expiresAt: Date;
  /** Records are kept a while for the audit trail, then removed by a TTL index. */
  purgeAt: Date;
  resolvedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** A pending record past its expiry reads as expired; nothing rewrites it when the clock runs out. */
export const currentStatus = (a: Pick<PendingActionRecord, 'status' | 'expiresAt'>): AgentActionStatus =>
  a.status === 'pending' && a.expiresAt.getTime() <= Date.now() ? 'expired' : a.status;

export const toView = (a: PendingActionRecord): PendingActionView =>
  ({
    id: String(a._id),
    type: a.type,
    summary: a.summary,
    status: currentStatus(a),
    expiresAt: a.expiresAt.toISOString(),
    ...(a.result ? { result: a.result } : {}),
    ...(a.error ? { error: a.error } : {}),
  }) as PendingActionView;

const pendingActionSchema = new Schema<PendingActionRecord>(
  {
    type: { type: String, enum: AGENT_ACTION_TYPES, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    sessionId: String,
    summary: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: AGENT_ACTION_STATUSES, default: 'pending' },
    result: Schema.Types.Mixed,
    error: String,
    expiresAt: { type: Date, required: true },
    purgeAt: { type: Date, required: true },
    resolvedAt: Date,
  },
  { timestamps: true, minimize: false },
);

pendingActionSchema.index({ userId: 1, status: 1, createdAt: -1 });
pendingActionSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const PendingActionModel = mongoose.model<PendingActionRecord>('AgentPendingAction', pendingActionSchema, 'agent_pending_actions');

/** Current status of each action, by id; ids whose record was purged are missing. */
export async function actionStatuses(ids: string[]): Promise<Map<string, AgentActionStatus>> {
  if (!ids.length) return new Map();
  const rows = await PendingActionModel.find({ _id: { $in: ids } }, { status: 1, expiresAt: 1 }).lean<PendingActionRecord[]>();
  return new Map(rows.map(r => [String(r._id), currentStatus(r)]));
}
