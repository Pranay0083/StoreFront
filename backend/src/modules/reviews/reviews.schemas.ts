import { ObjectIdSchema } from '@storefront/contracts';
import { z } from 'zod';

export const ProductIdParamsSchema = z.object({ productId: ObjectIdSchema });
