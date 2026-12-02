import type { Role } from '@storefront/contracts';
import type { FilterQuery } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import { AuditLogModel, type AuditLogRecord } from './audit-log.model';

const log = moduleLogger('admin.audit.db');

export interface NewAuditLog {
  actorId: string;
  actorEmail: string;
  actorRole: Role;
  permissions: string[];
  method: string;
  path: string;
  status: number;
  targets: string[];
  summary: string;
  changes?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
}

interface AuditLogFilter {
  actorId?: string;
  target?: string;
  before?: string;
}

export async function create(entry: NewAuditLog): Promise<void> {
  log.debug(
    { actorId: entry.actorId, method: entry.method, path: entry.path, status: entry.status },
    'DB auditlogs.create: inserting the entry',
  );
  await AuditLogModel.create(entry);
  log.debug({ actorId: entry.actorId, path: entry.path }, 'DB auditlogs.create: done');
}

/** Newest first, keyset-paginated on _id so pages stay stable while new entries arrive. */
export async function list(filter: AuditLogFilter, limit: number): Promise<AuditLogRecord[]> {
  log.debug({ ...filter, limit }, 'DB auditlogs.find: loading a page of entries, newest first');
  const query: FilterQuery<AuditLogRecord> = {};
  if (filter.actorId) query.actorId = filter.actorId;
  if (filter.target) query.targets = filter.target;
  if (filter.before) query._id = { $lt: filter.before };
  const rows = await AuditLogModel.find(query).sort({ _id: -1 }).limit(limit).lean<AuditLogRecord[]>();
  log.debug({ found: rows.length }, 'DB auditlogs.find: done');
  return rows;
}
