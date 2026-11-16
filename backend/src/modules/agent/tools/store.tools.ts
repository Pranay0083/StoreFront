import { CURRENCY, POLICIES, STORE_NAME, policyDigest, policyPath, policySectionText } from '@storefront/contracts';
import { z } from 'zod';
import { AgentTool, type ToolResult } from './agent-tool';

/**
 * Every policy string is read from the store policies in `@storefront/contracts`, the same text the
 * website's policy pages, product page and checkout show, so Aria can never quote a rule the site doesn't.
 */
export const STORE_INFO = {
  name: STORE_NAME,
  tagline: 'Considered clothing',
  currency: `${CURRENCY} (₹)`,
  shipping: policyDigest('shipping'),
  payments: policyDigest('payments'),
  returns: policyDigest('returns'),
  cancellations: policyDigest('cancellations'),
  offers: policySectionText('help', 'offers'),
  sizes: policyDigest('size-guide'),
  privacy: policyDigest('privacy'),
  support: policyDigest('help'),
  /** Link these as [Title](path) when the customer wants the full policy. */
  policyPages: POLICIES.map(d => ({ title: d.title, path: policyPath(d.slug), summary: d.summary })),
};

export class GetStoreInfoTool extends AgentTool<z.ZodObject<Record<string, never>>> {
  readonly name = 'get_store_info';
  readonly title = 'Get store info';
  readonly description =
    'Store policies: shipping fees and timelines, payments, returns/refunds/cancellation, offers and promo codes, size guide.';
  readonly schema = z.object({});

  async execute(): Promise<ToolResult> {
    return STORE_INFO;
  }
}
