import type { PricingQuoteRequest } from '@storefront/contracts';
import type { Response } from 'express';
import type { Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as pricing from './pricing.service';

const log = moduleLogger('pricing.http');

export const quote = async (req: Req<PricingQuoteRequest>, res: Response) => {
  log.debug(
    { items: req.body.items.length, codes: req.body.codes?.length ?? 0, userId: req.user?.id ?? null },
    'HTTP POST /pricing/quote: request received',
  );
  res.json(await pricing.quote(req.body, { userId: req.user?.id }));
};
