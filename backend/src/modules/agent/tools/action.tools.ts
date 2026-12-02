import { AGENT_ACTION_LABELS, REFUND_WINDOW_DAYS, formatINR, type AgentActionType } from '@storefront/contracts';
import { z } from 'zod';
import type * as catalogService from '../../catalog/catalog.service';
import type * as ordersModule from '../../orders/orders.service';
import type { ActionPayloads } from '../actions/pending-action.model';
import type * as pendingActions from '../actions/pending-action.service';
import { AgentTool, type AnyObjectSchema, type ToolContext, type ToolResult } from './agent-tool';

// Transitional: the assistant still receives the catalog (now a function module) as a dependency.
type CatalogService = typeof catalogService;

// Transitional: the assistant's tools are still classes and receive orders (now a function module).
type OrdersService = typeof ordersModule;
type CustomerOrders = Pick<OrdersService, 'findForCustomer'>;

// Transitional: the write tools are still classes and receive pending actions (now a function module).
type PendingActionService = typeof pendingActions;

const AWAITING = 'Awaiting the customer: a confirmation card is shown in the chat. Do not say it is done; ask them to confirm.';

/** A write tool: widget-only, signed-in only, and every call becomes a pending action of its own type. */
abstract class ConfirmableTool<K extends AgentActionType, S extends AnyObjectSchema> extends AgentTool<S> {
  abstract override readonly name: K;
  abstract override readonly intent: RegExp;
  override readonly access = 'customer' as const;
  override readonly channels = ['widget'] as const;

  constructor(private readonly actions: PendingActionService) {
    super();
  }

  get title(): string {
    return AGENT_ACTION_LABELS[this.name];
  }

  protected async propose(ctx: ToolContext, summary: string, payload: ActionPayloads[K]): Promise<ToolResult> {
    const pendingAction = await this.actions.propose({ type: this.name, user: ctx.user!, sessionId: ctx.sessionId, summary, payload });
    return { status: 'awaiting_confirmation', pendingAction, note: AWAITING };
  }
}

const AddSchema = z.object({
  slug: z.string().min(1).max(120).describe('Product slug'),
  size: z.string().min(1).max(20).describe('Size exactly as listed for the product'),
  qty: z.number().int().min(1).max(10).default(1),
});

export class AddToCartTool extends ConfirmableTool<'add_to_cart', typeof AddSchema> {
  readonly name = 'add_to_cart';
  readonly intent = /\b(add|put|bag|cart|basket|buy|purchase|order (it|this|that|one)|i'?ll take|get me)\b/i;
  readonly description =
    "Propose adding a product to the signed-in customer's bag. The customer must confirm it in the chat before anything changes.";
  readonly schema = AddSchema;

  constructor(
    private readonly catalog: CatalogService,
    actions: PendingActionService,
  ) {
    super(actions);
  }

  async execute(args: z.infer<typeof AddSchema>, ctx: ToolContext): Promise<ToolResult> {
    const product = await this.catalog.findBySlug(args.slug);
    if (!product) return { error: `No product found with slug "${args.slug}"` };
    const variant = product.sizes.find(s => s.size.toLowerCase() === args.size.toLowerCase());
    if (!variant) return { error: `Size ${args.size} is not offered. Available: ${product.sizes.map(s => s.size).join(', ')}` };
    if (variant.stock < args.qty) return { error: `Only ${variant.stock} left in size ${variant.size}` };
    return this.propose(ctx, `Add ${args.qty} × ${product.title} (size ${variant.size}, ${formatINR(product.price)} each) to your bag`, {
      productId: String(product._id),
      slug: product.slug,
      title: product.title,
      size: variant.size,
      qty: args.qty,
    });
  }
}

const CancelSchema = z.object({
  orderNumber: z.string().min(1).max(40).describe('Order number like SF-1234'),
  reason: z.string().max(300).optional(),
});

export class CancelOrderTool extends ConfirmableTool<'cancel_order', typeof CancelSchema> {
  readonly name = 'cancel_order';
  readonly intent = /\bcancel/i;
  readonly description =
    "Propose cancelling one of the signed-in customer's orders that has not shipped yet. The customer must confirm it in the chat.";
  readonly schema = CancelSchema;

  constructor(
    private readonly orders: CustomerOrders,
    actions: PendingActionService,
  ) {
    super(actions);
  }

  async execute(args: z.infer<typeof CancelSchema>, ctx: ToolContext): Promise<ToolResult> {
    const order = await this.orders.findForCustomer(ctx.user!.id, args.orderNumber);
    if (!order) return { error: 'No order with that number on this account.' };
    if (!order.isCancellableByCustomer) return { error: `Order ${order.orderNumber} is ${order.status} and can no longer be cancelled.` };
    // Only an unpaid order is cancelled outright; a paid one is cancelled by refunding it.
    const refundNote = order.isAwaitingPayment ? '' : `, refunding ${formatINR(order.total)}`;
    return this.propose(ctx, `Cancel order ${order.orderNumber}${refundNote}`, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      reason: args.reason,
    });
  }
}

const RefundSchema = z.object({
  orderNumber: z.string().min(1).max(40).describe('Order number like SF-1234'),
  reason: z.string().min(3).max(300).describe("The customer's reason, in their words"),
  items: z
    .array(z.object({ slug: z.string().min(1).max(120), size: z.string().min(1).max(20), qty: z.number().int().min(1).max(20) }))
    .max(20)
    .optional()
    .describe('Specific items to return; omit to refund the whole order'),
});

export class RequestRefundTool extends ConfirmableTool<'request_refund', typeof RefundSchema> {
  readonly name = 'request_refund';
  readonly intent = /\b(refund|return|money back|send (it )?back)\b/i;
  readonly description =
    'Propose a refund for a delivered order (whole order or specific items) within the return window. The customer must confirm it in the chat.';
  readonly schema = RefundSchema;

  constructor(
    private readonly orders: CustomerOrders,
    actions: PendingActionService,
  ) {
    super(actions);
  }

  async execute(args: z.infer<typeof RefundSchema>, ctx: ToolContext): Promise<ToolResult> {
    const order = await this.orders.findForCustomer(ctx.user!.id, args.orderNumber);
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
    return this.propose(ctx, `Request a refund for ${what}`, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      reason: args.reason,
      ...(lines.length ? { lines } : {}),
    });
  }
}
