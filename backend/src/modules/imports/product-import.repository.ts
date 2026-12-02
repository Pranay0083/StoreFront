import { ACTIVE_IMPORT_STATUSES, isObjectId, type ImportRowError } from '@storefront/contracts';
import type { Types } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import { ProductImportModel, type ImportRecord } from './product-import.model';

const log = moduleLogger('imports.db');

type NewImport = Pick<ImportRecord, 'fileId' | 'filename' | 'sha256' | 'size' | 'createdBy'>;
export type ImportCounters = Pick<ImportRecord, 'bytesRead' | 'rows' | 'created' | 'updated' | 'failed'>;

export async function findBySha(sha256: string): Promise<ImportRecord | null> {
  log.debug('DB product_imports.findOne: looking for an earlier import of the same file content');
  const record = await ProductImportModel.findOne({ sha256 }).lean<ImportRecord>();
  log.debug({ found: !!record, importId: record ? String(record._id) : null }, 'DB product_imports.findOne: done');
  return record;
}

export async function create(entry: NewImport): Promise<ImportRecord> {
  log.debug({ filename: entry.filename, size: entry.size }, 'DB product_imports.create: recording the queued import');
  const record = (await ProductImportModel.create({ ...entry, status: 'queued', rowErrors: [] })).toObject();
  log.debug({ importId: String(record._id) }, 'DB product_imports.create: done');
  return record;
}

export async function findById(id: string): Promise<ImportRecord | null> {
  log.debug({ importId: id }, 'DB product_imports.findById: loading the import');
  const record = isObjectId(id) ? await ProductImportModel.findById(id).lean<ImportRecord>() : null;
  log.debug({ importId: id, found: !!record }, 'DB product_imports.findById: done');
  return record;
}

/** Moves a queued (or interrupted) import to processing with zeroed counters; null when it already finished. */
export async function claimForProcessing(id: string): Promise<ImportRecord | null> {
  log.debug({ importId: id }, 'DB product_imports.findOneAndUpdate: claiming the import for processing');
  const record = await ProductImportModel.findOneAndUpdate(
    { _id: id, status: { $in: ACTIVE_IMPORT_STATUSES } },
    { $set: { status: 'processing', startedAt: new Date(), bytesRead: 0, rows: 0, created: 0, updated: 0, failed: 0, rowErrors: [] } },
    { new: true },
  ).lean<ImportRecord>();
  log.debug({ importId: id, claimed: !!record }, 'DB product_imports.findOneAndUpdate: done');
  return record;
}

export async function saveProgress(id: Types.ObjectId, counters: ImportCounters): Promise<void> {
  log.debug({ importId: String(id), ...counters }, 'DB product_imports.updateOne: saving progress');
  await ProductImportModel.updateOne({ _id: id }, { $set: { ...counters } });
}

/** Stores the final counters, status and row errors, and returns the finished record. */
export async function finish(
  id: Types.ObjectId,
  result: ImportCounters & { status: ImportRecord['status']; rowErrors: ImportRowError[]; errorsTruncated?: boolean; failure?: string },
): Promise<ImportRecord> {
  log.debug(
    { importId: String(id), status: result.status, rowErrors: result.rowErrors.length },
    'DB product_imports.findByIdAndUpdate: finishing the import',
  );
  const record = await ProductImportModel.findByIdAndUpdate(
    id,
    { $set: { ...result, finishedAt: new Date() } },
    { new: true },
  ).lean<ImportRecord>();
  return record!;
}

export async function listRecent(limit: number): Promise<ImportRecord[]> {
  log.debug({ limit }, 'DB product_imports.find: loading the newest imports');
  const records = await ProductImportModel.find().sort({ createdAt: -1 }).limit(limit).lean<ImportRecord[]>();
  log.debug({ found: records.length }, 'DB product_imports.find: done');
  return records;
}
