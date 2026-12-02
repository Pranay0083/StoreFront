import type { AuditLogEntry, AuditLogPage, AuditLogQuery } from '@storefront/contracts';
import { moduleLogger } from '../../core/logger';
import type { AuditLogRecord } from './audit-log.model';
import * as logs from './audit-log.repository';
import type { NewAuditLog } from './audit-log.repository';

const log = moduleLogger('admin.audit');

/** Entries still being written: they are written after their response, so shutdown and tests wait on these. */
const inFlight = new Set<Promise<void>>();

const toEntry = (r: AuditLogRecord): AuditLogEntry => ({
  id: String(r._id),
  actor: { id: String(r.actorId), email: r.actorEmail, role: r.actorRole },
  permissions: r.permissions,
  method: r.method,
  path: r.path,
  status: r.status,
  targets: r.targets,
  summary: r.summary,
  ...(r.changes && { changes: r.changes as Record<string, unknown> }),
  ...(r.ip && { ip: r.ip }),
  ...(r.userAgent && { userAgent: r.userAgent }),
  at: r.createdAt.toISOString(),
});

export function record(entry: NewAuditLog): Promise<void> {
  log.debug({ actorId: entry.actorId, summary: entry.summary, targets: entry.targets.length }, 'Audit: writing the entry');
  const write = logs.create(entry);
  inFlight.add(write);
  write.then(
    () => inFlight.delete(write),
    () => inFlight.delete(write),
  );
  return write;
}

/** Waits for every entry already being written; entries are written after their response is sent. */
export async function flush(): Promise<void> {
  log.debug({ pending: inFlight.size }, 'Audit: waiting for the entries still being written');
  await Promise.allSettled([...inFlight]);
}

export async function list(query: AuditLogQuery): Promise<AuditLogPage> {
  log.debug({ actorId: query.actorId, target: query.target, before: query.before, limit: query.limit }, 'Audit log: loading a page');
  // One row more than the page tells whether another page exists.
  const rows = await logs.list({ actorId: query.actorId, target: query.target, before: query.before }, query.limit + 1);
  const page = rows.slice(0, query.limit);
  const nextCursor = rows.length > query.limit ? String(page.at(-1)!._id) : null;
  log.debug({ entries: page.length, hasMore: nextCursor !== null }, 'Audit log: page ready');
  return { entries: page.map(toEntry), nextCursor };
}
