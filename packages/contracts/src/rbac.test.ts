import { describe, expect, it } from 'vitest';
import { hasPermission, isStaff, permissionsFor, ROLES, STAFF_ROLES } from './rbac';

describe('rbac', () => {
  it('gives admins every permission and customers none', () => {
    for (const role of ROLES) for (const p of permissionsFor(role)) expect(hasPermission('admin', p)).toBe(true);
    for (const p of ['users:manage', 'audit:read', 'jobs:manage', 'experiments:manage'] as const)
      expect(hasPermission('admin', p)).toBe(true);
    expect(permissionsFor('customer')).toEqual([]);
  });

  it('keeps staff roles least-privileged', () => {
    expect(hasPermission('support', 'chats:read')).toBe(true);
    expect(hasPermission('support', 'orders:manage')).toBe(false);
    expect(hasPermission('fulfillment', 'orders:manage')).toBe(true);
    expect(hasPermission('fulfillment', 'catalog:write')).toBe(false);
    expect(hasPermission('catalog_manager', 'promotions:write')).toBe(true);
    expect(hasPermission('catalog_manager', 'users:manage')).toBe(false);
    for (const role of STAFF_ROLES.filter(r => r !== 'admin')) {
      expect(hasPermission(role, 'users:manage')).toBe(false);
      expect(hasPermission(role, 'audit:read')).toBe(false);
    }
  });

  it('counts every role but customer as staff', () => {
    expect(ROLES.filter(isStaff)).toEqual(STAFF_ROLES);
  });
});
