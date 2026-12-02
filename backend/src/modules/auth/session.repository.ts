import { isObjectId } from '@storefront/contracts';
import type { Types } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import { AuthSessionModel, type AuthSessionRecord, type RevokeReason } from './session.model';

const log = moduleLogger('auth.sessions');

interface NewAuthSession {
  _id: Types.ObjectId;
  userId: string;
  currentHash: string;
  expiresAt: Date;
  ip?: string;
  userAgent?: string;
}

export async function create(session: NewAuthSession): Promise<void> {
  log.debug(
    { sessionId: String(session._id), userId: session.userId, expiresAt: session.expiresAt },
    'DB authsessions.create: inserting the session',
  );
  await AuthSessionModel.create({ ...session, lastUsedAt: new Date() });
  log.debug({ sessionId: String(session._id) }, 'DB authsessions.create: done');
}

export async function findById(id: string): Promise<AuthSessionRecord | null> {
  if (!isObjectId(id)) {
    log.debug({ sessionId: id }, 'DB authsessions.findById: skipped, the id is not an ObjectId');
    return null;
  }
  log.debug({ sessionId: id }, 'DB authsessions.findById: loading the session');
  const session = await AuthSessionModel.findById(id).lean<AuthSessionRecord>();
  log.debug({ sessionId: id, found: !!session, revoked: !!session?.revokedAt }, 'DB authsessions.findById: done');
  return session;
}

/** Atomically swaps the current token for its successor; null when the presented token is not current. */
export async function rotate(id: string, presentedHash: string, nextHash: string, now: Date): Promise<AuthSessionRecord | null> {
  log.debug({ sessionId: id }, 'DB authsessions.findOneAndUpdate: rotating the refresh token if the presented one is current');
  const session = await AuthSessionModel.findOneAndUpdate(
    { _id: id, currentHash: presentedHash, revokedAt: null, expiresAt: { $gt: now } },
    { $set: { previousHash: presentedHash, currentHash: nextHash, rotatedAt: now, lastUsedAt: now } },
    { new: true },
  ).lean<AuthSessionRecord>();
  log.debug({ sessionId: id, rotated: !!session }, 'DB authsessions.findOneAndUpdate: done');
  return session;
}

export async function revoke(id: string, reason: RevokeReason, userId?: string): Promise<boolean> {
  log.debug({ sessionId: id, reason, ...(userId && { userId }) }, 'DB authsessions.updateOne: revoking the session');
  const filter = { _id: id, revokedAt: null, ...(userId && { userId }) };
  const res = await AuthSessionModel.updateOne(filter, { $set: { revokedAt: new Date(), revokedReason: reason } });
  log.debug({ sessionId: id, revoked: res.modifiedCount > 0 }, 'DB authsessions.updateOne: done');
  return res.modifiedCount > 0;
}

/** Revokes every active session of the user, except `keepId` when given (the device making the request). */
export async function revokeAllForUser(userId: string, reason: RevokeReason, keepId?: string): Promise<number> {
  log.debug({ userId, reason, keepSessionId: keepId ?? null }, 'DB authsessions.updateMany: revoking the active sessions of the user');
  const filter = { userId, revokedAt: null, ...(keepId && { _id: { $ne: keepId } }) };
  const res = await AuthSessionModel.updateMany(filter, { $set: { revokedAt: new Date(), revokedReason: reason } });
  log.debug({ userId, revoked: res.modifiedCount }, 'DB authsessions.updateMany: done');
  return res.modifiedCount;
}

export async function listActive(userId: string): Promise<AuthSessionRecord[]> {
  log.debug({ userId }, 'DB authsessions.find: loading the active sessions, newest use first');
  const sessions = await AuthSessionModel.find({ userId, revokedAt: null, expiresAt: { $gt: new Date() } })
    .sort({ lastUsedAt: -1 })
    .lean<AuthSessionRecord[]>();
  log.debug({ userId, count: sessions.length }, 'DB authsessions.find: done');
  return sessions;
}
