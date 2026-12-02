import { AGENT_ACTION_LABELS, REFUND_WINDOW_DAYS, formatINR, type AgentActionType } from '@storefront/contracts';
import { z } from 'zod';
import { moduleLogger } from '../../../core/logger';
import * as catalog from '../../catalog/catalog.service';
import * as orders from '../../orders/orders.service';
import type { ActionPayloads } from '../actions/pending-action.model';
import * as pendingActions from '../actions/pending-action.service';
import { defineTool, type AgentTool, type AnyObjectSchema, type ToolContext, type ToolResult } from './agent-tool';

const log = moduleLogger('agent.tools.actions');

const AWAITING = 'Awaiting the customer: a confirmation card is shown in the chat. Do not say it is done; ask them to confirm.';

type Propose<K extends AgentActionType> = (summary: string, payload: ActionPayloads[K]) => Promise<ToolResult>;

interface ConfirmableSpec<K extends AgentActionType, S extends AnyObjectSchema> {
  name: K;
  intent: RegExp;
  description: string;
  schema: S;
  /** Checks the request and either returns an error or calls `propose`; it never changes anything itself. */
  run(args: z.infer<S>, ctx: ToolContext, propose: Propose<K>): Promise<ToolResult>;
}

/** A write tool: widget-only, signed-in only, and every call becomes a pending action of its own type. */
function confirmableTool<K extends AgentActionType, S extends AnyObjectSchema>(spec: ConfirmableSpec<K, S>): AgentTool<S> {
  return defineTool({
    name: spec.name,
    title: AGENT_ACTION_LABELS[spec.name],
    description: spec.description,
    schema: spec.schema,
    intent: spec.intent,
    access: 'customer',
    channels: ['widget'],
    execute: (args, ctx) =>
      spec.run(args, ctx, async (summary, payload) => {
        log.debug({ type: spec.name, userId: ctx.user!.id, sessionId: ctx.sessionId }, 'Write tool: proposing the change for confirmation');
        const pendingAction = await pendingActions.propose({
          type: spec.name,
          user: ctx.user!,
          sessionId: ctx.sessionId,
          summary,
          payload,
        });
        return { status: 'awaiting_confirmation', pendingAction, note: AWAITING };
      }),
  });
}

const AddSchema = z.object({
  slug: z.string().min(1).max(120).describe('Product slug'),
  size: z.string().min(1).max(20).describe('Size exactly as listed for the product'),
  qty: z.number().int().min(1).max(10).default(1),
});

export const addToCart = confirmableTool({
  name: 'add_to_cart',
  intent: /\b(add|put|bag|cart|basket|buy|purchase|order (it|this|that|one)|i'?ll take|get me)\b/i,
  description:
    "Propose adding a product to the signed-in customer's bag. The customer must confirm it in the chat before anything changes.",
  schema: AddSchema,
  async run(args, _ctx, propose) {
    const product = await catalog.findBySlug(args.slug);
    if (!product) return { error: `No product found with slug "${args.slug}"` };
    const variant = product.sizes.find(s => s.size.toLowerCase() === args.size.toLowerCase());
    if (!variant) return { error: `Size ${args.size} is not offered. Available: ${product.sizes.map(s => s.size).join(', ')}` };
    if (variant.stock < args.qty) return { error: `Only ${variant.stock} left in size ${variant.size}` };
    return propose(`Add ${args.qty} × ${product.title} (size ${variant.size}, ${formatINR(product.price)} each) to your bag`, {
      productId: String(product._id),
      slug: product.slug,
      title: product.title,
      size: variant.size,
      qty: args.qty,
    });
  },
});

const CancelSchema = z.object({
  orderNumber: z.string().min(1).max(40).describe('Order number like SF-1234'),
  reason: z.string().max(300).optional(),
});

export const cancelOrder = confirmableTool({
  name: 'cancel_order',
  intent: /\bcancel/i,
  description:
    "Propose cancelling one of the signed-in customer's orders that has not shipped yet. The customer must confirm it in the chat.",
  schema: CancelSchema,
  async run(args, ctx, propose) {
    const order = await orders.findForCustomer(ctx.user!.id, args.orderNumber);
    if (!order) return { error: 'No order with that number on this account.' };
    if (!order.isCancellableByCustomer) return { error: `Order ${order.orderNumber} is ${order.status} and can no longer be cancelled.` };
    // Only an unpaid order is cancelled outright; a paid one is cancelled by refunding it.
    const refundNote = order.isAwaitingPayment ? '' : `, refunding ${formatINR(order.total)}`;
    return propose(`Cancel order ${order.orderNumber}${refundNote}`, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      reason: args.reason,
    });
  },
});

const RefundSchema = z.object({
  orderNumber: z.string().min(1).max(40).describe('Order number like SF-1234'),
  reason: z.string().min(3).max(300).describe("The customer's reason, in their words"),
  items: z
    .array(z.object({ slug: z.string().min(1).max(120), size: z.string().min(1).max(20), qty: z.number().int().min(1).max(20) }))
    .max(20)
    .optional()
    .describe('Specific items to return; omit to refund the whole order'),
});

export const requestRefund = confirmableTool({
  name: 'request_refund',
  intent: /\b(refund|return|money back|send (it )?back)\b/i,
  description:
    'Propose a refund for a delivered order (whole order or specific items) within the return window. The customer must confirm it in the chat.',
  schema: RefundSchema,
  async run(args, ctx, propose) {
    const order = await orders.findForCustomer(ctx.user!.id, args.orderNumber);
    if (!order) return { error: 'No order with that number on this account.' };
    const eligibility = order.returnEligibility();
    if (eligibility === 'not_delivered') {
      return {
        error: `Order ${order.orderNumber} is ${order.status}. Refunds can be requested after delivery; unshipped orders can be cancelled instead.`,
      };
    }
    if (eligibility === 'window_closed') {
      return {
        error: `Order ${order.orderNumber} was delivered more than ${REFUND_WINDOW_DAYS} days ago, so its return window has closed.`,
      };
    }
    const lines = [];
    for (const it of args.items ?? []) {
      const line = order.items.find(i => i.slug === it.slug && i.size.toLowerCase() === it.size.toLowerCase());
      if (!line) return { error: `${it.slug} (size ${it.size}) is not part of order ${order.orderNumber}` };
      lines.push({ productId: line.productId, size: line.size, qty: it.qty });
    }
    const what = lines.length
      ? `${lines.reduce((n, l) => n + l.qty, 0)} item(s) from order ${order.orderNumber}`
      : `order ${order.orderNumber}`;
    return propose(`Request a refund for ${what}`, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      reason: args.reason,
      ...(lines.length ? { lines } : {}),
    });
  },
});
