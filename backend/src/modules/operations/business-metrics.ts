import client, { type Registry } from 'prom-client';
import type { Wiring } from '../../core/lifecycle';
import type { AgentMetrics } from '../agent/agent.service';
import type { PricingMetrics } from '../pricing/instrumented-pricing.service';

/**
 * Business counters on the process registry. Order and refund counts are fed by domain-event
 * subscriptions with stable ids, so each fact is counted once even when delivery is retried.
 */
export class BusinessMetrics implements PricingMetrics, AgentMetrics {
  private readonly orders: client.Counter;
  private readonly payments: client.Counter;
  private readonly revenue: client.Counter;
  private readonly refunds: client.Counter;
  private readonly pricingDuration: client.Histogram;
  private readonly pricingNodes: client.Histogram;
  private readonly agentLlmCalls: client.Counter;
  private readonly agentTokens: client.Counter;
  private readonly agentCost: client.Counter;
  private readonly agentLatency: client.Histogram;

  constructor(registry: Registry) {
    const registers = [registry];
    this.orders = new client.Counter({ name: 'storefront_orders_total', help: 'Order lifecycle events', labelNames: ['event'], registers });
    this.payments = new client.Counter({
      name: 'storefront_payments_captured_total',
      help: 'Captured payments by provider',
      labelNames: ['provider'],
      registers,
    });
    this.revenue = new client.Counter({
      name: 'storefront_payments_captured_paise_total',
      help: 'Captured payment value in paise',
      labelNames: ['provider'],
      registers,
    });
    this.refunds = new client.Counter({ name: 'storefront_refunds_total', help: 'Refund outcomes', labelNames: ['outcome'], registers });
    this.pricingDuration = new client.Histogram({
      name: 'storefront_pricing_duration_seconds',
      help: 'Time to price a cart, by optimizer strategy',
      labelNames: ['strategy'],
      buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25],
      registers,
    });
    this.agentLlmCalls = new client.Counter({
      name: 'storefront_agent_llm_calls_total',
      help: 'Model calls made by the shopping assistant',
      labelNames: ['provider', 'model', 'outcome'],
      registers,
    });
    this.agentTokens = new client.Counter({
      name: 'storefront_agent_tokens_total',
      help: 'Tokens consumed by the shopping assistant',
      labelNames: ['provider', 'model', 'direction'],
      registers,
    });
    this.agentCost = new client.Counter({
      name: 'storefront_agent_cost_usd_total',
      help: 'Estimated model spend of the shopping assistant in USD',
      labelNames: ['provider', 'model'],
      registers,
    });
    this.agentLatency = new client.Histogram({
      name: 'storefront_agent_llm_latency_seconds',
      help: 'Latency of shopping assistant model calls',
      labelNames: ['provider'],
      buckets: [0.25, 0.5, 1, 2, 4, 8, 16, 32],
      registers,
    });
    this.pricingNodes = new client.Histogram({
      name: 'storefront_pricing_optimizer_nodes',
      help: 'Branch-and-bound nodes explored per quote',
      buckets: [1, 10, 100, 1_000, 10_000, 50_000],
      registers,
    });
  }

  register({ bus }: Wiring): void {
    bus.subscribe('OrderPlaced', 'metrics.order-placed', async () => void this.orders.inc({ event: 'placed' }));
    bus.subscribe('OrderPaid', 'metrics.order-paid', async e => {
      this.orders.inc({ event: 'paid' });
      this.payments.inc({ provider: e.payload.provider });
      this.revenue.inc({ provider: e.payload.provider }, e.payload.total);
    });
    bus.subscribe('OrderCancelled', 'metrics.order-cancelled', async () => void this.orders.inc({ event: 'cancelled' }));
    bus.subscribe('OrderShipped', 'metrics.order-shipped', async () => void this.orders.inc({ event: 'shipped' }));
    bus.subscribe('OrderDelivered', 'metrics.order-delivered', async () => void this.orders.inc({ event: 'delivered' }));
    bus.subscribe('RefundCompleted', 'metrics.refund-completed', async () => void this.refunds.inc({ outcome: 'completed' }));
    bus.subscribe('RefundFailed', 'metrics.refund-failed', async () => void this.refunds.inc({ outcome: 'failed' }));
  }

  observeLlmCall(call: Parameters<AgentMetrics['observeLlmCall']>[0]): void {
    const { provider, model } = call;
    this.agentLlmCalls.inc({ provider, model, outcome: call.outcome });
    if (call.inputTokens) this.agentTokens.inc({ provider, model, direction: 'input' }, call.inputTokens);
    if (call.outputTokens) this.agentTokens.inc({ provider, model, direction: 'output' }, call.outputTokens);
    if (call.costUsd) this.agentCost.inc({ provider, model }, call.costUsd);
    this.agentLatency.observe({ provider }, call.latencyMs / 1000);
  }

  observeQuote(report: { strategy: string; nodesExplored: number }, durationMs: number): void {
    this.pricingDuration.observe({ strategy: report.strategy }, durationMs / 1000);
    this.pricingNodes.observe(report.nodesExplored);
  }
}
