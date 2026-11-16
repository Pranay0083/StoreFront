import type { Request, Router } from 'express';
import type { RateLimitPolicyName } from './rate-limit';

/**
 * `METHOD /path` patterns relative to the mount path. `*` matches any method, `:name` one path
 * segment, and a trailing `/**` any remainder, including none.
 */
export type RouteMatch = readonly string[];

/** Request and response shapes the route table cannot express (uploads, streams, files). */
export interface OperationDocs {
  summary?: string;
  requestContentType?: string;
  responseContentType?: string;
  requestSchema?: Record<string, unknown>;
}

/** A router, where it is mounted, and the cross-cutting policy its routes need. */
export interface RouteMount {
  path: string;
  router: Router;
  /** Named budgets the matching requests count against, on top of the global one. */
  rateLimits?: Partial<Record<Exclude<RateLimitPolicyName, 'global'>, RouteMatch>>;
  /** Server-to-server callers that retry on their own schedule: exempt from every limit, the global one included. */
  unlimited?: RouteMatch;
  /** Callers that never authenticate with cookies, so there is no session for a cross-site request to ride. */
  csrfExempt?: RouteMatch;
  /** The router answers CORS itself, so the app-wide credentialed policy leaves it alone. */
  ownCors?: true;
  /** Keyed by `METHOD /path` as the router declares it; `false` leaves the mount out of the spec. */
  docs?: false | Record<string, OperationDocs>;
}

const segments = (path: string) => path.split('/').filter(Boolean);

function matches(patterns: RouteMatch | undefined, method: string, path: string): boolean {
  if (!patterns) return false;
  const actual = segments(path);
  return patterns.some(pattern => {
    const [verb, route] = pattern.split(' ');
    if (verb !== '*' && verb !== method) return false;
    const wanted = segments(route);
    for (const [i, part] of wanted.entries()) {
      if (part === '**') return true;
      if (i >= actual.length || (!part.startsWith(':') && part !== actual[i])) return false;
    }
    return actual.length === wanted.length;
  });
}

type RouteRequest = Pick<Request, 'method' | 'path'>;

export class RouteTable {
  /** Most specific path first, so a prefix mount (`/admin`) never shadows a nested one (`/admin/jobs`). */
  readonly mountOrder: readonly RouteMount[];

  constructor(readonly mounts: readonly RouteMount[]) {
    this.mountOrder = [...mounts].sort((a, b) => segments(b.path).length - segments(a.path).length);
  }

  /** Every mount at the most specific path that covers `path` (relative to the API prefix). */
  private resolve(path: string): { mounts: RouteMount[]; rest: string } {
    const owner = this.mountOrder.find(m => path === m.path || path.startsWith(`${m.path}/`));
    if (!owner) return { mounts: [], rest: path };
    return { mounts: this.mounts.filter(m => m.path === owner.path), rest: path.slice(owner.path.length) || '/' };
  }

  private some(req: RouteRequest, pick: (mount: RouteMount) => RouteMatch | undefined): boolean {
    const { mounts, rest } = this.resolve(req.path);
    return mounts.some(m => matches(pick(m), req.method, rest));
  }

  /** The rate-limit policies a request counts against, in order; empty when it is exempt from all of them. */
  rateLimitPolicies(req: RouteRequest): RateLimitPolicyName[] {
    if (this.some(req, m => m.unlimited)) return [];
    const { mounts, rest } = this.resolve(req.path);
    const named = mounts.flatMap(m =>
      Object.entries(m.rateLimits ?? {})
        .filter(([, patterns]) => matches(patterns, req.method, rest))
        .map(([name]) => name as RateLimitPolicyName),
    );
    return ['global', ...new Set(named)];
  }

  csrfExempt(req: RouteRequest): boolean {
    return this.some(req, m => m.csrfExempt);
  }

  ownsCors(path: string): boolean {
    return this.resolve(path).mounts.some(m => m.ownCors);
  }
}
