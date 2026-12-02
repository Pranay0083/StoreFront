import { addToCart, cancelOrder, requestRefund } from './action.tools';
import { getProductDetails, listCategories, searchProducts } from './catalog.tools';
import { getMyOrders, getOrderStatus } from './order.tools';
import { getBestPrice, suggestBundles } from './pricing.tools';
import { getStoreInfo } from './store.tools';
import { createToolRegistry } from './tool-registry';

/** Every tool the assistant and the MCP server offer, in the order models see them. */
export const agentTools = createToolRegistry([
  searchProducts,
  getProductDetails,
  listCategories,
  getOrderStatus,
  getMyOrders,
  getStoreInfo,
  getBestPrice,
  suggestBundles,
  addToCart,
  cancelOrder,
  requestRefund,
]);

export { createToolRegistry, type ToolDefinition, type ToolRegistry } from './tool-registry';
export type { AgentTool, ToolContext } from './agent-tool';
