import assert from 'node:assert/strict';
import { canAccessBusiness, getRolePermissions, hasPermission } from '../authorization.js';

// Explicit allow cases
assert.equal(hasPermission('owner', 'business.manage'), true);
assert.equal(hasPermission('cashier', 'sales.create'), true);
assert.equal(hasPermission('warehouse', 'inventory.adjust'), true);
assert.equal(hasPermission('viewer', 'reports.read'), true);

// Explicit deny cases and unknown input
assert.equal(hasPermission('admin', 'business.manage'), false, 'admin cannot transfer/own a business');
assert.equal(hasPermission('cashier', 'sales.void'), false);
assert.equal(hasPermission('sales', 'products.write'), false);
assert.equal(hasPermission('viewer', 'reports.export'), false);
assert.equal(hasPermission('unknown-role', 'dashboard.read'), false);
assert.equal(hasPermission('owner', 'invented.permission'), false);
assert.equal(hasPermission(null, 'dashboard.read'), false);

// Returned permission lists must not mutate the policy.
const list = getRolePermissions('cashier');
list.push('business.manage');
assert.equal(hasPermission('cashier', 'business.manage'), false);
assert.deepEqual(getRolePermissions('unknown-role'), []);

// Tenant isolation: both account and membership must be active, and IDs must match.
const validMembership = {
  accountStatus: 'active',
  membershipStatus: 'active',
  sessionBusinessId: 'business-A',
  resourceBusinessId: 'business-A'
};
assert.equal(canAccessBusiness(validMembership), true);
assert.equal(canAccessBusiness({ ...validMembership, resourceBusinessId: 'business-B' }), false);
assert.equal(canAccessBusiness({ ...validMembership, membershipStatus: 'revoked' }), false);
assert.equal(canAccessBusiness({ ...validMembership, accountStatus: 'suspended' }), false);
assert.equal(canAccessBusiness({ ...validMembership, sessionBusinessId: '' }), false);
assert.equal(canAccessBusiness(null), false);

console.log('Authorization policy tests: PASS');
