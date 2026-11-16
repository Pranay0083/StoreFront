const DUPLICATE_KEY = 11000;

/** A unique-index violation: the document (or the key it claims) already exists. */
export const isDuplicateKeyError = (e: unknown): boolean => (e as { code?: number } | null)?.code === DUPLICATE_KEY;
