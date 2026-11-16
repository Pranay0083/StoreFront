import { describe, expect, it } from 'vitest';
import { hasPermission, permissionsFor, STAFF_ROLES } from './rbac';

describe('rbac', () => {
  it('gives customers no permissions', () => {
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
});
