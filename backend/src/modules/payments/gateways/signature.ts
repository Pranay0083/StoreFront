import crypto from 'node:crypto';
import { safeEqual } from '../../../core/crypto';

export const hmacSha256Hex = (secret: string, data: string | Buffer): string =>
  crypto.createHmac('sha256', secret).update(data).digest('hex');

export function verifyHmacSignature(secret: string, data: string | Buffer, signature: string | undefined): boolean {
  if (!secret || !signature) return false;
  return safeEqual(hmacSha256Hex(secret, data), signature);
}
