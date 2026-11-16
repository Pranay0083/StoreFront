/** Product CSV imports: the columns a file may carry and an upload's lifecycle. */
export const IMPORT_COLUMNS = [
  'title',
  'slug',
  'category',
  'description',
  'price',
  'compare_at_price',
  'images',
  'sizes',
  'featured',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

export const IMPORT_STATUSES = ['queued', 'processing', 'completed', 'completed_with_errors', 'failed'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

/** Still running: the back office polls an upload in one of these states. */
export const ACTIVE_IMPORT_STATUSES: readonly ImportStatus[] = ['queued', 'processing'];

export interface ImportRowError {
  row: number;
  slug?: string;
  messages: string[];
}

/** An upload as the API lists it. */
export interface ProductImport {
  id: string;
  filename: string;
  size: number;
  status: ImportStatus;
  rows: number;
  created: number;
  updated: number;
  failed: number;
  /** 0 to 1. */
  progress: number;
  errorCount: number;
  errorsTruncated: boolean;
  failure?: string;
  createdAt: string;
  finishedAt?: string;
}
