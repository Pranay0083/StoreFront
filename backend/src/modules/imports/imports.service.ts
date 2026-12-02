import { ACTIVE_IMPORT_STATUSES, IMPORT_COLUMNS, type ImportRowError, type ImportStatus } from '@storefront/contracts';
import { parse } from 'csv-parse';
import type { IncomingMessage } from 'node:http';
import { config } from '../../core/config/env';
import { NotFoundError } from '../../core/errors';
import type { Wiring } from '../../core/lifecycle';
import { moduleLogger } from '../../core/logger';
import { isDuplicateKeyError } from '../../core/persistence/mongo-errors';
import { jobQueue } from '../../core/queue/job-queue';
import { slugify } from '../../core/text';
import * as catalog from '../catalog/catalog.service';
import * as files from './import-files';
import { parseRow, REQUIRED_COLUMNS } from './import-row';
import type { ImportRecord } from './product-import.model';
import * as imports from './product-import.repository';

/*
 * Bulk product imports from CSV: the upload is stored and queued, a job validates and upserts every
 * row by slug, and the admin page follows the progress and can download the row errors.
 */

const log = moduleLogger('imports');

const PROCESS_IMPORT_JOB = 'catalog.import';
const MAX_STORED_ERRORS = 1_000;
const PROGRESS_EVERY_ROWS = 25;

interface ImportView extends Omit<ImportRecord, '_id' | 'fileId' | 'rowErrors'> {
  id: string;
  progress: number;
  errorCount: number;
}

const view = (r: ImportRecord): ImportView => {
  const { _id, fileId: _fileId, rowErrors, ...rest } = r;
  const done = !ACTIVE_IMPORT_STATUSES.includes(r.status);
  return {
    ...rest,
    id: String(_id),
    errorCount: rowErrors?.length ?? 0,
    progress: done ? 1 : r.size ? Math.min(0.99, r.bytesRead / r.size) : 0,
  };
};

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function registerImportJobs({ jobs }: Wiring): void {
  jobs.register<{ importId: string }>({
    name: PROCESS_IMPORT_JOB,
    queue: 'maintenance',
    attempts: 3,
    handler: async ({ importId }) => {
      await processImport(importId);
    },
  });
}

/** Stores the CSV and queues it; the same file content is only ever imported once. */
export async function upload(req: IncomingMessage, actor: string): Promise<{ import: ImportView; duplicate: boolean }> {
  log.debug({ actor }, 'Upload: receiving the CSV');
  const stored = await files.receiveCsv(req, config().IMPORT_MAX_BYTES);
  const existing = await imports.findBySha(stored.sha256);
  if (existing) {
    log.debug({ importId: String(existing._id) }, 'Upload: this file was imported before, answering with that import');
    await files.deleteFile(stored.fileId);
    return { import: view(existing), duplicate: true };
  }
  let record: ImportRecord;
  try {
    record = await imports.create({ ...stored, createdBy: actor });
  } catch (e) {
    await files.deleteFile(stored.fileId);
    if (isDuplicateKeyError(e)) {
      log.debug('Upload: the same file was uploaded concurrently, answering with that import');
      const raced = await imports.findBySha(stored.sha256);
      return { import: view(raced!), duplicate: true };
    }
    throw e;
  }
  log.debug({ importId: String(record._id) }, 'Upload: queueing the import job');
  await jobQueue().enqueue(PROCESS_IMPORT_JOB, { importId: String(record._id) }, { jobId: `import-${record._id}` });
  return { import: view(record), duplicate: false };
}

/** Validates and upserts rows by slug, so a retried job converges on the same catalog state. */
export async function processImport(importId: string): Promise<ImportView> {
  log.debug({ importId }, 'Process: starting the import');
  const record = await imports.claimForProcessing(importId);
  if (!record) {
    const done = await imports.findById(importId);
    if (!done) throw new NotFoundError('Import not found');
    log.debug({ importId, status: done.status }, 'Process: nothing to do, the import already finished');
    return view(done);
  }

  const { IMPORT_MAX_ROWS: maxRows } = config();
  const counters = { bytesRead: 0, rows: 0, created: 0, updated: 0, failed: 0 };
  const errors: ImportRowError[] = [];
  try {
    const download = files.openFile(record.fileId);
    download.on('data', (chunk: Buffer) => (counters.bytesRead += chunk.length));
    const parser = download.pipe(
      parse({
        columns: (header: string[]) => {
          const columns = header.map(h => h.trim().toLowerCase().replace(/\s+/g, '_'));
          const missing = REQUIRED_COLUMNS.filter(c => !columns.includes(c));
          if (missing.length) throw new Error(`Missing required columns: ${missing.join(', ')}`);
          log.debug({ importId, columns }, 'Process: header accepted');
          return columns.map(c => ((IMPORT_COLUMNS as readonly string[]).includes(c) ? c : false));
        },
        bom: true,
        skip_empty_lines: true,
        relax_column_count: true,
        trim: true,
      }),
    );
    for await (const raw of parser as AsyncIterable<Record<string, string>>) {
      counters.rows++;
      const rowNumber = counters.rows + 1;
      if (counters.rows > maxRows) throw new Error(`Imports are limited to ${maxRows} rows`);
      const parsed = parseRow(raw);
      if (!parsed.ok) {
        log.debug({ importId, row: rowNumber, problems: parsed.errors.length }, 'Process: row rejected by validation');
        counters.failed++;
        if (errors.length < MAX_STORED_ERRORS) errors.push({ row: rowNumber, slug: raw.slug || undefined, messages: parsed.errors });
      } else {
        try {
          const slug = parsed.product.slug || slugify(parsed.product.title);
          const existing = await catalog.findBySlug(slug);
          if (existing) {
            log.debug({ importId, row: rowNumber, slug }, 'Process: updating the existing product');
            const { slug: _slug, ...patch } = parsed.product;
            await catalog.update(String(existing._id), patch, record.createdBy);
            counters.updated++;
          } else {
            log.debug({ importId, row: rowNumber, slug }, 'Process: creating a new product');
            await catalog.create({ ...parsed.product, slug }, record.createdBy);
            counters.created++;
          }
        } catch (e) {
          log.debug({ importId, row: rowNumber, error: (e as Error).message }, 'Process: row failed in the catalog');
          counters.failed++;
          if (errors.length < MAX_STORED_ERRORS)
            errors.push({ row: rowNumber, slug: raw.slug || undefined, messages: [(e as Error).message] });
        }
      }
      if (counters.rows % PROGRESS_EVERY_ROWS === 0) await imports.saveProgress(record._id, counters);
    }
    const status: ImportStatus = counters.failed ? 'completed_with_errors' : 'completed';
    const finished = await imports.finish(record._id, {
      ...counters,
      bytesRead: record.size,
      status,
      rowErrors: errors,
      errorsTruncated: counters.failed > errors.length,
    });
    log.info({ importId, ...counters }, 'Product CSV import finished');
    return view(finished);
  } catch (e) {
    const failure = (e as Error).message;
    const failed = await imports.finish(record._id, { ...counters, status: 'failed', failure, rowErrors: errors });
    log.warn({ importId, failure }, 'Product CSV import failed');
    return view(failed);
  }
}

export async function list(limit = 20): Promise<ImportView[]> {
  return (await imports.listRecent(limit)).map(view);
}

export async function get(id: string): Promise<ImportView & { errors: ImportRowError[] }> {
  const record = await findOrThrow(id);
  return { ...view(record), errors: record.rowErrors.slice(0, 50) };
}

export async function errorReport(id: string): Promise<{ filename: string; csv: string }> {
  const record = await findOrThrow(id);
  log.debug({ importId: id, rowErrors: record.rowErrors.length }, 'Error report: building the CSV of row errors');
  const lines = [
    'row,slug,error',
    ...record.rowErrors.flatMap(e => e.messages.map(msg => [String(e.row), e.slug ?? '', msg].map(csvCell).join(','))),
  ];
  if (record.failure) lines.push(['', '', `Import failed: ${record.failure}`].map(csvCell).join(','));
  return { filename: `${record.filename.replace(/\.csv$/i, '')}-errors.csv`, csv: `${lines.join('\n')}\n` };
}

async function findOrThrow(id: string): Promise<ImportRecord> {
  const record = await imports.findById(id);
  if (!record) throw new NotFoundError('Import not found');
  return record;
}
