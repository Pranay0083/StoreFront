import { z } from 'zod';
import type { Permission, Role } from './rbac';

export const MIN_PASSWORD_LENGTH = 6;

/** The shopper the demo seed creates; the sign-in page offers to fill it in and the browser tests sign in as it. */
export const DEMO_CUSTOMER = { email: 'customer@storefront.dev', name: 'Demo Customer', password: 'Customer@123' } as const;

/** The admin the browser-test API server seeds (`backend/scripts/e2e-server.ts`); never a real account. */
export const E2E_ADMIN = { email: 'admin@storefront.dev', password: 'Admin@12345' } as const;

/** The rules for choosing a password, shared by sign-up and password change. */
const NewPasswordField = z
  .string({ required_error: 'Password is required' })
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  .max(100, 'Password cannot exceed 100 characters');

export const RegisterSchema = z
  .object({
    name: z
      .string({ required_error: 'Name is required' })
      .min(2, 'Name must be at least 2 characters')
      .max(80, 'Name cannot exceed 80 characters'),
    email: z.string({ required_error: 'Email is required' }).email('Please provide a valid email address'),
    password: NewPasswordField,
  })
  .strict();
export type RegisterInput = z.infer<typeof RegisterSchema>;

export const LoginSchema = z
  .object({
    email: z.string({ required_error: 'Email is required' }).email('Please provide a valid email address'),
    password: z.string({ required_error: 'Password is required' }).min(1, 'Password cannot be empty'),
  })
  .strict();
export type LoginInput = z.infer<typeof LoginSchema>;

export const ChangePasswordSchema = z
  .object({
    currentPassword: z.string({ required_error: 'Current password is required' }).min(1, 'Current password is required'),
    newPassword: NewPasswordField,
  })
  .strict();
export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>;

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  permissions: Permission[];
}

export interface AuthSessionInfo {
  id: string;
  createdAt: string;
  lastUsedAt: string;
  ip?: string;
  userAgent?: string;
  current: boolean;
}
