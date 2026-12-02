import type { Role } from '@storefront/contracts';
import type { FilterQuery } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import { escapeRegex, maskEmail } from '../../core/text';
import { UserModel, type UserRecord } from './user.model';

const log = moduleLogger('auth.users');

interface NewUser {
  email: string;
  name: string;
  passwordHash: string;
  role?: Role;
}

/** What other modules may know about an account: never its password hash or session state. */
export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: Date;
}

export const toProfile = (u: UserRecord): UserProfile => ({
  id: String(u._id),
  email: u.email,
  name: u.name,
  role: u.role,
  createdAt: u.createdAt,
});

export async function findById(id: string): Promise<UserRecord | null> {
  log.debug({ userId: id }, 'DB users.findById: loading the user by id');
  const user = await UserModel.findById(id).lean<UserRecord>();
  log.debug({ userId: id, found: !!user }, 'DB users.findById: done');
  return user;
}

export async function findByEmail(email: string): Promise<UserRecord | null> {
  log.debug({ email: maskEmail(email) }, 'DB users.findOne: loading the user by email');
  const user = await UserModel.findOne({ email: email.toLowerCase() }).lean<UserRecord>();
  log.debug({ email: maskEmail(email), found: !!user, ...(user && { userId: String(user._id) }) }, 'DB users.findOne: done');
  return user;
}

export async function findProfile(id: string): Promise<UserProfile | null> {
  const user = await findById(id);
  return user && toProfile(user);
}

export async function findProfileByEmail(email: string): Promise<UserProfile | null> {
  const user = await findByEmail(email);
  return user && toProfile(user);
}

export async function existsByEmail(email: string): Promise<boolean> {
  log.debug({ email: maskEmail(email) }, 'DB users.exists: checking whether the email is taken');
  const exists = (await UserModel.exists({ email: email.toLowerCase() })) !== null;
  log.debug({ email: maskEmail(email), exists }, 'DB users.exists: done');
  return exists;
}

export async function create(user: NewUser): Promise<UserRecord> {
  log.debug({ email: maskEmail(user.email), role: user.role ?? 'customer' }, 'DB users.create: inserting the new user');
  const doc = await UserModel.create(user);
  log.debug({ userId: String(doc._id) }, 'DB users.create: done');
  return doc.toObject() as UserRecord;
}

export async function invalidateSessionsBefore(id: string, at: Date): Promise<void> {
  log.debug({ userId: id, at }, 'DB users.updateOne: invalidating access tokens issued before this time');
  await UserModel.updateOne({ _id: id }, { $set: { sessionsValidAfter: at } });
}

/** Replaces the password and, in the same write, invalidates every access token issued before `at`. */
export async function setPassword(id: string, passwordHash: string, at: Date): Promise<void> {
  log.debug({ userId: id, at }, 'DB users.updateOne: storing the new password hash and invalidating older access tokens');
  await UserModel.updateOne({ _id: id }, { $set: { passwordHash, sessionsValidAfter: at } });
}

export async function search(
  filter: { q?: string; role?: Role },
  page: number,
  limit: number,
): Promise<{ users: UserProfile[]; total: number }> {
  const query: FilterQuery<UserRecord> = {};
  if (filter.role) query.role = filter.role;
  if (filter.q) {
    const pattern = new RegExp(escapeRegex(filter.q), 'i');
    query.$or = [{ email: pattern }, { name: pattern }];
  }
  log.debug({ q: filter.q, role: filter.role, page, limit }, 'DB users.find: searching users');
  const [users, total] = await Promise.all([
    UserModel.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<UserRecord[]>(),
    UserModel.countDocuments(query),
  ]);
  log.debug({ returned: users.length, total }, 'DB users.find: done');
  return { users: users.map(toProfile), total };
}

export async function setRole(id: string, role: Role): Promise<UserProfile | null> {
  log.debug({ userId: id, role }, 'DB users.findByIdAndUpdate: changing the role');
  const user = await UserModel.findByIdAndUpdate(id, { $set: { role } }, { new: true, runValidators: true }).lean<UserRecord>();
  log.debug({ userId: id, found: !!user }, 'DB users.findByIdAndUpdate: done');
  return user && toProfile(user);
}

export async function countByRole(role: Role): Promise<number> {
  log.debug({ role }, 'DB users.countDocuments: counting users with this role');
  const count = await UserModel.countDocuments({ role });
  log.debug({ role, count }, 'DB users.countDocuments: done');
  return count;
}

/** The account lookups other modules depend on. */
export interface UserDirectory {
  findProfile(id: string): Promise<UserProfile | null>;
  findProfileByEmail(email: string): Promise<UserProfile | null>;
  search(filter: { q?: string; role?: Role }, page: number, limit: number): Promise<{ users: UserProfile[]; total: number }>;
  setRole(id: string, role: Role): Promise<UserProfile | null>;
  countByRole(role: Role): Promise<number>;
}
