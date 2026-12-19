import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [app, store, css, index, sw] = await Promise.all([
  readFile(new URL('../app.js', import.meta.url), 'utf8'),
  readFile(new URL('../store.js', import.meta.url), 'utf8'),
  readFile(new URL('../app.css', import.meta.url), 'utf8'),
  readFile(new URL('../index.html', import.meta.url), 'utf8'),
  readFile(new URL('../sw.js', import.meta.url), 'utf8')
]);

assert.match(app, /const APP_VERSION = 'V3\.20';/);
assert.match(app, /usaha: String\(d\.profile \|\| 'Perusahaan'\)/, 'Export defaults to a neutral business name');
assert.match(app, /s31-color-summary/);
assert.match(app, /s31-compact-menu-grid/);
assert.match(app, /\['reminders'.*'Tagihan Supplier'\]/);
assert.match(app, /page === 'reminders'/);
assert.match(app, /data-send-multi-reminder=/);
assert.match(app, /data-action="sync-worker"/);
assert.match(app, /Notifikasi otomatis Android/);
assert.match(app, /data-action="test-android-push"/);
assert.match(app, /id="workerUrl"/);
assert.match(css, /s31-hero/);
assert.ok(app.includes("if (!/\\.csv$/i.test(file.name))"), 'CSV import accepts .csv filenames');
assert.match(app, /data-action="print-page"/);
assert.match(app, /page === 'masters'/);
assert.match(app, /page === 'customers'/);
assert.match(app, /page === 'products'/);
assert.match(app, /\['customers','Pelanggan','customer'\]/);
assert.match(app, /\['products','Produk','cash'\]/);
assert.match(app, /data-page=\"customers\"/);
assert.match(app, /page === 'sales'/);
assert.match(app, /page === 'purchases'/);
assert.match(app, /Laporan usaha/);
assert.match(app, /const creditAmt = Number\(invoice\.creditApplied \|\| 0\);/);
assert.match(app, /Saldo kredit supplier saat ini:/);
assert.match(app, /Laba kotor/);
assert.match(app, /sudah memperhitungkan retur penjualan/);
assert.match(app, /Akumulasi pembelian per supplier/);
assert.match(app, /data-action="new-purchase"/);
assert.match(app, /data-action="return-purchase"/);
assert.match(app, /data-action="apply-supplier-credit"/);
assert.match(app, /data-action="settle-supplier-credit"/);
assert.match(store, /Pembayaran melebihi sisa piutang setelah retur/);
assert.match(app, /S\.settleSupplierCredit\(/);
assert.match(app, /Number\(x\.reversedAmount\|\|0\)/);
assert.match(app, /S\.applySupplierCredit\(/);
assert.match(app, /S\.createPurchaseReturn\(/);
assert.match(app, /Riwayat retur pembelian/);
assert.match(app, /Kredit supplier/);
assert.match(app, /data-add-purchase-item/);
assert.match(app, /data-action="new-sale"/);
assert.match(app, /data-add-sale-item/);
assert.match(app, /data-pay-sale/);
assert.match(app, /data-action="new-master-customer"/);
assert.match(app, /data-action="new-master-product"/);
assert.match(app, /data-edit-customer=/);
assert.match(app, /data-edit-product=/);
assert.match(app, /S\.updateCustomer\(/);
assert.match(app, /S\.updateProduct\(/);
assert.match(app, /data-del-customer/);
assert.match(app, /data-del-product/);
assert.match(css, /\.bottomnav[^}]*overflow-x:auto/s);
assert.match(app, /if \(a === 'print-page'\) \{ window\.print\(\); return; \}/);
assert.match(css, /@media print\s*\{/);
assert.match(css, /\.bottomnav[^}]*display:none/s);
assert.match(index, /SAMOEDRA ONE V3\.\d+/);
assert.match(index, /name="theme-color" content="#0759b4"/);
assert.match(sw, /samoedra-one-enterprise-v109/);

assert.match(app, /class="neo-ai-title"/);
assert.match(app, /\['home'.*'Beranda'\]/);
assert.match(app, /\['reminders'.*'Tagihan Supplier'\]/);
assert.match(app, /\['products'.*'Produk'\]/);
assert.match(app, /\['datahub'.*'Data Master'\]/);
assert.match(app, /page === 'home'/);
assert.match(app, /Data Pelanggan & Supplier/);
assert.match(app, /<b>Promo & Hadiah<\/b>/);
assert.match(app, /data-promo-product-row/);
assert.match(app, /data-add-promo-product/);
assert.match(app, /promo_qty_/);
assert.match(app, /promo_unit_/);
assert.match(app, /Karton.*Botol.*Pack.*PCS/);
assert.match(app, /samoedra-promo-goods-units/);
assert.match(app, /Tambah satuan/);
assert.match(app, /S\.addPromoEntriesBatch\(/);
assert.match(store, /export function addPromoEntriesBatch\(/);

assert.match(app, /Satu database bersama untuk seluruh aktivitas SAMOEDRA ONE/);
assert.match(app, /Penjualan & Promo Hadiah/);
assert.match(app, /Pembelian, tagihan & penukaran/);
assert.match(app, /class="neo-ai-hero"/);
assert.match(app, /class="neo-modules"/);
assert.match(css, /\.neo-ai-hero/);

console.log('Print and mobile UI tests: PASS');
