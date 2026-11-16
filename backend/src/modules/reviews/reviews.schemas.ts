import { ObjectIdSchema } from '@storefront/contracts';
import { z } from 'zod';

export { ReviewInputSchema } from '@storefront/contracts';

export const ProductIdParamsSchema = z.object({ productId: ObjectIdSchema });
