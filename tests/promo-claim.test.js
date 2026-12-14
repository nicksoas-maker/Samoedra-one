import assert from 'node:assert/strict';
import { exportBackupPayload, validateBackupPayload } from '../backup-engine.js';
import { exportMasterCSV, importMasterCSV } from '../master-transfer.js';
import { previewProductReportCSV, saveProductReportRows, listProductReportRows, exportProductReportCSV } from '../product-report-transfer.js';

class MemoryStorage {
  #data = new Map();
  failKey = null;
  getItem(key) { return this.#data.has(key) ? this.#data.get(key) : null; }
  setItem(key, value) { if (key === this.failKey) { this.failKey = null; throw new Error('Simulated storage full'); } this.#data.set(key, String(value)); }
  removeItem(key) { this.#data.delete(key); }
  clear() { this.#data.clear(); }
}
globalThis.localStorage = new MemoryStorage();

const S = await import('../store.js');
const legacyDb = await import('../storage-idb.js');
await legacyDb.put('promoDistributors',{id:'legacy-mayora-id',name:'Mayora',createdAt:'2026-01-01'});
await legacyDb.put('promoProducts',{id:'legacy-pucuk-id',name:'Teh Pucuk',distributorId:'legacy-mayora-id',distributorName:'Mayora'});
await legacyDb.put('promoEntries',{id:'legacy-entry-id',shop:'Toko Lama',brand:'Teh Pucuk',product:'Teh Pucuk',distributor:'Mayora',distributorId:'legacy-mayora-id',productId:'legacy-pucuk-id',collectionDate:'2026-12-01',cashAmount:1000,items:[],redeemedCash:0,redeemedItems:[]});
await S.init();
const migratedMayora = (await S.listSuppliers()).find(x => x.name === 'Mayora');
assert.ok(migratedMayora,'Distributor lama dimigrasikan menjadi supplier utama');
assert.equal((await S.listPromoDistributors()).find(x => x.name === 'Mayora').id,migratedMayora.id,'Supplier dan distributor harus memakai ID yang sama');
assert.equal((await S.listPromoProducts()).find(x => x.id === 'legacy-pucuk-id').distributorId,migratedMayora.id,'Produk lama harus diarahkan ke master gabungan');
assert.equal((await S.listPromoEntries()).find(x => x.id === 'legacy-entry-id').distributorId,migratedMayora.id,'Riwayat promo lama harus diarahkan ke master gabungan');
const sharedCreated = await S.addSupplier('Wings Bersama');
assert.equal((await S.listPromoDistributors()).find(x => x.id === sharedCreated.id).name,'Wings Bersama','Supplier baru otomatis tersedia sebagai distributor');
await assert.rejects(S.addPromoDistributor('wings bersama'),/sudah terdaftar/,'Distributor tidak boleh didaftarkan ulang sebagai supplier berbeda');


const masterCustomer = await S.addPromoCustomer('Toko Uji Database');
assert.equal(masterCustomer.name, 'Toko Uji Database');
assert.ok((await S.listPromoCustomers()).some(x => x.id === masterCustomer.id), 'Pelanggan baru harus tersimpan');
await assert.rejects(S.addPromoCustomer(' toko uji database '), /sudah terdaftar/);
const masterDistributor = await S.addPromoDistributor('Distributor Uji Database');
assert.equal(masterDistributor.name, 'Distributor Uji Database');
assert.ok((await S.listPromoDistributors()).some(x => x.id === masterDistributor.id), 'Distributor baru harus tersimpan');
await assert.rejects(S.addPromoDistributor(' distributor uji database '), /sudah terdaftar/);

const dateValidationSupplier = await S.addSupplier('Supplier Uji Validasi Tanggal');
await assert.rejects(S.addInvoice({
  supplierId: dateValidationSupplier.id, invoiceNumber: 'INV-BAD-DATE',
  issueDate: '2026-02-31', dueDate: '2026-03-10', total: 10000
}), /Tanggal faktur/);
await assert.rejects(S.addInvoice({
  supplierId: dateValidationSupplier.id, invoiceNumber: 'INV-REVERSED-DATE',
  issueDate: '2026-12-10', dueDate: '2026-12-09', total: 10000
}), /jatuh tempo tidak boleh sebelum/);

const paymentSupplier = await S.addSupplier('Supplier Uji Atomic');
const paymentInvoice = await S.addInvoice({
  supplierId: paymentSupplier.id,
  invoiceNumber: 'INV-ATOMIC-001',
  issueDate: '2026-12-05',
  dueDate: '2026-12-10',
  total: 100000
});
// Faktur dengan riwayat pembayaran void tetap harus dipertahankan agar relasi backup tidak yatim.
const voidHistorySupplier = await S.addSupplier('Supplier Uji Riwayat Void');
const voidHistoryInvoice = await S.addInvoice({
  supplierId: voidHistorySupplier.id,
  invoiceNumber: 'INV-VOID-HISTORY-001',
  issueDate: '2026-12-05',
  dueDate: '2026-12-10',
  total: 50000
});
const dbForVoidHistory = await import('../storage-idb.js');
await dbForVoidHistory.put('invoicePayments', {
  id: 'payment-void-history-test',
  invoiceId: voidHistoryInvoice.id,
  amount: 10000,
  paymentDate: '2026-12-05',
  voided: true
});
await assert.rejects(S.removeInvoice(voidHistoryInvoice.id), /riwayat pembayaran/);
assert.ok((await S.listInvoices()).some(x => x.id === voidHistoryInvoice.id), 'Faktur dengan riwayat void harus tetap tersimpan');
const backupAfterVoidDeleteAttempt = await exportBackupPayload();
assert.doesNotThrow(() => validateBackupPayload(backupAfterVoidDeleteAttempt), 'Backup harus tetap valid setelah percobaan hapus faktur void');

const paymentBefore = {
  invoice: (await S.listInvoices()).find(x => x.id === paymentInvoice.id),
  payments: (await S.listPayments()).length,
  cashflows: (await S.listCashflows()).length
};
globalThis.localStorage.failKey = 'samoedra_one_v2_fallback_cashflows';
await assert.rejects(S.addPayment(paymentInvoice.id, 25000, '2026-12-05', 'uji transaksi atomik'), /gagal disimpan|penukaran gagal/i);
const paymentAfter = {
  invoice: (await S.listInvoices()).find(x => x.id === paymentInvoice.id),
  payments: (await S.listPayments()).length,
  cashflows: (await S.listCashflows()).length
};
assert.equal(paymentAfter.invoice.paidAmount, paymentBefore.invoice.paidAmount, 'Saldo faktur tidak boleh berubah jika transaksi gagal');
assert.equal(paymentAfter.payments, paymentBefore.payments, 'Riwayat pembayaran tidak boleh tertinggal sebagian');
assert.equal(paymentAfter.cashflows, paymentBefore.cashflows, 'Arus kas tidak boleh tertinggal sebagian');


await assert.rejects(
  S.addPromoEntry({ shop: 'Toko Salah', brand: 'Aquviva', collectionDate: '2026-02-31', cashAmount: 1000 }),
  /Tanggal penerimaan/
);

const sri = await S.addPromoEntry({
  shop: 'Toko Sri', brand: 'Aquviva', distributor: 'Distributor A',
  collectionDate: '2026-12-01', cashAmount: 35000,
  items: [{ name: 'Botol Aquviva 700ml', quantity: 7 }]
});
const masterCheck = await S.addPromoEntry({
  shop: 'Toko Database Uji', brand: 'Mayora Uji', distributor: 'Distributor Uji',
  collectionDate: '2026-12-02', cashAmount: 5000,
  items: [{ name: 'Aquviva', quantity: 7, unit: 'botol' }]
});
assert.equal(masterCheck.items[0].unit, 'botol');
assert.equal(S.promoCustomerStatus(masterCheck), 'Belum Tukar');
assert.ok((await S.listPromoCustomers()).some(x => x.name === 'Toko Database Uji'));
assert.ok((await S.listPromoBrands()).some(x => x.name === 'Mayora Uji'));
const savedDistributor = (await S.listPromoDistributors()).find(x => x.name === 'Distributor Uji');
const savedProduct = (await S.listPromoProducts()).find(x => x.name === 'Mayora Uji');
assert.ok(savedDistributor, 'Distributor tersimpan sebagai master');
assert.ok(savedProduct, 'Produk tersimpan sebagai master');
assert.equal(savedProduct.distributorId, savedDistributor.id, 'Produk terhubung ke distributor yang benar');
await assert.rejects(S.addPromoProduct('Mayora Uji', savedDistributor.id), /sudah terdaftar/);
const wings = await S.addPromoDistributor('Wings Uji');
const wingsProduct = await S.addPromoProduct('Aquviva Uji', wings.id);
assert.equal(wingsProduct.distributorName, 'Wings Uji');
assert.equal(wingsProduct.distributorId, wings.id);
await S.setPromoCustomerStatus(masterCheck.id, 'Sudah Tukar');
assert.equal(S.promoCustomerStatus((await S.listPromoEntries()).find(x => x.id === masterCheck.id)), 'Sudah Tukar');
assert.equal(S.promoEntryStatus((await S.listPromoEntries()).find(x => x.id === masterCheck.id)), 'Belum ditukar');

const unitSplit = await S.addPromoEntry({
  shop: 'Toko Satuan Uji', brand: 'Aquviva', distributor: 'Distributor Satuan',
  collectionDate: '2026-12-03', cashAmount: 0,
  items: [{ name: 'Aquviva', quantity: 5, unit: 'botol' }, { name: 'Aquviva', quantity: 2, unit: 'karton' }]
});
await S.redeemPromoBatch({
  distributor: 'Distributor Satuan', redemptionDate: '2026-12-04',
  allocations: [{ entryId: unitSplit.id, cashHanded: 0, items: [{ name: 'Aquviva', quantity: 5, unit: 'botol' }] }]
});
assert.equal(S.promoEntryStatus((await S.listPromoEntries()).find(x => x.id === unitSplit.id)), 'Sebagian ditukar');
await S.redeemPromoBatch({
  distributor: 'Distributor Satuan', redemptionDate: '2026-12-05',
  allocations: [{ entryId: unitSplit.id, cashHanded: 0, items: [{ name: 'Aquviva', quantity: 2, unit: 'karton' }] }]
});
assert.equal(S.promoEntryStatus((await S.listPromoEntries()).find(x => x.id === unitSplit.id)), 'Sudah ditukar');

const maju = await S.addPromoEntry({
  shop: 'Toko Maju', brand: 'Le Minerale', distributor: 'Distributor A',
  collectionDate: '2026-12-02', cashAmount: 10000,
  items: [{ name: 'Botol 600ml', quantity: 4 }]
});

const first = await S.redeemPromoBatch({
  distributor: 'Distributor A', redemptionDate: '2026-12-04',
  allocations: [
    { entryId: sri.id, cashHanded: 15000, cashReplacement: 15000,
      items: [{ name: 'Botol Aquviva 700ml', quantity: 3 }],
      replacementItems: [{ name: 'Botol Aquviva 700ml', quantity: 3 }] },
    { entryId: maju.id, cashHanded: 10000, cashReplacement: 10000,
      items: [{ name: 'Botol 600ml', quantity: 4 }],
      replacementItems: [{ name: 'Botol 600ml', quantity: 4 }] }
  ]
});
assert.equal(first.cashHanded, 25000);
assert.equal(first.allocations.length, 2);
assert.equal(first.shop, '2 toko');

let entries = await S.listPromoEntries();
assert.equal(S.promoEntryStatus(entries.find(x => x.id === sri.id)), 'Sebagian ditukar');
assert.equal(S.promoEntryStatus(entries.find(x => x.id === maju.id)), 'Sudah ditukar');

const second = await S.redeemPromoBatch({
  distributor: 'Distributor A', redemptionDate: '2026-12-05',
  allocations: [{ entryId: sri.id, cashHanded: 20000, cashReplacement: 20000,
    items: [{ name: 'Botol Aquviva 700ml', quantity: 4 }] }]
});
assert.equal(second.cashHanded, 20000);
entries = await S.listPromoEntries();
assert.equal(S.promoEntryStatus(entries.find(x => x.id === sri.id)), 'Sudah ditukar');

const distributorB = await S.addPromoEntry({
  shop: 'Toko B', brand: 'Teh Pucuk', distributor: 'Distributor B',
  collectionDate: '2026-12-03', cashAmount: 5000
});
const historyBefore = (await S.listPromoRedemptions()).length;
await assert.rejects(
  S.redeemPromoBatch({
    distributor: 'Distributor A', redemptionDate: '2026-12-05',
    allocations: [{ entryId: distributorB.id, cashHanded: 5000 }]
  }),
  /Pisahkan penukaran/
);
assert.equal((await S.listPromoRedemptions()).length, historyBefore);
await assert.rejects(
  S.redeemPromoBatch({
    distributor: 'Distributor B', redemptionDate: '2026-02-31',
    allocations: [{ entryId: distributorB.id, cashHanded: 5000 }]
  }),
  /Tanggal penukaran/
);
assert.equal((await S.listPromoRedemptions()).length, historyBefore);

const unlockedBatch = await S.addPromoEntry({
  shop: 'Toko Kunci Batch', brand: 'Aquviva',
  collectionDate: '2026-12-03', cashAmount: 5000
});
await S.redeemPromoBatch({
  distributor: 'Distributor A', redemptionDate: '2026-12-05',
  allocations: [{ entryId: unlockedBatch.id, cashHanded: 1000 }]
});
entries = await S.listPromoEntries();
assert.equal(entries.find(x => x.id === unlockedBatch.id).distributor, 'Distributor A');
await assert.rejects(
  S.redeemPromoBatch({
    distributor: 'Distributor B', redemptionDate: '2026-12-06',
    allocations: [{ entryId: unlockedBatch.id, cashHanded: 1000 }]
  }),
  /tercatat untuk distributor/
);

const unlockedSingle = await S.addPromoEntry({
  shop: 'Toko Kunci Single', brand: 'Teh Pucuk',
  collectionDate: '2026-12-03', cashAmount: 5000
});
await S.redeemPromoEntry(unlockedSingle.id, {
  distributor: 'Distributor C', redemptionDate: '2026-12-05', cashHanded: 1000
});
entries = await S.listPromoEntries();
assert.equal(entries.find(x => x.id === unlockedSingle.id).distributor, 'Distributor C');
await assert.rejects(
  S.redeemPromoEntry(unlockedSingle.id, {
    distributor: 'Distributor D', redemptionDate: '2026-12-06', cashHanded: 1000
  }),
  /sudah tercatat untuk distributor/
);


const cashOnly = await S.addPromoEntry({
  shop: 'Toko Uang Saja', brand: 'Teh Pucuk',
  collectionDate: '2026-12-03', cashAmount: 12000
});
const cashOnlyRedemption = await S.redeemPromoBatch({
  distributor: 'Distributor Uang', redemptionDate: '2026-12-05',
  allocations: [{ entryId: cashOnly.id, cashHanded: 12000, cashReplacement: 11000 }]
});
assert.equal(cashOnlyRedemption.cashHanded, 12000);
assert.equal(cashOnlyRedemption.cashReplacement, 11000);
entries = await S.listPromoEntries();
assert.equal(S.promoEntryStatus(entries.find(x => x.id === cashOnly.id)), 'Sudah ditukar');

const itemsOnly = await S.addPromoEntry({
  shop: 'Toko Barang Saja', brand: 'Aquviva',
  collectionDate: '2026-12-03',
  items: [{ name: 'Tutup Botol Unik / 700ml', quantity: 2 }]
});
await S.redeemPromoEntry(itemsOnly.id, {
  distributor: 'Distributor Barang', redemptionDate: '2026-12-05',
  items: [{ name: 'Tutup Botol Unik / 700ml', quantity: 1 }],
  replacementItems: [{ name: 'Botol Pengganti', quantity: 1 }]
});
entries = await S.listPromoEntries();
assert.equal(S.promoEntryStatus(entries.find(x => x.id === itemsOnly.id)), 'Sebagian ditukar');
await assert.rejects(
  S.redeemPromoEntry(itemsOnly.id, {
    distributor: 'Distributor Barang', redemptionDate: '2026-12-06',
    items: [{ name: 'Tutup Botol Unik / 700ml', quantity: 2 }]
  }),
  /melebihi sisa/
);
await S.redeemPromoEntry(itemsOnly.id, {
  distributor: 'Distributor Barang', redemptionDate: '2026-12-06',
  items: [{ name: 'Tutup Botol Unik / 700ml', quantity: 1 }]
});
entries = await S.listPromoEntries();
assert.equal(S.promoEntryStatus(entries.find(x => x.id === itemsOnly.id)), 'Sudah ditukar');


// Dua penukaran bersamaan tidak boleh memakai saldo hadiah yang sama.
const concurrent = await S.addPromoEntry({
  shop: 'Toko Uji Bersamaan', brand: 'Aquviva',
  collectionDate: '2026-12-05',
  items: [{ name: 'Botol 600ml', quantity: 10 }]
});
const concurrentResults = await Promise.allSettled([
  S.redeemPromoBatch({
    distributor: 'Distributor Bersamaan', redemptionDate: '2026-12-05',
    allocations: [{ entryId: concurrent.id, items: [{ name: 'Botol 600ml', quantity: 7 }] }]
  }),
  S.redeemPromoEntry(concurrent.id, {
    distributor: 'Distributor Bersamaan', redemptionDate: '2026-12-05',
    items: [{ name: 'Botol 600ml', quantity: 7 }]
  })
]);
assert.equal(concurrentResults.filter(x => x.status === 'fulfilled').length, 1);
assert.equal(concurrentResults.filter(x => x.status === 'rejected').length, 1);
entries = await S.listPromoEntries();
const concurrentSaved = entries.find(x => x.id === concurrent.id);
assert.equal(concurrentSaved.redeemedItems.find(x => x.name === 'Botol 600ml').quantity, 7);

const unsafeIdBackup = structuredClone(await exportBackupPayload());
unsafeIdBackup.data.promoEntries[0].id = 'bad\"><img src=x onerror=alert(1)>';
assert.throws(() => validateBackupPayload(unsafeIdBackup), /ID promoEntries tidak valid/);

const backup = await exportBackupPayload();
assert.ok(validateBackupPayload(backup).promoDistributors.some(x => x.id === sharedCreated.id), 'Backup harus membawa master distributor/supplier gabungan');
assert.equal(backup.schemaVersion, 11);
assert.equal(validateBackupPayload(backup).promoEntries.length, (await S.listPromoEntries()).length);
assert.ok(validateBackupPayload(backup).promoDistributors.length >= 2);
assert.ok(validateBackupPayload(backup).promoProducts.length >= 2);
const damagedBackup = structuredClone(backup);
damagedBackup.data.promoEntries[0].redeemedItems = [{ name: 'Barang Palsu', quantity: 999 }];
assert.throws(() => validateBackupPayload(damagedBackup), /melebihi hadiah asal/);



// Backup V1 lama tanpa toko promo tetap dapat dipulihkan sebagai data promo kosong.
const legacyBackup = structuredClone(backup);
legacyBackup.schemaVersion = 1;
delete legacyBackup.data.promoEntries;
delete legacyBackup.data.promoRedemptions;
const restoredLegacy = validateBackupPayload(legacyBackup);
assert.deepEqual(restoredLegacy.promoEntries, []);
assert.deepEqual(restoredLegacy.promoRedemptions, []);

// Rincian barang pada setiap alokasi distributor juga harus tervalidasi.
const damagedAllocation = structuredClone(backup);
damagedAllocation.data.promoRedemptions[0].allocations[0].replacementItems = [{ name: 'Barang Rusak', quantity: 0 }];
assert.throws(() => validateBackupPayload(damagedAllocation), /Barang pengganti per toko tidak valid/);

// Tanggal kalender yang mustahil harus ditolak saat memeriksa backup.
const invalidDateBackup = structuredClone(backup);
invalidDateBackup.data.promoEntries[0].collectionDate = '2026-02-31';
assert.throws(() => validateBackupPayload(invalidDateBackup), /Tanggal hadiah promo/);

// Pemulihan fallback harus mengembalikan data lama jika penulisan salah satu store gagal.
const db = await import('../storage-idb.js');
const beforeRestore = await db.snapshot();
const replacementData = structuredClone(beforeRestore);
replacementData.meta = [...replacementData.meta, { id: 'restore-test', key: 'restore-test', value: true }];
localStorage.failKey = 'samoedra_one_v2_fallback_promoEntries';
await assert.rejects(db.replaceAllAtomic(replacementData), /Pemulihan backup gagal/);
assert.deepEqual(await db.snapshot(), beforeRestore);

// Master distributor dan produk harus dapat berkembang tanpa batas dua entri.
for (let i = 1; i <= 12; i++) {
  const distributor = await S.addPromoDistributor('Distributor Bebas ' + i);
  const productName = 'Produk Uji ' + i + ' ' + 'Nama Panjang '.repeat(5);
  const product = await S.addPromoProduct(productName, distributor.id);
  assert.equal(product.distributorId, distributor.id);
  assert.equal(product.distributorName, distributor.name);
}
const allDistributors = await S.listPromoDistributors();
const allProducts = await S.listPromoProducts();
assert.ok(allDistributors.length >= 16, 'Master distributor tidak dibatasi dua entri');
assert.ok(allProducts.length >= 16, 'Master produk tidak dibatasi dua entri');

// Jika IndexedDB tersedia tetapi gagal dibuka, aplikasi tidak boleh diam-diam
// berpindah ke localStorage kosong karena itu membuat data lama tampak hilang.
const previousIndexedDB = globalThis.indexedDB;
globalThis.indexedDB = { open() { throw new Error('Simulated IndexedDB open failure'); } };
const guardedDb = await import('../storage-idb.js?fail-closed-test');
await assert.rejects(guardedDb.all('meta'), /tidak dapat dibuka/);
if (previousIndexedDB === undefined) delete globalThis.indexedDB;
else globalThis.indexedDB = previousIndexedDB;

// Dua pembayaran bersamaan tidak boleh melunasi faktur melebihi nilai tagihan.
const concurrentPaymentSupplier = await S.addSupplier('Supplier Uji Pembayaran Bersamaan');
const concurrentPaymentInvoice = await S.addInvoice({
  supplierId: concurrentPaymentSupplier.id,
  invoiceNumber: 'INV-CONCURRENT-001',
  issueDate: '2026-12-05',
  dueDate: '2026-12-10',
  total: 100000
});
const concurrentPayments = await Promise.allSettled([
  S.addPayment(concurrentPaymentInvoice.id, 70000, '2026-12-05', 'uji bersamaan A'),
  S.addPayment(concurrentPaymentInvoice.id, 70000, '2026-12-05', 'uji bersamaan B')
]);
assert.equal(concurrentPayments.filter(x => x.status === 'fulfilled').length, 1);
assert.equal(concurrentPayments.filter(x => x.status === 'rejected').length, 1);
const concurrentInvoiceSaved = (await S.listInvoices()).find(x => x.id === concurrentPaymentInvoice.id);
assert.equal(concurrentInvoiceSaved.paidAmount, 70000, 'Total pembayaran tidak boleh melebihi nilai faktur');
assert.equal((await S.listPayments()).filter(x => x.invoiceId === concurrentPaymentInvoice.id).length, 1);
const concurrentPaymentRows = await S.listPayments();
const concurrentPaymentIds = new Set(concurrentPaymentRows.filter(p => p.invoiceId === concurrentPaymentInvoice.id).map(p => p.id));
assert.equal((await S.listCashflows()).filter(x => x.referenceType === 'invoice_payment' && concurrentPaymentIds.has(x.referenceId)).length, 1);

// Data fallback yang rusak tidak boleh diam-diam dibaca sebagai database kosong.
const corruptFallbackKey = 'samoedra_one_v2_fallback_meta';
localStorage.setItem(corruptFallbackKey, '{data-rusak');
const corruptFallbackDb = await import('../storage-idb.js?corrupt-fallback-test');
await assert.rejects(corruptFallbackDb.all('meta'), /Data lokal meta rusak/);
localStorage.removeItem(corruptFallbackKey);

// Impor/ekspor master data CSV yang kompatibel dengan Excel.
const transfer = await import('../master-transfer.js');
const transferCSV = [
  'jenis,nama,distributor',
  'supplier,"Supplier Impor, Baru",',
  'pelanggan,"Toko ""Sinar"" Baru",',
  'distributor,"Distributor Impor",',
  'produk,"Minuman, Rasa ""Madu""","Distributor Impor"'
].join('\r\n');
const transferResult = await transfer.importMasterCSV(transferCSV);
assert.equal(transferResult.suppliers, 2, 'Supplier dan distributor disimpan sebagai satu master gabungan');
assert.equal(transferResult.customers, 1);
assert.equal(transferResult.distributors, 2, 'Jumlah distributor mencerminkan master gabungan');
assert.equal(transferResult.products, 1);
const importedSupplier = (await S.listSuppliers()).find(x => x.name === 'Supplier Impor, Baru');
assert.ok(importedSupplier);
const importedDistributor = (await S.listPromoDistributors()).find(x => x.name === 'Distributor Impor');
const importedProduct = (await S.listPromoProducts()).find(x => x.name === 'Minuman, Rasa "Madu"');
assert.equal(importedProduct.distributorId, importedDistributor.id);
const sameTransfer = await transfer.importMasterCSV(transferCSV);
assert.equal(sameTransfer.added, 0, 'Impor ulang tidak boleh menggandakan master');
const semicolonImport = await transfer.importMasterCSV('type;name;distributor\r\nsupplier;Supplier Excel Lokal;');
assert.equal(semicolonImport.suppliers, 1, 'CSV pemisah titik koma dari Excel harus didukung');
const exportedMasterCSV = await transfer.exportMasterCSV();
assert.ok(exportedMasterCSV.startsWith('\uFEFF"jenis","nama","supplier"'));
await assert.rejects(transfer.importMasterCSV('jenis,nama,distributor\r\nproduk,Produk Tanpa Distributor,Tidak Ada'), /belum terdaftar/);
const productCountBeforeInvalidImport = (await S.listPromoProducts()).length;
await assert.rejects(transfer.importMasterCSV('jenis,nama,distributor\r\nproduk,Produk Gagal,Distributor Tidak Ada'), /belum terdaftar/);
assert.equal((await S.listPromoProducts()).length, productCountBeforeInvalidImport, 'Impor tidak valid tidak boleh menulis sebagian data');

const removableCustomer=await S.addPromoCustomer('Pelanggan Uji Hapus Aman');
await S.removePromoCustomer(removableCustomer.id);
assert.ok(!(await S.listPromoCustomers()).some(x=>x.id===removableCustomer.id));
const protectedCustomer=await S.addPromoCustomer('Pelanggan Uji Terpakai');
await S.addPromoEntry({shop:protectedCustomer.name,brand:'Produk Pelanggan Terpakai',distributor:'Supplier Pelanggan Terpakai',collectionDate:'2026-12-05',cashAmount:1000});
await assert.rejects(S.removePromoCustomer(protectedCustomer.id),/riwayat transaksi atau hadiah promo/);
const removableProduct=await S.addPromoProduct('Produk Uji Hapus Aman',savedDistributor.id);
await S.removePromoProduct(removableProduct.id);
assert.ok(!(await S.listPromoProducts()).some(x=>x.id===removableProduct.id));
const protectedProduct=await S.addPromoProduct('Produk Uji Terpakai',savedDistributor.id);
await S.addPromoEntry({shop:'Toko Produk Terpakai',brand:protectedProduct.name,productId:protectedProduct.id,distributorId:savedDistributor.id,distributor:savedDistributor.name,collectionDate:'2026-12-05',cashAmount:1000});
await assert.rejects(S.removePromoProduct(protectedProduct.id),/stok atau riwayat transaksi/);
const salesCustomer=await S.addCustomer('Pelanggan Penjualan Uji','081234567890','Jl. Uji 1','Pelanggan aktif');
const salesProduct=await S.addProduct({name:'Air Mineral Uji 600ml',supplierId:savedDistributor.id,sku:'AM-600-UJI',unit:'botol',stock:10,costPrice:3000,sellPrice:5000});
assert.equal(salesProduct.stock,10);
const stockBeforeSale=(await S.listProducts()).find(x=>x.id===salesProduct.id).stock;
const sale=await S.createSale({customerId:salesCustomer.id,date:'2026-12-05',paidAmount:4000,items:[{productId:salesProduct.id,quantity:2}]});
assert.equal(sale.total,10000);
assert.equal(sale.costTotal,6000);
assert.equal(sale.profit,4000);
assert.equal(sale.balance,6000);
assert.equal(sale.status,'partial');
assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).stock,stockBeforeSale-2);
assert.equal((await S.listSaleItems()).filter(x=>x.saleId===sale.id).length,1);
assert.ok((await S.listStockMovements()).some(x=>x.productId===salesProduct.id&&x.type==='sale'&&x.quantity===-2));
assert.ok((await S.listCashflows()).some(x=>x.referenceType==='sale_payment'&&x.amount===4000));
await assert.rejects(S.createSale({customerId:salesCustomer.id,date:'2026-12-05',paidAmount:0,items:[{productId:salesProduct.id,quantity:99}]}),/Stok .* tidak cukup/);
assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).stock,8,'Stok tidak boleh berubah saat penjualan gagal');
const salePayment=await S.addSalePayment(sale.id,6000,'2026-12-05','Pelunasan uji');
assert.equal(salePayment.amount,6000);
const paidSale=(await S.listSales()).find(x=>x.id===sale.id);
assert.equal(paidSale.paidAmount,10000);
assert.equal(paidSale.balance,0);
assert.equal(paidSale.status,'paid');
await assert.rejects(S.addSalePayment(sale.id,1,'2026-12-05','kelebihan'),/melebihi sisa piutang/);
const salesReturn=await S.createSalesReturn({saleId:sale.id,date:'2026-12-05',items:[{saleItemId:(await S.listSaleItems()).find(x=>x.saleId===sale.id).id,quantity:1}]});
assert.equal(salesReturn.return.total,5000);
assert.equal(salesReturn.return.refundAmount,5000,'Retur atas nota lunas otomatis mengembalikan nilai barang');
assert.equal(salesReturn.sale.balance,0);
assert.equal(salesReturn.sale.returnedAmount,5000);
assert.equal(salesReturn.sale.refundedAmount,5000);
assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).stock,9,'Barang retur harus menambah stok kembali');
assert.ok((await S.listStockMovements()).some(x=>x.productId===salesProduct.id&&x.type==='return'&&x.quantity===1));
assert.ok((await S.listCashflows()).some(x=>x.referenceType==='sales_return'&&x.amount===5000&&x.type==='expense'));
await assert.rejects(S.createSalesReturn({saleId:sale.id,date:'2026-12-05',items:[{saleItemId:(await S.listSaleItems()).find(x=>x.saleId===sale.id).id,quantity:2}]}),/Jumlah retur melebihi/);
const salesBackup=await exportBackupPayload();
assert.equal(salesBackup.schemaVersion,11);
assert.ok(validateBackupPayload(salesBackup).sales.some(x=>x.id===sale.id),'Backup harus menyimpan transaksi penjualan');
assert.ok(validateBackupPayload(salesBackup).salesReturns.some(x=>x.id===salesReturn.return.id),'Backup harus menyimpan retur penjualan');
const brokenReturnQty=structuredClone(salesBackup);brokenReturnQty.data.salesReturnItems[0].quantity=99;
assert.throws(()=>validateBackupPayload(brokenReturnQty),/Rincian retur penjualan|Jumlah retur melebihi/,'Backup harus menolak jumlah retur yang tidak cocok dengan nota');
const unpaidSale=await S.createSale({customerId:salesCustomer.id,date:'2026-12-05',paidAmount:0,items:[{productId:salesProduct.id,quantity:1}]});
const unpaidSaleItem=(await S.listSaleItems()).find(x=>x.saleId===unpaidSale.id);
const unpaidReturn=await S.createSalesReturn({saleId:unpaidSale.id,date:'2026-12-05',items:[{saleItemId:unpaidSaleItem.id,quantity:1}]});
assert.equal(unpaidReturn.return.refundAmount,0,'Retur nota belum dibayar cukup mengurangi piutang tanpa arus kas keluar');
assert.equal(unpaidReturn.sale.balance,0,'Retur harus mengurangi piutang pelanggan secara benar');
const partlyPaidAfterReturn=await S.createSale({customerId:salesCustomer.id,date:'2026-12-05',paidAmount:0,items:[{productId:salesProduct.id,quantity:2}]});
const partlyPaidItem=(await S.listSaleItems()).find(x=>x.saleId===partlyPaidAfterReturn.id);
const partlyReturned=await S.createSalesReturn({saleId:partlyPaidAfterReturn.id,date:'2026-12-05',items:[{saleItemId:partlyPaidItem.id,quantity:1}]});
assert.equal(partlyReturned.sale.balance,5000,'Retur sebagian harus menyisakan piutang bersih');
await assert.rejects(S.addSalePayment(partlyPaidAfterReturn.id,6000,'2026-12-05','Melebihi piutang bersih'),/melebihi sisa piutang setelah retur/);
const remainingPayment=await S.addSalePayment(partlyPaidAfterReturn.id,5000,'2026-12-05','Pelunasan sisa setelah retur');
assert.equal((await S.listSales()).find(x=>x.id===partlyPaidAfterReturn.id).balance,0,'Pembayaran tepat sebesar sisa piutang harus melunasi nota');
assert.equal((await S.listCashflows()).find(x=>x.referenceId===remainingPayment.id).amount,5000);

assert.equal((await S.listCashflows()).filter(x=>x.referenceType==='sales_return'&&x.amount>0).length,1,'Retur tanpa pengembalian uang tidak membuat arus kas keluar');
const duplicateReturnItem=(await S.listSaleItems()).find(x=>x.saleId===sale.id);
await assert.rejects(S.createSalesReturn({saleId:sale.id,date:'2026-12-05',items:[{saleItemId:duplicateReturnItem.id,quantity:1},{saleItemId:duplicateReturnItem.id,quantity:1}]}),/Jumlah retur melebihi/,'Baris retur ganda tidak boleh melampaui jumlah nota');
const legacyV6=structuredClone(salesBackup);legacyV6.schemaVersion=6;legacyV6.version=6;delete legacyV6.data.salesReturns;delete legacyV6.data.salesReturnItems;const legacySale=legacyV6.data.sales.find(x=>x.id===sale.id);delete legacySale.returnedAmount;delete legacySale.refundedAmount;delete legacySale.returnedCostTotal;legacySale.balance=legacySale.total-legacySale.paidAmount;legacySale.profit=legacySale.total-legacySale.costTotal;
assert.deepEqual(validateBackupPayload(legacyV6).salesReturns,[],'Backup versi 6 harus tetap dapat dipulihkan setelah penambahan retur');
const purchaseResult=await S.createPurchase({supplierId:savedDistributor.id,date:'2026-12-05',dueDate:'2026-12-12',invoiceNumber:'FAKTUR-PEMBELIAN-UJI',items:[{productId:salesProduct.id,quantity:5,unitCost:2500}]});
assert.equal(purchaseResult.purchase.total,12500);
assert.equal(purchaseResult.invoice.total,12500);
assert.equal(purchaseResult.invoice.status,'unpaid');
const purchaseLine=(await S.listPurchaseItems()).find(x=>x.purchaseId===purchaseResult.purchase.id);
await S.adjustStock({productId:salesProduct.id,quantity:-12,date:'2026-12-05',note:'Uji stok minimum retur ganda'});
await assert.rejects(S.createPurchaseReturn({purchaseId:purchaseResult.purchase.id,date:'2026-12-05',items:[{purchaseItemId:purchaseLine.id,quantity:1},{purchaseItemId:purchaseLine.id,quantity:1}]}),/Stok tidak cukup/);
assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).stock,1,'Retur multi-baris tidak boleh membuat stok negatif');
await S.adjustStock({productId:salesProduct.id,quantity:12,date:'2026-12-05',note:'Pulihkan stok setelah uji'});

assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).stock,13);

assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).costPrice,2808);
assert.ok((await S.listStockMovements()).some(x=>x.productId===salesProduct.id&&x.type==='purchase'&&x.quantity===5));
assert.ok((await S.listPurchaseItems()).some(x=>x.purchaseId===purchaseResult.purchase.id));
assert.ok((await S.listInvoices()).some(x=>x.id===purchaseResult.invoice.id&&x.purchaseId===purchaseResult.purchase.id));
const datedPurchase=await S.createPurchase({supplierId:savedDistributor.id,date:'2026-12-14',invoiceDate:'2026-12-11',tempoDays:14,items:[{productId:salesProduct.id,quantity:1,unitCost:1}]});
assert.equal(datedPurchase.purchase.date,'2026-12-14','Tanggal pengiriman harus tetap terpisah');
assert.equal(datedPurchase.invoice.issueDate,'2026-12-11','Tanggal faktur harus mengikuti input faktur');
assert.equal(datedPurchase.invoice.tempoDays,14);
assert.equal(datedPurchase.invoice.dueDate,'2026-12-25','Jatuh tempo dihitung dari tanggal faktur ditambah tempo');
await assert.rejects(S.createPurchase({supplierId:savedDistributor.id,date:'2026-12-05',invoiceDate:'2026-12-05',tempoDays:3651,items:[{productId:salesProduct.id,quantity:1,unitCost:1}]}),/Tempo pembayaran harus bilangan bulat/);
await assert.rejects(S.createPurchase({supplierId:savedDistributor.id,date:'2026-12-05',invoiceDate:'tanggal-tidak-valid',tempoDays:14,items:[{productId:salesProduct.id,quantity:1,unitCost:1}]}),/Tanggal pengiriman atau faktur tidak valid/);
await assert.rejects(S.createPurchase({supplierId:savedDistributor.id,date:'2026-12-05',dueDate:'2026-12-05',items:[{productId:salesProduct.id,quantity:1,unitCost:1},{productId:'produk-bukan-supplier',quantity:1,unitCost:1}]}),/Produk tidak terdaftar/);
const purchaseBackup=await exportBackupPayload();
assert.equal(purchaseBackup.schemaVersion,11);
assert.ok(validateBackupPayload(purchaseBackup).purchases.some(x=>x.id===purchaseResult.purchase.id),'Backup harus menyimpan pembelian');
const adjustment=await S.adjustStock({productId:salesProduct.id,quantity:3,date:'2026-12-05',note:'Stok opname - selisih lebih'});
assert.equal(adjustment.product.stock,16);
assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).stock,16);
assert.ok((await S.listStockMovements()).some(x=>x.productId===salesProduct.id&&x.type==='adjustment'&&x.quantity===3));
const reduction=await S.adjustStock({productId:salesProduct.id,quantity:-2,date:'2026-12-05',note:'Barang rusak'});
assert.equal(reduction.product.stock,14);
await assert.rejects(S.adjustStock({productId:salesProduct.id,quantity:-99,date:'2026-12-05',note:'Koreksi'}),/Stok akhir tidak boleh kurang dari nol/);
await assert.rejects(S.adjustStock({productId:salesProduct.id,quantity:1,date:'2026-12-05',note:''}),/Alasan penyesuaian wajib diisi/);
const firstPurchaseReturn=await S.createPurchaseReturn({purchaseId:purchaseResult.purchase.id,date:'2026-12-05',items:[{purchaseItemId:purchaseLine.id,quantity:1}]});
assert.equal(firstPurchaseReturn.return.total,2500);
assert.equal(firstPurchaseReturn.invoice.returnedAmount,2500);
assert.equal(firstPurchaseReturn.invoice.supplierCredit,0);
assert.equal(firstPurchaseReturn.invoice.status,'unpaid');
assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).stock,13,'Retur pembelian mengurangi stok kembali');
assert.ok((await S.listStockMovements()).some(x=>x.productId===salesProduct.id&&x.type==='purchase_return'&&x.quantity===-1));
await S.addPayment(purchaseResult.invoice.id,10000,'2026-12-05','Pelunasan setelah retur');
const secondPurchaseReturn=await S.createPurchaseReturn({purchaseId:purchaseResult.purchase.id,date:'2026-12-05',items:[{purchaseItemId:purchaseLine.id,quantity:1}]});
assert.equal(secondPurchaseReturn.invoice.returnedAmount,5000);
assert.equal(secondPurchaseReturn.invoice.supplierCredit,2500,'Retur setelah tagihan dibayar menghasilkan kredit supplier');
assert.equal(secondPurchaseReturn.invoice.status,'paid');
assert.equal((await S.listProducts()).find(x=>x.id===salesProduct.id).stock,12);
await assert.rejects(S.addPayment(purchaseResult.invoice.id,1,'2026-12-05','Pembayaran berlebih'),/melebihi sisa tagihan setelah retur/);
await assert.rejects(S.createPurchaseReturn({purchaseId:purchaseResult.purchase.id,date:'2026-12-05',items:[{purchaseItemId:purchaseLine.id,quantity:99}]}),/Jumlah retur melebihi/);
const creditedPurchase=await S.createPurchase({supplierId:savedDistributor.id,date:'2026-12-05',dueDate:'2026-12-12',invoiceNumber:'TAGIHAN-TUJUAN-KREDIT-UJI',items:[{productId:salesProduct.id,quantity:2,unitCost:2500}]});
const targetInvoice=creditedPurchase.invoice;
const creditApplication=await S.applySupplierCredit({invoiceId:targetInvoice.id,amount:2000,date:'2026-12-05',note:'Potong tagihan berikutnya'});
assert.equal(creditApplication.invoice.creditApplied,2000);
await assert.rejects(S.removeInvoice(targetInvoice.id),/tidak dapat dihapus/,'Faktur yang menerima alokasi kredit tidak boleh dihapus');
assert.equal((await S.listInvoices()).find(x=>x.id===purchaseResult.invoice.id).supplierCredit,500,'Saldo kredit asal berkurang setelah dialokasikan');
assert.equal((await S.listInvoices()).find(x=>x.id===targetInvoice.id).creditApplied,2000);
const creditedPurchaseLine=(await S.listPurchaseItems()).find(x=>x.purchaseId===creditedPurchase.purchase.id);
const returnedCreditedPurchase=await S.createPurchaseReturn({purchaseId:creditedPurchase.purchase.id,date:'2026-12-05',items:[{purchaseItemId:creditedPurchaseLine.id,quantity:1}]});
assert.equal(returnedCreditedPurchase.invoice.creditApplied,0,'Retur harus membalik kredit yang sebelumnya dipakai untuk membayar faktur');
assert.equal((await S.listInvoices()).find(x=>x.id===purchaseResult.invoice.id).supplierCredit,2500,'Kredit asal harus pulih setelah faktur tujuan diretur');
assert.equal((await S.listSupplierCreditApplications()).find(x=>x.targetInvoiceId===targetInvoice.id).reversedAmount,2000);

assert.equal((await S.listSupplierCreditApplications()).reduce((n,x)=>n+x.amount,0),2000);
const supplierRefund=await S.settleSupplierCredit({invoiceId:purchaseResult.invoice.id,amount:500,date:'2026-12-05',note:'Supplier mengembalikan uang'});
assert.equal(supplierRefund.invoice.supplierCredit,2000);
assert.equal((await S.listSupplierCreditSettlements()).reduce((n,x)=>n+x.amount,0),500);
assert.ok((await S.listCashflows()).some(x=>x.type==='income'&&x.category==='Pengembalian uang supplier'&&x.amount===500));
await assert.rejects(S.settleSupplierCredit({invoiceId:purchaseResult.invoice.id,amount:2001,date:'2026-12-05'}),/melebihi saldo kredit supplier/);

await assert.rejects(S.applySupplierCredit({invoiceId:targetInvoice.id,amount:6000,date:'2026-12-05'}),/melebihi sisa tagihan tujuan/);
await assert.rejects(S.addPayment(targetInvoice.id,5001,'2026-12-05','Pembayaran melebihi sisa setelah kredit'),/melebihi sisa tagihan setelah retur/);


const adjustmentBackup=validateBackupPayload(await exportBackupPayload());
assert.ok(adjustmentBackup.stockMovements.some(x=>x.type==='adjustment'&&x.quantity===3),'Backup harus menyimpan mutasi penyesuaian stok');
const fullReturnBackup=validateBackupPayload(await exportBackupPayload());
assert.equal(fullReturnBackup.purchaseReturns.length,3,'Backup harus menyimpan seluruh retur pembelian');
assert.ok(fullReturnBackup.purchaseReturnItems.length>=2,'Backup harus menyimpan rincian retur pembelian');
assert.equal(fullReturnBackup.supplierCreditApplications.length,1,'Backup harus menyimpan alokasi kredit supplier');
assert.equal(fullReturnBackup.supplierCreditSettlements.length,1,'Backup harus menyimpan pengembalian uang supplier');
assert.equal(fullReturnBackup.invoices.find(x=>x.id===purchaseResult.invoice.id).supplierCredit,2000);
assert.equal(fullReturnBackup.invoices.find(x=>x.id===targetInvoice.id).creditApplied,0);

const brokenPurchaseReturn=structuredClone(await exportBackupPayload());brokenPurchaseReturn.data.purchaseReturnItems[0].quantity=99;
assert.throws(()=>validateBackupPayload(brokenPurchaseReturn),/Rincian retur pembelian|Jumlah retur pembelian/,'Backup harus menolak jumlah retur pembelian yang tidak konsisten');

const validIntegrityBackup=await exportBackupPayload();
const brokenSaleBalance=structuredClone(validIntegrityBackup);brokenSaleBalance.data.sales.find(x=>x.id===sale.id).balance=1;
assert.throws(()=>validateBackupPayload(brokenSaleBalance),/Saldo piutang penjualan/,'Backup harus menolak saldo piutang yang tidak cocok');
const brokenSaleItems=structuredClone(validIntegrityBackup);brokenSaleItems.data.saleItems.find(x=>x.saleId===sale.id).lineTotal+=100;
assert.throws(()=>validateBackupPayload(brokenSaleItems),/Total nota tidak sesuai/,'Backup harus menolak total nota yang berbeda dari rincian barang');
const brokenMovementDate=structuredClone(validIntegrityBackup);brokenMovementDate.data.stockMovements.find(x=>x.productId===salesProduct.id).date='2026-02-31';
assert.throws(()=>validateBackupPayload(brokenMovementDate),/Mutasi stok/,'Backup harus menolak tanggal mutasi stok yang tidak valid');
const brokenPurchaseTotal=structuredClone(validIntegrityBackup);brokenPurchaseTotal.data.purchases.find(x=>x.id===purchaseResult.purchase.id).total+=1;
assert.throws(()=>validateBackupPayload(brokenPurchaseTotal),/Total pembelian tidak sesuai/,'Backup harus menolak total pembelian yang tidak cocok dengan rincian');
const csvImport=`jenis,nama,supplier,no_hp,alamat,catatan,kode_produk,satuan,stok,harga_modal,harga_jual
supplier,Supplier CSV Uji,,,,,,,,
pelanggan,Toko CSV Uji,,081299998888,Jalan CSV,Langganan,,,,
produk,Air Mineral CSV 600ml,Supplier CSV Uji,,,,SKU-CSV-600,botol,25,2500,4000
`;
const csvResult=await importMasterCSV(csvImport);
assert.equal(csvResult.suppliers,1);
assert.equal(csvResult.customers,1);
assert.equal(csvResult.products,1);
const csvProduct=(await S.listProducts()).find(x=>x.name==='Air Mineral CSV 600ml');
assert.equal(csvProduct.stock,25);
assert.equal(csvProduct.costPrice,2500);
assert.equal(csvProduct.sellPrice,4000);
assert.equal(csvProduct.sku,'SKU-CSV-600');
assert.ok((await S.listStockMovements()).some(x=>x.productId===csvProduct.id&&x.type==='adjustment'&&x.quantity===25&&x.note==='Stok awal dari impor Excel/CSV'),'Impor stok awal harus tercatat dalam riwayat mutasi stok');
const csvCustomer=(await S.listCustomers()).find(x=>x.name==='Toko CSV Uji');
assert.equal(csvCustomer.phone,'081299998888');
assert.equal(csvCustomer.address,'Jalan CSV');
const exportedMasters=await exportMasterCSV();
assert.match(exportedMasters,/harga_modal/);
assert.match(exportedMasters,/SKU-CSV-600/);
const concurrentCsv=`jenis,nama,supplier,stok,harga_modal,harga_jual
supplier,Supplier Import Serentak,,,,,
produk,Produk Import Serentak,Supplier Import Serentak,7,1000,1500
`;
const concurrentImports=await Promise.all([importMasterCSV(concurrentCsv),importMasterCSV(concurrentCsv)]);
assert.equal(concurrentImports.reduce((n,x)=>n+x.added,0),2,'Impor file yang sama bersamaan hanya boleh menambahkan master satu kali');
const importedRaceProduct=(await S.listProducts()).find(x=>x.name==='Produk Import Serentak');
assert.equal(importedRaceProduct.stock,7);
assert.equal((await S.listStockMovements()).filter(x=>x.productId===importedRaceProduct.id&&x.note==='Stok awal dari impor Excel/CSV').reduce((n,x)=>n+x.quantity,0),7,'Stok awal tidak boleh tercatat dua kali saat impor bersamaan');
// Master pelanggan dan produk juga harus terlindungi dari input ganda bersamaan.
const raceSupplier = await S.addSupplier('Supplier Produk Race');
const customerRace = await Promise.allSettled([
  S.addCustomer('Pelanggan Race'),
  S.addCustomer('pelanggan race')
]);
assert.equal(customerRace.filter(x=>x.status==='fulfilled').length,1);
assert.equal(customerRace.filter(x=>x.status==='rejected').length,1);
const productRace = await Promise.allSettled([
  S.addProduct({name:'Produk Race',supplierId:raceSupplier.id,unit:'dus',stock:0,costPrice:1000,sellPrice:1500}),
  S.addProduct({name:'produk race',supplierId:raceSupplier.id,unit:'dus',stock:0,costPrice:1000,sellPrice:1500})
]);
assert.equal(productRace.filter(x=>x.status==='fulfilled').length,1);
assert.equal(productRace.filter(x=>x.status==='rejected').length,1);
// Master supplier dan nomor faktur harus tetap unik saat dua input datang bersamaan.
const concurrentSupplierNames = await Promise.allSettled([
  S.addSupplier('Supplier Bersamaan Unik'),
  S.addSupplier('supplier bersamaan unik')
]);
assert.equal(concurrentSupplierNames.filter(x=>x.status==='fulfilled').length,1);
assert.equal(concurrentSupplierNames.filter(x=>x.status==='rejected').length,1);
const invoiceSupplier = concurrentSupplierNames.find(x=>x.status==='fulfilled').value;
const concurrentInvoices = await Promise.allSettled([
  S.addInvoice({supplierId:invoiceSupplier.id,invoiceNumber:'INV-RACE-01',issueDate:'2026-12-05',dueDate:'2026-12-10',total:50000}),
  S.addInvoice({supplierId:invoiceSupplier.id,invoiceNumber:'inv-race-01',issueDate:'2026-12-05',dueDate:'2026-12-10',total:50000})
]);
assert.equal(concurrentInvoices.filter(x=>x.status==='fulfilled').length,1);
assert.equal(concurrentInvoices.filter(x=>x.status==='rejected').length,1);
await assert.rejects(S.addCashflow('transfer','Operasional','Jenis tidak sah',1000,'2026-12-05'),/Jenis arus kas tidak valid/);
await assert.rejects(S.addCashflow('expense','Operasional','Tanggal tidak sah',1000,'2026-02-31'),/Tanggal arus kas tidak valid/);
await assert.rejects(S.addCashflow('expense','','Kategori kosong',1000,'2026-12-05'),/Kategori arus kas wajib diisi/);
const manualCashflow = await S.addCashflow('expense','Operasional','Biaya uji validasi',1000,'2026-12-05');
assert.equal(manualCashflow.type,'expense');
assert.equal(manualCashflow.amount,1000);
const reportCsv='Nama Produk,Satuan,Jumlah Terjual,Total Profit\nProduk Uji,KARTON,12,1234.5678\nCLAIM HADIAH,PCS,2,-250.25\nProduk Uji,KARTON,1,100\n';
const reportPreview=previewProductReportCSV(reportCsv);
assert.equal(reportPreview.totalRows,3);
assert.equal(reportPreview.uniqueProducts,2);
assert.equal(reportPreview.duplicateRows,1);
assert.equal(reportPreview.negativeRows,1);
assert.ok(Math.abs(reportPreview.totalProfit-1084.3178)<1e-9);
await saveProductReportRows(reportPreview,'uji-laporan.csv');
await saveProductReportRows(reportPreview,'uji-laporan.csv');
const savedReportRows=await listProductReportRows();
assert.equal(savedReportRows.length,3,'Import ulang file yang sama tidak boleh menggandakan baris');
const reportBackup=validateBackupPayload(await exportBackupPayload());
assert.equal(reportBackup.productReportRows.length,3,'Backup harus menyertakan laporan produk yang diimpor');
assert.equal(savedReportRows.filter(x=>x.classification==='supplier_reward_exchange').length,1);
assert.equal(savedReportRows.find(x=>x.productName==='CLAIM HADIAH').totalProfit,-250.25);
const exportedReport=await exportProductReportCSV();
assert.match(exportedReport,/CLAIM HADIAH/);
assert.match(exportedReport,/Penukaran hadiah\/klaim supplier/);
console.log('Promo Claim data tests: PASS');
