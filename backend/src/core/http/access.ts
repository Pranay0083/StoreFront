import type { RequestHandler } from 'express';

/** What a guard demands of the caller, so the OpenAPI generator can document a route without knowing its guards. */
export interface Access {
  authentication: 'required' | 'optional';
  permissions?: readonly string[];
  role?: string;
}

const declared = new WeakMap<RequestHandler, Access>();

export function withAccess<H extends RequestHandler>(guard: H, access: Access): H {
  declared.set(guard, access);
  return guard;
}

export function accessOf(handler: RequestHandler): Access | undefined {
  return declared.get(handler);
}
