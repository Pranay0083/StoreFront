import { z } from 'zod';

/** A MongoDB ObjectId as 24 hex characters. */
export const ObjectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const IdParamsSchema = z.object({ id: ObjectIdSchema });

/** The one ObjectId validity rule: 24 hex characters (mongoose also accepts any 12-character string). */
export const isObjectId = (value: unknown): value is string => ObjectIdSchema.safeParse(value).success;
