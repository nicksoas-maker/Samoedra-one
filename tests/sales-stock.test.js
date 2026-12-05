import assert from 'node:assert/strict';

class MemoryStorage {
  #data = new Map();
  getItem(key) { return this.#data.has(key) ? this.#data.get(key) : null; }
  setItem(key, value) { this.#data.set(key, String(value)); }
  removeItem(key) { this.#data.delete(key); }
  clear() { this.#data.clear(); }
}
globalThis.localStorage = new MemoryStorage();

const S = await import('../store.js');
const { exportBackupPayload, validateBackupPayload } = await import('../backup-engine.js');
await S.init();

const supplier = await S.addSupplier('Supplier Uji Alur Transaksi');
const customer = await S.addCustomer('Pelanggan Uji Alur Transaksi');
const product = await S.addProduct({
  name: 'Air Mineral Uji 600ml',
  supplierId: supplier.id,
  sku: 'TEST-600',
  unit: 'botol',
  stock: 0,
  costPrice: 8000,
  sellPrice: 12000
});
assert.equal(product.stock, 0);

const purchaseResult = await S.createPurchase({
  supplierId: supplier.id,
  date: '2026-12-05',
  dueDate: '2026-12-12',
  invoiceNumber: 'INV-TEST-001',
  items: [{ productId: product.id, quantity: 20, unitCost: 8000 }]
});
assert.equal(purchaseResult.purchase.total, 160000);
assert.equal((await S.listProducts()).find(x => x.id === product.id).stock, 20);
assert.equal((await S.listInvoices()).find(x => x.id === purchaseResult.invoice.id).total, 160000);

const sale = await S.createSale({
  customerId: customer.id,
  date: '2026-12-05',
  items: [{ productId: product.id, quantity: 3 }],
  paidAmount: 10000
});
assert.equal(sale.total, 36000);
assert.equal(sale.costTotal, 24000);
assert.equal(sale.profit, 12000);
assert.equal(sale.balance, 26000);
assert.equal((await S.listProducts()).find(x => x.id === product.id).stock, 17);

await assert.rejects(
  S.createSale({
    customerId: customer.id,
    date: '2026-12-05',
    items: [{ productId: product.id, quantity: 18 }],
    paidAmount: 0
  }),
  /Stok .* tidak cukup/
);

// Dua penjualan bersamaan tidak boleh menghabiskan stok yang sama dua kali.
const concurrentSales = await Promise.allSettled([
  S.createSale({ customerId: customer.id, date: '2026-12-05', items: [{ productId: product.id, quantity: 10 }], paidAmount: 0 }),
  S.createSale({ customerId: customer.id, date: '2026-12-05', items: [{ productId: product.id, quantity: 10 }], paidAmount: 0 })
]);
assert.equal(concurrentSales.filter(x => x.status === 'fulfilled').length, 1);
assert.equal(concurrentSales.filter(x => x.status === 'rejected').length, 1);
assert.equal((await S.listProducts()).find(x => x.id === product.id).stock, 7);

const saleItem = (await S.listSaleItems()).find(x => x.saleId === sale.id);
assert.ok(saleItem);
await S.addSalePayment(sale.id, 26000, '2026-12-05', 'Pelunasan uji');
assert.equal((await S.listSales()).find(x => x.id === sale.id).balance, 0);

const returned = await S.createSalesReturn({
  saleId: sale.id,
  date: '2026-12-05',
  items: [{ saleItemId: saleItem.id, quantity: 1 }],
  refundAmount: 12000,
  notes: 'Uji retur satu botol'
});
assert.equal(returned.return.total, 12000);
assert.equal(returned.return.refundAmount, 12000);
const afterReturn = (await S.listSales()).find(x => x.id === sale.id);
assert.equal(afterReturn.returnedAmount, 12000);
assert.equal(afterReturn.refundedAmount, 12000);
assert.equal(afterReturn.balance, 0);
assert.equal(afterReturn.profit, 8000);
assert.equal((await S.listProducts()).find(x => x.id === product.id).stock, 8);

const movements = (await S.listStockMovements()).filter(x => x.productId === product.id);
assert.equal(movements.reduce((n, x) => n + x.quantity, 0), 8);
assert.ok(movements.some(x => x.type === 'purchase' && x.quantity === 20));
assert.ok(movements.some(x => x.type === 'sale' && x.quantity === -3));
assert.ok(movements.some(x => x.type === 'return' && x.quantity === 1));

const cashflows = await S.listCashflows();
assert.equal(cashflows.filter(x => x.referenceType === 'sale_payment').reduce((n, x) => n + x.amount, 0), 36000);
assert.equal(cashflows.filter(x => x.referenceType === 'sales_return').reduce((n, x) => n + x.amount, 0), 12000);

const backup = await exportBackupPayload();
assert.doesNotThrow(() => validateBackupPayload(backup), 'Backup harus konsisten setelah pembelian, penjualan, pelunasan, dan retur');
const { snapshot } = await import('../storage-idb.js');
const snapshotData = await snapshot();
assert.ok(snapshotData.sales.some(x => x.id === sale.id), 'Snapshot harus memuat transaksi penjualan');
assert.ok(snapshotData.salesReturns.some(x => x.saleId === sale.id), 'Snapshot harus memuat retur yang terkait');
assert.ok(snapshotData.stockMovements.some(x => x.productId === product.id), 'Snapshot harus memuat mutasi stok terkait');
assert.ok(snapshotData.cashflows.some(x => x.referenceType === 'sales_return'), 'Snapshot harus memuat arus kas retur');
console.log('Sales, purchase, stock, payment, return and backup integrity tests: PASS');
