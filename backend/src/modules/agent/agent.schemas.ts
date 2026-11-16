import { z } from 'zod';

export const HistoryQuerySchema = z.object({ sessionId: z.string().optional().default('') });

export const UsageQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .positive()
    .catch(14)
    .transform(n => Math.min(90, n)),
});
export type UsageQuery = z.infer<typeof UsageQuerySchema>;
