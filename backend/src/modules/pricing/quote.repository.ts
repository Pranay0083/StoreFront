import { moduleLogger } from '../../core/logger';
import { QuoteModel, type QuoteRecord } from './quote.model';

const log = moduleLogger('pricing.quotes.db');

export async function create(quote: Omit<QuoteRecord, 'createdAt'>): Promise<void> {
  log.debug({ quoteId: quote._id, expiresAt: quote.expiresAt }, 'DB pricing_quotes.create: storing the quote');
  await QuoteModel.create(quote);
}

export async function findById(id: string): Promise<QuoteRecord | null> {
  log.debug({ quoteId: id }, 'DB pricing_quotes.findById: loading the quote');
  const quote = await QuoteModel.findById(id).lean<QuoteRecord>();
  log.debug({ quoteId: id, found: !!quote }, 'DB pricing_quotes.findById: done');
  return quote;
}
