import client, { type Registry } from 'prom-client';
import type { EventBus } from '../../core/events/event-bus';
import { moduleLogger } from '../../core/logger';

/*
 * Business counters on the process registry, scraped at /metrics. Order and refund counts are fed by
 * domain-event subscriptions with stable ids, so each fact is counted once even when delivery is retried.
 */

const log = moduleLogger('operations.metrics');

function createInstruments(registry: Registry) {
  const registers = [registry];
  return {
    orders: new client.Counter({ name: 'storefront_orders_total', help: 'Order lifecycle events', labelNames: ['event'], registers }),
    payments: new client.Counter({
      name: 'storefront_payments_captured_total',
      help: 'Captured payments by provider',
      labelNames: ['provider'],
      registers,
    }),
    revenue: new client.Counter({
      name: 'storefront_payments_captured_paise_total',
      help: 'Captured payment value in paise',
      labelNames: ['provider'],
      registers,
    }),
    refunds: new client.Counter({ name: 'storefront_refunds_total', help: 'Refund outcomes', labelNames: ['outcome'], registers }),
    pricingDuration: new client.Histogram({
      name: 'storefront_pricing_duration_seconds',
      help: 'Time to price a cart, by optimizer strategy',
      labelNames: ['strategy'],
      buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25],
      registers,
    }),
    agentLlmCalls: new client.Counter({
      name: 'storefront_agent_llm_calls_total',
      help: 'Model calls made by the shopping assistant',
      labelNames: ['provider', 'model', 'outcome'],
      registers,
    }),
    agentTokens: new client.Counter({
      name: 'storefront_agent_tokens_total',
      help: 'Tokens consumed by the shopping assistant',
      labelNames: ['provider', 'model', 'direction'],
      registers,
    }),
    agentCost: new client.Counter({
      name: 'storefront_agent_cost_usd_total',
      help: 'Estimated model spend of the shopping assistant in USD',
      labelNames: ['provider', 'model'],
      registers,
    }),
    agentLatency: new client.Histogram({
      name: 'storefront_agent_llm_latency_seconds',
      help: 'Latency of shopping assistant model calls',
      labelNames: ['provider'],
      buckets: [0.25, 0.5, 1, 2, 4, 8, 16, 32],
      registers,
    }),
    pricingNodes: new client.Histogram({
      name: 'storefront_pricing_optimizer_nodes',
      help: 'Branch-and-bound nodes explored per quote',
      buckets: [1, 10, 100, 1_000, 10_000, 50_000],
      registers,
    }),
  };
}

let instruments: ReturnType<typeof createInstruments> | undefined;

/** Creates the business metrics on the process registry once at startup, like `setConfig()`. */
export function setupBusinessMetrics(registry: Registry): void {
  instruments = createInstruments(registry);
}

function metrics() {
  if (!instruments) throw new Error('Business metrics not set up: call setupBusinessMetrics() at startup');
  return instruments;
}

export function registerBusinessMetricHandlers(bus: EventBus): void {
  const count = (event: string) => async () => {
    log.debug({ event }, 'Order event: counting it');
    metrics().orders.inc({ event });
  };
  bus.subscribe('OrderPlaced', 'metrics.order-placed', count('placed'));
  bus.subscribe('OrderPaid', 'metrics.order-paid', async e => {
    log.debug({ orderId: e.payload.orderId, provider: e.payload.provider }, 'OrderPaid: counting the payment and its value');
    metrics().orders.inc({ event: 'paid' });
    metrics().payments.inc({ provider: e.payload.provider });
    metrics().revenue.inc({ provider: e.payload.provider }, e.payload.total);
  });
  bus.subscribe('OrderCancelled', 'metrics.order-cancelled', count('cancelled'));
  bus.subscribe('OrderShipped', 'metrics.order-shipped', count('shipped'));
  bus.subscribe('OrderDelivered', 'metrics.order-delivered', count('delivered'));
  bus.subscribe('RefundCompleted', 'metrics.refund-completed', async () => {
    log.debug({ outcome: 'completed' }, 'Refund: counting the outcome');
    metrics().refunds.inc({ outcome: 'completed' });
  });
  bus.subscribe('RefundFailed', 'metrics.refund-failed', async () => {
    log.debug({ outcome: 'failed' }, 'Refund: counting the outcome');
    metrics().refunds.inc({ outcome: 'failed' });
  });
}

/** One model call the assistant made, as the LLM metrics record it. */
export interface LlmCallObservation {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
  outcome: 'ok' | 'error' | 'refusal';
}

export const observeLlmCall = (call: LlmCallObservation): void => {
  const { provider, model } = call;
  log.debug({ provider, model, outcome: call.outcome, latencyMs: call.latencyMs }, 'Assistant: recording a model call');
  const m = metrics();
  m.agentLlmCalls.inc({ provider, model, outcome: call.outcome });
  if (call.inputTokens) m.agentTokens.inc({ provider, model, direction: 'input' }, call.inputTokens);
  if (call.outputTokens) m.agentTokens.inc({ provider, model, direction: 'output' }, call.outputTokens);
  if (call.costUsd) m.agentCost.inc({ provider, model }, call.costUsd);
  m.agentLatency.observe({ provider }, call.latencyMs / 1000);
};

export const observeQuote = (report: { strategy: string; nodesExplored: number }, durationMs: number): void => {
  log.debug({ strategy: report.strategy, nodes: report.nodesExplored, durationMs }, 'Pricing: recording a quote');
  metrics().pricingDuration.observe({ strategy: report.strategy }, durationMs / 1000);
  metrics().pricingNodes.observe(report.nodesExplored);
};
