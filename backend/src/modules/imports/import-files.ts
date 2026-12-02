import busboy from 'busboy';
import mongoose, { type Types } from 'mongoose';
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import { AppError, BadRequestError } from '../../core/errors';
import { moduleLogger } from '../../core/logger';

/*
 * Uploaded CSV files live in GridFS (bucket `imports`) until they are processed, so a queued job on
 * another process can read the same file.
 */

const log = moduleLogger('imports.files');

const BUCKET = 'imports';

export interface StoredFile {
  fileId: Types.ObjectId;
  filename: string;
  size: number;
  sha256: string;
}

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db!, { bucketName: BUCKET });

export async function deleteFile(fileId: Types.ObjectId): Promise<void> {
  log.debug({ fileId: String(fileId) }, 'GridFS imports.delete: removing the stored file');
  await bucket().delete(fileId);
}

export function openFile(fileId: Types.ObjectId): Readable {
  log.debug({ fileId: String(fileId) }, 'GridFS imports.openDownloadStream: reading the stored file');
  return bucket().openDownloadStream(fileId);
}

/** Streams the multipart upload's "file" field into GridFS while hashing it; rejects non-CSV, empty or oversized files. */
export function receiveCsv(req: IncomingMessage, maxBytes: number): Promise<StoredFile> {
  if (!req.headers['content-type']?.startsWith('multipart/form-data')) {
    log.debug('Upload: rejected, the request is not multipart/form-data');
    return Promise.reject(new BadRequestError('Upload the CSV as multipart/form-data in a "file" field'));
  }
  return new Promise((resolve, reject) => {
    let seen = false;
    const bb = busboy({ headers: req.headers, limits: { files: 1, fileSize: maxBytes } });
    bb.on('file', (field, stream, info) => {
      if (field !== 'file' || seen) {
        stream.resume();
        return;
      }
      seen = true;
      const filename = info.filename || 'upload.csv';
      if (!/\.csv$/i.test(filename)) {
        log.debug({ filename }, 'Upload: rejected, not a .csv file');
        stream.resume();
        reject(new BadRequestError('Only .csv files can be imported'));
        return;
      }
      log.debug({ filename, maxBytes }, 'Upload: streaming the file into GridFS while hashing it');
      const hash = createHash('sha256');
      let size = 0;
      let truncated = false;
      const upload = bucket().openUploadStream(filename, { metadata: { contentType: 'text/csv' } });
      stream.on('data', (chunk: Buffer) => {
        hash.update(chunk);
        size += chunk.length;
      });
      stream.on('limit', () => (truncated = true));
      upload.on('error', reject);
      upload.on('finish', async () => {
        if (truncated) {
          log.debug({ filename, maxBytes }, 'Upload: rejected, the file is over the size limit');
          await deleteFile(upload.id);
          reject(new AppError(413, `CSV files are limited to ${Math.round(maxBytes / 1024)} KB`, undefined, 'PAYLOAD_TOO_LARGE'));
          return;
        }
        if (size === 0) {
          log.debug({ filename }, 'Upload: rejected, the file is empty');
          await deleteFile(upload.id);
          reject(new BadRequestError('The uploaded file is empty'));
          return;
        }
        log.debug({ filename, size, fileId: String(upload.id) }, 'Upload: stored');
        resolve({ fileId: upload.id, filename, size, sha256: hash.digest('hex') });
      });
      stream.pipe(upload);
    });
    bb.on('error', reject);
    bb.on('close', () => {
      if (!seen) reject(new BadRequestError('Attach the CSV in a "file" field'));
    });
    req.pipe(bb);
  });
}
