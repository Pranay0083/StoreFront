import { DEAD_LETTER_SOURCES } from '@storefront/contracts';
import { z } from 'zod';

export const DeadLetterQuerySchema = z.object({
  source: z.enum(DEAD_LETTER_SOURCES).optional(),
  limit: z.coerce.number().int().positive().max(500).catch(100).default(100),
});

export const DeadLetterParamsSchema = z.object({
  source: z.enum(DEAD_LETTER_SOURCES),
  id: z.string().min(1).max(64),
});

export type DeadLetterQuery = z.infer<typeof DeadLetterQuerySchema>;
export type DeadLetterParams = z.infer<typeof DeadLetterParamsSchema>;
