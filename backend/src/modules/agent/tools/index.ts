import type { UserDirectory } from '../../auth/user.repository';
import type * as catalogService from '../../catalog/catalog.service';
import type * as ordersModule from '../../orders/orders.service';
import type * as offersModule from '../../offers/offers.service';
import type * as pricingModule from '../../pricing/pricing.service';
import type * as reviewsModule from '../../reviews/reviews.service';
import type * as pendingActions from '../actions/pending-action.service';
import { AddToCartTool, CancelOrderTool, RequestRefundTool } from './action.tools';
import { GetProductDetailsTool, ListCategoriesTool, SearchProductsTool } from './catalog.tools';
import { GetMyOrdersTool, GetOrderStatusTool } from './order.tools';
import { GetBestPriceTool, SuggestBundlesTool } from './pricing.tools';
import { GetStoreInfoTool } from './store.tools';
import { ToolRegistry } from './tool-registry';

// Transitional: the assistant's tools are still classes and receive pricing (now a function module).
type PricingService = typeof pricingModule;

// Transitional: the tools are still classes and receive the catalog and reviews (now function modules) as dependencies.
type CatalogService = typeof catalogService;
type ReviewsService = typeof reviewsModule;
// Transitional: the assistant's tools are still classes and receive orders (now a function module).
type OrdersService = typeof ordersModule;
// Transitional: the assistant's tools are still classes and receive offers (now a function module).
type OffersService = typeof offersModule;
// Transitional: the write tools are still classes and receive pending actions (now a function module).
type PendingActionService = typeof pendingActions;

interface ToolDependencies {
  catalog: CatalogService;
  reviews: Pick<ReviewsService, 'listForProduct'>;
  orders: Pick<OrdersService, 'findForCustomer' | 'listForUser'>;
  users: Pick<UserDirectory, 'findProfileByEmail'>;
  pricing: PricingService;
  offers: Pick<OffersService, 'bundlesForProduct'>;
  actions: PendingActionService;
}

export function buildToolRegistry(d: ToolDependencies): ToolRegistry {
  return new ToolRegistry().register(
    new SearchProductsTool(d.catalog),
    new GetProductDetailsTool(d.catalog, d.reviews),
    new ListCategoriesTool(d.catalog),
    new GetOrderStatusTool(d.orders, d.users),
    new GetMyOrdersTool(d.orders),
    new GetStoreInfoTool(),
    new GetBestPriceTool(d.pricing, d.catalog),
    new SuggestBundlesTool(d.offers, d.catalog),
    new AddToCartTool(d.catalog, d.actions),
    new CancelOrderTool(d.orders, d.actions),
    new RequestRefundTool(d.orders, d.actions),
  );
}

export { ToolRegistry, type ToolDefinition } from './tool-registry';
export type { AgentTool, ToolContext } from './agent-tool';
