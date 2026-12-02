import { adminRoutes } from '../modules/admin/admin.routes';
import { auditTrail } from '../modules/admin/audit-trail';
import { adminAgentRoutes, agentRoutes } from '../modules/agent/agent.routes';
import { createLLMProvider, setLlmProvider } from '../modules/agent/llm/llm-provider.factory';
import type { LLMProvider } from '../modules/agent/llm/llm.types';
import { authRoutes } from '../modules/auth/auth.routes';
import { cartRoutes } from '../modules/cart/cart.routes';
import { catalogRoutes } from '../modules/catalog/catalog.routes';
import { registerCatalogCacheHandlers } from '../modules/catalog/cached-catalog';
import { registerExperimentHandlers } from '../modules/experiments/experiments.handlers';
import { adminExperimentsRoutes, adminFlagsRoutes, experimentsRoutes } from '../modules/experiments/experiments.routes';
import { adminRecommendationsRoutes, recommendationsRoutes } from '../modules/recommendations/recommendations.routes';
import { recommendationsBackground } from '../modules/recommendations/recommendations.service';
import { registerRealtimeHandlers } from '../modules/realtime/realtime.handlers';
import { REALTIME_REPLAY_BUFFER, RealtimeHub, setRealtimeHub } from '../modules/realtime/realtime.hub';
import { realtimeRoutes } from '../modules/realtime/realtime.routes';
import { importsRoutes } from '../modules/imports/imports.routes';
import { registerImportJobs } from '../modules/imports/imports.service';
import { storefrontRevalidator } from '../modules/storefront/storefront-revalidator';
import { offersRoutes, productBundlesRoutes } from '../modules/offers/offers.routes';
import { registerOffersHandlers } from '../modules/offers/offers.service';
import { apiSpec, docsUiRoutes, openApiRoutes } from '../modules/docs/docs.routes';
import { registerSearchIndexer } from '../modules/search/search-indexer';
import { createSearchEngine, setSearchEngine } from '../modules/search/search.engine';
import { abandonedCartReminder } from '../modules/notifications/abandoned-cart';
import { consoleProvider, type ShortMessage } from '../modules/notifications/channels';
import { registerNotificationHandlers } from '../modules/notifications/notification.handlers';
import { registerNotificationJobs, setNotificationChannels } from '../modules/notifications/notification.service';
import { createEmailProvider } from '../modules/notifications/providers';
import { jobsAdminRoutes } from '../modules/operations/jobs.routes';
import { registerBusinessMetricHandlers, setupBusinessMetrics } from '../modules/operations/business-metrics';
import { mcpRoutes } from '../modules/mcp/mcp.routes';
import { ordersRoutes } from '../modules/orders/orders.routes';
import { reservationExpiry } from '../modules/orders/reservation-jobs';
import { registerInventoryHandlers } from '../modules/inventory/inventory.handlers';
import { inventoryRoutes } from '../modules/inventory/inventory.routes';
import { createPaymentGateway, setPaymentGateway } from '../modules/payments/gateways/payment-gateway.factory';
import { gatewayBreaker, resilientGateway } from '../modules/payments/gateways/resilient.gateway';
import { paymentsRoutes } from '../modules/payments/payments.routes';
import { registerRefundSaga } from '../modules/payments/refund.saga';
import { registerPaymentJobs } from '../modules/payments/payments.service';
import { reviewsRoutes } from '../modules/reviews/reviews.routes';
import { registerPricingHandlers } from '../modules/pricing/pricing.handlers';
import { adminPromotionsRoutes, pricingRoutes } from '../modules/pricing/pricing.routes';
import { PromotionCache, setPromotionCache } from '../modules/pricing/promotion.cache';
import * as promotionRepository from '../modules/pricing/promotion.repository';
import { setCache } from './cache/cache';
import { setConfig, type Env } from './config/env';
import { EventBus } from './events/event-bus';
import { OutboxStore, setOutbox } from './events/outbox.store';
import { DirectDelivery, QueuedDelivery } from './outbox/delivery';
import { OutboxRelay } from './outbox/relay';
import { csrfMiddleware } from './http/csrf';
import { idempotent } from './http/idempotency/idempotency.middleware';
import { API_PREFIX } from './http/paths';
import { rateLimiter } from './http/rate-limit';
import { RouteTable } from './http/routes';
import { memoryInfrastructure, type Infrastructure } from './infrastructure';
import { Background } from './lifecycle';
import { logger } from './logger';
import { HealthMonitor, mongoCheck } from './observability/health';
import { setTransactionRunner, TransactionRunner } from './persistence/transaction';
import { setDeadLetterStore } from './queue/dead-letter.store';
import { setJobQueue } from './queue/job-queue';

export interface ContainerOverrides {
  /** The agent's model; defaults to the one configured in env. Tests pass a scripted one. */
  llm?: LLMProvider | null;
}

/**
 * The composition root: the one place the process's long-lived objects are created.
 *
 * Modules are plain functions that import each other directly. What they share at runtime (the
 * config, the outbox, the cache, the queue, the search engine, the payment gateway, the model…)
 * is created here once and stored in a holder (`setX(...)`), which modules read with `x()`, the
 * same way `mongoose.connect()` once makes every model usable. Tests build a fresh container per
 * file, which sets the holders for that file.
 */
export function buildContainer(env: Env, infra: Infrastructure = memoryInfrastructure(), overrides: ContainerOverrides = {}) {
  const { metrics, queue: jobs } = infra;

  // Shared infrastructure.
  setConfig(env);
  setJobQueue(jobs);
  setDeadLetterStore(infra.deadLetters);
  setCache(infra.cache, metrics.cacheObserver());
  const tx = new TransactionRunner();
  setTransactionRunner(tx);
  const outbox = new OutboxStore();
  setOutbox(outbox);
  setupBusinessMetrics(metrics.registry);

  // Domain events: stored in the outbox with the change that caused them, then relayed to handlers.
  const eventBus = new EventBus();
  // With a shared durable queue, each handler becomes its own job that any worker can run.
  const delivery = infra.sharedQueue ? new QueuedDelivery(outbox, eventBus, jobs, logger) : new DirectDelivery(outbox, eventBus, logger);
  const relay = new OutboxRelay(outbox, delivery, infra.pubsub, logger, { pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS });

  // Adapters and stateful objects the modules share.
  const search = createSearchEngine(env);
  setSearchEngine(search);
  setPromotionCache(new PromotionCache(promotionRepository, infra.pubsub));
  const configuredLlm = overrides.llm === undefined ? createLLMProvider(env) : null;
  setLlmProvider(configuredLlm ?? overrides.llm ?? null);
  const rawGateway = createPaymentGateway({
    keyId: env.RAZORPAY_KEY_ID,
    keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
  });
  const paymentGateway = resilientGateway(rawGateway, gatewayBreaker(`payment-gateway:${rawGateway.name}`));
  setPaymentGateway(paymentGateway);
  setRealtimeHub(new RealtimeHub(infra.pubsub, { bufferSize: REALTIME_REPLAY_BUFFER, heartbeatMs: env.REALTIME_HEARTBEAT_MS }));
  setNotificationChannels({ email: createEmailProvider(env), sms: consoleProvider<ShortMessage>('sms'), from: env.EMAIL_FROM });
  // Optional: only when the storefront's revalidation secret is configured.
  const storefront = env.STOREFRONT_REVALIDATE_SECRET ? storefrontRevalidator() : undefined;

  metrics.trackQueue(jobs).trackOutbox(outbox).trackCircuit(paymentGateway.breaker);
  if (configuredLlm) metrics.trackCircuit(configuredLlm.breaker);

  // Event handlers, jobs and schedules; they start only in a process that consumes background work.
  const background = new Background({ bus: eventBus, jobs }, [
    relay,
    wiring => registerSearchIndexer(wiring),
    ({ bus }) => registerCatalogCacheHandlers(bus),
    ({ bus }) => registerOffersHandlers(bus),
    ({ bus }) => registerBusinessMetricHandlers(bus),
    ({ bus }) => registerInventoryHandlers(bus),
    ({ bus }) => registerPricingHandlers(bus),
    ({ bus }) => registerRefundSaga(bus),
    wiring => registerPaymentJobs(wiring),
    ({ bus }) => registerExperimentHandlers(bus),
    recommendationsBackground,
    ({ bus }) => registerRealtimeHandlers(bus),
    registerImportJobs,
    storefront?.background,
    reservationExpiry,
    wiring => registerNotificationJobs(wiring),
    ({ bus }) => registerNotificationHandlers(bus),
    abandonedCartReminder,
  ]);

  const health = new HealthMonitor([
    mongoCheck,
    { name: 'queue', critical: true, check: () => jobs.ping() },
    ...(search.requiresIndexing ? [{ name: 'search', critical: false, check: () => search.ping() }] : []),
  ]);

  return { env, infra, jobs, metrics, health, tx, eventBus, relay, background };
}

export type Container = ReturnType<typeof buildContainer>;

/** Composition root for the HTTP API: the route table, with each mount's policy beside it. */
export function buildHttp(container: Container) {
  const { env, infra } = container;
  const idempotency = idempotent(infra.idempotency);

  const routes: RouteTable = new RouteTable([
    {
      path: '/auth',
      router: authRoutes(),
      rateLimits: {
        auth: ['POST /login', 'POST /register', 'POST /change-password'],
        session: ['POST /refresh', 'POST /logout', 'POST /logout-all'],
      },
    },
    { path: '/products', router: recommendationsRoutes(), rateLimits: { catalogRead: ['GET /**'] } },
    { path: '/products', router: catalogRoutes(), rateLimits: { catalogRead: ['GET /**'] } },
    { path: '/reviews', router: reviewsRoutes(), rateLimits: { catalogRead: ['GET /product/**'] } },
    { path: '/cart', router: cartRoutes() },
    {
      path: '/orders',
      router: ordersRoutes(idempotency),
      rateLimits: { checkout: ['POST /', 'POST /:id/cancel', 'POST /:id/refund'] },
    },
    {
      path: '/payments',
      router: paymentsRoutes(idempotency),
      rateLimits: { checkout: ['POST /create', 'POST /verify', 'POST /demo-confirm'] },
      unlimited: ['POST /webhook'],
      csrfExempt: ['* /webhook/**'],
      docs: { 'POST /webhook': { summary: 'Razorpay webhook (HMAC-SHA256 signed raw body)' } },
    },
    {
      path: '/agent',
      router: agentRoutes(),
      rateLimits: { agentChat: ['POST /chat', 'POST /chat/stream', 'POST /actions/:id/confirm', 'POST /actions/:id/decline'] },
    },
    {
      path: '/mcp',
      router: mcpRoutes(),
      rateLimits: { mcp: ['* /**'] },
      csrfExempt: ['* /**'],
      ownCors: true,
      docs: { 'POST /': { summary: 'Model Context Protocol endpoint (JSON-RPC over streamable HTTP)' } },
    },
    { path: '/pricing', router: pricingRoutes() },
    { path: '/pricing', router: productBundlesRoutes() },
    {
      path: '/offers',
      router: offersRoutes(),
      rateLimits: { catalogRead: ['GET /'] },
      docs: { 'GET /': { summary: 'Offers live now, with their in-stock pieces and a worked example priced by the pricing engine' } },
    },
    { path: '/experiments', router: experimentsRoutes() },
    {
      path: '/realtime',
      router: realtimeRoutes(),
      docs: {
        'GET /stream': { summary: 'Server-Sent Events stream of order and stock updates', responseContentType: 'text/event-stream' },
      },
    },
    { path: '/admin/inventory', router: inventoryRoutes() },
    { path: '/admin/promotions', router: adminPromotionsRoutes() },
    { path: '/admin/jobs', router: jobsAdminRoutes() },
    { path: '/admin/agent', router: adminAgentRoutes() },
    {
      path: '/admin/imports',
      router: importsRoutes(),
      docs: {
        'POST /': {
          summary: 'Upload a product CSV for background import',
          requestContentType: 'multipart/form-data',
          requestSchema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'] },
        },
        'GET /:id/errors.csv': { summary: 'Download the per-row error report', responseContentType: 'text/csv' },
      },
    },
    { path: '/admin/recommendations', router: adminRecommendationsRoutes() },
    { path: '/admin/flags', router: adminFlagsRoutes() },
    { path: '/admin/experiments', router: adminExperimentsRoutes() },
    { path: '/admin', router: adminRoutes() },
    { path: '/openapi.json', router: openApiRoutes(() => apiSpec(routes.mounts)), docs: false },
    { path: '/docs', router: docsUiRoutes(`${API_PREFIX}/openapi.json`), docs: false },
  ]);

  return {
    routes,
    csrf: csrfMiddleware(req => routes.csrfExempt(req)),
    rateLimit: rateLimiter(env, req => routes.rateLimitPolicies(req), infra.rateLimitStores),
    auditTrail: auditTrail(),
  };
}

export type Http = ReturnType<typeof buildHttp>;
