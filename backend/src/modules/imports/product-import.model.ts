import { IMPORT_STATUSES, type ImportRowError, type ImportStatus } from '@storefront/contracts';
import mongoose, { Schema, type Types } from 'mongoose';

export interface ImportRecord {
  _id: Types.ObjectId;
  fileId: Types.ObjectId;
  filename: string;
  sha256: string;
  size: number;
  status: ImportStatus;
  createdBy: string;
  bytesRead: number;
  rows: number;
  created: number;
  updated: number;
  failed: number;
  rowErrors: ImportRowError[];
  errorsTruncated: boolean;
  failure?: string;
  startedAt?: Date;
  finishedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const importSchema = new Schema<ImportRecord>(
  {
    fileId: { type: Schema.Types.ObjectId, required: true },
    filename: { type: String, required: true },
    sha256: { type: String, required: true },
    size: { type: Number, required: true },
    status: { type: String, enum: IMPORT_STATUSES, required: true },
    createdBy: { type: String, required: true },
    bytesRead: { type: Number, default: 0 },
    rows: { type: Number, default: 0 },
    created: { type: Number, default: 0 },
    updated: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    rowErrors: [{ _id: false, row: Number, slug: String, messages: [String] }],
    errorsTruncated: { type: Boolean, default: false },
    failure: String,
    startedAt: Date,
    finishedAt: Date,
  },
  { timestamps: true, versionKey: false },
);
importSchema.index({ sha256: 1 }, { unique: true });
importSchema.index({ createdAt: -1 });

export const ProductImportModel = mongoose.model<ImportRecord>('ProductImport', importSchema, 'product_imports');
