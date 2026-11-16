import { AdminController } from '../modules/admin/admin.controller';
import { adminRoutes } from '../modules/admin/admin.routes';
import { AdminUsersService } from '../modules/admin/admin-users.service';
import { AdminService } from '../modules/admin/admin.service';
import { AuditLogRepository } from '../modules/admin/audit-log.repository';
import { auditTrail } from '../modules/admin/audit-trail';
import { AuditService } from '../modules/admin/audit.service';
import { StaffController } from '../modules/admin/staff.controller';
import { AgentController } from '../modules/agent/agent.controller';
import { adminAgentRoutes, agentRoutes } from '../modules/agent/agent.routes';
import { AGENT_MAX_REPLY_TOKENS, AgentService } from '../modules/agent/agent.service';
import { PendingActionService } from '../modules/agent/actions/pending-action.service';
import { ContextWindow } from '../modules/agent/context/context-window';
import { createLLMProvider } from '../modules/agent/llm/llm-provider.factory';
import type { LLMProvider } from '../modules/agent/llm/llm.types';
import { ModelPricing } from '../modules/agent/llm/model-pricing';
import { buildToolRegistry } from '../modules/agent/tools';
import { AgentUsageService } from '../modules/agent/usage/agent-usage.service';
import { ConversationRepository } from '../modules/agent/conversation.repository';
import { AuthController } from '../modules/auth/auth.controller';
import { AuthGuards } from '../modules/auth/auth.guards';
import { authRoutes } from '../modules/auth/auth.routes';
import { AuthService } from '../modules/auth/auth.service';
import { LoginAttemptRepository } from '../modules/auth/login-attempt.repository';
import { LoginThrottle } from '../modules/auth/login-throttle';
import { AuthSessionRepository } from '../modules/auth/session.repository';
import { TokenService } from '../modules/auth/token.service';
import { UserRepository } from '../modules/auth/user.repository';
import { CartController } from '../modules/cart/cart.controller';
import { CartRepository } from '../modules/cart/cart.repository';
import { cartRoutes } from '../modules/cart/cart.routes';
import { CartService } from '../modules/cart/cart.service';
import { CatalogController } from '../modules/catalog/catalog.controller';
import { catalogRoutes } from '../modules/catalog/catalog.routes';
import { CachingCatalog } from '../modules/catalog/caching-catalog';
import { CatalogService } from '../modules/catalog/catalog.service';
import {
  adminExperimentsRoutes,
  adminFlagsRoutes,
  ExperimentsController,
  experimentsRoutes,
  registerExperimentHandlers,
} from '../modules/experiments/experiments.routes';
import { EXPERIMENT_DEFINITIONS_TTL_SECONDS, ExperimentsService } from '../modules/experiments/experiments.service';
import {
  adminRecommendationsRoutes,
  RecommendationsController,
  recommendationsRoutes,
} from '../modules/recommendations/recommendations.routes';
import { RecommendationRepository } from '../modules/recommendations/recommendation.model';
import { RecommendationsService } from '../modules/recommendations/recommendations.service';
import { REALTIME_REPLAY_BUFFER, RealtimeHub } from '../modules/realtime/realtime.hub';
import { RealtimeController, realtimeRoutes, registerRealtimeHandlers } from '../modules/realtime/realtime.routes';
import { ImportsController, importsRoutes } from '../modules/imports/imports.routes';
import { ImportsService } from '../modules/imports/imports.service';
import { StorefrontRevalidator } from '../modules/storefront/storefront-revalidator';
import { OffersController, offersRoutes, productBundlesRoutes } from '../modules/offers/offers.routes';
import { OffersService } from '../modules/offers/offers.service';
import { apiSpec, docsUiRoutes, openApiRoutes } from '../modules/docs/docs.routes';
import { createSearch } from '../modules/search/search.factory';
import { ProductRepository } from '../modules/catalog/product.repository';
import { McpController } from '../modules/mcp/mcp.controller';
import { AbandonedCartReminder } from '../modules/notifications/abandoned-cart';
import { ConsoleProvider, type ShortMessage } from '../modules/notifications/channels';
import { NotificationLogRepository } from '../modules/notifications/notification-log';
import { registerNotificationHandlers } from '../modules/notifications/notification.handlers';
import { NotificationDispatcher, NotificationService } from '../modules/notifications/notification.service';
import { createEmailProvider } from '../modules/notifications/providers';
import { JobsController, jobsAdminRoutes } from '../modules/operations/jobs.routes';
import { BusinessMetrics } from '../modules/operations/business-metrics';
import { JobsAdminService } from '../modules/operations/jobs.service';
import { mcpRoutes } from '../modules/mcp/mcp.routes';
import { OrderRepository } from '../modules/orders/order.repository';
import { OrdersController } from '../modules/orders/orders.controller';
import { ordersRoutes } from '../modules/orders/orders.routes';
import { OrdersService } from '../modules/orders/orders.service';
import { OrderQueries } from '../modules/orders/order-queries';
import { ReservationExpiry } from '../modules/orders/reservation-jobs';
import { PaymentsController } from '../modules/payments/payments.controller';
import { registerInventoryHandlers } from '../modules/inventory/inventory.handlers';
import { InventoryController } from '../modules/inventory/inventory.controller';
import { InventoryMovementRepository, StockReservationRepository } from '../modules/inventory/inventory.repository';
import { inventoryRoutes } from '../modules/inventory/inventory.routes';
import { StockRepository } from '../modules/inventory/stock.repository';
import { InventoryService } from '../modules/inventory/inventory.service';
import { createPaymentGateway } from '../modules/payments/gateways/payment-gateway.factory';
import { gatewayBreaker, ResilientPaymentGateway } from '../modules/payments/gateways/resilient.gateway';
import { paymentsRoutes } from '../modules/payments/payments.routes';
import { RefundSaga } from '../modules/payments/refund.saga';
import { PaymentsService } from '../modules/payments/payments.service';
import { WebhookEventRepository } from '../modules/payments/webhook-event.repository';
import { ReviewRepository } from '../modules/reviews/review.repository';
import { ReviewsController } from '../modules/reviews/reviews.controller';
import { reviewsRoutes } from '../modules/reviews/reviews.routes';
import { ReviewsService } from '../modules/reviews/reviews.service';
import { PricingController, PromotionsController } from '../modules/pricing/pricing.controller';
import { CatalogPricingSource } from '../modules/pricing/pricing.ports';
import { registerPricingHandlers } from '../modules/pricing/pricing.handlers';
import { adminPromotionsRoutes, pricingRoutes } from '../modules/pricing/pricing.routes';
import { PromotionRedemptionRepository } from '../modules/pricing/promotion-redemption.model';
import { PromotionCache } from '../modules/pricing/promotion.cache';
import { PromotionRepository } from '../modules/pricing/promotion.repository';
import { PricingService } from '../modules/pricing/pricing.service';
import { PromotionsService } from '../modules/pricing/promotions.service';
import { QuoteRepository } from '../modules/pricing/quote.model';
import type { Env } from './config/env';
import { EventBus } from './events/event-bus';
import { OutboxStore } from './events/outbox.store';
import { DirectDelivery, QueuedDelivery } from './outbox/delivery';
import { OutboxRelay } from './outbox/relay';
import { CookiePolicy } from './http/cookies';
import { CsrfProtection } from './http/csrf';
import { idempotent } from './http/idempotency/idempotency.middleware';
import { API_PREFIX } from './http/paths';
import { rateLimiter } from './http/rate-limit';
import { RouteTable } from './http/routes';
import { memoryInfrastructure, type Infrastructure } from './infrastructure';
import { Background } from './lifecycle';
import { logger } from './logger';
import { HealthMonitor, mongoCheck } from './observability/health';
import { TransactionRunner } from './persistence/transaction';

export interface ContainerOverrides {
  /** The agent's model; defaults to the one configured in env. Tests pass a scripted one. */
  llm?: LLMProvider | null;
}

/** Composition root for the domain: services, the background work they need, and readiness. */
export function buildContainer(env: Env, infra: Infrastructure = memoryInfrastructure(), overrides: ContainerOverrides = {}) {
  const { metrics, queue: jobs } = infra;

  const repositories = {
    users: new UserRepository(),
    loginAttempts: new LoginAttemptRepository(),
    authSessions: new AuthSessionRepository(),
    products: new ProductRepository(),
    reviews: new ReviewRepository(),
    carts: new CartRepository(),
    orders: new OrderRepository(),
    webhookEvents: new WebhookEventRepository(),
    conversations: new ConversationRepository(),
    inventoryMovements: new InventoryMovementRepository(),
    stock: new StockRepository(),
    stockReservations: new StockReservationRepository(),
    auditLogs: new AuditLogRepository(),
    promotions: new PromotionRepository(),
    quotes: new QuoteRepository(),
    promotionRedemptions: new PromotionRedemptionRepository(),
  };

  const tx = new TransactionRunner();
  const outbox = new OutboxStore();
  const eventBus = new EventBus();
  // With a shared durable queue, each handler becomes its own job that any worker can run.
  const delivery = infra.sharedQueue ? new QueuedDelivery(outbox, eventBus, jobs, logger) : new DirectDelivery(outbox, eventBus, logger);
  const relay = new OutboxRelay(outbox, delivery, infra.pubsub, logger, { pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS });
  const businessMetrics = new BusinessMetrics(metrics.registry);

  const tokens = new TokenService({ access: env.JWT_ACCESS_SECRET, refresh: env.JWT_REFRESH_SECRET });
  const inventory = new InventoryService(repositories.stock, repositories.inventoryMovements, repositories.stockReservations, outbox);
  const search = createSearch(env, repositories.products);
  const catalog = new CatalogService(repositories.products, inventory, tx, outbox, search.engine);
  const cachedCatalog = new CachingCatalog(catalog, infra.cache, env.CATALOG_CACHE_TTL_SECONDS, metrics.cacheObserver());
  const cart = new CartService(repositories.carts, repositories.products);
  const promotionCache = new PromotionCache(repositories.promotions, infra.pubsub, logger);
  const orderQueries = new OrderQueries();
  const pricingCatalog = new CatalogPricingSource(repositories.products);
  const pricing = new PricingService(
    pricingCatalog,
    orderQueries,
    promotionCache,
    repositories.promotions,
    repositories.quotes,
    repositories.promotionRedemptions,
    businessMetrics,
  );
  const offers = new OffersService(promotionCache, pricingCatalog, pricing, infra.cache, logger, metrics.cacheObserver());
  const orders = new OrdersService(repositories.orders, pricing, cart, inventory, outbox, relay, tx, logger, {
    reservationTtlMs: env.RESERVATION_TTL_MINUTES * 60_000,
  });
  const configuredLlm = overrides.llm === undefined ? createLLMProvider(env) : null;
  const llm = configuredLlm ?? overrides.llm ?? null;
  const reviews = new ReviewsService(repositories.reviews, catalog, orderQueries, tx);
  const agentActions = new PendingActionService(cart, orders, env.AGENT_ACTION_TTL_MINUTES * 60_000);
  const agentTools = buildToolRegistry({
    catalog,
    reviews,
    orders,
    users: repositories.users,
    pricing,
    offers,
    actions: agentActions,
  });
  const rawGateway = createPaymentGateway({
    keyId: env.RAZORPAY_KEY_ID,
    keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
  });
  const paymentGateway = new ResilientPaymentGateway(rawGateway, gatewayBreaker(`payment-gateway:${rawGateway.name}`));
  metrics.trackQueue(jobs).trackOutbox(outbox).trackCircuit(paymentGateway.breaker);
  if (configuredLlm) metrics.trackCircuit(configuredLlm.breaker);

  const refunds = new RefundSaga(orders, paymentGateway, logger);
  const payments = new PaymentsService(paymentGateway, orders, repositories.webhookEvents, refunds, jobs, logger);
  const experiments = new ExperimentsService(infra.cache, EXPERIMENT_DEFINITIONS_TTL_SECONDS, metrics.cacheObserver());
  const recommendations = new RecommendationsService(
    { products: repositories.products, orders: orderQueries, recommendations: new RecommendationRepository() },
    infra.cache,
    jobs,
    logger,
    { rebuildIntervalMs: env.RECOMMENDATIONS_REBUILD_INTERVAL_MS, lookbackDays: env.RECOMMENDATIONS_LOOKBACK_DAYS },
    metrics.cacheObserver(),
  );
  const realtime = new RealtimeHub(infra.pubsub, logger, { bufferSize: REALTIME_REPLAY_BUFFER, heartbeatMs: env.REALTIME_HEARTBEAT_MS });
  const imports = new ImportsService(catalog, jobs, logger, { maxBytes: env.IMPORT_MAX_BYTES, maxRows: env.IMPORT_MAX_ROWS });
  const storefront = env.STOREFRONT_REVALIDATE_SECRET
    ? new StorefrontRevalidator(
        { url: env.STOREFRONT_REVALIDATE_URL ?? `${env.FRONTEND_URL}/api/revalidate`, secret: env.STOREFRONT_REVALIDATE_SECRET },
        { products: repositories.products, jobs, promotions: promotionCache },
        logger,
      )
    : undefined;
  const reservations = new ReservationExpiry(orders, jobs, logger, { sweepIntervalMs: env.RESERVATION_SWEEP_INTERVAL_MS });

  const emailProvider = createEmailProvider(env, logger);
  const smsProvider = new ConsoleProvider<ShortMessage>('sms', logger);
  const notifications = new NotificationService(emailProvider, smsProvider, new NotificationLogRepository(), env.EMAIL_FROM, logger);
  const notificationDispatcher = new NotificationDispatcher(jobs, notifications);
  const abandonedCarts = new AbandonedCartReminder(
    repositories.carts,
    repositories.users,
    repositories.products,
    notificationDispatcher,
    jobs,
    logger,
    {
      idleHours: env.ABANDONED_CART_HOURS,
      scanIntervalMs: env.ABANDONED_CART_SCAN_INTERVAL_MS,
      frontendUrl: env.FRONTEND_URL,
    },
  );

  const background = new Background({ bus: eventBus, jobs }, [
    relay,
    search.indexer,
    cachedCatalog,
    offers,
    businessMetrics,
    ({ bus }) => registerInventoryHandlers(bus, { stock: repositories.stock, outbox, logger, lowStockThreshold: env.LOW_STOCK_THRESHOLD }),
    ({ bus }) => registerPricingHandlers(bus, { pricing, tx }),
    refunds,
    payments,
    ({ bus }) => registerExperimentHandlers(bus, experiments),
    recommendations,
    ({ bus }) => registerRealtimeHandlers(bus, realtime),
    imports,
    storefront,
    reservations,
    notificationDispatcher,
    ({ bus }) =>
      registerNotificationHandlers(bus, {
        users: repositories.users,
        orders: orderQueries,
        dispatcher: notificationDispatcher,
        frontendUrl: env.FRONTEND_URL,
      }),
    abandonedCarts,
  ]);

  const audit = new AuditService(repositories.auditLogs);

  const agent = new AgentService(
    llm,
    agentTools,
    repositories.conversations,
    cart,
    new ContextWindow(env.AGENT_HISTORY_TOKEN_BUDGET),
    ModelPricing.fromEnv(env.AGENT_MODEL_PRICING),
    { maxToolTurns: env.AGENT_MAX_TOOL_TURNS, maxTokens: AGENT_MAX_REPLY_TOKENS },
    businessMetrics,
  );

  const services = {
    audit,
    adminUsers: new AdminUsersService(repositories.users),
    auth: new AuthService(repositories.users, new LoginThrottle(repositories.loginAttempts), repositories.authSessions, tokens),
    catalog,
    cachedCatalog,
    search: search.engine,
    inventory,
    reviews,
    cart,
    orders,
    payments,
    paymentGateway,
    relay,
    reservations,
    agentTools,
    agentActions,
    agentUsage: new AgentUsageService(repositories.conversations),
    agent,
    admin: new AdminService(
      orderQueries,
      orders,
      repositories.users,
      repositories.carts,
      repositories.stock,
      repositories.conversations,
      env.LOW_STOCK_THRESHOLD,
    ),
    promotionCache,
    pricing,
    promotions: new PromotionsService(repositories.promotions, promotionCache, pricing, tx, outbox, logger),
    offers,
    jobsAdmin: new JobsAdminService(jobs, infra.deadLetters, outbox, relay),
    emailProvider,
    smsProvider,
    notifications,
    abandonedCarts,
    experiments,
    recommendations,
    realtime,
    imports,
  };

  const health = new HealthMonitor([
    mongoCheck,
    { name: 'queue', critical: true, check: () => jobs.ping() },
    ...(search.engine.requiresIndexing ? [{ name: 'search', critical: false, check: () => search.engine.ping() }] : []),
  ]);

  return { env, infra, jobs, metrics, health, tx, eventBus, background, repositories, services };
}

export type Container = ReturnType<typeof buildContainer>;

/** Composition root for the HTTP API: controllers and the route table, with each mount's policy beside it. */
export function buildHttp(container: Container) {
  const { env, infra, services } = container;
  const cookies = new CookiePolicy(env);
  const csrf = new CsrfProtection(env.CSRF_SECRET, cookies);
  const guards = new AuthGuards(services.auth);
  const idempotency = idempotent(infra.idempotency);

  const controllers = {
    auth: new AuthController(services.auth, cookies, csrf),
    catalog: new CatalogController(services.cachedCatalog, services.search),
    reviews: new ReviewsController(services.reviews),
    cart: new CartController(services.cart),
    orders: new OrdersController(services.orders),
    payments: new PaymentsController(services.payments, services.paymentGateway),
    agent: new AgentController(services.agent, services.agentActions, services.agentUsage),
    mcp: new McpController(services.agentTools),
    admin: new AdminController(services.admin),
    inventory: new InventoryController(services.inventory, container.repositories.inventoryMovements),
    staff: new StaffController(services.audit, services.adminUsers),
    pricing: new PricingController(services.pricing),
    promotions: new PromotionsController(services.promotions),
    offers: new OffersController(services.offers),
    jobs: new JobsController(services.jobsAdmin),
    experiments: new ExperimentsController(services.experiments),
    recommendations: new RecommendationsController(services.recommendations, container.jobs),
    realtime: new RealtimeController(services.realtime),
    imports: new ImportsController(services.imports),
  };

  const routes: RouteTable = new RouteTable([
    {
      path: '/auth',
      router: authRoutes(controllers.auth, guards),
      rateLimits: { auth: ['POST /login', 'POST /register'], session: ['POST /refresh', 'POST /logout', 'POST /logout-all'] },
    },
    { path: '/products', router: recommendationsRoutes(controllers.recommendations), rateLimits: { catalogRead: ['GET /**'] } },
    { path: '/products', router: catalogRoutes(controllers.catalog, guards), rateLimits: { catalogRead: ['GET /**'] } },
    { path: '/reviews', router: reviewsRoutes(controllers.reviews, guards), rateLimits: { catalogRead: ['GET /product/**'] } },
    { path: '/cart', router: cartRoutes(controllers.cart, guards) },
    {
      path: '/orders',
      router: ordersRoutes(controllers.orders, guards, idempotency),
      rateLimits: { checkout: ['POST /', 'POST /:id/cancel', 'POST /:id/refund'] },
    },
    {
      path: '/payments',
      router: paymentsRoutes(controllers.payments, guards, idempotency),
      rateLimits: { checkout: ['POST /create', 'POST /verify', 'POST /demo-confirm'] },
      unlimited: ['POST /webhook'],
      csrfExempt: ['* /webhook/**'],
      docs: { 'POST /webhook': { summary: 'Razorpay webhook (HMAC-SHA256 signed raw body)' } },
    },
    {
      path: '/agent',
      router: agentRoutes(controllers.agent, guards),
      rateLimits: { agentChat: ['POST /chat', 'POST /chat/stream', 'POST /actions/:id/confirm', 'POST /actions/:id/decline'] },
    },
    {
      path: '/mcp',
      router: mcpRoutes(controllers.mcp),
      rateLimits: { mcp: ['* /**'] },
      csrfExempt: ['* /**'],
      ownCors: true,
      docs: { 'POST /': { summary: 'Model Context Protocol endpoint (JSON-RPC over streamable HTTP)' } },
    },
    { path: '/pricing', router: pricingRoutes(controllers.pricing, guards) },
    { path: '/pricing', router: productBundlesRoutes(controllers.offers) },
    {
      path: '/offers',
      router: offersRoutes(controllers.offers),
      rateLimits: { catalogRead: ['GET /'] },
      docs: { 'GET /': { summary: 'Offers live now, with their in-stock pieces and a worked example priced by the pricing engine' } },
    },
    { path: '/experiments', router: experimentsRoutes(controllers.experiments, guards) },
    {
      path: '/realtime',
      router: realtimeRoutes(controllers.realtime, guards),
      docs: {
        'GET /stream': { summary: 'Server-Sent Events stream of order and stock updates', responseContentType: 'text/event-stream' },
      },
    },
    { path: '/admin/inventory', router: inventoryRoutes(controllers.inventory, guards) },
    { path: '/admin/promotions', router: adminPromotionsRoutes(controllers.promotions, guards) },
    { path: '/admin/jobs', router: jobsAdminRoutes(controllers.jobs, guards) },
    { path: '/admin/agent', router: adminAgentRoutes(controllers.agent, guards) },
    {
      path: '/admin/imports',
      router: importsRoutes(controllers.imports, guards),
      docs: {
        'POST /': {
          summary: 'Upload a product CSV for background import',
          requestContentType: 'multipart/form-data',
          requestSchema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'] },
        },
        'GET /:id/errors.csv': { summary: 'Download the per-row error report', responseContentType: 'text/csv' },
      },
    },
    { path: '/admin/recommendations', router: adminRecommendationsRoutes(controllers.recommendations, guards) },
    { path: '/admin/flags', router: adminFlagsRoutes(controllers.experiments, guards) },
    { path: '/admin/experiments', router: adminExperimentsRoutes(controllers.experiments, guards) },
    { path: '/admin', router: adminRoutes(controllers.admin, controllers.staff, guards) },
    { path: '/openapi.json', router: openApiRoutes(() => apiSpec(routes.mounts)), docs: false },
    { path: '/docs', router: docsUiRoutes(`${API_PREFIX}/openapi.json`), docs: false },
  ]);

  return {
    routes,
    controllers,
    csrf: csrf.middleware(req => routes.csrfExempt(req)),
    rateLimit: rateLimiter(env, req => routes.rateLimitPolicies(req), infra.rateLimitStores),
    auditTrail: auditTrail(services.audit),
  };
}

export type Http = ReturnType<typeof buildHttp>;
