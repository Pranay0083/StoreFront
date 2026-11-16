import type { Role } from '@storefront/contracts';
import type { FilterQuery } from 'mongoose';
import { escapeRegex } from '../../core/text';
import { UserModel, type UserRecord } from './user.model';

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

export class UserRepository {
  findById(id: string): Promise<UserRecord | null> {
    return UserModel.findById(id).lean<UserRecord>();
  }

  findByEmail(email: string): Promise<UserRecord | null> {
    return UserModel.findOne({ email: email.toLowerCase() }).lean<UserRecord>();
  }

  async findProfile(id: string): Promise<UserProfile | null> {
    const user = await this.findById(id);
    return user && toProfile(user);
  }

  async findProfileByEmail(email: string): Promise<UserProfile | null> {
    const user = await this.findByEmail(email);
    return user && toProfile(user);
  }

  async existsByEmail(email: string): Promise<boolean> {
    return (await UserModel.exists({ email: email.toLowerCase() })) !== null;
  }

  async create(user: NewUser): Promise<UserRecord> {
    const doc = await UserModel.create(user);
    return doc.toObject() as UserRecord;
  }

  async invalidateSessionsBefore(id: string, at: Date): Promise<void> {
    await UserModel.updateOne({ _id: id }, { $set: { sessionsValidAfter: at } });
  }

  async search(filter: { q?: string; role?: Role }, page: number, limit: number): Promise<{ users: UserProfile[]; total: number }> {
    const query: FilterQuery<UserRecord> = {};
    if (filter.role) query.role = filter.role;
    if (filter.q) {
      const pattern = new RegExp(escapeRegex(filter.q), 'i');
      query.$or = [{ email: pattern }, { name: pattern }];
    }
    const [users, total] = await Promise.all([
      UserModel.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<UserRecord[]>(),
      UserModel.countDocuments(query),
    ]);
    return { users: users.map(toProfile), total };
  }

  async setRole(id: string, role: Role): Promise<UserProfile | null> {
    const user = await UserModel.findByIdAndUpdate(id, { $set: { role } }, { new: true, runValidators: true }).lean<UserRecord>();
    return user && toProfile(user);
  }

  countByRole(role: Role): Promise<number> {
    return UserModel.countDocuments({ role });
  }
}

/** The account lookups other modules depend on. */
export type UserDirectory = Pick<UserRepository, 'findProfile' | 'findProfileByEmail' | 'search' | 'setRole' | 'countByRole'>;
