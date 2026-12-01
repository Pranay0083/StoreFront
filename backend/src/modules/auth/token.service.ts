import { createHash, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../../core/config/env';
import { UnauthorizedError } from '../../core/errors';
import { moduleLogger } from '../../core/logger';

const log = moduleLogger('auth.tokens');

interface AccessTokenPayload {
  sub: string;
  email: string;
  type: 'access';
  /** Millisecond issue time; the standard `iat` only has second precision. */
  iatMs: number;
}

interface RefreshTokenPayload {
  sub: string;
  fid: string;
  jti: string;
  type: 'refresh';
}

export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const ALGORITHM = 'HS256' as const;

export function signAccess(userId: string, email: string): string {
  log.debug({ userId, ttlMs: ACCESS_TOKEN_TTL_MS }, 'Token: signing an access token');
  return jwt.sign({ sub: userId, email, type: 'access', iatMs: Date.now() }, config().JWT_ACCESS_SECRET, {
    algorithm: ALGORITHM,
    expiresIn: ACCESS_TOKEN_TTL_MS / 1000,
  });
}

export function signRefresh(userId: string, familyId: string, expiresAt: Date): string {
  const ttlSeconds = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  log.debug({ userId, sessionId: familyId, expiresAt }, 'Token: signing a refresh token');
  return jwt.sign({ sub: userId, fid: familyId, jti: randomUUID(), type: 'refresh' }, config().JWT_REFRESH_SECRET, {
    algorithm: ALGORITHM,
    expiresIn: ttlSeconds,
  });
}

export function verifyAccess(token: string): AccessTokenPayload {
  let payload: AccessTokenPayload;
  try {
    payload = jwt.verify(token, config().JWT_ACCESS_SECRET, { algorithms: [ALGORITHM] }) as AccessTokenPayload;
  } catch (e) {
    const expired = (e as Error).name === 'TokenExpiredError';
    log.debug({ reason: expired ? 'expired' : 'invalid' }, 'Token: access token rejected');
    throw new UnauthorizedError(expired ? 'Token expired' : 'Invalid token');
  }
  if (payload.type !== 'access') throw new UnauthorizedError('Invalid token type');
  if (typeof payload.iatMs !== 'number') throw new UnauthorizedError('Invalid token');
  log.debug({ userId: payload.sub }, 'Token: access token verified');
  return payload;
}

export function verifyRefresh(token: string): RefreshTokenPayload {
  let payload: RefreshTokenPayload;
  try {
    payload = jwt.verify(token, config().JWT_REFRESH_SECRET, { algorithms: [ALGORITHM] }) as RefreshTokenPayload;
  } catch {
    log.debug('Token: refresh token rejected (bad signature or expired)');
    throw new UnauthorizedError('Invalid refresh token');
  }
  if (payload.type !== 'refresh' || !payload.fid) throw new UnauthorizedError('Invalid token type');
  log.debug({ userId: payload.sub, sessionId: payload.fid }, 'Token: refresh token verified');
  return payload;
}

/** SHA-256 of a token: sessions store this, never the token itself. */
export function fingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
