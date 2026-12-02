import {
  permissionsFor,
  type AuthSessionInfo,
  type ChangePasswordInput,
  type LoginInput,
  type RegisterInput,
  type User,
} from '@storefront/contracts';
import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import { BadRequestError, ConflictError, NotFoundError, UnauthorizedError } from '../../core/errors';
import type { AuthUser } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import { maskEmail } from '../../core/text';
import * as throttle from './login-throttle';
import * as sessions from './session.repository';
import * as tokens from './token.service';
import { REFRESH_TOKEN_TTL_MS } from './token.service';
import type { UserRecord } from './user.model';
import * as users from './user.repository';
import { toProfile } from './user.repository';

const log = moduleLogger('auth');

const BCRYPT_ROUNDS = 10;

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);
/** Absolute lifetime of a login, however often its refresh token is rotated. */
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** A just-rotated token replayed within this window is a benign race between tabs, not theft. */
const ROTATION_GRACE_MS = 10_000;

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export interface Session {
  user: User;
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  sessionId: string;
}

let dummy: Promise<string> | undefined;
const dummyHash = () => (dummy ??= bcrypt.hash('storefront-timing-equaliser', BCRYPT_ROUNDS));

const toPublicUser = (u: UserRecord): User => {
  const { createdAt: _createdAt, ...profile } = toProfile(u);
  return { ...profile, permissions: permissionsFor(u.role) };
};

export async function register(input: RegisterInput, meta: ClientMeta = {}): Promise<Session> {
  const email = input.email.toLowerCase();
  log.debug({ email: maskEmail(email), ip: meta.ip }, 'Register: got the sign-up request');
  if (await users.existsByEmail(email)) {
    log.debug({ email: maskEmail(email) }, 'Register: rejected, the email is already taken');
    throw new ConflictError('An account with this email already exists');
  }
  log.debug('Register: hashing the password');
  const user = await users.create({ email, name: input.name, passwordHash: await hashPassword(input.password) });
  log.info({ userId: user._id }, 'New user registered');
  return startSession(user, meta);
}

export async function login(input: LoginInput, meta: ClientMeta = {}): Promise<Session> {
  const email = input.email.toLowerCase();
  const ip = meta.ip ?? 'unknown';
  log.debug({ email: maskEmail(email), ip }, 'Login: got the login request');
  await throttle.assertAllowed(ip, email);
  const user = await users.findByEmail(email);
  // Unknown emails still pay for a bcrypt compare so response time does not reveal which accounts exist.
  log.debug({ userFound: !!user }, 'Login: comparing the password hash');
  const ok = await bcrypt.compare(input.password, user?.passwordHash ?? (await dummyHash()));
  if (!user || !ok) {
    log.debug({ email: maskEmail(email), reason: user ? 'wrong_password' : 'unknown_email' }, 'Login: rejected');
    await throttle.recordFailure(ip, email);
    throw new UnauthorizedError('Invalid email or password');
  }
  await throttle.recordSuccess(ip, email);
  log.info({ userId: user._id }, 'User logged in');
  return startSession(user, meta);
}

/**
 * Rotates the refresh token. Presenting a token that was already rotated away means it leaked
 * (or was replayed), so the whole family is revoked and every holder must sign in again.
 */
export async function refresh(refreshToken: string | undefined, meta: ClientMeta = {}): Promise<Session> {
  log.debug({ hasToken: !!refreshToken, ip: meta.ip }, 'Refresh: got the refresh request');
  if (!refreshToken) throw new UnauthorizedError('No refresh token');
  const payload = tokens.verifyRefresh(refreshToken);
  const presented = tokens.fingerprint(refreshToken);
  const user = await users.findById(payload.sub);
  if (!user) throw new UnauthorizedError('User not found');

  const family = await sessions.findById(payload.fid);
  if (!family || String(family.userId) !== payload.sub) {
    log.debug({ sessionId: payload.fid }, 'Refresh: rejected, the session does not exist or belongs to someone else');
    throw new UnauthorizedError('Session not found');
  }
  if (family.revokedAt) {
    log.debug({ sessionId: payload.fid, reason: family.revokedReason }, 'Refresh: rejected, the session was revoked');
    throw new UnauthorizedError('Session has been revoked');
  }

  const now = new Date();
  const expiresAt = new Date(Math.min(now.getTime() + REFRESH_TOKEN_TTL_MS, family.expiresAt.getTime()));
  const next = tokens.signRefresh(payload.sub, payload.fid, expiresAt);
  const rotated = await sessions.rotate(payload.fid, presented, tokens.fingerprint(next), now);
  if (!rotated) {
    log.debug({ sessionId: payload.fid }, 'Refresh: the presented token is not current; checking whether it is a tab race or a reuse');
    const fresh = await sessions.findById(payload.fid);
    const recentlyRotated =
      fresh?.previousHash === presented && fresh.rotatedAt && now.getTime() - fresh.rotatedAt.getTime() < ROTATION_GRACE_MS;
    if (fresh && !fresh.revokedAt && recentlyRotated) {
      log.debug({ sessionId: payload.fid }, 'Refresh: rejected, another tab rotated this token a moment ago');
      throw new UnauthorizedError('Refresh token already rotated');
    }
    if (fresh && !fresh.revokedAt && fresh.expiresAt > now) {
      await sessions.revoke(payload.fid, 'reuse_detected');
      log.warn({ userId: payload.sub, sessionId: payload.fid, ip: meta.ip }, 'Refresh token reuse detected; session family revoked');
    }
    throw new UnauthorizedError('Invalid refresh token');
  }
  log.debug({ userId: payload.sub, sessionId: payload.fid, expiresAt }, 'Refresh: rotated, issuing new tokens');
  return {
    user: toPublicUser(user),
    accessToken: tokens.signAccess(payload.sub, user.email),
    refreshToken: next,
    refreshExpiresAt: expiresAt,
    sessionId: payload.fid,
  };
}

export async function logout(refreshToken: string | undefined): Promise<void> {
  const sessionId = sessionIdOf(refreshToken);
  log.debug({ sessionId: sessionId ?? null }, 'Logout: got the logout request');
  if (sessionId) await sessions.revoke(sessionId, 'logout');
}

export async function logoutAll(userId: string): Promise<number> {
  log.debug({ userId }, 'Logout all: revoking every session and invalidating access tokens');
  const revoked = await sessions.revokeAllForUser(userId, 'logout_all');
  await users.invalidateSessionsBefore(userId, new Date());
  log.info({ userId, revoked }, 'User signed out of all sessions');
  return revoked;
}

/**
 * Changes the password of a signed-in user who proves they know the current one. Every other device is
 * signed out; this one stays signed in, with a new access token because older ones stop working.
 */
export async function changePassword(
  userId: string,
  input: ChangePasswordInput,
  refreshToken: string | undefined,
  meta: ClientMeta = {},
): Promise<{ accessToken: string; signedOut: number }> {
  const ip = meta.ip ?? 'unknown';
  log.debug({ userId, ip }, 'Change password: got the request');
  const user = await users.findById(userId);
  if (!user) throw new UnauthorizedError('User not found');
  // Guessing the current password here is the same attack as guessing it at login, so it shares the login throttle.
  await throttle.assertAllowed(ip, user.email);
  log.debug({ userId }, 'Change password: comparing the current password');
  if (!(await bcrypt.compare(input.currentPassword, user.passwordHash))) {
    log.debug({ userId }, 'Change password: rejected, the current password is wrong');
    await throttle.recordFailure(ip, user.email);
    const message = 'Your current password is incorrect';
    throw new BadRequestError(message, [{ path: 'currentPassword', message }]);
  }
  await throttle.recordSuccess(ip, user.email);
  if (input.newPassword === input.currentPassword) {
    log.debug({ userId }, 'Change password: rejected, the new password is the same as the current one');
    const message = 'Choose a password different from your current one';
    throw new BadRequestError(message, [{ path: 'newPassword', message }]);
  }

  const now = new Date();
  log.debug({ userId }, 'Change password: hashing and saving the new password');
  await users.setPassword(userId, await hashPassword(input.newPassword), now);
  const keep = sessionIdOf(refreshToken);
  const signedOut = await sessions.revokeAllForUser(userId, 'password_changed', keep);
  log.info({ userId, signedOut, keptSessionId: keep ?? null }, 'Password changed; other sessions signed out');
  return { accessToken: tokens.signAccess(userId, user.email), signedOut };
}

export async function listSessions(userId: string, refreshToken: string | undefined): Promise<AuthSessionInfo[]> {
  const currentId = sessionIdOf(refreshToken);
  log.debug({ userId, currentSessionId: currentId ?? null }, 'Sessions: listing active sessions');
  const active = await sessions.listActive(userId);
  return active.map(s => ({
    id: String(s._id),
    createdAt: s.createdAt.toISOString(),
    lastUsedAt: s.lastUsedAt.toISOString(),
    ...(s.ip && { ip: s.ip }),
    ...(s.userAgent && { userAgent: s.userAgent }),
    current: String(s._id) === currentId,
  }));
}

export async function revokeSession(userId: string, sessionId: string): Promise<void> {
  log.debug({ userId, sessionId }, 'Sessions: revoking one session');
  if (!(await sessions.revoke(sessionId, 'user_revoked', userId))) {
    log.debug({ userId, sessionId }, 'Sessions: nothing revoked, the session is not this user’s or is already revoked');
    throw new NotFoundError('Session not found');
  }
}

export async function authenticate(accessToken: string | undefined): Promise<AuthUser> {
  if (!accessToken) {
    log.debug('Authenticate: no access token on the request');
    throw new UnauthorizedError('Not authenticated');
  }
  const payload = tokens.verifyAccess(accessToken);
  const user = await users.findById(payload.sub);
  if (!user) throw new UnauthorizedError('User not found');
  if (user.sessionsValidAfter && payload.iatMs < user.sessionsValidAfter.getTime()) {
    log.debug({ userId: payload.sub }, 'Authenticate: rejected, the token was issued before "sign out everywhere"');
    throw new UnauthorizedError('Session has been revoked');
  }
  log.debug({ userId: payload.sub, role: user.role }, 'Authenticate: request authenticated');
  return toPublicUser(user);
}

/** Reads the family id from a refresh token without trusting anything else in it. */
function sessionIdOf(refreshToken: string | undefined): string | undefined {
  if (!refreshToken) return undefined;
  try {
    return tokens.verifyRefresh(refreshToken).fid;
  } catch {
    return undefined;
  }
}

async function startSession(user: UserRecord, meta: ClientMeta): Promise<Session> {
  const id = String(user._id);
  const sessionId = new Types.ObjectId();
  const now = Date.now();
  const refreshExpiresAt = new Date(now + REFRESH_TOKEN_TTL_MS);
  log.debug({ userId: id, sessionId: String(sessionId) }, 'Session: starting a new login session');
  const refreshToken = tokens.signRefresh(id, String(sessionId), refreshExpiresAt);
  await sessions.create({
    _id: sessionId,
    userId: id,
    currentHash: tokens.fingerprint(refreshToken),
    expiresAt: new Date(now + SESSION_MAX_AGE_MS),
    ip: meta.ip,
    userAgent: meta.userAgent?.slice(0, 300),
  });
  return {
    user: toPublicUser(user),
    accessToken: tokens.signAccess(id, user.email),
    refreshToken,
    refreshExpiresAt,
    sessionId: String(sessionId),
  };
}
