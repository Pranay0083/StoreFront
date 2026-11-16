export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000').replace(/\/$/, '');

/** A `?next=` return path, kept only when it stays on this site. */
export const safeNext = (raw: string | null): string | null => (raw && raw.startsWith('/') && !raw.startsWith('//') ? raw : null);

export const absoluteUrl = (path: string) => `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`;
