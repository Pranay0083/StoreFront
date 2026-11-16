/**
 * Process identity, shared by the entry points and by tracing setup, which loads before the
 * application: so this file must not import anything.
 */
export type ServiceRole = 'api' | 'worker';

export const SERVICE_NAMES: Record<ServiceRole, string> = { api: 'storefront-api', worker: 'storefront-worker' };

/** Served by every process ahead of the API's own middleware; probes are left out of traces. */
export const PROBE_PATHS = { liveness: '/health', readiness: '/ready', metrics: '/metrics' } as const;
