import type { Response } from 'express';

export interface AuditAnnotation {
  targets?: string[];
  changes?: Record<string, unknown>;
}

const annotations = new WeakMap<Response, AuditAnnotation>();

/** Replaces the targets and/or changes the audit trail would derive from the request, e.g. with a before/after diff. */
export function annotateAudit(res: Response, annotation: AuditAnnotation): void {
  annotations.set(res, annotation);
}

export function auditAnnotationOf(res: Response): AuditAnnotation | undefined {
  return annotations.get(res);
}
