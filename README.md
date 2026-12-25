# StoreFront

A full-stack online shop with an admin dashboard, a promotion engine and an AI shopping assistant.

![Browsing the catalogue, adding to the cart, checking out with the demo gateway and asking the assistant a question](docs/media/demo.gif)

## Quick start

With Docker running:

```bash
docker compose up --build
```

Open http://localhost:3000. No `.env` file is needed: Compose supplies local defaults, seeds the demo
catalog on first start and uses the built-in demo payment gateway. The assistant needs an LLM key (see
[Running locally](#running-locally)). Stop it with `docker compose down` (add `-v` to wipe the data).

## What's inside

A Next.js 15 storefront and admin, a TypeScript modular-monolith API, and a background worker. Behind
the shop sits a data-driven **promotion engine** that uses branch-and-bound search to find the cheapest
valid combination of overlapping offers. Checkout is **concurrency-safe**: under a 300-buyer race for
the last 50 units it sold exactly 50. Every side effect leaves through a **transactional outbox**,
refunds run as a **saga with compensation**, and an **AI shopping assistant** acts on the store through
tools, with customer confirmation before any write. Redis, Meilisearch and the observability stack are
optional; without them the same code runs on in-memory implementations.

**Demo accounts:**
- Customer: `customer@storefront.dev` / `Customer@123`
- Admin: `admin@storefront.dev` / whatever you set as `ADMIN_PASSWORD`. Docker Compose defaults it to `Admin@12345`; without it the admin account is not created.

## Highlights

- **Promotion engine as data.** Fixed bundles, mix-and-match, buy-X-get-Y, spend tiers, percent/flat
  codes, free shipping, flash sales and stock-age clearance are stored as versioned JSON rules. The engine:
  - builds conditions with Composite/Specification and actions with Strategy
  - packs bundles optimally with branch-and-bound
  - allocates every discount to lines to the paisa
  - explains its choices and suggests near misses ("add one more tee to save ₹300")
- **Checkout you can race.** The client gets a verified price quote, then stock is reserved inside a
  MongoDB transaction with an expiring reservation and an append-only inventory ledger. Promotion usage is
  counted atomically and `Idempotency-Key` replays are safe.
- **Payments and refunds.**
  - A `PaymentGateway` strategy (Razorpay or demo) wrapped in retry and a circuit breaker.
  - HMAC-verified webhooks, deduplicated and processed by a job.
  - Atomic, idempotent payment confirmation that wins the verify-vs-webhook race.
  - A refund saga with per-line partial refunds and compensation.
- **Event-driven platform.**
  - Typed domain events written to a transactional outbox and relayed through BullMQ, with retries and a dead-letter queue.
  - A separate worker process.
  - Notifications and abandoned-cart reminders.
  - Cache invalidation, search indexing and storefront revalidation, all driven by those events.
- **AI assistant (Aria).**
  - Tools are Command objects in one registry that also generates the MCP server.
  - Groq and Claude adapters behind an `LLMProvider` interface.
  - Streaming over SSE.
  - Prompt-injection defences, with confirm-before-write actions.
  - Token cost tracking.
  - A 34-scenario eval suite that confirms actions end to end and checks the database, run against several models ([agent evals](docs/agent-evals.md)).
- **Growth and back office.**
  - Frequently-bought-together recommendations mined with association rules.
  - Live order and stock updates over SSE.
  - CSV bulk import.
  - A promotion rule builder and simulator.
  - An operations console for dead letters and stock reconciliation.
  - A generated OpenAPI 3.1 reference.
- **Security.**
  - Rotating refresh-token families with reuse detection.
  - IP+email login throttling.
  - Permission-based RBAC with an audit log.
  - A server-side cart trust boundary.
  - CodeQL and Dependabot in CI.
- **Storefront.**
  - Server Components with ISR, refreshed by event-driven tag revalidation.
  - JSON-LD and sitemaps.
  - TanStack Query, invalidated by realtime events.
  - Lighthouse 99–100 on desktop.

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 15 (App Router, Server Components, ISR), React 19, TypeScript, Tailwind, Radix/shadcn UI, TanStack Query |
| API | Node.js, Express 5, strict TypeScript, zod (validation, env, OpenAPI via `zod-to-openapi`) |
| Shared contracts | `@storefront/contracts`: zod schemas, DTO types, order transitions, RBAC map, paise money helpers |
| Data | MongoDB 7 (replica set, multi-document transactions), Mongoose, versioned migrations |
| Jobs and messaging | BullMQ on Redis 7 (optional), transactional outbox, Redis pub/sub |
| Search | Meilisearch 1.15 (optional) or MongoDB text search |
| Payments | Razorpay (cards, UPI, netbanking) or a built-in demo gateway |
| AI | Anthropic Claude or Groq through `LLMProvider`; Model Context Protocol server |
| Observability | pino with request ids, Prometheus (`prom-client`), OpenTelemetry tracing, Jaeger |
| Testing | Vitest, Supertest, mongodb-memory-server, fast-check, Playwright, Lighthouse CI |
| Delivery | npm workspaces, Docker multi-stage non-root images, Docker Compose, GitHub Actions, Render blueprint |

## Running locally

### Everything in Docker

```bash
cp .env.example .env            # optional: Razorpay, LLM and e-mail keys; defaults work without it
docker compose up --build       # web :3000 · api :4001 · worker · mongo (replica set) · redis · meilisearch
docker compose --profile observability up --build   # adds Jaeger :16686
```

Open http://localhost:3000. The API applies migrations and seeds the demo catalog (60 products, 110
historical orders and 15 overlapping promotions) on first start.

### Local development without Redis

MongoDB has to run as a replica set, because checkout uses transactions. Redis and Meilisearch are
optional: without them the API runs jobs in-process and searches with MongoDB.

```bash
docker run -d --name sf-mongo -p 27017:27017 mongo:7 --replSet rs0
docker exec sf-mongo mongosh --quiet --eval 'rs.initiate()'

npm install
cp .env.example backend/.env    # set MONGO_URL=mongodb://localhost:27017/?replicaSet=rs0, JWT_* secrets, ADMIN_PASSWORD
echo 'NEXT_PUBLIC_API_URL=http://localhost:4001' > frontend/.env.local
npm run dev:api                 # migrate + seed, then the API on :4001
npm run dev:web                 # Next.js on :3000
```

For a stack with no database to install, `npm run e2e:api -w backend` boots the API on an in-memory
replica set with the demo seed on :4801. That's the server the Playwright suite uses.

### Demo accounts and `ADMIN_PASSWORD`

There is no default admin password in code. The seed creates `ADMIN_EMAIL` (default
`admin@storefront.dev`) only when `ADMIN_PASSWORD` (at least 8 characters) is set. On every later
start the admin's password is rotated to match the variable if it changed, and without the variable
the admin seed is skipped and nothing is touched. The demo customer `customer@storefront.dev` / `Customer@123`
and four demo buyers are seeded with the catalog. Set `SEED_DEMO_DATA=false` to skip demo data entirely.

## Architecture

The diagrams follow the [C4 model](https://c4model.com). [docs/architecture.md](docs/architecture.md)
covers module boundaries, the consistency model, the optimizer and failure modes, and
[docs/adr/](docs/adr/README.md) records the key decisions.

### System context

```mermaid
flowchart LR
  shopper([Shopper])
  staff([Staff: admin, fulfilment,<br/>catalog, support])
  aiClient([AI client<br/>Claude Desktop, Cursor])
  sf[[StoreFront]]
  razorpay[(Razorpay)]
  llm[(LLM provider<br/>Claude or Groq)]
  mail[(E-mail<br/>Resend or SMTP)]

  shopper -- browses, buys, chats --> sf
  staff -- manages catalog, orders, promotions --> sf
  aiClient -- MCP over HTTP --> sf
  sf -- orders, refunds --> razorpay
  razorpay -- signed webhooks --> sf
  sf -- chat completions with tools --> llm
  sf -- order and cart e-mails --> mail
```

### Containers

```mermaid
flowchart TB
  browser([Browser])
  subgraph StoreFront
    web["web<br/>Next.js 15 · :3000<br/>RSC + ISR storefront, admin"]
    api["api<br/>Express 5 · :4001<br/>REST /api/v1, SSE, MCP"]
    worker["worker<br/>src/worker.ts · :4002 probes<br/>outbox relay, queues, schedules"]
    mongo[("MongoDB 7<br/>replica set")]
    redis[("Redis 7<br/>BullMQ, cache, pub/sub,<br/>rate limits, idempotency")]
    meili[("Meilisearch<br/>optional")]
  end
  subgraph Observability["Observability (compose profile)"]
    jaeger[(Jaeger)]
  end

  browser --> web
  browser -- "fetch + SSE (cookies)" --> api
  web -- "server-side fetch (tagged cache)" --> api
  api -- "POST /api/revalidate" --> web
  api --> mongo
  worker --> mongo
  api <--> redis
  worker <--> redis
  api --> meili
  worker --> meili
  api -. OTLP .-> jaeger
  worker -. OTLP .-> jaeger
```

Without `REDIS_URL` the api container runs the worker's jobs itself (`JOBS_IN_PROCESS=auto`).

### Backend components

Each module in `backend/src/modules/<name>` is routes → controller → service → repository, each a plain
module of exported functions that imports the next one directly. The objects the process shares at
runtime (config, outbox, job queue, cache, search engine, payment gateway, model, realtime hub…) are
created once in the composition root (`backend/src/core/container.ts`) and stored in holders that
modules read (`config()`, `outbox()`, `jobQueue()`…). Infrastructure is chosen in
`backend/src/core/infrastructure.ts`. Classes remain only where something carries state or identity:
error types (matched with `instanceof`), the `Order` aggregate, the pricing rule objects and `PricingState`, `PromotionCache`, `RealtimeHub`, `CircuitBreaker`, `ProductQueryBuilder`, and core infrastructure such as the job queues, caches, `OutboxStore` and `TransactionRunner`.

```mermaid
flowchart LR
  subgraph Edge
    http["core/http<br/>validate, rate limits,<br/>idempotency, error handler"]
    auth[auth<br/>tokens, sessions, guards]
  end
  subgraph Commerce
    catalog[catalog<br/>products, query builder,<br/>caching decorator]
    cart[cart]
    pricing[pricing<br/>promotion engine,<br/>quotes, redemptions]
    offers[offers<br/>live-offer read model,<br/>worked examples]
    orders[orders<br/>aggregate, reservations]
    inventory[inventory<br/>ledger, reconcile]
    payments[payments<br/>gateways, webhooks,<br/>refund saga]
    reviews[reviews]
  end
  subgraph Engagement
    agent[agent<br/>tool registry, LLM adapters]
    mcp[mcp]
    recs[recommendations]
    realtime[realtime<br/>SSE hub]
    notifications[notifications]
  end
  subgraph Operations
    admin[admin<br/>dashboards, audit, staff]
    imports[imports<br/>CSV job]
    ops[operations<br/>dead letters]
    search[search<br/>Meili or Mongo]
    storefront[storefront<br/>ISR revalidator]
  end
  core[("core/events · queue · cache · persistence<br/>event bus, outbox, jobs, transactions")]

  http --> auth
  orders --> pricing & cart & inventory
  payments --> orders & inventory
  catalog --> inventory & search
  pricing -. reads products via its own port .-> catalog
  offers --> pricing
  reviews --> orders
  agent --> catalog & pricing & orders & cart
  mcp --> agent
  imports --> catalog
  admin --> orders & catalog
  orders & payments & catalog & inventory -- append events --> core
  core -- deliver --> notifications & realtime & recs & search & storefront & pricing & inventory & payments & catalog & offers
  ops --> core
```

Modules call each other by importing the functions they need, and react to each other through
domain events: the refund saga, cache and search invalidation, notifications,
promotion releases, realtime fan-out and storefront revalidation are all event handlers. Only the
composition root picks concrete adapters (Redis or memory, Razorpay or demo, Anthropic or Groq).

## Key flows

### Quote → checkout → payment

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant P as Pricing engine
  participant DB as MongoDB (transaction)
  participant R as Razorpay
  participant W as worker

  B->>API: POST /pricing/quote {items, codes}
  API->>P: price(cart) (markdowns → bundles → cart → codes → shipping)
  P-->>API: breakdown + quoteId (10 min, content hash)
  B->>API: POST /orders {items, quoteId} + Idempotency-Key
  API->>API: per-variant KeyedMutex, sold-out fast fail
  API->>DB: begin
  API->>P: verifyQuote re-prices (410 expired / 409 PRICE_CHANGED)
  API->>DB: first write: stock -= qty where stock >= qty (+ RESERVE ledger row)
  API->>DB: redeem promotions where usedCount < usageLimit
  API->>DB: insert order (created) + reservation (expiresAt) + outbox OrderPlaced
  API->>DB: commit
  API-->>B: 201 order
  B->>R: pay (Razorpay checkout)
  par client verify
    B->>API: POST /payments/verify (signature)
  and provider webhook
    R->>API: payment.captured (HMAC)
    API->>API: dedupe eventId, 200 accepted
    API->>W: job payments.process-webhook
  end
  Note over API,W: both paths call confirmPayment: one transaction moves the reservation active → committed<br/>(SALE rows) and saves the aggregate with an optimistic version check. The loser conflicts, retries,<br/>sees paid and returns alreadyProcessed, so exactly one OrderPaid is written
  W->>DB: outbox relay → OrderPaid handlers (e-mail, recommendations, cache)
```

### Refund saga

```mermaid
sequenceDiagram
  autonumber
  participant C as Customer or staff
  participant API as api
  participant DB as MongoDB
  participant S as refund.saga.ts (outbox handler)
  participant G as PaymentGateway

  C->>API: POST /orders/:id/refund {reason, lines?}
  API->>DB: order → refund_requested, refunds[] += requested, outbox RefundRequested
  DB-->>S: RefundRequested (at least once)
  S->>DB: claim refund (requested → processing)
  S->>G: refund(amount = lines' allocated paid share)
  alt settled (sync or refund.processed webhook)
    S->>DB: complete refund + RELEASE/RETURN ledger rows in one transaction
    S->>DB: order → partially_refunded or refunded, outbox RefundCompleted
  else permanent failure or refund.failed
    S->>DB: compensate: order back to its previous status, outbox RefundFailed
  else transient error
    S->>DB: release the claim, the outbox retries with backoff
  end
```

The full lifecycle diagram and every consistency guarantee, each with the test that proves it, are in
[docs/orders-and-payments.md](docs/orders-and-payments.md).

## Design patterns in the code

| Pattern | Where | Why |
|---|---|---|
| Composition root + holders | `backend/src/core/container.ts`, `core/infrastructure.ts` | One place creates the concrete adapters (Redis or memory, Razorpay or demo) and stores them in holders modules read (`config()`, `outbox()`, `jobQueue()`…) |
| Repository | `modules/*/*.repository.ts`, e.g. `orders/order.repository.ts` | Services never touch Mongoose; every query is logged before and after at debug level |
| Aggregate + state machine | `orders/order.aggregate.ts`, `packages/contracts/src/orders.ts` | Order invariants and the audited transition table in one place |
| Strategy | `payments/gateways/payment-gateway.ts` (Razorpay, demo), `search/search.provider.ts`, `notifications/providers.ts`, `pricing/domain/actions.ts` | Swappable providers and discount types |
| Factory | `payments/gateways/payment-gateway.factory.ts`, `agent/llm/llm-provider.factory.ts`, `search/search.engine.ts` | Choose the implementation from config |
| Adapter | `agent/llm/anthropic.provider.ts`, `agent/llm/groq.provider.ts` | Normalise two vendor tool-calling and streaming APIs |
| Decorator | `catalog/cached-catalog.ts`, `payments/gateways/resilient.gateway.ts`, `agent/llm/resilient.provider.ts` | Caching, retry, circuit breaking and metrics without touching core logic |
| Specification + Composite | `pricing/domain/conditions.ts` (`AllOf`, `AnyOf`, `Not`, `CartContains`, …) | Promotion eligibility rules that nest |
| Interpreter | `pricing/domain/condition.factory.ts`, `pricing/domain/action.factory.ts` | Turn stored JSON rules into objects |
| Pipeline | `pricing/domain/stages.ts` (`markdownStage` → `bundleStage` → `cartDiscountStage` → `shippingStage`, run in order by `runStages`) | An ordered pricing pipeline of plain stage functions |
| Builder | `catalog/product-query.builder.ts` | One query builder shared by the catalog, the agent and MCP |
| Observer | `core/events/event-bus.ts` | Modules react to domain events without knowing each other |
| Transactional outbox | `core/events/outbox.store.ts`, `core/outbox/relay.ts`, `core/outbox/delivery.ts` | Events commit with the state change and are delivered at least once |
| Saga with compensation | `payments/refund.saga.ts` | Refunds across our database and the payment provider |
| Command + registry | `agent/tools/agent-tool.ts`, `agent/tools/tool-registry.ts` | Each AI tool is a validated, permissioned command; MCP is generated from the registry |
| Circuit breaker + retry | `core/resilience/circuit-breaker.ts`, `core/resilience/retry.ts` | Fail fast when a dependency is down; back off with jitter |
| Unit of work | `core/persistence/transaction.ts` (`TransactionRunner`) | Transactions with jittered retry on write conflicts |
| Ports and adapters | `pricing/pricing-catalog.ts` | The pricing domain has no Mongo dependency, so it is property-testable |

Paths are relative to `backend/src/` unless they start with `packages/`.

## Headline numbers

All measured on one M2 laptop with pinned container limits. Read them as relative, not as production
capacity. Methodology is in [docs/performance.md](docs/performance.md).

- **Hot-SKU race:** 300 buyers for 50 units → exactly 50 sold, stock never negative, 0 ledger
  mismatches. Checkout p95 went from 36.5 s to **2.3 s** and transaction aborts from about 13,300 to **0**
  after adding jittered retry, a fail-fast check and per-variant queueing.
- **Browse:** **1,761 req/s at 7.3 ms p95** (1k products, 98.9% cache hit ratio) and 939 req/s at 10.6 ms
  p95 on 20k products, where the API used to run out of memory before the recommendations fix.
- **Pricing quotes:** 398 req/s at 60 ms p95 (171 ms before reusing `Intl.NumberFormat`); engine p50 0.8 ms.
- **Webhook burst:** 6,002 deliveries, half of them racing duplicate pairs → 150 accepted, 5,852 ignored
  as duplicates, every order paid exactly once, p95 3.1 ms.
- **Soak:** 20 minutes, 236k requests, 0 errors, p95 9.7 ms, flat memory.
- **Optimizer benchmark** (30 overlapping promotions): proven optimal on 20-unit carts with p95 14 ms;
  on 50-unit carts it stops at the node budget and returns the best plan found, never worse than greedy.
- **Lighthouse (desktop):** performance 99–100, accessibility, best practices and SEO 100.

## Testing

| Layer | What | Run |
|---|---|---|
| Unit | Domain classes, conditions and actions, allocation, state machine, resilience, cache, bucketing and z-test math, agent safety | `npm test` |
| Integration | Every HTTP module via Supertest against an in-memory MongoDB replica set (real transactions) | `npm test` |
| Property-based | fast-check: the optimizer equals brute force on random carts, is never worse than greedy, and allocations sum exactly | `npm test -w backend` |
| Concurrency | 50 parallel checkouts for 1 unit, verify vs webhook races, 20 checkouts on a 5-use promotion | `npm test -w backend` |
| Real infrastructure | BullMQ, Redis stores, pub/sub and Meilisearch against containers (skipped cleanly without them) | `TEST_REDIS_URL=… TEST_MEILI_URL=… npm test -w backend` |
| Agent evals | 34 scenarios (multi-turn, confirmed actions, safety) graded on tool use, outcome, grounding and database state; scripted references and negative controls in CI, live runs across models ([scorecard](docs/evals/scorecard.md)) | `npm test`, `npm run eval:agent -w backend` |
| End-to-end | Playwright in Chromium: bundle offer → cart discount → demo pay → live order update; promo rejection; admin simulator | `npm run e2e:build -w frontend && npm run e2e -w frontend` |
| Lighthouse CI | Budgets on the home and product pages | `npm run lhci -w frontend` |
| Contract drift | The committed OpenAPI spec must match the routes | `npm run openapi:check -w backend` |

CI (`.github/workflows/ci.yml`) runs:
- format, lint and typecheck
- the test suite twice: in memory, and against Redis and Meilisearch service containers
- an API and worker boot smoke test
- Playwright and Lighthouse
- both Docker image builds

CodeQL runs separately.

## Project layout

```
backend/                 @storefront/api
  src/app.ts             Express app built from a container (tests build their own)
  src/server.ts          API process · src/worker.ts worker process · src/instrumentation.ts OTel
  src/core/              config, http (rate limits, idempotency, OpenAPI), events (bus, outbox,
                         relays), queue (BullMQ or memory, dead letters), cache, persistence, resilience,
                         observability, composition root
  src/modules/           admin agent auth cart catalog docs imports inventory mcp
                         notifications offers operations orders payments pricing realtime
                         recommendations reviews search storefront
  src/db/                migration runner, numbered migrations, demo seed
  scripts/               pricing benchmark, agent eval, e2e server, OpenAPI generator
  test/                  integration, concurrency and infrastructure tests
frontend/                @storefront/web: Next.js app (app/(store), app/admin, app/api/revalidate),
                         components, lib (API client, query hooks), e2e/ Playwright
packages/contracts/      @storefront/contracts: shared zod schemas, types, money, RBAC, transitions
docs/                    architecture, ADRs, performance and the detailed guides below
```

## Documentation

- [Architecture](docs/architecture.md): module boundaries, consistency model, pricing optimizer, failure modes, scaling
- [Architecture decision records](docs/adr/README.md)
- [Orders, payments and pricing](docs/orders-and-payments.md): lifecycle, guarantees, refund saga, webhooks, indexes, going live with Razorpay
- [Platform infrastructure and growth tooling](docs/platform.md): jobs, caches, search, observability, flags, recommendations, realtime, imports
- [Security model](docs/security.md)
- [Shopping assistant](docs/assistant.md) and its [evals](docs/agent-evals.md)
- [Storefront rendering](docs/frontend.md)
- [Performance and load testing](docs/performance.md)
- [Deployment and scripts](docs/deployment.md)
- API reference: `/api/v1/docs` (Swagger UI) and `/api/v1/openapi.json` on a running API
