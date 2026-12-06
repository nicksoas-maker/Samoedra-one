// Central permission policy for SAMOEDRA ONE.
// This helper is intentionally deny-by-default. Call it in server handlers;
// client-side menu visibility is never an authorization boundary.

const PERMISSIONS = Object.freeze({
  owner: [
    'dashboard.read',
    'customers.read','customers.write',
    'products.read','products.write',
    'suppliers.read','suppliers.write',
    'sales.read','sales.create','sales.update','sales.void','sales.discount.approve',
    'payments.read','payments.create','payments.refund',
    'purchases.read','purchases.create','purchases.update',
    'supplier_bills.read','supplier_bills.pay',
    'inventory.read','inventory.adjust','inventory.transfer',
    'returns.read','returns.create','returns.approve',
    'reports.read','reports.export',
    'backups.export','backups.restore',
    'settings.manage','users.read','users.invite','users.manage',
    'audit.read','business.manage'
  ],
  admin: [
    'dashboard.read',
    'customers.read','customers.write',
    'products.read','products.write',
    'suppliers.read','suppliers.write',
    'sales.read','sales.create','sales.update','sales.void','sales.discount.approve',
    'payments.read','payments.create','payments.refund',
    'purchases.read','purchases.create','purchases.update',
    'supplier_bills.read','supplier_bills.pay',
    'inventory.read','inventory.adjust','inventory.transfer',
    'returns.read','returns.create','returns.approve',
    'reports.read','reports.export',
    'backups.export','backups.restore',
    'settings.manage','users.read','users.invite','users.manage',
    'audit.read'
  ],
  manager: [
    'dashboard.read',
    'customers.read','customers.write',
    'products.read','products.write',
    'suppliers.read','suppliers.write',
    'sales.read','sales.create','sales.update','sales.discount.approve',
    'payments.read','payments.create',
    'purchases.read','purchases.create','purchases.update',
    'supplier_bills.read','supplier_bills.pay',
    'inventory.read','inventory.adjust','inventory.transfer',
    'returns.read','returns.create','returns.approve',
    'reports.read','reports.export','settings.manage','audit.read'
  ],
  cashier: [
    'dashboard.read','customers.read','products.read','suppliers.read',
    'sales.read','sales.create','payments.read','payments.create',
    'inventory.read','returns.read','returns.create','reports.read'
  ],
  sales: [
    'dashboard.read','customers.read','products.read',
    'sales.read','sales.create','payments.read','payments.create',
    'inventory.read','returns.read','returns.create','reports.read'
  ],
  warehouse: [
    'dashboard.read','products.read','suppliers.read',
    'purchases.read','purchases.create','inventory.read','inventory.adjust',
    'inventory.transfer','returns.read','returns.create','reports.read'
  ],
  viewer: [
    'dashboard.read','customers.read','products.read','suppliers.read',
    'sales.read','payments.read','purchases.read','supplier_bills.read',
    'inventory.read','returns.read','reports.read'
  ]
});

const KNOWN_PERMISSIONS = new Set(Object.values(PERMISSIONS).flat());

export function hasPermission(role, permission) {
  if (typeof role !== 'string' || typeof permission !== 'string') return false;
  if (!KNOWN_PERMISSIONS.has(permission)) return false;
  return PERMISSIONS[role]?.includes(permission) === true;
}

export function canAccessBusiness(membership) {
  if (!membership || typeof membership !== 'object') return false;
  return membership.accountStatus === 'active'
    && membership.membershipStatus === 'active'
    && typeof membership.sessionBusinessId === 'string'
    && membership.sessionBusinessId.length > 0
    && membership.sessionBusinessId === membership.resourceBusinessId;
}

export function getRolePermissions(role) {
  return Array.isArray(PERMISSIONS[role]) ? [...PERMISSIONS[role]] : [];
}
