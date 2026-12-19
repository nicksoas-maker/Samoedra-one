import * as S from './store.js';
import { requestPersistentStorage, getStorageMode, snapshot as snapshotDatabase } from './storage-idb.js';
import { exportBackupPayload, restoreBackupPayload } from './backup-engine.js';
import { exportMasterCSV, importMasterCSV } from './master-transfer.js';
import { previewProductReportCSV, saveProductReportRows, listProductReportRows, exportProductReportCSV } from './product-report-transfer.js';
import { KASIR_SAKU_PRODUCT_NAMES } from './kasir-saku-product-names.js';

const APP_VERSION = 'V3.20';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PAGE_STATE_KEY = 'samoedra-one-last-page-v1';
/* Selalu mulai dari Dashboard/Beranda. Halaman terakhir tidak dipulihkan
   agar aplikasi tidak langsung terbuka di ruang AI atau modul lain. */
let page = 'home';
function persistLastPage() {
  try { localStorage.setItem(PAGE_STATE_KEY, page); } catch (_) {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') persistLastPage();
});
let modal = null;
let search = '';
let aiMessages = [];
let aiBusy = false;

const nav = [
  ['home', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>', 'Beranda'],
  ['reminders', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg>', 'Tagihan Supplier'],
  ['products', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="M3 8v9l9 5 9-5V8M12 13v9"/></svg>', 'Produk'],
  ['datahub', '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-1.5A4.5 4.5 0 0 1 7 14h4a4.5 4.5 0 0 1 4.5 4.5V20M17 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5a4 4 0 0 1 3.5 4V20"/></svg>', 'Data Master']
];

const today = () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const part = (type) => parts.find((item) => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
};
const fmt = S.money;

function formatIndoDate(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '-';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(dt);
}

function toast(msg) {
  const n = document.createElement('div');
  n.className = 'toast';
  n.textContent = msg;
  document.body.append(n);
  setTimeout(() => n.remove(), 2800);
}


async function uploadReceiptPhotoToDrive(photoDataUrl, invoiceValues) {
  if (!photoDataUrl) return null;
  try {
    const suppliers = await S.listSuppliers();
    const supplier = suppliers.find(x => x.id === invoiceValues.supplierId);
    if (!supplier) throw new Error('Supplier tidak ditemukan.');
    const response = await fetch('/api/drive/upload', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      credentials:'same-origin',
      body:JSON.stringify({
        photoDataUrl,
        supplierId:supplier.id,
        supplierName:supplier.name,
        invoiceNumber:invoiceValues.invoiceNumber || '',
        issueDate:invoiceValues.issueDate || ''
      })
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || 'Unggah Google Drive gagal.');
    toast('Foto nota berhasil masuk Google Drive.');
    return {driveFileId:result.driveFileId,driveViewUrl:result.driveViewUrl};
  } catch (error) {
    toast('Foto tetap tersimpan di HP. Google Drive belum terhubung atau unggah gagal.');
    return null;
  }
}

async function syncInvoicesAfterLocalSave() {
  const cfg = await S.getReminderConfig();
  if (!cfg.workerUrl) {
    toast('Tagihan tersimpan di HP. Sinkronisasi server belum diatur.');
    return { synced: false };
  }
  try {
    const result = await S.syncInvoicesToWorker();
    toast('Tagihan tersimpan dan tersinkron ke server (' + result.invoiceCount + ').');
    return result;
  } catch (error) {
    toast('Tersimpan di HP, tetapi sinkronisasi gagal: ' + (error.message || 'Periksa koneksi.'));
    return { synced: false, error };
  }
}

function daysUntilDue(dueDate) {
  if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return 9999;
  const [ty, tm, td] = today().split('-').map(Number);
  const [dy, dm, dd] = dueDate.split('-').map(Number);
  const baseUtc = Date.UTC(ty, tm - 1, td);
  const dueUtc = Date.UTC(dy, dm - 1, dd);
  return Math.round((dueUtc - baseUtc) / 86400000);
}

function availableSupplierCredit(supplierId,returns,applications,settlements){
 const rows=returns.filter(r=>r.supplierId===supplierId).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.createdAt).localeCompare(String(b.createdAt)));
 const previous=new Map();let total=0;
 for(const r of rows){let added=Number.isSafeInteger(r.supplierCreditAdded)?r.supplierCreditAdded:Math.max(0,Number(r.supplierCredit||0)-(previous.get(r.invoiceId)||0));previous.set(r.invoiceId,Math.max(previous.get(r.invoiceId)||0,Number(r.supplierCredit||0)));const used=applications.filter(x=>x.purchaseReturnId===r.id).reduce((n,x)=>n+Math.max(0,Number(x.amount||0)-Number(x.reversedAmount||0)),0)+settlements.filter(x=>x.purchaseReturnId===r.id).reduce((n,x)=>n+Number(x.amount||0),0);total+=Math.max(0,added-used);}
 return total;
}
function isInvoicePaid(i) {
  return Number(i.paidAmount || 0)+Number(i.creditApplied||0) >= Number(i.total || 0)-Number(i.returnedAmount||0);
}

function dueInvoices(invoices) {
  // Tampilkan semua tagihan yang belum lunas, termasuk yang jatuh temponya
  // masih lebih dari 7 hari. Jarak 7 hari hanya periode pengingat dekat,
  // bukan batas penyimpanan atau batas tampilan tagihan.
  return invoices
    .filter((i) => !isInvoicePaid(i) && i.dueDate)
    .map((i) => ({ ...i, daysLeft: daysUntilDue(i.dueDate) }))
    .sort((a, b) => a.daysLeft - b.daysLeft);
}


function reminderCategoryHtml(invoices, suppliers, compact = false) {
  const categories = [
    { key: 'overdue', title: 'MELEWATI JATUH TEMPO', short: 'TERLAMBAT', color: '#252525', text: '#ffffff', test: x => x.daysLeft < 0 },
    { key: 'today', title: 'JATUH TEMPO HARI INI', short: 'HARI INI', color: '#e53935', text: '#ffffff', test: x => x.daysLeft === 0 },
    { key: 'h1', title: 'H-1', short: 'H-1 · BESOK', color: '#fbc02d', text: '#493500', test: x => x.daysLeft === 1 },
    { key: 'h2', title: 'H-2', short: 'H-2', color: '#2e9d50', text: '#ffffff', test: x => x.daysLeft === 2 }
  ];
  const remaining = invoice => Math.max(0, Number(invoice.total || 0) - Number(invoice.returnedAmount || 0) - Number(invoice.paidAmount || 0) - Number(invoice.creditApplied || 0));
  const groups = categories.map(category => {
    const rows = invoices.filter(category.test).filter(invoice => remaining(invoice) > 0);
    const total = rows.reduce((sum, invoice) => sum + remaining(invoice), 0);
    const cards = rows.map(invoice => {
      const supplier = suppliers.find(item => item.id === invoice.supplierId);
      return '<div class="supplier-invoice-item"><div class="supplier-invoice-top"><div><small>SUPPLIER</small><b>' + esc(supplier?.name || 'Supplier tidak diketahui') + '</b></div><span class="badge">' + esc(category.title) + '</span></div><div class="supplier-invoice-info"><div><small>Jatuh tempo</small><b>' + esc(formatIndoDate(invoice.dueDate)) + '</b></div><div><small>Sisa tagihan</small><b class="supplier-invoice-amount">' + fmt(remaining(invoice)) + '</b></div></div><div class="supplier-invoice-actions"><button class="btn light small" data-edit-invoice="' + invoice.id + '">Edit</button><button class="btn danger small" data-del-invoice="' + invoice.id + '">Hapus</button><button class="btn small" data-pay="' + invoice.id + '">Bayar</button><button class="btn wa small" data-send-multi-reminder="' + invoice.id + '">Kirim pengingat</button></div></div>';
    }).join('');
    const body = cards || '<div class="empty">Tidak ada tagihan.</div>';
    if (compact) {
      const supplierNames = [...new Set(rows.map(invoice => suppliers.find(item => item.id === invoice.supplierId)?.name || 'Supplier tidak diketahui'))];
      const supplierText = supplierNames.length ? supplierNames.join(', ').toLocaleUpperCase('id-ID') : 'TIDAK ADA SUPPLIER';
      return '<details class="s1-reminder-tile s1-reminder-' + category.key + '" style="background:' + category.color + ';color:' + category.text + ';border-radius:15px;overflow:hidden;min-width:0"><summary style="list-style:none;cursor:pointer;padding:8px;min-height:94px;display:flex;flex-direction:column;justify-content:space-between;gap:4px"><b style="font-size:11px;line-height:1.2">' + category.short + '</b><span style="font-size:10px;line-height:1.25;overflow-wrap:anywhere">' + esc(supplierText) + '</span><strong style="font-size:20px;line-height:1">' + rows.length + '</strong><span style="font-size:10px;overflow-wrap:anywhere">' + fmt(total) + '</span></summary><div style="padding:0 9px 9px;color:#202b38;background:#fff">' + body + '</div></details>';
    }
    return '<details class="supplier-accordion s1-reminder-group s1-reminder-' + category.key + '"' + (rows.length ? ' open' : '') + '><summary style="border-left:6px solid ' + category.color + '"><span class="supplier-accordion-arrow">›</span><span class="supplier-accordion-name"><b>' + category.title + '</b><small>' + rows.length + ' tagihan belum lunas</small></span><span class="supplier-accordion-total"><small>Total sisa</small><b>' + fmt(total) + '</b></span></summary><div class="supplier-accordion-body">' + body + '</div></details>';
  });
  return compact
    ? '<section class="s1-reminder-panel" style="margin:12px 0"><div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 2px 9px"><b style="font-size:15px">🔔 PENGINGAT TAGIHAN</b><small style="color:#748397">4 KATEGORI</small></div><div class="s1-reminder-grid" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px">' + groups.join('') + '</div></section>'
    : '<div class="s1-reminder-categories">' + groups.join('') + '</div>';
}
function reminderMeta(daysLeft, paid) {
  if (paid) return ['LUNAS (PENGINGAT BERHENTI)', 'paid'];
  if (daysLeft < 0) return [`TERLAMBAT ${Math.abs(daysLeft)} HARI`, 'overdue'];
  if (daysLeft === 0) return ['JATUH TEMPO HARI INI', 'overdue'];
  if (daysLeft > 0) return [`JATUH TEMPO DALAM ${daysLeft} HARI`, 'partial'];
  return ['BELUM JATUH TEMPO', ''];
}

function supplierWhatsAppUrl(phone, message) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  else if (digits.startsWith('8')) digits = '62' + digits;
  if (digits.length < 10 || digits.length > 15) return '';
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

function buildReminderMessage(invoice, supplier) {
  const paid = isInvoicePaid(invoice);
  const dLeft = daysUntilDue(invoice.dueDate);
  const [statusText] = reminderMeta(dLeft, paid);
  const total = Math.max(0, Number(invoice.total || 0) - Number(invoice.returnedAmount || 0));
  const paidAmt = Number(invoice.paidAmount || 0);
  const creditAmt = Number(invoice.creditApplied || 0);
  const remaining = Math.max(0, total - paidAmt - creditAmt);
  const statusLine = dLeft < 0
    ? String.fromCodePoint(0x1F534) + ` TERLAMBAT ${Math.abs(dLeft)} HARI`
    : statusText;
  return [
    'PENGINGAT TAGIHAN',
    statusLine,
    `Supplier: ${supplier?.name || 'Supplier'}`,
    `Tanggal Faktur: ${formatIndoDate(invoice.issueDate)}`,
    `Jatuh Tempo: ${formatIndoDate(invoice.dueDate)}`,
    `Total: ${fmt(total)}`,
    `Dibayar: ${fmt(paidAmt)}`,
    `Sisa: ${fmt(remaining)}`
  ].join('\n');
}


function normalizeWhatsAppNumber(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  else if (digits.startsWith('8')) digits = '62' + digits;
  return digits.length >= 10 && digits.length <= 15 ? digits : '';
}

function reminderRecipients(cfg, recipients) {
  const all = [
    ...(cfg.ownerWaPhone ? [{ name: 'Nomor utama', phone: cfg.ownerWaPhone }] : []),
    ...(Array.isArray(recipients) ? recipients : [])
  ];
  const seen = new Set();
  return all.map((r) => ({ name: String(r?.name || 'Penerima'), phone: normalizeWhatsAppNumber(r?.phone) }))
    .filter((r) => {
      if (!r.phone || seen.has(r.phone)) return false;
      seen.add(r.phone);
      return true;
    });
}

function status(i) {
  if (isInvoicePaid(i)) return ['Lunas', 'paid'];
  const dLeft = daysUntilDue(i.dueDate);
  if (dLeft < 0) return ['Terlambat', 'overdue'];
  if (dLeft === 0) return ['Jatuh tempo hari ini', 'overdue'];
  if (Number(i.paidAmount || 0) > 0 || Number(i.creditApplied || 0) > 0) return ['Sebagian', 'partial'];
  return ['Belum bayar', ''];
}

async function data() {
  const [suppliers, invoices, payments, cashflows, profile, reminderCfg, recipients, sales, customers, products, purchases, salesReturns, purchaseReturns, supplierCreditApplications, supplierCreditSettlements, productReportRows, promoEntries, promoRedemptions, operatingCosts] = await Promise.all([
    S.listSuppliers(), S.listInvoices(), S.listPayments(), S.listCashflows(), S.profile(),
    S.getReminderConfig(), S.listRecipients(), S.listSales(), S.listCustomers(), S.listProducts(), S.listPurchases(), S.listSalesReturns(), S.listPurchaseReturns(), S.listSupplierCreditApplications(), S.listSupplierCreditSettlements(), listProductReportRows(),
    S.listPromoEntries(), S.listPromoRedemptions(), S.getOperationalCosts()
  ]);
  return { suppliers, invoices, payments, cashflows, profile, reminderCfg, recipients, sales, customers, products, purchases, salesReturns, purchaseReturns, supplierCreditApplications, supplierCreditSettlements, productReportRows, promoEntries, promoRedemptions, operatingCosts };
}

function table(headers, rows, empty = 'Belum ada data.') {
  return `<div class="panel table-wrap">${rows.length ? `<table><thead><tr>${headers.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` : `<div class="empty">${empty}</div>`}</div>`;
}

function stat(label, value, sub = '') {
  return `<div class="card"><div class="stat-label">${label}</div><div class="stat">${value}</div><div class="stat-sub">${sub}</div></div>`;
}

function formatAiDisplay(content) {
  const raw = String(content || '').trim();
  // Kenali format jawaban AI dengan label yang bisa terpisah baris atau satu baris.
  const invoiceMarker = /Nomor\s+tagihan\s*:?\s*(TAG-[A-Z0-9-]+)/gi;
  const markers = [...raw.matchAll(invoiceMarker)];
  if (!markers.length) return esc(raw).replace(/\n/g, '<br>');

  const cards = markers.map((match, index) => {
    const endAt = markers[index + 1]?.index ?? raw.length;
    const block = raw.slice(match.index, endAt);
    const due = block.match(/Jatuh\s+tempo\s*:?\s*(\d{4}-\d{2}-\d{2})/i)?.[1] || '';
    const amount = block.match(/Sisa\s+tagihan\s*:?\s*(Rp\s*[\d.,]+)/i)?.[1] || '-';
    const delta = due ? daysUntilDue(due) : 9999;
    let countdown = 'Tanggal belum tersedia';
    if (delta < 0) countdown = 'Terlambat ' + Math.abs(delta) + ' hari';
    else if (delta === 0) countdown = 'Jatuh tempo hari ini';
    else if (delta === 1) countdown = 'Besok (1 hari lagi)';
    else if (delta < 9999) countdown = delta + ' hari lagi';
    const dueLabel = due ? formatIndoDate(due) : '-';
    return '<section class="ai-invoice-result"><div class="ai-invoice-result-head"><b>Tagihan ' + (index + 1) + '</b><span>' + esc(countdown) + '</span></div><div class="ai-invoice-result-grid"><div><small>Nomor tagihan</small><strong>' + esc(match[1]) + '</strong></div><div><small>Jatuh tempo</small><strong>' + esc(dueLabel) + '</strong></div><div class="ai-invoice-result-amount"><small>Sisa tagihan</small><strong>' + esc(amount) + '</strong></div></div></section>';
  }).join('');

  const intro = raw.slice(0, markers[0].index)
    .replace(/Perlu diingat[\s\S]*$/i, '')
    .trim();
  const summary = intro ? '<p>' + esc(intro).replace(/\n/g, '<br>') + '</p>' : '';
  return summary + '<div class="ai-invoice-results">' + cards + '</div>';
}
async function render() {
  const d = await data();
  let content = '';


  if (page === 'home') {
    const homeReminderWidget=reminderCategoryHtml(dueInvoices(d.invoices),d.suppliers,true);
    content = `
      <section class="neo-home">
        <div class="neo-brand">
          <div class="neo-brand-mark"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M7 34V14l17 13 17-13v20M7 14l17 13 17-13" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
          <div><b>SAMOEDRA ONE</b><small>BERKAH SAMOEDRA ALAM</small></div>
          <span class="neo-live"><i></i> BUSINESS CONTROL</span>
        </div>
        <button class="neo-ai-hero" data-page="ai">
          <span class="neo-ai-kicker">INTELLIGENCE CENTER • SAMOEDRA ONE</span>
          <span class="neo-ai-title">AI SAMOEDRA</span>
          <span class="neo-ai-desc">Asisten cerdas untuk mengendalikan dan menganalisis bisnis Anda.</span>
          <span class="neo-ai-action">Buka asisten AI <b>→</b></span>
          <span class="neo-ai-orb" aria-hidden="true"><i></i><b></b><em></em></span>
          <span class="neo-ai-chip">AI</span>
        </button>
        ${homeReminderWidget}
        <div class="neo-section-title"><div><b>MODUL BISNIS</b><small>Semua kebutuhan usaha dalam satu tempat</small></div><span>04 MODUL</span></div>
        <div class="neo-modules">
          <button data-page="reminders" class="neo-module neo-wa"><span class="neo-module-icon"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 37l2-7A17 17 0 1 1 17 37l-9 0z" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"/><path d="M18 17c1 7 5 11 12 13l3-4-5-3-3 2c-2-1-4-3-5-5l2-3-3-5z" fill="currentColor"/></svg></span><b>Tagihan Supplier</b><small>Catat faktur, hutang, pembayaran dan jatuh tempo</small><i>↗</i></button>
          <button data-page="products" class="neo-module neo-products"><span class="neo-module-icon"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M7 15l17-9 17 9v19l-17 9-17-9zM7 15l17 10 17-10M24 25v18" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"/></svg></span><b>Produk</b><small>Produk, merek, harga dan satuan</small><i>↗</i></button>
          <button data-page="datahub" class="neo-module neo-data"><span class="neo-module-icon"><svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="18" cy="15" r="8" fill="none" stroke="currentColor" stroke-width="2.8"/><path d="M4 40v-4c0-7 6-12 14-12s14 5 14 12v4M34 10a8 8 0 0 1 0 15M37 28c5 2 7 6 7 12" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg></span><b>Pelanggan & Supplier</b><small>Satu database relasi bisnis</small><i>↗</i></button>
          <button data-page="promo" class="neo-module neo-promo"><span class="neo-module-icon"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M7 20h34v22H7zM5 12h38v9H5zM24 12v30M24 12H13a5 5 0 1 1 5-5c0 5 6 5 6 5zm0 0h11a5 5 0 1 0-5-5c0 5-6 5-6 5z" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linejoin="round"/></svg></span><b>Promo & Hadiah</b><small>Hadiah toko dan penukaran supplier</small><i>↗</i></button>
        </div>
        <div class="neo-foot"><span>◆</span> SATU APLIKASI. SELURUH BISNIS TERKENDALI.</div>
      </section>`;
  } else if (page === 'datahub') {
    content='<div class="simple-hub"><h1>Data Pelanggan & Supplier</h1><p>Satu database bersama untuk seluruh aktivitas SAMOEDRA ONE.</p><div class="simple-hub-grid"><button data-page="customers"><span>♙</span><b>Pelanggan</b><small>'+d.customers.length+' data • Penjualan & Promo Hadiah</small></button><button data-page="suppliers"><span>♧</span><b>Supplier</b><small>'+d.suppliers.length+' data • Pembelian, tagihan & penukaran</small></button></div><div class="section notice"><b>Terintegrasi otomatis</b><br>Data pelanggan yang dibuat di sini juga tersedia pada transaksi penjualan dan Promo & Hadiah. Data supplier yang dibuat di sini juga tersedia pada pembelian, tagihan, produk, pengingat WhatsApp, dan penukaran hadiah. Setiap nama hanya dikelola dari database utamanya.</div></div>';
  } else if (page === 'transhub') {
    content='<div class="simple-hub"><h1>Transaksi</h1><p>Catat barang masuk dan penjualan.</p><div class="simple-hub-grid"><button data-page="sales"><span>↗</span><b>Penjualan</b><small>Transaksi pelanggan</small></button><button data-page="purchases"><span>↙</span><b>Pembelian</b><small>Barang dari supplier</small></button></div></div>';
  } else if (page === 'more') {
    content='<div class="simple-hub"><h1>Menu lainnya</h1><p>Fitur pendukung pengelolaan usaha.</p><div class="simple-hub-grid"><button data-page="invoices"><span>▤</span><b>Tagihan</b><small>Utang supplier</small></button><button data-page="cashflow"><span>⇄</span><b>Kas</b><small>Pemasukan & pengeluaran</small></button><button data-page="promo"><span>🎁</span><b>Promo</b><small>Hadiah dan klaim</small></button><button data-page="reports"><span>▥</span><b>Laporan</b><small>Ringkasan usaha</small></button><button data-page="ai"><span>✦</span><b>Asisten AI</b><small>Tanya dan analisis usaha</small></button><button data-page="settings"><span>⚙</span><b>Pengaturan</b><small>Backup dan konfigurasi</small></button></div></div>';
  } else if (page === 'ai') {
    const bubbles = aiMessages.map((m, index) => '<div class="ai-message '+(m.role==='user'?'user':'assistant')+'"><b>'+(m.role==='user'?'Anda':'SAMOEDRA AI')+'</b><div>'+(m.role==='assistant'?formatAiDisplay(m.content):esc(m.content).replace(/\\n/g,'<br>'))+'</div><button class="ai-copy-btn" type="button" data-copy-ai="'+index+'" aria-label="Salin pesan" title="Salin pesan">▢ <span>Salin</span></button></div>').join('');
    content = '<section class="samoedra-chat">'+
      '<header class="samoedra-chat-head"><button class="btn light small chat-back-dashboard" type="button" data-page="home" aria-label="Kembali ke Dashboard">← Kembali</button><div class="samoedra-chat-brand"><span class="samoedra-chat-mark">✦</span><div><b>SAMOEDRA AI</b><small>Asisten pintar bisnis Anda</small></div></div>'+
      '<div class="samoedra-chat-tools"><button class="chat-new-btn" type="button" data-action="clear-ai" '+(aiBusy?'disabled':'')+' aria-label="Percakapan baru" title="Percakapan baru">＋ <span>Chat baru</span></button></div></header>'+
      '<div id="aiMessages" class="ai-messages" aria-live="polite">'+(bubbles || '<div class="chat-empty"><span>✦</span><b>Ada yang bisa saya bantu?</b><small>Mulai percakapan dengan SAMOEDRA AI.</small><div class="chat-suggestions"><span>Analisis penjualan saya</span><span>Bantu atur stok</span><span>Hitung target harian</span></div></div>')+'</div>'+
      '<form id="aiChatForm" class="ai-chat-form">'+
      '<div class="chat-composer"><label class="chat-attach-btn" for="aiFile" title="Lampirkan file" aria-label="Lampirkan file">＋</label><input id="aiFile" type="file" accept=".xlsx,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/plain" '+(aiBusy?'disabled':'')+'><span id="aiFileName" class="chat-file-name"></span><textarea id="aiPrompt" rows="1" maxlength="4000" placeholder="Tanyakan apa saja..." required '+(aiBusy?'disabled':'')+'></textarea><button class="chat-send-btn" type="submit" '+(aiBusy?'disabled':'')+' aria-label="Kirim pesan" title="Kirim pesan">'+(aiBusy?'…':'↑')+'</button></div>'+
      '<div class="chat-footnote">'+(aiBusy?'SAMOEDRA AI sedang menyiapkan jawaban…':'Excel, CSV, atau TXT · maksimal 1 MB. AI dapat membuat kesalahan.')+'</div></form>'+
      '</section>';
  } else if (page === 'promo') {
    const entries = await S.listPromoEntries();
    const customers = await S.listPromoCustomers();
    const brands = await S.listPromoBrands();
    const distributors = await S.listPromoDistributors();
    const products = await S.listPromoProducts();
    const nowMonth=today().slice(0,7);
    const monthly=entries.filter(x=>String(x.collectionDate||'').startsWith(nowMonth));
    const totalCash=monthly.reduce((n,x)=>n+Number(x.cashAmount||0),0);
    const monthGroups=new Map();
    for(const entry of monthly){
      const dn=entry.distributor||'Belum ditentukan',pn=entry.product||entry.brand||'Produk';
      if(!monthGroups.has(dn))monthGroups.set(dn,{cash:0,products:new Map()});
      const dg=monthGroups.get(dn);dg.cash+=Number(entry.cashAmount||0);
      if(!dg.products.has(pn))dg.products.set(pn,{cash:0,items:new Map()});
      const pg=dg.products.get(pn);pg.cash+=Number(entry.cashAmount||0);
      for(const item of (entry.items||[])){
        const k=String(item.name).toLowerCase()+'::'+String(item.unit||'pcs').toLowerCase();
        const old=pg.items.get(k);if(old)old.quantity+=Number(item.quantity||0);else pg.items.set(k,{...item});
      }
    }
    const monthLines=['🎁 REKAP HADIAH PROMO SAMOEDRA ONE','Periode: '+nowMonth,'Jumlah catatan: '+monthly.length,'Total nominal hadiah: '+fmt(totalCash),'Belum tukar ke pelanggan: '+monthly.filter(x=>S.promoCustomerStatus(x)==='Belum Tukar').length,'Sudah tukar ke pelanggan: '+monthly.filter(x=>S.promoCustomerStatus(x)==='Sudah Tukar').length,''];
    for(const [dn,dg] of monthGroups){
      monthLines.push('SUPPLIER: '+dn,'Nominal uang: '+fmt(dg.cash));
      for(const [pn,pg] of dg.products){
        monthLines.push('Produk: '+pn+' — '+fmt(pg.cash));
        for(const item of pg.items.values())monthLines.push('Barang: '+item.name+' — '+item.quantity+' '+(item.unit||'pcs'));
      }
      monthLines.push('');
    }
    const waMonthUrl='https://wa.me/?text='+encodeURIComponent(monthLines.join('\n'));
    const filtered=entries.filter(x=>(x.shop+' '+x.brand).toLowerCase().includes(search.toLowerCase()));
    const rows=filtered.sort((a,b)=>b.collectionDate.localeCompare(a.collectionDate)).map(x=>{
      const customerSt=S.promoCustomerStatus(x),claimSt=S.promoEntryStatus(x);
      const cashLeft=Number(x.cashAmount||0)-Number(x.redeemedCash||0);
      const goods=(x.items||[]).map(it=>esc(it.name)+' '+it.quantity+' '+esc(it.unit||'pcs')).join('<br>');
      const customerCls=customerSt==='Sudah Tukar'?'paid':'overdue';
      const claimLabel=claimSt==='Sudah ditukar'?'Sudah diajukan':claimSt==='Sebagian ditukar'?'Sebagian diajukan':'Belum diajukan';
      const claimGoods=(x.items||[]).map(it=>{
        const done=(x.redeemedItems||[]).filter(y=>String(y.name).toLowerCase()===String(it.name).toLowerCase()&&String(y.unit||'pcs').toLowerCase()===String(it.unit||'pcs').toLowerCase()).reduce((n,y)=>n+Number(y.quantity||0),0);
        return esc(it.name)+' '+done+'/'+it.quantity+' '+esc(it.unit||'pcs');
      }).join('<br>');
      return '<tr><td><b>'+esc(x.shop)+'</b><div class="muted">'+esc(formatIndoDate(x.collectionDate))+'</div></td><td>'+esc(x.brand)+'</td><td>'+fmt(x.cashAmount)+'<div class="muted">'+(goods||'-')+'</div></td><td><span class="badge '+customerCls+'">'+customerSt+'</span></td><td>'+claimLabel+'<div class="muted">'+(claimGoods||'')+' • Sisa '+fmt(cashLeft)+'</div></td><td><div class="actions"><button class="btn small" data-toggle-promo-status="'+x.id+'" data-next-status="'+(customerSt==='Sudah Tukar'?'Belum Tukar':'Sudah Tukar')+'">'+(customerSt==='Sudah Tukar'?'Tandai Belum Tukar':'Tandai Sudah Tukar')+'</button><button class="btn light small" data-redeem-promo="'+x.id+'">Klaim ke supplier</button></div></td></tr>';
    });
    const redemptions=await S.listPromoRedemptions();
    const redRows=redemptions.sort((a,b)=>b.redemptionDate.localeCompare(a.redemptionDate)).slice(0,20).map(x=>{
      const grouped=new Map();
      for(const allocation of (x.allocations?.length?x.allocations:[{brand:x.brand,cashHanded:x.cashHanded,itemsHanded:x.itemsHanded||[]}])){
        if(!grouped.has(allocation.brand))grouped.set(allocation.brand,{cash:0,items:new Map()});
        const g=grouped.get(allocation.brand);
        g.cash+=Number(allocation.cashHanded||0);
        for(const item of (allocation.itemsHanded||[])){
          const k=String(item.name).toLowerCase()+'::'+String(item.unit||'pcs').toLowerCase();
          const old=g.items.get(k);
          if(old)old.quantity+=item.quantity;else g.items.set(k,{...item});
        }
      }
      const lines=['*REKAP PENUKARAN HADIAH*','Supplier: '+x.distributor,'Tanggal: '+formatIndoDate(x.redemptionDate),''];
      for(const [brand,g] of grouped){
        lines.push('*'+brand+'*','Nominal: '+fmt(g.cash));
        for(const item of g.items.values())lines.push('Barang: '+item.name+' — '+item.quantity+' '+(item.unit||'pcs'));
        lines.push('');
      }
      const msg=lines.join('\n');
      const goods=(x.itemsHanded||[]).map(y=>y.name+' '+y.quantity+' '+(y.unit||'pcs')).join(', ');
      return '<tr><td>'+esc(formatIndoDate(x.redemptionDate))+'</td><td>'+esc(x.distributor)+'</td><td>'+esc(x.brand)+'</td><td>'+fmt(x.cashHanded)+'</td><td>'+esc(goods||'-')+'</td><td><a class="btn wa small" target="_blank" rel="noopener noreferrer" href="https://wa.me/?text='+encodeURIComponent(msg)+'">WA</a></td></tr>';
    });
    const pending=entries.filter(x=>S.promoCustomerStatus(x)==='Belum Tukar').length;
    const done=entries.filter(x=>S.promoCustomerStatus(x)==='Sudah Tukar').length;
    const summary=new Map();
    for(const entry of entries){
      const distributor=entry.distributor||'Belum ditentukan',productName=entry.product||entry.brand||'Produk';
      if(!summary.has(distributor))summary.set(distributor,{cash:0,products:new Map()});
      const group=summary.get(distributor),cashLeft=Math.max(0,Number(entry.cashAmount||0)-Number(entry.redeemedCash||0));
      group.cash+=cashLeft;
      if(!group.products.has(productName))group.products.set(productName,{cash:0,items:new Map()});
      const product=group.products.get(productName);product.cash+=cashLeft;
      for(const item of (entry.items||[])){
        const redeemed=(entry.redeemedItems||[]).filter(x=>String(x.name).toLowerCase()===String(item.name).toLowerCase()&&String(x.unit||'pcs').toLowerCase()===String(item.unit||'pcs').toLowerCase()).reduce((n,x)=>n+Number(x.quantity||0),0);
        const left=Math.max(0,Number(item.quantity||0)-redeemed);if(!left)continue;
        const key=String(item.name).toLowerCase()+'::'+String(item.unit||'pcs').toLowerCase();
        const old=product.items.get(key);if(old)old.quantity+=left;else product.items.set(key,{...item,quantity:left});
      }
    }
    const summaryRows=[...summary.entries()].filter(([,g])=>g.cash>0||[...g.products.values()].some(p=>p.cash>0||p.items.size>0)).map(([name,g])=>{
      const detail=[],message=['*AKUMULASI HADIAH PROMO*','Supplier: '+name,''];
      for(const [productName,product] of g.products){
        const goods=[...product.items.values()];
        if(product.cash<=0&&!goods.length)continue;
        detail.push('<b>'+esc(productName)+'</b> — '+fmt(product.cash)+(goods.length?'<div class="muted">'+goods.map(x=>esc(x.name)+' '+x.quantity+' '+esc(x.unit||'pcs')).join('<br>')+'</div>':''));
        message.push('*'+productName+'*','Nominal uang: '+fmt(product.cash));
        for(const item of goods)message.push('Barang: '+item.name+' — '+item.quantity+' '+(item.unit||'pcs'));
        message.push('');
      }
      return '<tr><td><b>'+esc(name)+'</b><div class="muted">Sisa uang: '+fmt(g.cash)+'</div></td><td>'+detail.join('<div class="divider"></div>')+'</td><td><a class="btn wa small" target="_blank" rel="noopener noreferrer" href="https://wa.me/?text='+encodeURIComponent(message.join('\n'))+'">Siapkan WA</a></td></tr>';
    });
    const distributorList=distributors.map(x=>esc(x.name)).join(', ')||'Belum ada';
    const productList=products.map(x=>esc(x.name)+' ('+esc(x.supplierName)+')').join(', ')||'Belum ada';
    content='<div class="promo-page"><div class="welcome"><div><h1>🎁 Promo Claim</h1><div class="muted">Pembukuan pelanggan dan klaim ke supplier terpisah</div></div><div class="actions"><button class="btn light" data-action="batch-promo">Akumulasi ke supplier</button><button class="btn gold" data-action="new-promo">+ Catat hadiah pelanggan</button></div></div><div class="section card"><b>Rekap WhatsApp bulan ini ('+nowMonth+')</b><div class="muted">Berdasarkan tanggal hadiah diterima.</div><div class="actions" style="margin-top:10px"><a class="btn wa" href="'+esc(waMonthUrl)+'" target="_blank" rel="noopener noreferrer">Siapkan laporan WhatsApp</a></div></div><div class="section"><div class="actions"><h2 style="margin-right:auto">Master data terintegrasi</h2><button class="btn light small" data-page="customers">Kelola Pelanggan</button><button class="btn light small" data-page="suppliers">Kelola Supplier</button><button class="btn light small" data-page="products">Kelola Produk</button></div><div class="muted">Pelanggan: '+customers.length+' • Supplier: '+distributors.length+' • Produk: '+products.length+'</div><div class="muted">Promo & Hadiah memakai database utama. Supplier terisi otomatis dari produk yang dipilih; tidak ada daftar supplier atau produk duplikat.</div></div><div class="grid">'+stat('Belum Tukar',pending,'Status pelanggan')+stat('Sudah Tukar',done,'Status pelanggan')+stat('Total catatan',entries.length,'Semua toko dan produk')+stat('Database toko / supplier / produk',customers.length+' / '+distributors.length+' / '+products.length,'Tersimpan otomatis')+'</div><div class="section"><h2>Akumulasi hadiah yang belum diajukan</h2><div class="muted">Total uang dan barang dipisah per supplier, produk, dan satuan. Angka berkurang setelah penukaran ke supplier dicatat.</div>'+table(['Supplier / Sisa uang','Produk, nominal & barang','Laporan'],summaryRows,'Belum ada hadiah yang menunggu penukaran.')+'</div><div class="section-head"><input class="search" id="search" placeholder="Cari toko atau produk..." value="'+esc(search)+'"></div>'+table(['Toko / Tanggal','Produk','Hadiah diterima','Status ke toko','Klaim ke supplier','Aksi'],rows,'Belum ada hadiah promo yang dicatat.')+'<div class="section"><h2>Riwayat penukaran ke supplier</h2>'+table(['Tanggal','Supplier','Produk','Nominal diserahkan','Barang diserahkan','Laporan WA'],redRows,'Belum ada penukaran supplier.')+'</div></div>';
  } else if (page === 'dashboard') {
    const todayKey=today(),monthKey=todayKey.slice(0,7);
    const todaySales=d.sales.filter(x=>x.date===todayKey).reduce((n,x)=>n+Number(x.total||0)-Number(x.returnedAmount||0),0);
    const monthSales=d.sales.filter(x=>String(x.date||'').startsWith(monthKey)).reduce((n,x)=>n+Number(x.total||0)-Number(x.returnedAmount||0),0);
    const monthPurchases=d.purchases.filter(x=>String(x.date||'').startsWith(monthKey)).reduce((n,x)=>n+Math.max(0,Number(x.total||0)-Number(x.returnedAmount||0)),0);
    const receivables=d.sales.reduce((n,x)=>n+Math.max(0,Number(x.balance??(Number(x.total||0)-Number(x.paidAmount||0)))),0);
    const supplierDebt=d.invoices.filter(i=>!isInvoicePaid(i)).reduce((n,i)=>n+Math.max(0,Number(i.total||0)-Number(i.returnedAmount||0)-Number(i.paidAmount||0)-Number(i.creditApplied||0)),0);
    const stockUnits=d.products.reduce((n,x)=>n+Number(x.stock||0),0);
    const reminderWidgetHtml=reminderCategoryHtml(dueInvoices(d.invoices),d.suppliers,true);
    const ico=(p)=>'<svg viewBox="0 0 24 24" aria-hidden="true">'+p+'</svg>';
    const icons={
      customer:ico('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-1.5A4.5 4.5 0 0 1 7 14h4a4.5 4.5 0 0 1 4.5 4.5V20M17 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5a4 4 0 0 1 3.5 4V20"/>'),
      supplier:ico('<path d="M3 20h18M5 20V8l7-4 7 4v12M9 20v-6h6v6M8 10h.01M16 10h.01"/>'),
      stock:ico('<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="M3 8v9l9 5 9-5V8M12 13v9"/>'),
      sales:ico('<path d="M3 4h2l2.2 11.2a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 1.9-1.5L22 8H6"/><circle cx="10" cy="20" r="1.3"/><circle cx="18" cy="20" r="1.3"/>'),
      purchase:ico('<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M8 6V4h8v2M12 10v6m-3-3h6"/>'),
      cash:ico('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h.01M17 15h.01M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"/>'),
      report:ico('<path d="M4 19V5M4 19h17"/><path d="m7 15 4-4 3 2 6-7"/>'),
      reminder:ico('<path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4M12 3V2"/>')
    };
    const menu=[['sales','Penjualan','sales'],['purchases','Pembelian','purchase'],['invoices','Tagihan Supplier','cash'],['stock','Persediaan','stock'],['customers','Pelanggan','customer'],['products','Produk','cash'],['suppliers','Supplier','supplier'],['promo','Promo & Hadiah','reminder'],['cashflow','Keuangan','cash'],['reports','Laporan','report']];
    content='<section class="s31-compact-head"><div class="s31-compact-brand"><span class="s31-compact-logo">S<span>O</span></span><div><b>SAMOEDRA ONE</b><small>SMART BUSINESS PLATFORM</small></div><span class="s31-online"><i></i>'+esc(getStorageMode())+'</span></div><div class="s31-compact-welcome"><div><strong>Selamat datang.</strong><small>'+esc(formatIndoDate(todayKey))+' · Kendali seluruh bisnis</small></div><div class="s31-quick-actions"><button data-action="new-sale">＋ Jual</button><button data-action="new-purchase">＋ Beli</button></div></div></section>'+
      '<section class="s31-color-summary"><div class="s31-color-summary-head"><div><b>Ringkasan usaha</b><small>Pantau kondisi bisnis sekilas</small></div><button data-page="reports">Lihat laporan →</button></div><div class="s31-color-kpis"><button class="s31-color-kpi s31-kpi-sales" data-page="sales"><span class="s31-color-kpi-icon">↗</span><small>Penjualan bulan ini</small><strong>'+fmt(monthSales)+'</strong><em>Hari ini '+fmt(todaySales)+'</em></button><button class="s31-color-kpi s31-kpi-purchase" data-page="purchases"><span class="s31-color-kpi-icon">＋</span><small>Pembelian bulan ini</small><strong>'+fmt(monthPurchases)+'</strong><em>Nilai bersih setelah retur</em></button><button class="s31-color-kpi s31-kpi-receivable" data-page="invoices"><span class="s31-color-kpi-icon">◉</span><small>Piutang pelanggan</small><strong>'+fmt(receivables)+'</strong><em>Tagihan pelanggan</em></button><button class="s31-color-kpi s31-kpi-debt" data-page="invoices"><span class="s31-color-kpi-icon">▤</span><small>Utang supplier</small><strong>'+fmt(supplierDebt)+'</strong><em>Kewajiban usaha</em></button><button class="s31-color-kpi s31-kpi-stock" data-page="stock"><span class="s31-color-kpi-icon">▦</span><small>Stok tersedia</small><strong>'+stockUnits.toLocaleString("id-ID")+' unit</strong><em>Jumlah persediaan</em></button></div></section>'+
      reminderWidgetHtml+
      '<section class="s31-compact-menu"><div class="s31-compact-menu-head"><div><b>Menu utama</b><small>Akses cepat operasional usaha</small></div><button data-page="more">Semua menu →</button></div><div class="s31-compact-menu-grid">'+menu.map(([id,label,key])=>'<button class="s31-compact-menu-card" data-page="'+id+'"><span class="s31-compact-menu-icon s31-compact-'+key+'">'+icons[key]+'</span><b>'+label+'</b></button>').join('')+'</div></section>'+
      '<div class="s31-compact-footer">SAMOEDRA ONE · Semua aktivitas tersimpan otomatis</div>';

  } else if (page === 'customers') {
    const customers=await S.listCustomers();
    const customerRows=customers.slice().sort((a,b)=>a.name.localeCompare(b.name,'id')).filter(x=>(x.name+' '+(x.phone||'')+' '+(x.address||'')).toLocaleLowerCase('id-ID').includes(search.toLocaleLowerCase('id-ID'))).map(x=>'<tr><td><b>'+esc(x.name)+'</b><div class="muted">'+esc(x.phone||'-')+(x.address?' • '+esc(x.address):'')+'</div></td><td><div class="actions"><button class="btn light small" data-edit-customer="'+esc(x.id)+'">Edit</button><button class="btn danger small" data-del-customer="'+esc(x.id)+'">Hapus</button></div></td></tr>');
    content='<div class="welcome"><div><h1>Pelanggan</h1><div class="muted">Database pelanggan dan toko untuk transaksi serta operasional.</div></div><button class="btn gold" data-action="new-master-customer">+ Pelanggan</button></div><div class="section-head"><input class="search" id="search" placeholder="Cari nama, nomor HP, atau alamat..." value="'+esc(search)+'"></div>'+table(['Nama pelanggan / toko','Aksi'],customerRows,'Belum ada pelanggan. Tambahkan data pelanggan pertama.')+'<div class="section notice">Data pelanggan dipakai bersama oleh transaksi penjualan. Mengubah data di sini tidak menghapus riwayat nota.</div>';
  } else if (page === 'products') {
    const products=await S.listPromoProducts();
    const suppliers=await S.listSuppliers();
    const supplierMap=new Map(suppliers.map(x=>[x.id,x.name]));
    const productRows=products.slice().sort((a,b)=>a.name.localeCompare(b.name,'id')).filter(x=>(x.name+' '+(x.sku||'')+' '+(x.distributorName||'')).toLocaleLowerCase('id-ID').includes(search.toLocaleLowerCase('id-ID'))).map(x=>'<article class="product-compact-card"><div class="product-compact-name"><b>'+esc(x.name)+'</b><small>'+esc(x.sku||'-')+'</small></div><div class="product-compact-details"><div><small>SUPPLIER</small><span>'+esc(supplierMap.get(x.distributorId)||x.distributorName||'-')+'</span></div><div><small>STOK</small><span>'+Number(x.stock||0)+' '+esc(x.unit||'pcs')+'</span></div><div><small>HARGA JUAL</small><span>'+fmt(x.sellPrice||0)+'</span></div></div><div class="product-compact-actions"><button class="btn light small" data-edit-product="'+esc(x.id)+'">Edit</button><button class="btn danger small" data-del-product="'+esc(x.id)+'">Hapus</button></div></article>');
    content='<div class="product-page"><div class="welcome"><div><h1>Produk</h1><div class="muted">Pusat pengelolaan barang, harga, satuan, dan supplier.</div></div><div class="actions"><button class="btn light" data-action="download-product-template">Unduh Template</button><button class="btn light" data-action="import-products">Impor Produk (CSV Excel)</button><button class="btn gold" data-action="new-master-product">+ Produk</button></div></div><input id="productMasterImportFile" type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" hidden><div class="section notice">Impor langsung dari Excel (.xlsx) atau CSV UTF-8. Kolom: jenis, nama, supplier (boleh kosong), kode_produk, satuan, stok, harga_modal, harga_jual. Data lama tidak dihapus.</div><div class="section-head"><input class="search" id="search" placeholder="Cari nama produk, SKU, atau supplier..." value="'+esc(search)+'"></div><div class="product-compact-list">'+(productRows.length?productRows.join(''):'<div class="empty">Belum ada produk. Tambahkan produk pertama dan hubungkan dengan supplier.</div>')+'</div></div>';
  } else if (page === 'masters') {
    const customers=await S.listPromoCustomers();
    const products=await S.listPromoProducts();
    const suppliers=await S.listSuppliers();
    const customerRows=customers.slice().sort((a,b)=>a.name.localeCompare(b.name,'id')).map(x=>'<tr><td><b>'+esc(x.name)+'</b><div class="muted">'+esc(x.phone||'-')+(x.address?' • '+esc(x.address):'')+'</div></td><td><div class="actions"><button class="btn light small" data-edit-customer="'+esc(x.id)+'">Edit</button><button class="btn danger small" data-del-customer="'+esc(x.id)+'">Hapus</button></div></td></tr>');
    const supplierMap=new Map(suppliers.map(x=>[x.id,x.name]));
    const productRows=products.slice().sort((a,b)=>a.name.localeCompare(b.name,'id')).map(x=>'<tr><td><b>'+esc(x.name)+'</b><div class="muted">'+esc(x.sku||'-')+'</div></td><td>'+esc(supplierMap.get(x.distributorId)||x.distributorName||'-')+'</td><td>'+Number(x.stock||0)+' '+esc(x.unit||'pcs')+'</td><td>'+fmt(x.sellPrice||0)+'</td><td><div class="actions"><button class="btn light small" data-edit-product="'+esc(x.id)+'">Edit</button><button class="btn danger small" data-del-product="'+esc(x.id)+'">Hapus</button></div></td></tr>');
    content='<div class="welcome"><div><h1>Database Usaha</h1><div class="muted">Master pelanggan dan produk yang tersimpan di perangkat ini.</div></div></div>'+
      '<div class="section card"><div class="section-head"><h2>Pelanggan</h2><button class="btn gold small" data-action="new-master-customer">+ Pelanggan</button></div>'+table(['Nama pelanggan','Aksi'],customerRows,'Belum ada pelanggan. Tambahkan data pelanggan pertama.')+'</div>'+
      '<div class="section card"><div class="section-head"><h2>Produk</h2><button class="btn gold small" data-action="new-master-product">+ Produk</button></div>'+
      '<div class="muted" style="margin-bottom:10px">Setiap produk terhubung dengan satu supplier. Data supplier dikelola pada menu Supplier.</div>'+table(['Produk / SKU','Supplier','Stok','Harga jual','Aksi'],productRows,'Belum ada produk. Tambahkan produk dan hubungkan ke supplier.')+'</div>'+
      '<div class="section notice">Master data pelanggan dan produk digunakan bersama modul penjualan serta Promo Claim. Stok akan berkurang otomatis saat penjualan dicatat.</div>';
  } else if (page === 'sales') {
    const saleItems=await S.listSaleItems();
    const totalSales=d.sales.reduce((n,x)=>n+Number(x.total||0)-Number(x.returnedAmount||0),0);
    const receivables=d.sales.reduce((n,x)=>n+Math.max(0,Number(x.balance??(x.total-x.paidAmount))||0),0);
    const todaySales=d.sales.filter(x=>x.date===today()).reduce((n,x)=>n+Number(x.total||0)-Number(x.returnedAmount||0),0);
    const rows=d.sales.slice().sort((a,b)=>b.date.localeCompare(a.date)||b.createdAt.localeCompare(a.createdAt)).filter(x=>(x.saleNumber+' '+x.customerName).toLocaleLowerCase('id-ID').includes(search.toLocaleLowerCase('id-ID'))).map(x=>{
      const count=saleItems.filter(i=>i.saleId===x.id).length, balance=Number(x.balance??(x.total-x.paidAmount));
      return '<tr><td><b>'+esc(x.saleNumber)+'</b><div class="muted">'+esc(formatIndoDate(x.date))+' • '+count+' produk</div></td><td>'+esc(x.customerName)+'</td><td>'+fmt(x.total)+'</td><td>'+fmt(x.paidAmount)+'</td><td class="amount">'+fmt(balance)+'</td><td><span class="badge '+(balance<=0?'paid':x.paidAmount>0?'partial':'overdue')+'">'+(balance<=0?'Lunas':x.paidAmount>0?'Sebagian':'Belum bayar')+'</span></td><td>'+'<button class="btn small" data-action="return-sale" data-return-sale="'+esc(x.id)+'">Retur</button> '+(balance>0?'<button class="btn small" data-pay-sale="'+esc(x.id)+'">Terima bayar</button>':'<span class="muted">Selesai</span>')+'</td></tr>';
    });
    content='<div class="welcome"><div><h1>Penjualan</h1><div class="muted">Transaksi pelanggan, stok otomatis, dan piutang penjualan.</div></div><button class="btn gold" data-action="new-sale">+ Penjualan</button></div>'+
      '<div class="grid">'+stat('Penjualan hari ini',fmt(todaySales),'Nilai transaksi hari ini')+stat('Total penjualan',fmt(totalSales),'Seluruh transaksi')+stat('Piutang pelanggan',fmt(receivables),'Sisa pembayaran pelanggan')+stat('Jumlah transaksi',d.sales.length,'Nota penjualan')+'</div>'+
      '<div class="section-head"><input class="search" id="search" placeholder="Cari nomor nota atau pelanggan..." value="'+esc(search)+'"></div>'+
      table(['Nota / Tanggal','Pelanggan','Nilai bersih','Dibayar bersih','Sisa','Status','Aksi'],rows,'Belum ada penjualan. Catat transaksi pertama.')+'<div class="section"><h2>Riwayat retur penjualan</h2>'+table(['No. Retur / Tanggal','Nota','Pelanggan','Nilai retur','Pengembalian uang'],d.salesReturns.slice().sort((x,y)=>y.date.localeCompare(x.date)).map(r=>'<tr><td><b>'+esc(r.returnNumber)+'</b><div class="muted">'+esc(formatIndoDate(r.date))+'</div></td><td>'+esc(r.saleNumber)+'</td><td>'+esc(r.customerName)+'</td><td>'+fmt(r.total)+'</td><td>'+fmt(r.refundAmount)+'</td></tr>'),'Belum ada retur penjualan.')+'</div>'+'<div class="section notice">Stok berkurang otomatis setelah penjualan berhasil disimpan. Pembayaran masuk tercatat di arus kas. Nota dan laporan dapat dicetak melalui tombol Cetak / PDF.</div>';
  } else if (page === 'purchases') {
    const purchaseItems=await S.listPurchaseItems();
    const returnItems=await S.listPurchaseReturnItems();
    const returnedByItem=new Map();for(const item of returnItems)returnedByItem.set(item.purchaseItemId,(returnedByItem.get(item.purchaseItemId)||0)+Number(item.quantity||0));
    const rows=d.purchases.slice().sort((x,y)=>y.date.localeCompare(x.date)).filter(x=>(x.purchaseNumber+' '+x.supplierName+' '+x.invoiceNumber).toLocaleLowerCase('id-ID').includes(search.toLocaleLowerCase('id-ID'))).map(x=>{const count=purchaseItems.filter(i=>i.purchaseId===x.id).length,net=Number(x.total||0)-Number(x.returnedAmount||0);return '<tr><td><b>'+esc(x.purchaseNumber)+'</b><div class="muted">'+esc(formatIndoDate(x.date))+' • '+count+' produk</div></td><td>'+esc(x.supplierName)+'</td><td>'+esc(x.invoiceNumber||'-')+'</td><td>'+fmt(net)+(x.returnedAmount?'<div class="muted">Retur '+fmt(x.returnedAmount)+'</div>':'')+'</td><td><button class="btn small" data-action="return-purchase" data-purchase-id="'+esc(x.id)+'">Retur barang</button></td></tr>';});
    const total=d.purchases.reduce((n,x)=>n+Number(x.total||0)-Number(x.returnedAmount||0),0);
    const supplierCredit=d.invoices.reduce((n,x)=>n+Number(x.supplierCredit||0),0);
    content='<div class="welcome"><div><h1>Pembelian</h1><div class="muted">Penerimaan barang dari supplier, stok dan tagihan tercatat terhubung.</div></div><button class="btn gold" data-action="new-purchase">+ Pembelian</button></div>'+
      '<div class="grid">'+stat('Total pembelian',fmt(total),'Akumulasi pembelian tercatat')+stat('Transaksi pembelian',d.purchases.length,'Bukti penerimaan barang')+stat('Supplier aktif',d.suppliers.length,'Database supplier')+'</div>'+
      '<div class="section-head"><input class="search" id="search" placeholder="Cari nomor pembelian, supplier, faktur..." value="'+esc(search)+'"></div>'+
      table(['No. Pembelian / Tanggal','Supplier','No. Faktur','Nilai bersih','Aksi'],rows,'Belum ada pembelian. Catat penerimaan barang pertama.')+'<div class="section"><h2>Riwayat retur pembelian</h2>'+table(['No. Retur / Tanggal','No. Pembelian','Supplier','Nilai retur','Kredit supplier'],d.purchaseReturns.slice().sort((x,y)=>y.date.localeCompare(x.date)).map(r=>'<tr><td><b>'+esc(r.returnNumber)+'</b><div class="muted">'+esc(formatIndoDate(r.date))+'</div></td><td>'+esc(r.purchaseNumber)+'</td><td>'+esc(r.supplierName)+'</td><td>'+fmt(r.total)+'</td><td>'+fmt(r.supplierCredit)+'</td></tr>'),'Belum ada retur pembelian.')+'</div><div class="section notice">Total pembelian bersih sudah dikurangi retur. Kredit supplier saat nilai barang retur melebihi sisa tagihan dicatat sebagai saldo kredit, bukan dianggap uang masuk. Saldo kredit supplier saat ini: '+fmt(supplierCredit)+'.</div><div class="section notice">Stok bertambah dari pembelian dan berkurang dari retur pembelian. Harga modal produk diperbarui menggunakan rata-rata tertimbang saat penerimaan.</div>';
  } else if (page === 'stock') {
    const products=await S.listProducts();
    const movements=await S.listStockMovements();
    const stockRows=products.slice().sort((a,b)=>a.name.localeCompare(b.name,'id')).filter(x=>(x.name+' '+(x.sku||'')+' '+(x.distributorName||'')).toLocaleLowerCase('id-ID').includes(search.toLocaleLowerCase('id-ID'))).map(x=>{
      const qty=Number(x.stock||0),cost=Number(x.costPrice||0);
      return '<tr><td><b>'+esc(x.name)+'</b><div class="muted">'+esc(x.sku||'-')+' • '+esc(x.distributorName||'Supplier belum diatur')+'</div></td><td>'+qty+' '+esc(x.unit||'pcs')+'</td><td>'+fmt(cost)+'</td><td>'+fmt(qty*cost)+'</td><td><span class="badge '+(qty<=0?'overdue':'paid')+'">'+(qty<=0?'Stok habis':'Tersedia')+'</span></td></tr>';
    });
    const totalUnits=products.reduce((n,x)=>n+Number(x.stock||0),0);
    const stockValue=products.reduce((n,x)=>n+Number(x.stock||0)*Number(x.costPrice||0),0);
    const emptyCount=products.filter(x=>Number(x.stock||0)<=0).length;
    const movementRows=movements.slice().sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))||String(b.createdAt||'').localeCompare(String(a.createdAt||''))).slice(0,30).map(x=>{
      const product=products.find(p=>p.id===x.productId);
      const type=x.type==='purchase'?'Barang masuk':x.type==='sale'?'Barang keluar':x.type==='return'?'Retur masuk':x.type==='purchase_return'?'Retur ke supplier':'Penyesuaian';
      const qty=Number(x.quantity||0);
      return '<tr><td>'+esc(formatIndoDate(x.date))+'</td><td>'+esc(product?.name||'Produk dihapus')+'</td><td>'+type+'</td><td class="amount">'+(qty>0?'+':'')+qty+' '+esc(product?.unit||'pcs')+'</td><td>'+esc(x.note||'-')+'</td></tr>';
    });
    content='<div class="welcome"><div><h1>Persediaan Stok</h1><div class="muted">Pantau stok, nilai persediaan, dan pergerakan barang.</div></div><div class="actions"><button class="btn gold" data-action="adjust-stock">± Sesuaikan stok</button><button class="btn light" data-action="print-page">Cetak / PDF</button></div></div>'+
      '<div class="grid">'+stat('Jumlah jenis produk',products.length,'Master produk')+stat('Total kuantitas',totalUnits,'Akumulasi angka satuan')+stat('Nilai persediaan',fmt(stockValue),'Perkiraan berdasarkan harga modal')+stat('Produk stok habis',emptyCount,'Perlu pengadaan')+'</div>'+
      '<div class="section-head"><input class="search" id="search" placeholder="Cari nama produk, SKU, supplier..." value="'+esc(search)+'"></div>'+
      table(['Produk / Supplier','Stok','Harga modal','Nilai stok','Status'],stockRows,'Belum ada produk. Tambahkan produk terlebih dahulu.')+
      '<div class="section"><h2>Riwayat pergerakan stok</h2>'+table(['Tanggal','Produk','Jenis','Jumlah','Keterangan'],movementRows,'Belum ada pergerakan stok.')+'</div>'+
      '<div class="section notice">Stok bertambah dari pembelian dan berkurang dari penjualan. Nilai persediaan dihitung dari stok saat ini dikalikan harga modal terakhir/rata-rata tertimbang. Pastikan satuan setiap produk konsisten.</div>';
  } else if (page === 'suppliers') {
    const rows = d.suppliers
      .filter((x) => x.name.toLowerCase().includes(search.toLowerCase()))
      .map((s) => `<tr><td><b>${esc(s.name)}</b><div class="muted">${esc(s.notes)}</div></td><td>${esc(s.phone || '-')}</td><td>${d.invoices.filter((i) => i.supplierId === s.id).length}</td><td><button class="btn danger small" data-del-supplier="${s.id}">Hapus</button></td></tr>`);

    content = `<div class="welcome"><div><h1>Supplier</h1><div class="muted">Satu database untuk pemasok faktur dan Promo Claim</div></div><button class="btn gold" data-action="new-supplier">+ Supplier</button></div><div class="section-head"><input class="search" id="search" placeholder="Cari supplier..." value="${esc(search)}"></div>${table(['Nama supplier', 'Telepon', 'Jumlah faktur', 'Aksi'], rows, 'Belum ada supplier. Tambahkan data pertama.')}`;
  } else if (page === 'reminders') {
    const due = dueInvoices(d.invoices);
    const totalDue = due.reduce((sum, invoice) => sum + Math.max(0, Number(invoice.total || 0) - Number(invoice.returnedAmount || 0) - Number(invoice.paidAmount || 0) - Number(invoice.creditApplied || 0)), 0);
    const supplierCount = new Set(due.map(invoice => invoice.supplierId || 'unknown')).size;
    const cfg = d.reminderCfg || {};
    content = `<div class="welcome"><div><h1>Tagihan Supplier</h1><div class="muted">Empat kategori pengingat terpisah. Tagihan tetap muncul sampai lunas.</div></div><div class="actions"><a class="btn light" href="/api/drive/connect">Hubungkan Google Drive</a><button class="btn gold" data-action="new-invoice">+ Tambah Tagihan</button><button class="btn light" data-page="invoices">Semua tagihan</button></div></div>
      <div class="grid">${stat('Supplier perlu diperhatikan', supplierCount + ' supplier', due.length + ' tagihan belum lunas')}<div class="card total-due-card"><div class="stat-label">Total sisa tagihan</div><div class="stat total-due-value">${fmt(totalDue)}</div><div class="stat-sub">Akumulasi seluruh supplier</div></div></div>
      ${reminderCategoryHtml(due,d.suppliers)}
      <div class="section card"><h3>Notifikasi otomatis Android</h3><p class="muted">Atur koneksi Cloudflare sekali di HP ini. Setelah aktif, pengingat dapat masuk meskipun aplikasi ditutup (selama HP terhubung internet dan izin notifikasi aktif).</p><div class="field"><label>URL Cloudflare Worker</label><input id="workerUrl" type="url" placeholder="https://nama-worker.workers.dev" value="${esc(cfg.workerUrl || '')}"></div><div class="field"><label>SYNC_SECRET</label><input id="syncSecret" type="password" autocomplete="off" placeholder="Masukkan SYNC_SECRET Cloudflare" value="${esc(cfg.syncSecret || '')}"></div><div class="actions"><button class="btn gold" data-action="sync-worker">Simpan &amp; sinkronkan tagihan</button><button class="btn light" data-action="enable-android-push">🔔 Aktifkan notifikasi Android</button><button class="btn light" data-action="test-android-push">Kirim notifikasi percobaan</button></div><div class="muted">Tes hanya berhasil jika HP ini sudah mengaktifkan notifikasi dan terdaftar di server. WhatsApp tetap manual.</div></div>`;
  } else if (page === 'invoices') {
    const rows = d.invoices
      .filter((i) => {
        const sName = (d.suppliers.find((s) => s.id === i.supplierId)?.name || '').toLowerCase();
        const q = search.toLowerCase();
        return sName.includes(q) || (i.invoiceNumber || '').toLowerCase().includes(q) || (i.notes || '').toLowerCase().includes(q);
      })
      .sort((a, b) => b.dueDate.localeCompare(a.dueDate))
      .map((i) => {
        const s = d.suppliers.find((x) => x.id === i.supplierId);
        const paid = isInvoicePaid(i);
        const rem = Math.max(0, Number(i.total) - Number(i.paidAmount));
        return `<tr>
          <td><div class="invoice-actions"><div class="actions invoice-actions-manage"><button class="btn light small" data-edit-invoice="${i.id}">Edit</button><button class="btn danger small" data-del-invoice="${i.id}">Hapus</button></div><div class="actions invoice-actions-main">${!paid ? `<button class="btn small" data-pay="${i.id}">Bayar</button><button class="btn light small" data-send-multi-reminder="${i.id}">Kirim ke internal</button>` : '<span class="muted">Pengingat stop</span>'}${!paid&&availableCredit>0?` <button class="btn light small" data-action="apply-supplier-credit" data-invoice-id="${i.id}">Gunakan kredit (${fmt(availableCredit)})</button>`:''}${Number(i.supplierCredit||0)>0?` <button class="btn light small" data-action="settle-supplier-credit" data-invoice-id="${i.id}">Terima uang (${fmt(i.supplierCredit)})</button>`:''}</div></div></td>
          <td><b>${esc(s?.name || '-')}</b><div class="muted">No: ${esc(i.invoiceNumber || '-')}${i.notes ? ' • ' + esc(i.notes) : ''}</div>${i.receiptPhoto ? '<button class="btn light small" type="button" data-view-invoice-receipt="'+esc(i.id)+'">Lihat foto nota</button>' : ''}</td>
          <td>${esc(formatIndoDate(i.issueDate))}</td>
          <td>${esc(formatIndoDate(i.dueDate))}</td>
          <td>${fmt(i.total)}</td>
          <td>${fmt(i.paidAmount)}</td>
          <td class="amount">${fmt(rem)}</td>
          <td><span class="badge ${status(i)[1]}">${status(i)[0]}</span></td>
        </tr>`;
      });

    content = `<div class="welcome"><div><h1>Tagihan supplier</h1><div class="muted">Catat tagihan, pantau jatuh tempo, dan pembayaran</div></div><div class="actions"><a class="btn light" href="/api/drive/connect">Hubungkan Google Drive</a><button class="btn gold" data-action="new-invoice">+ Tagihan</button></div></div><div class="section-head"><input class="search" id="search" placeholder="Cari supplier / no. tagihan / catatan" value="${esc(search)}"></div>${table(['Aksi', 'Supplier / Tagihan', 'Tanggal', 'Jatuh tempo', 'Total', 'Dibayar', 'Sisa', 'Status'], rows, 'Belum ada tagihan supplier.')}`;
  } else if (page === 'cashflow') {
    const rows = d.cashflows
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((c) => `<tr><td>${esc(formatIndoDate(c.date))}</td><td><span class="badge ${c.type === 'income' ? 'paid' : 'overdue'}">${c.type === 'income' ? 'Pemasukan' : 'Pengeluaran'}</span></td><td>${esc(c.category)}</td><td>${esc(c.description)}</td><td class="amount">${c.type === 'income' ? '+' : '−'} ${fmt(c.amount)}</td></tr>`);

    content = `<div class="welcome"><div><h1>Arus kas</h1><div class="muted">Catatan pemasukan dan pengeluaran</div></div><button class="btn gold" data-action="new-cashflow">+ Catat kas</button></div>${table(['Tanggal', 'Jenis', 'Kategori', 'Keterangan', 'Nominal'], rows, 'Belum ada catatan kas.')}`;
  } else if (page === 'reports') {
    const inc=d.cashflows.filter(x=>x.type==='income').reduce((n,x)=>n+Number(x.amount||0),0);
    const exp=d.cashflows.filter(x=>x.type==='expense').reduce((n,x)=>n+Number(x.amount||0),0);
    const open=d.invoices.reduce((n,x)=>n+Math.max(0,Number(x.total)-Number(x.returnedAmount||0)-Number(x.paidAmount)-Number(x.creditApplied||0)),0);
    const salesTotal=d.sales.reduce((n,x)=>n+Number(x.total||0)-Number(x.returnedAmount||0),0);
    const grossProfit=d.sales.reduce((n,x)=>n+Number(x.profit??(Number(x.total||0)-Number(x.costTotal||0))),0);
    const customerReceivables=d.sales.reduce((n,x)=>n+Math.max(0,Number(x.balance??(x.total-x.paidAmount))),0);
    const purchaseTotal=d.purchases.reduce((n,x)=>n+Number(x.total||0)-Number(x.returnedAmount||0),0);
    const inventoryValue=d.products.reduce((n,x)=>n+Number(x.stock||0)*Number(x.costPrice||0),0);
    const saleItems=await S.listSaleItems();
    const returnItems=await S.listSalesReturnItems();
    const returnedByItem=new Map();for(const item of returnItems)returnedByItem.set(item.saleItemId,(returnedByItem.get(item.saleItemId)||0)+Number(item.quantity||0));
    const supplierTotals=new Map();
    for(const p of d.purchases){const k=p.supplierName||'Supplier tidak diketahui';supplierTotals.set(k,(supplierTotals.get(k)||0)+Number(p.total||0)-Number(p.returnedAmount||0));}
    const supplierRows=[...supplierTotals.entries()].sort((x,y)=>y[1]-x[1]).map(([name,total])=>'<tr><td>'+esc(name)+'</td><td class="amount">'+fmt(total)+'</td></tr>');
    const productTotals=new Map();
    for(const item of saleItems){const key=item.productName||'Produk',returned=returnedByItem.get(item.id)||0,remaining=Math.max(0,Number(item.quantity||0)-returned);const current=productTotals.get(key)||{quantity:0,total:0};current.quantity+=remaining;current.total+=remaining*Number(item.unitPrice||0);productTotals.set(key,current);}
    const productRows=[...productTotals.entries()].sort((x,y)=>y[1].total-x[1].total).slice(0,8).map(([name,v])=>'<tr><td>'+esc(name)+'</td><td>'+v.quantity+'</td><td class="amount">'+fmt(v.total)+'</td></tr>');
    const receivableGroups=new Map();
    for(const sale of d.sales){const balance=Math.max(0,Number(sale.balance??(Number(sale.total||0)-Number(sale.paidAmount||0))));if(balance<=0)continue;const key=sale.customerName||'Pelanggan tidak diketahui';const current=receivableGroups.get(key)||{count:0,balance:0,oldest:sale.date};current.count++;current.balance+=balance;if(String(sale.date||'')<current.oldest)current.oldest=sale.date;receivableGroups.set(key,current);}
    const receivableRows=[...receivableGroups.entries()].sort((x,y)=>y[1].balance-x[1].balance).slice(0,10).map(([name,v])=>'<tr><td>'+esc(name)+'</td><td>'+v.count+' nota</td><td>'+esc(formatIndoDate(v.oldest))+'</td><td class="amount">'+fmt(v.balance)+'</td></tr>');
    const cashCategoryGroups=new Map();
    for(const flow of d.cashflows){const key=String(flow.category||'Tanpa kategori');const current=cashCategoryGroups.get(key)||{income:0,expense:0};if(flow.type==='income')current.income+=Number(flow.amount||0);else if(flow.type==='expense')current.expense+=Number(flow.amount||0);cashCategoryGroups.set(key,current);}
    const cashCategoryRows=[...cashCategoryGroups.entries()].sort((x,y)=>(y[1].income+y[1].expense)-(x[1].income+x[1].expense)).slice(0,12).map(([name,v])=>'<tr><td>'+esc(name)+'</td><td class="amount">'+fmt(v.income)+'</td><td class="amount">'+fmt(v.expense)+'</td></tr>');
    const op=d.operatingCosts||{monthlyTotal:11240000,workingDays:26,netProfitTarget:15000000};
    const opDaily=Math.round(Number(op.monthlyTotal||0)/Math.max(1,Number(op.workingDays||26)));
    content='<div class="welcome"><div><h1>Laporan usaha</h1><div class="muted">Penjualan, laba kotor, pembelian, stok, dan arus kas</div></div><button class="btn light" data-action="print-page">Cetak / PDF</button></div>'+
      '<div class="section card" style="padding:14px"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><div><h2 style="margin:0">Biaya operasional tetap</h2><div class="muted">Data acuan analisis — tidak otomatis masuk arus kas</div></div><span class="badge">BULANAN</span></div>'+
      '<div class="grid" style="margin-top:12px">'+stat('Total biaya tetap',fmt(op.monthlyTotal),'Nilai agregat yang pernah diberikan')+stat('Biaya per hari',fmt(opDaily),Number(op.workingDays||26)+' hari operasional')+stat('Target laba bersih',fmt(op.netProfitTarget),'Target bulanan')+'</div>'+
      '<div class="notice" style="margin-top:12px">Komponen yang termasuk: angsuran BNI, FIF, gaji Iwan/Pendi/Buk e, solar, air, Wi-Fi, dan listrik. Rincian nominal per komponen belum tersedia, jadi belum dipecah atau dikarang.</div>'+
      '<details style="margin-top:12px"><summary style="cursor:pointer;font-weight:700">Ubah biaya operasional</summary><div class="formgrid" style="margin-top:12px">'+
      '<div class="field"><label>Total biaya tetap per bulan (Rp)</label><input id="operatingMonthlyTotal" type="number" min="0" step="1" value="'+Number(op.monthlyTotal||0)+'"></div>'+
      '<div class="field"><label>Hari operasional per bulan</label><input id="operatingWorkingDays" type="number" min="1" max="31" step="1" value="'+Number(op.workingDays||26)+'"></div>'+
      '<div class="field full"><label>Target laba bersih per bulan (Rp)</label><input id="operatingNetProfitTarget" type="number" min="0" step="1" value="'+Number(op.netProfitTarget||0)+'"></div></div>'+
      '<div class="actions" style="margin-top:10px"><button class="btn" data-action="save-operating-costs">Simpan biaya operasional</button></div></details></div>'+
      '<div class="grid">'+stat('Omzet penjualan',fmt(salesTotal),'Nilai seluruh nota penjualan')+stat('Laba kotor',fmt(grossProfit),'Omzet dikurangi harga modal')+stat('Piutang pelanggan',fmt(customerReceivables),'Sisa pembayaran penjualan')+stat('Pembelian supplier',fmt(purchaseTotal),'Akumulasi penerimaan barang')+
      stat('Nilai stok',fmt(inventoryValue),'Perkiraan stok × harga modal')+stat('Tagihan supplier',fmt(open),'Sisa kewajiban supplier')+stat('Arus kas masuk',fmt(inc),'Pemasukan yang sudah diterima')+stat('Arus kas keluar',fmt(exp),'Pengeluaran yang sudah dibayar')+'</div>'+
      '<div class="section"><h2>Akumulasi pembelian per supplier</h2>'+table(['Supplier','Total pembelian'],supplierRows,'Belum ada data pembelian.')+'</div>'+
      '<div class="section"><h2>Produk terlaris berdasarkan omzet</h2>'+table(['Produk','Jumlah terjual','Omzet'],productRows,'Belum ada data penjualan.')+'</div>'+
      '<div class="section"><h2>Daftar piutang pelanggan</h2>'+table(['Pelanggan','Nota terbuka','Transaksi tertua','Sisa piutang'],receivableRows,'Tidak ada piutang pelanggan.')+'</div>'+
      '<div class="section"><h2>Arus kas per kategori</h2>'+table(['Kategori','Kas masuk','Kas keluar'],cashCategoryRows,'Belum ada transaksi kas.')+'</div>'+'<div class="section"><h2>Riwayat impor laporan produk</h2><div class="grid">'+stat('Baris impor',String(d.productReportRows.length),'Baris laporan historis')+stat('Jumlah terjual',d.productReportRows.reduce((n,x)=>n+Number(x.quantitySold||0),0).toLocaleString('id-ID'),'Akumulasi dari file impor')+stat('Total profit',fmt(d.productReportRows.reduce((n,x)=>n+Number(x.totalProfit||0),0)),'Nilai sesuai file sumber')+stat('Penukaran / klaim supplier',String(d.productReportRows.filter(x=>x.classification==='supplier_reward_exchange').length),'Profit negatif dipisahkan')+'</div>'+table(['Produk','Satuan','Jumlah terjual','Total profit','Klasifikasi'],d.productReportRows.slice().sort((a,b)=>a.productName.localeCompare(b.productName,'id')).slice(0,20).map(x=>'<tr><td>'+esc(x.productName)+'</td><td>'+esc(x.unit)+'</td><td>'+Number(x.quantitySold).toLocaleString('id-ID')+'</td><td class="amount">'+Number(x.totalProfit).toLocaleString('id-ID',{maximumFractionDigits:2})+'</td><td>'+(x.classification==='supplier_reward_exchange'?'Penukaran hadiah / klaim supplier':'Penjualan produk')+'</td></tr>'),'Belum ada laporan produk yang diimpor.')+'</div>'+
      '<div class="section notice">Laba kotor sudah memperhitungkan retur penjualan dan dikurangi harga modal yang tercatat saat penjualan. Belum dikurangi biaya operasional, pajak, dan biaya lain yang belum dicatat. Laporan mengikuti transaksi yang sudah dimasukkan.</div>';
  } else if (page === 'settings') {
    const cfg = d.reminderCfg;
    content = `<div class="welcome"><div><h1>Pengaturan & Backup</h1><div class="muted">Kelola identitas usaha, penerima WhatsApp, server pengingat, dan backup</div></div></div>
      <div class="card">
        <div class="field"><label>Nama usaha</label><input id="businessName" value="${esc(d.profile)}"></div>
        <div class="actions" style="margin-top:12px"><button class="btn" data-action="save-profile">Simpan nama usaha</button></div>
      </div>
      <div class="section card">
        <h3>Pengiriman Pengingat WhatsApp</h3>
        <p class="muted">Pengingat ini untuk internal usaha: pemilik dan karyawan yang didaftarkan di bawah. Pesan tidak dikirim ke supplier atau pelanggan. MODE GRATIS — tanpa WhatsApp Cloud API dan tanpa biaya pesan otomatis. Saat tagihan perlu diingatkan, tekan tombol “Kirim ke internal”, pilih nomor penerima, lalu tekan Kirim di WhatsApp. Pastikan nomor pemilik dan nomor karyawan benar.</p>
        <div class="section">
          <b>Penerima internal (pemilik & karyawan)</b>
          <div class="muted">Daftarkan nomor WhatsApp pemilik dan setiap karyawan yang perlu menerima pengingat.</div>
          ${d.recipients.length ? d.recipients.map(r => `<div class="actions" style="justify-content:space-between;margin-top:8px"><span><b>${esc(r.name)}</b><br><span class="muted">${esc(r.phone)}</span></span><button class="btn light small" data-remove-recipient="${esc(r.id)}">Hapus</button></div>`).join('') : '<div class="empty">Belum ada penerima tambahan.</div>'}
          <div class="formgrid" style="margin-top:12px">
            <div class="field"><label>Nama penerima</label><input id="recipientName" placeholder="Contoh: Admin Keuangan"></div>
            <div class="field"><label>Nomor WhatsApp</label><input id="recipientPhone" type="tel" placeholder="081234567890 atau 6281234567890"></div>
          </div>
          <div class="actions"><button class="btn light" data-action="add-recipient">Tambah penerima</button></div>
        </div>
        <div class="field"><label>Nomor WhatsApp saya (pemilik)</label><input id="ownerWaPhone" type="tel" placeholder="081234567890 atau 6281234567890" value="${esc(cfg.ownerWaPhone)}"></div>
        <div class="actions" style="margin-top:14px">
          <button class="btn gold" data-action="save-reminder-config">Simpan penerima pengingat</button>
          <button class="btn light" data-action="enable-android-push">🔔 Aktifkan notifikasi otomatis Android</button>
          <div class="muted">Aktifkan sekali di setiap HP pemilik/karyawan. Notifikasi dapat masuk saat aplikasi tidak dibuka, selama perangkat mengizinkan aktivitas latar belakang.</div>
        </div>
      </div>
      <div class="section card">
        <h3>Server Notifikasi Android</h3>
        <p class="muted">Hubungkan aplikasi ke Cloudflare Worker agar pengingat Android dapat dikirim otomatis meskipun aplikasi ditutup. Secret sinkronisasi hanya disimpan di perangkat ini dan tidak dibagikan ke penerima.</p>
        <div class="field"><label>URL Cloudflare Worker</label><input id="workerUrl" type="url" placeholder="https://nama-worker.workers.dev" value="${esc(cfg.workerUrl || '')}"></div>
        <div class="field"><label>SYNC_SECRET</label><input id="syncSecret" type="password" autocomplete="off" placeholder="Masukkan secret yang sama dengan Cloudflare" value="${esc(cfg.syncSecret || '')}"></div>
        <div class="actions"><button class="btn gold" data-action="sync-worker">Simpan &amp; sinkronkan tagihan</button><button class="btn light" data-action="test-android-push">Kirim notifikasi percobaan</button></div>
        <div class="muted">WhatsApp tetap manual. Fitur ini memakai notifikasi push Android dan tidak membutuhkan nomor WhatsApp penerima.</div>
      </div>
      <div class="section card">
        <h3>Impor &amp; Ekspor Master Data (Excel)</h3>
        <p class="muted">Gunakan CSV UTF-8 yang dapat dibuka dan disimpan melalui Microsoft Excel. Impor menambahkan data baru, tidak menghapus atau menimpa data yang sudah ada. Relasi produk ke supplier ikut dijaga.</p>
        <div class="actions">
          <button class="btn gold" data-action="export-masters">Ekspor master ke CSV</button>
          <button class="btn light" data-action="import-masters">Impor CSV dari Excel</button>
          <input id="masterImportFile" type="file" accept=".csv,text/csv" hidden>
        </div>
        <div class="muted" style="margin-top:8px">Kolom template: jenis,nama,supplier. Jenis: supplier, pelanggan, produk. Untuk produk, isi nama suppliernya.</div>
      </div>
      <div class="section card">
        <h3>Impor &amp; Ekspor Laporan Produk</h3>
        <p class="muted">Impor CSV hasil simpan dari Excel. Data disimpan sebagai laporan historis terpisah, tidak mengubah stok, transaksi penjualan, pembelian, atau profit operasional. Baris profit negatif diberi klasifikasi penukaran hadiah / klaim supplier sesuai keterangan usaha.</p>
        <div class="actions">
          <button class="btn gold" data-action="import-product-report">Impor laporan produk CSV</button>
          <button class="btn light" data-action="export-product-report">Ekspor laporan produk CSV</button>
          <input id="productReportImportFile" type="file" accept=".csv,text/csv" hidden>
        </div>
        <div class="muted" style="margin-top:8px">Kolom wajib: Nama Produk, Satuan, Jumlah Terjual, Total Profit. Impor ulang file yang sama tidak menggandakan baris.</div>
      </div>
      <div class="section card">
        <h3>Backup &amp; pemulihan</h3>
        <p class="muted">Backup lengkap seluruh database SAMOEDRA ONE dalam file JSON. Pemulihan mengganti seluruh data lokal, bukan menggabungkan.</p>
        <div class="actions">
          <button class="btn gold" data-action="backup">Unduh backup JSON</button>
          <button class="btn light" data-action="restore">Pulihkan backup</button>
          <input id="restoreFile" type="file" accept="application/json,.json" hidden>
        </div>
      </div>
      <div class="section notice">Penting: data utama tersimpan lokal di browser/perangkat ini. Selalu simpan backup JSON secara berkala. Pengiriman manual memakai WhatsApp biasa; pengiriman otomatis server memerlukan Worker dan WhatsApp Cloud API resmi.</div>`;
  }

  document.body.classList.toggle('ai-workspace', page === 'ai');
  $('#app').innerHTML = `<header class="topbar"><div class="brand">SAMOEDRA ONE<small>ONE PLATFORM. TOTAL BUSINESS CONTROL.</small></div><div class="topbar-tools"><div class="topbar-meta">${APP_VERSION} • ${getStorageMode()}</div><button class="btn topbar-print" type="button" data-action="print-page" aria-label="Cetak halaman">▤ <span>Cetak / PDF</span></button></div></header><main class="wrap">${content}<div class="footer">SAMOEDRA ONE • SATU PLATFORM KENDALI SELURUH BISNIS</div></main><nav class="bottomnav focus-bottomnav" aria-label="Navigasi utama">${nav.map(([p, ic, t]) => `<button class="navbtn ${page === p ? 'active' : ''}" data-page="${p}" aria-label="${t}" ${page === p ? 'aria-current="page"' : ''}><span class="nav-icon">${ic}</span><span class="nav-label">${t}</span></button>`).join('')}</nav>${modal || ''}`;
}

function focusFirstFormField() {
  const form = $('#entryForm');
  if (!form) return;
  const firstInput = form.querySelector('input:not([type="hidden"]), textarea, select');
  if (!firstInput) return;
  requestAnimationFrame(() => {
    setTimeout(() => {
      try {
        firstInput.focus({ preventScroll: true });
      } catch (_) {
        firstInput.focus();
      }
    }, 50);
  });
}

async function compressReceiptPhoto(file) {
  if (!file || !String(file.type||'').startsWith('image/')) return '';
  if (file.size > 12 * 1024 * 1024) throw new Error('Foto nota maksimal 12 MB.');
  const source = await new Promise((resolve,reject) => { const reader = new FileReader(); reader.onload=()=>resolve(reader.result); reader.onerror=()=>reject(new Error('Foto nota gagal dibaca.')); reader.readAsDataURL(file); });
  const img = await new Promise((resolve,reject) => { const image = new Image(); image.onload=()=>resolve(image); image.onerror=()=>reject(new Error('Format foto tidak dapat dibuka.')); image.src=source; });
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas'); canvas.width=Math.max(1,Math.round(img.width*scale)); canvas.height=Math.max(1,Math.round(img.height*scale));
  canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/jpeg',0.78);
}

function modalForm(title, body, submit) {
  modal = `<div class="modal" id="modal"><div class="modalbox"><div class="modalhead"><h3>${title}</h3><button class="close" data-action="close">✕</button></div><form id="entryForm">${body}<div id="formFeedback" class="form-error" aria-live="polite" hidden></div><div class="actions" style="margin-top:18px"><button class="btn gold" type="submit">Simpan</button><button class="btn light" type="button" data-action="close">Batal</button></div></form></div></div>`;
  render().then(() => {
    const form = $('#entryForm');
    if (!form) return;
    const feedback = $('#formFeedback');
    focusFirstFormField();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (feedback) {
        feedback.hidden = true;
        feedback.textContent = '';
      }
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      let saved = false;
      try {
        await submit(new FormData(e.target));
        saved = true;
        search = '';
        modal = null;
        toast('Data berhasil disimpan di perangkat.');
        try {
          await render();
        } catch (renderError) {
          console.error('Data sudah tersimpan, tetapi tampilan gagal diperbarui:', renderError);
          toast('Data sudah tersimpan. Tampilan gagal diperbarui; muat ulang aplikasi.');
        }
      } catch (err) {
        const msg = err?.message || 'Penyimpanan gagal. Data belum dikonfirmasi tersimpan.';
        if (feedback) {
          feedback.textContent = msg;
          feedback.hidden = false;
        }
        toast(msg);
      } finally {
        if (!saved && submitBtn) submitBtn.disabled = false;
      }
    };
  });
}

function field(label, name, type = 'text', required = true, extra = '') {
  return `<div class="field"><label>${label}</label><input name="${esc(name)}" type="${type}" ${required ? 'required' : ''} ${extra}></div>`;
}

function parseNameQuantityLines(raw,label='Daftar hadiah') {
  const result=[];
  for (const [index,line] of String(raw||'').split(/\r?\n/).entries()) {
    const value=line.trim();
    if(!value)continue;
    const p=value.lastIndexOf('=');
    if(p<=0)throw new Error(label+' baris '+(index+1)+' harus memakai format nama=jumlah');
    const name=value.slice(0,p).trim(),right=value.slice(p+1).trim(),match=right.match(/^(\d+)(?:\s+(.+))?$/);
    const quantity=match?Number(match[1]):NaN,unit=(match?.[2]||'pcs').trim();
    if(!name||!unit||!Number.isSafeInteger(quantity)||quantity<=0)throw new Error(label+' baris '+(index+1)+' tidak valid. Gunakan nama=jumlah satuan');
    result.push({name,quantity,unit});
  }
  return result;
}

function selectField(label, name, options) {
  return `<div class="field"><label>${label}</label><select name="${name}" required>${options}</select></div>`;
}

function promoGoodsRow(index) {
  const unitOptions='<option value="">Satuan</option><option value="botol">Botol</option><option value="pack">Pack</option><option value="karton">Karton</option>';
  return '<div data-goods-row="'+index+'" class="section" style="border:1px solid var(--line);border-radius:10px;padding:9px;margin:6px 0"><div class="formgrid">'+field('Nama barang','goods_name_'+index,'text',false,'maxlength="80" placeholder="Contoh: Air mineral"')+field('Jumlah','goods_qty_'+index,'number',false,'min="1" step="1" placeholder="0"')+selectField('Satuan','goods_unit_'+index,unitOptions)+'</div></div>';
}

function promoUnitValues() {
  const defaults=['Karton','Botol','Pack','PCS'];
  try {
    const saved=JSON.parse(localStorage.getItem('samoedra-promo-goods-units')||'[]');
    return [...new Set([...defaults,...(Array.isArray(saved)?saved:[]).map(x=>String(x||'').trim()).filter(Boolean)])];
  } catch { return defaults; }
}
function promoUnitOptions() {
  return '<option value="">Pilih satuan</option>'+promoUnitValues().map(x=>'<option value="'+esc(x.toLocaleLowerCase('id-ID'))+'">'+esc(x)+'</option>').join('')+'<option value="__add__">＋ Tambah satuan…</option>';
}
function promoProductRow(index, productOptions) {
  return '<div class="promo-product-card" data-promo-product-row="'+index+'"><div class="promo-product-select">'+
    selectField('Produk','promo_product_'+index,'<option value="" selected disabled>Pilih produk...</option>'+productOptions)+'</div>'+
    '<div class="promo-product-fields">'+
    field('Hadiah uang (Rp)','promo_cash_'+index,'number',false,'min="0" step="1" value="0" placeholder="0"')+
    field('Jumlah barang','promo_qty_'+index,'number',false,'min="1" step="1" placeholder="0"')+
    '<div class="field"><label>Satuan barang</label><select name="promo_unit_'+index+'">'+promoUnitOptions()+'</select></div>'+
    '</div></div>';
}

async function action(a, trigger) {
  if (a === 'clear-ai') {
    aiMessages = [];
    aiBusy = false;
    await render();
    return;
  }

  const d = await data();


  if (a === 'batch-promo') {
    const entries=await S.listPromoEntries();
    const distributors=await S.listPromoDistributors();
    const pending=entries.filter(x=>S.promoEntryStatus(x)!=='Sudah ditukar');
    if(!pending.length){toast('Tidak ada hadiah yang menunggu penukaran');return;}
    const blocks=pending.map((x)=> {
      const cashLeft=x.cashAmount-(x.redeemedCash||0);
      const itemFields=(x.items||[]).map((it,index)=>{const done=(x.redeemedItems||[]).filter(y=>y.name===it.name&&(y.unit||'pcs')===(it.unit||'pcs')).reduce((n,y)=>n+y.quantity,0),left=it.quantity-done;return left>0?field('Serahkan '+esc(it.name)+' ('+(it.unit||'pcs')+', sisa '+left+')','batch_item_'+x.id+'_'+index,'number',false,'min="0" max="'+left+'" value="0"'):'';}).join('');
      return '<div class="section" style="border:1px solid var(--line);border-radius:12px;padding:12px"><b>'+esc(x.shop)+'</b> • '+esc(x.brand)+'<div class="muted">Tanggal diterima: '+esc(x.collectionDate)+' • Supplier: '+esc(x.distributor||'Belum ditentukan')+'</div><div class="formgrid">'+(cashLeft>0?field('Uang diserahkan (sisa '+fmt(cashLeft)+')','batch_cash_'+x.id,'number',false,'min="0" max="'+cashLeft+'" value="0"'):'')+((cashLeft>0||(x.items||[]).some((it,index)=>{const done=(x.redeemedItems||[]).filter(y=>y.name===it.name&&(y.unit||'pcs')===(it.unit||'pcs')).reduce((n,y)=>n+Number(y.quantity||0),0);return it.quantity>done;}))?field('Uang pengganti untuk toko ini','batch_replacement_'+x.id,'number',false,'min="0" value="0"'):'')+itemFields+'<div class="field full"><label>Barang pengganti untuk toko ini (nama=jumlah, satu per baris)</label><textarea name="batch_goods_'+x.id+'" rows="2" placeholder="Aquviva=7 botol"></textarea></div></div></div>';
    }).join('');
    modalForm('Penukaran gabungan beberapa toko','<div class="notice">Pilih jumlah hadiah dari setiap toko. Semua alokasi tetap tercatat atas nama toko asal.</div><div class="formgrid">'+selectField('Supplier tujuan','supplier',distributors.map(x=>'<option value="'+esc(x.name)+'">'+esc(x.name)+'</option>').join(''))+field('Tanggal penukaran','redemptionDate','date',true,'value="'+today()+'"')+'</div>'+blocks+'<div class="field full"><label>Catatan penukaran</label><textarea name="notes" rows="2"></textarea></div>',
      f=>{
        const allocations=pending.map(x=>{
          const items=(x.items||[]).map((it,index)=>({name:it.name,unit:it.unit||'pcs',quantity:Number(f.get('batch_item_'+x.id+'_'+index)||0)})).filter(y=>y.quantity>0);
          const goods=parseNameQuantityLines(f.get('batch_goods_'+x.id),'Barang pengganti dari '+x.shop);
          return {entryId:x.id,cashHanded:Number(f.get('batch_cash_'+x.id)||0),cashReplacement:Number(f.get('batch_replacement_'+x.id)||0),items,replacementItems:goods};
        });
        return S.redeemPromoBatch({distributor:f.get('supplier'),redemptionDate:f.get('redemptionDate'),allocations,notes:f.get('notes')});
      });
  }

  if (a === 'new-promo-customer') {
    modalForm('Tambah pelanggan / toko',field('Nama pelanggan atau toko','name','text',true,'maxlength="120" placeholder="Contoh: Toko Sumber Rejeki"'),f=>S.addPromoCustomer(f.get('name')));
  }
  if (a === 'new-promo-distributor') {
    modalForm('Tambah supplier',field('Nama supplier','name','text',true,'maxlength="120" placeholder="Contoh: Mayora"'),f=>S.addPromoDistributor(f.get('name')));
  }
  if (a === 'new-promo-product') {
    const distributors=await S.listPromoDistributors();
    if(!distributors.length){toast('Tambahkan supplier terlebih dahulu');return;}
    modalForm('Tambah produk', '<div class="formgrid">'+selectField('Supplier','distributorId',distributors.map(x=>'<option value="'+x.id+'">'+esc(x.name)+'</option>').join(''))+field('Nama produk','name','text',true,'maxlength="100" placeholder="Contoh: Teh Pucuk"')+'</div>',f=>S.addPromoProduct(f.get('name'),f.get('distributorId')));
  }
  if (a === 'new-promo') {
    const customers=await S.listCustomers(),products=await S.listProducts(),suppliers=await S.listSuppliers();
    if(!customers.length){toast('Tambahkan pelanggan melalui Data Master terlebih dahulu');page='customers';return render();}
    if(!products.length){toast('Tambahkan produk dan hubungkan ke supplier terlebih dahulu');page='products';return render();}
    const customerOptions='<option value="" selected disabled>Pilih toko / pelanggan...</option>'+customers.map(x=>'<option value="'+esc(x.name)+'">'+esc(x.name)+'</option>').join('');
    const productOptions=products.map(x=>{
      const supplier=suppliers.find(s=>s.id===x.distributorId);
      return '<option value="'+esc(x.id)+'" data-supplier-name="'+esc(supplier?.name||x.distributorName||'Supplier belum terhubung')+'">'+esc(x.name)+' — '+esc(supplier?.name||x.distributorName||'Supplier belum terhubung')+'</option>';
    }).join('');
    const formHtml='<div class="formgrid promo-entry-head">'+selectField('Nama toko / pelanggan','shop',customerOptions)+field('Tanggal diterima','collectionDate','date',true,'value="'+today()+'"')+'</div>'+
      '<div class="promo-products-head"><div><b>Produk dan hadiah</b><small class="muted">Satu toko boleh memiliki beberapa produk. Supplier mengikuti master produk.</small></div></div>'+
      '<div id="promoProductRows" data-next-index="1">'+promoProductRow(0,productOptions)+'</div>'+
      '<button class="btn light small" type="button" data-add-promo-product>+ Tambah produk</button>'+
      '<div class="field section"><label>Catatan umum (opsional)</label><input name="notes" maxlength="250" placeholder="Catatan untuk toko ini"></div>'+
      '<div class="notice">Setiap produk disimpan sebagai catatan terpisah agar penukaran ke supplier bisa dilakukan per produk. Semua baris tersimpan dalam satu kali tekan.</div>';
    modalForm('Catat hadiah promo pelanggan',formHtml,async f=>{
      const productRows=[...$('#entryForm').querySelectorAll('[data-promo-product-row]')];
      const entries=[],seen=new Set();
      for(const row of productRows){
        const i=row.dataset.promoProductRow,productId=String(f.get('promo_product_'+i)||'');
        if(!productId)throw new Error('Pilih produk pada baris '+(Number(i)+1));
        if(seen.has(productId))throw new Error('Produk yang sama dipilih lebih dari sekali. Gabungkan pada satu baris.');
        seen.add(productId);
        const cashAmount=Number(f.get('promo_cash_'+i)||0);
        if(!Number.isSafeInteger(cashAmount)||cashAmount<0)throw new Error('Nominal uang pada baris '+(Number(i)+1)+' tidak valid.');
        const rawQty=String(f.get('promo_qty_'+i)||'').trim();
        const unit=String(f.get('promo_unit_'+i)||'').trim();
        let items=[];
        if(rawQty){
          const quantity=Number(rawQty);
          if(!Number.isSafeInteger(quantity)||quantity<=0)throw new Error('Jumlah barang produk '+(Number(i)+1)+' harus berupa angka bulat lebih dari 0.');
          if(!unit||unit==='__add__')throw new Error('Pilih satuan barang produk '+(Number(i)+1)+'.');
          const selectedProduct=products.find(x=>x.id===productId);
          items=[{name:selectedProduct?.name||'Hadiah barang',quantity,unit}];
        }
        if(cashAmount===0&&!items.length)throw new Error('Isi hadiah uang atau jumlah barang pada baris '+(Number(i)+1));
        entries.push({productId,cashAmount,items});
      }
      return S.addPromoEntriesBatch({shop:f.get('shop'),collectionDate:f.get('collectionDate'),notes:f.get('notes'),entries});
    });
  }

  if (a === 'new-master-customer') {
    modalForm('Tambah pelanggan','<div class="formgrid">'+field('Nama pelanggan / toko','name','text',true,'maxlength="120" placeholder="Contoh: Toko Sumber Rejeki"')+field('Nomor HP','phone','tel',false,'placeholder="08..."')+field('Alamat','address','text',false,'maxlength="180"')+field('Catatan','notes','text',false)+'</div>',f=>S.addCustomer(f.get('name'),f.get('phone'),f.get('address'),f.get('notes')));
  }
  if (a === 'new-master-product') {
    const suppliers=await S.listSuppliers();
    if(!suppliers.length){toast('Tambahkan supplier terlebih dahulu');page='suppliers';return render();}
    modalForm('Tambah produk','<div class="formgrid">'+selectField('Supplier','supplierId',suppliers.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>').join(''))+field('Nama produk','name','text',true,'maxlength="100" placeholder="Contoh: Le Minerale 600 ml"')+field('Kode produk / SKU','sku','text',false,'maxlength="50"')+selectField('Satuan','unit','<option value="botol">Botol</option><option value="dus">Dus / Karton</option><option value="pak">Pak</option><option value="cup">Cup</option><option value="pcs">Pcs</option>')+field('Stok awal','stock','number',true,'min="0" step="1" value="0"')+field('Harga modal per satuan (Rp)','costPrice','number',true,'min="0" step="1" value="0"')+field('Harga jual per satuan (Rp)','sellPrice','number',true,'min="0" step="1" value="0"')+'</div>',f=>S.addProduct({name:f.get('name'),supplierId:f.get('supplierId'),sku:f.get('sku'),unit:f.get('unit'),stock:f.get('stock'),costPrice:f.get('costPrice'),sellPrice:f.get('sellPrice')}));
  }
  if (a === 'return-sale') {
    const saleId=trigger?.dataset.returnSale;
    const sale=(await S.listSales()).find(x=>x.id===saleId);
    if(!sale){toast('Nota penjualan tidak ditemukan');return;}
    const items=await S.listSaleItems(),returns=await S.listSalesReturns(),returnItems=await S.listSalesReturnItems();
    const original=items.filter(x=>x.saleId===sale.id);
    const used=returnItems.filter(x=>returns.some(r=>r.id===x.returnId&&r.saleId===sale.id));
    const rows=original.map((item,index)=>{const returned=used.filter(x=>x.saleItemId===item.id).reduce((n,x)=>n+Number(x.quantity||0),0),remaining=item.quantity-returned;if(remaining<=0)return '';return '<div class="sale-line"><div class="muted">'+esc(item.productName)+' • tersisa '+remaining+' '+esc(item.unit||'pcs')+' • '+fmt(item.unitPrice)+'/unit</div>'+field('Jumlah retur','return_qty_'+index,'number',false,'min="0" max="'+remaining+'" step="1" value="0"')+'<input type="hidden" name="return_item_'+index+'" value="'+esc(item.id)+'"></div>';}).join('');
    if(!rows){toast('Semua barang pada nota ini sudah diretur');return;}
    const totalReturned=Number(sale.returnedAmount||0),balance=Number(sale.balance??(sale.total-sale.paidAmount-totalReturned+Number(sale.refundedAmount||0)));
    const form='<div class="notice">Nota '+esc(sale.saleNumber)+' • '+esc(sale.customerName)+'<br>Sisa piutang saat ini: '+fmt(balance)+'. Nilai retur otomatis mengurangi piutang terlebih dahulu; kelebihan dapat dikembalikan sebagai uang.</div><div class="section">'+rows+'</div><div class="formgrid">'+field('Tanggal retur','date','date',true,'value="'+today()+'"')+field('Uang dikembalikan (Rp)','refundAmount','number',false,'min="0" step="1" value="" placeholder="Kosongkan untuk hitung otomatis"')+'</div><div class="field"><label>Alasan / catatan</label><input name="notes" maxlength="180"></div>';
    modalForm('Retur penjualan',form,f=>{const chosen=original.map((item,index)=>({saleItemId:item.id,quantity:Number(f.get('return_qty_'+index)||0)})).filter(x=>x.quantity>0);if(!chosen.length)throw Error('Isi jumlah minimal satu barang retur');return S.createSalesReturn({saleId,date:f.get('date'),refundAmount:f.get('refundAmount')===''?undefined:f.get('refundAmount'),notes:f.get('notes'),items:chosen});});
  }
  if (a === 'new-sale') {
    const customers=await S.listCustomers(),products=await S.listProducts();
    const available=products.filter(x=>Number(x.stock||0)>0&&Number(x.sellPrice||0)>0);
    if(!customers.length){toast('Tambahkan pelanggan terlebih dahulu');page='customers';return render();}
    if(!available.length){toast('Tambahkan produk dengan stok dan harga jual terlebih dahulu');page='products';return render();}
    const opts=available.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+' — stok '+Number(x.stock||0)+' '+esc(x.unit||'pcs')+' — '+fmt(x.sellPrice)+'</option>').join('');
    const row=(i)=>'<div class="sale-line" data-sale-row="'+i+'"><div class="formgrid">'+selectField('Produk','sale_product_'+i,opts)+field('Jumlah','sale_qty_'+i,'number',true,'min="1" step="1" value="1"')+'</div></div>';
    const form='<div class="formgrid">'+selectField('Pelanggan','customerId',customers.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>').join(''))+field('Tanggal penjualan','date','date',true,'value="'+today()+'"')+'</div><div class="section"><b>Barang yang dijual</b><div id="saleRows" data-next-index="1">'+row(0)+'</div><button class="btn light small" type="button" data-add-sale-item>+ Tambah produk</button></div><div class="formgrid section">'+field('Pembayaran diterima sekarang (Rp)','paidAmount','number',true,'min="0" step="1" value="0"')+'<div class="field"><label>Catatan</label><input name="notes" maxlength="250"></div></div><div class="notice">Harga jual dan modal diambil dari database produk. Stok akan berkurang otomatis setelah transaksi berhasil disimpan.</div>';
    modalForm('Transaksi penjualan',form,f=>{const rows=[...$('#entryForm').querySelectorAll('[data-sale-row]')];const items=rows.map(x=>{const i=x.dataset.saleRow;return {productId:f.get('sale_product_'+i),quantity:Number(f.get('sale_qty_'+i))};});return S.createSale({customerId:f.get('customerId'),date:f.get('date'),paidAmount:f.get('paidAmount'),notes:f.get('notes'),items});});
  }
  if (a === 'return-purchase') {
    const purchaseId=trigger?.dataset.purchaseId;
    const purchase=(await S.listPurchases()).find(x=>x.id===purchaseId);
    if(!purchase){toast('Transaksi pembelian tidak ditemukan');return;}
    const items=await S.listPurchaseItems(),returns=await S.listPurchaseReturns(),returnItems=await S.listPurchaseReturnItems(),products=await S.listProducts();
    const original=items.filter(x=>x.purchaseId===purchase.id);
    const used=returnItems.filter(x=>returns.some(r=>r.id===x.returnId&&r.purchaseId===purchase.id));
    const rows=original.map((item,index)=>{const returned=used.filter(x=>x.purchaseItemId===item.id).reduce((n,x)=>n+Number(x.quantity||0),0),remaining=Number(item.quantity)-returned,product=products.find(p=>p.id===item.productId),stock=Number(product?.stock||0);if(remaining<=0)return '';return '<div class="sale-line"><div class="muted">'+esc(item.productName)+' • dibeli '+item.quantity+' '+esc(item.unit||'pcs')+' • sisa boleh diretur '+remaining+' • stok saat ini '+stock+'</div>'+field('Jumlah dikembalikan','return_qty_'+index,'number',false,'min="0" max="'+Math.min(remaining,stock)+'" step="1" value="0"')+'<input type="hidden" name="return_item_'+index+'" value="'+esc(item.id)+'"></div>';}).join('');
    if(!rows){toast('Semua barang pada pembelian ini sudah diretur');return;}
    const form='<div class="notice">Pembelian '+esc(purchase.purchaseNumber)+' • '+esc(purchase.supplierName)+'<br>Nilai retur memakai harga modal pada nota pembelian. Stok akan berkurang. Jika tagihan sudah dibayar, kelebihannya menjadi kredit supplier.</div><div class="section">'+rows+'</div><div class="field"><label>Tanggal retur</label><input name="date" type="date" required value="'+today()+'"></div><div class="field"><label>Alasan / catatan</label><input name="notes" maxlength="180"></div>';
    modalForm('Retur pembelian ke supplier',form,async f=>{const chosen=original.map((item,index)=>({purchaseItemId:item.id,quantity:Number(f.get('return_qty_'+index)||0)})).filter(x=>x.quantity>0);if(!chosen.length)throw Error('Isi jumlah minimal satu barang yang diretur');const result=await S.createPurchaseReturn({purchaseId,date:f.get('date'),notes:f.get('notes'),items:chosen});await syncInvoicesAfterLocalSave();return result;});
  }
  if (a === 'settle-supplier-credit') {
    const invoiceId=trigger?.dataset.invoiceId;
    const invoice=(await S.listInvoices()).find(x=>x.id===invoiceId);
    if(!invoice){toast('Faktur asal kredit tidak ditemukan');return;}
    const available=Number(invoice.supplierCredit||0);
    if(available<=0){toast('Tidak ada saldo kredit supplier untuk dikembalikan');return;}
    const form='<div class="notice">Supplier: '+esc((await S.listSuppliers()).find(x=>x.id===invoice.supplierId)?.name||'-')+'<br>Saldo kredit yang akan dikembalikan: '+fmt(available)+'<br>Uang yang diterima akan otomatis masuk ke arus kas sebagai pemasukan.</div><div class="formgrid">'+field('Nominal uang diterima (Rp)','amount','number',true,'min="1" max="'+available+'" step="1" value="'+available+'"')+field('Tanggal diterima','date','date',true,'value="'+today()+'"')+'</div><div class="field"><label>Catatan</label><input name="note" maxlength="180"></div>';
    modalForm('Terima pengembalian uang supplier',form,async f=>{const result=await S.settleSupplierCredit({invoiceId,amount:f.get('amount'),date:f.get('date'),note:f.get('note')});await syncInvoicesAfterLocalSave();return result;});
  }
  if (a === 'apply-supplier-credit') {
    const invoiceId=trigger?.dataset.invoiceId;
    const invoice=(await S.listInvoices()).find(x=>x.id===invoiceId);
    if(!invoice){toast('Faktur tujuan tidak ditemukan');return;}
    const returns=await S.listPurchaseReturns(),applications=await S.listSupplierCreditApplications(),settlements=await S.listSupplierCreditSettlements();
    const available=availableSupplierCredit(invoice.supplierId,returns,applications,settlements);
    const open=Number(invoice.total)-Number(invoice.returnedAmount||0)-Number(invoice.paidAmount||0)-Number(invoice.creditApplied||0);
    const max=Math.min(available,open);
    if(max<=0){toast('Tidak ada kredit supplier yang dapat digunakan');return;}
    const form='<div class="notice">Supplier: '+esc((await S.listSuppliers()).find(x=>x.id===invoice.supplierId)?.name||'-')+'<br>Tagihan tujuan: '+esc(invoice.invoiceNumber)+'<br>Kredit tersedia: '+fmt(available)+'<br>Sisa tagihan: '+fmt(open)+'</div><div class="formgrid">'+field('Nominal kredit yang digunakan (Rp)','amount','number',true,'min="1" max="'+max+'" step="1" value="'+max+'"')+field('Tanggal','date','date',true,'value="'+today()+'"')+'</div><div class="field"><label>Catatan</label><input name="note" maxlength="180"></div>';
    modalForm('Gunakan kredit supplier',form,async f=>{const result=await S.applySupplierCredit({invoiceId,amount:f.get('amount'),date:f.get('date'),note:f.get('note')});await syncInvoicesAfterLocalSave();return result;});
  }
  if (a === 'new-purchase') {
    const suppliers=await S.listSuppliers(),products=await S.listProducts();
    if(!suppliers.length){toast('Tambahkan supplier terlebih dahulu');page='suppliers';return render();}
    if(!products.length){toast('Tambahkan produk terlebih dahulu');page='products';return render();}
    const supplierOptions=suppliers.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>').join('');
    const productOptions=products.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+' ('+esc(x.distributorName||'Supplier')+')</option>').join('');
    const row=i=>'<div class="sale-line" data-purchase-row="'+i+'"><div class="formgrid">'+selectField('Produk','purchase_product_'+i,productOptions)+field('Jumlah masuk','purchase_qty_'+i,'number',true,'min="1" step="1" value="1"')+field('Harga modal per satuan (Rp)','purchase_cost_'+i,'number',true,'min="0" step="1" value="0"')+'</div></div>';
    const form='<div class="formgrid">'+selectField('Supplier','supplierId',supplierOptions)+field('Tanggal pengiriman','date','date',true,'value="'+today()+'"')+field('Tanggal faktur','invoiceDate','date',true,'value="'+today()+'"')+field('Tempo pembayaran (hari)','tempoDays','number',true,'min="0" step="1" value="14"')+field('Nomor faktur supplier','invoiceNumber','text',false,'maxlength="80"')+'</div><div class="section"><b>Barang diterima</b><div id="purchaseRows" data-next-index="1">'+row(0)+'</div><button class="btn light small" type="button" data-add-purchase-item>+ Tambah produk</button></div><div class="field section"><label>Catatan</label><input name="notes" maxlength="250"></div><div class="notice">Tanggal jatuh tempo dihitung dari tanggal faktur ditambah tempo pembayaran. Stok, tanggal pengiriman, dan tagihan disimpan bersamaan.</div>';
    modalForm('Penerimaan pembelian',form,async f=>{const rows=[...$('#entryForm').querySelectorAll('[data-purchase-row]')];const items=rows.map(x=>{const i=x.dataset.purchaseRow;return {productId:f.get('purchase_product_'+i),quantity:Number(f.get('purchase_qty_'+i)),unitCost:Number(f.get('purchase_cost_'+i))};});const result=await S.createPurchase({supplierId:f.get('supplierId'),date:f.get('date'),invoiceDate:f.get('invoiceDate'),tempoDays:f.get('tempoDays'),invoiceNumber:f.get('invoiceNumber'),notes:f.get('notes'),items});await syncInvoicesAfterLocalSave();return result;});
  }
  if (a === 'adjust-stock') {
    const products=await S.listProducts();
    if(!products.length){toast('Tambahkan produk terlebih dahulu');page='masters';return render();}
    modalForm('Penyesuaian stok','<div class="notice">Gunakan untuk stok opname, barang rusak/hilang, atau koreksi stok. Jumlah positif menambah stok, jumlah negatif mengurangi stok.</div><div class="formgrid">'+selectField('Produk','productId',products.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+' — stok '+Number(x.stock||0)+' '+esc(x.unit||'pcs')+'</option>').join(''))+field('Jumlah penyesuaian (+/-)','quantity','number',true,'step="1" placeholder="Contoh: 5 atau -2"')+field('Tanggal','date','date',true,'value="'+today()+'"')+'<div class="field full"><label>Alasan penyesuaian</label><input name="note" required maxlength="180" placeholder="Contoh: Stok opname / barang rusak"></div></div><div class="notice">Stok akhir tidak boleh negatif. Setiap koreksi masuk ke riwayat mutasi stok.</div>',f=>S.adjustStock({productId:f.get('productId'),quantity:f.get('quantity'),date:f.get('date'),note:f.get('note')}));
  }
  if (a === 'new-supplier') {
    modalForm(
      'Tambah supplier',
      `<div class="formgrid">${field('Nama supplier', 'name', 'text', true, 'maxlength="120"')}${field('Nomor telepon', 'phone', 'tel', false)}<div class="field full"><label>Catatan</label><textarea name="notes" rows="2"></textarea></div></div>`,
      (f) => S.addSupplier(f.get('name'), f.get('phone'), f.get('notes'))
    );
  }
  if (a === 'new-invoice') {
    if (!d.suppliers.length) {
      toast('Tambahkan supplier terlebih dahulu');
      page = 'suppliers';
      return render();
    }
    modalForm(
      'Catat tagihan supplier',
      `<div class="formgrid">${selectField('Supplier', 'supplierId', d.suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join(''))}${field('Nomor tagihan (opsional)', 'invoiceNumber', 'text', false, 'placeholder="Kosongkan untuk otomatis"')}${field('Tanggal tagihan', 'issueDate', 'date', true, `value="${today()}"`)}${field('Tanggal jatuh tempo', 'dueDate', 'date', true, `value="${today()}"`)}${field('Total tagihan (Rp)', 'total', 'number', true, 'min="1" step="1"')}<div class="field full"><label>Foto nota (opsional)</label><input name="receiptPhotoFile" type="file" accept="image/*" capture="environment"><small class="muted">Ambil foto nota atau pilih dari galeri. Foto diperkecil otomatis.</small></div><div class="field full"><label>Catatan</label><textarea name="notes" rows="2"></textarea></div></div>`,
      async (f) => {
        const values = Object.fromEntries(f.entries());
        values.receiptPhoto = await compressReceiptPhoto(f.get('receiptPhotoFile'));
        delete values.receiptPhotoFile;
        if (values.receiptPhoto) {
          const drive = await uploadReceiptPhotoToDrive(values.receiptPhoto, values);
          if (drive) Object.assign(values, drive);
        }
        const created = await S.addInvoice(values);
        await syncInvoicesAfterLocalSave();
        return created;
      }
    );
  }
  if (a === 'new-cashflow') {
    modalForm(
      'Catat arus kas',
      `<div class="formgrid">${selectField('Jenis', 'type', '<option value="income">Pemasukan</option><option value="expense">Pengeluaran</option>')}${field('Kategori', 'category')}${field('Nominal (Rp)', 'amount', 'number', true, 'min="1" step="1"')}${field('Tanggal', 'date', 'date', true, `value="${today()}"`)}<div class="field full">${field('Keterangan', 'description', 'text', false)}</div></div>`,
      (f) => S.addCashflow(f.get('type'), f.get('category'), f.get('description'), f.get('amount'), f.get('date'))
    );
  }
  if (a === 'save-operating-costs') {
    try {
      const monthlyTotal=Number($('#operatingMonthlyTotal')?.value);
      const workingDays=Number($('#operatingWorkingDays')?.value);
      const netProfitTarget=Number($('#operatingNetProfitTarget')?.value);
      if(!Number.isSafeInteger(monthlyTotal)||monthlyTotal<0)throw Error('Total biaya bulanan harus berupa angka rupiah yang valid.');
      if(!Number.isInteger(workingDays)||workingDays<1||workingDays>31)throw Error('Hari operasional harus antara 1 sampai 31.');
      if(!Number.isSafeInteger(netProfitTarget)||netProfitTarget<0)throw Error('Target laba bersih harus berupa angka rupiah yang valid.');
      await S.saveOperationalCosts({monthlyTotal,workingDays,netProfitTarget});
      await render();
      toast('Biaya operasional tetap berhasil disimpan.');
    } catch(err) { toast(err.message||'Biaya operasional gagal disimpan.'); }
  }
  if (a === 'save-profile') {
    await S.saveProfile($('#businessName').value);
    await render();
    toast('Nama usaha disimpan');
  }
  if (a === 'add-recipient') {
    try {
      await S.addRecipient($('#recipientName').value, $('#recipientPhone').value);
      await render();
      toast('Nomor penerima internal berhasil ditambahkan.');
    } catch (err) { toast(err.message || 'Gagal menambah penerima'); }
  }
  if (a === 'save-reminder-config') {
    await S.saveReminderConfig({ ownerWaPhone: $('#ownerWaPhone').value, reminderEnabled: false });
    await render();
    toast('Nomor pemilik tersimpan. Pengingat menggunakan WhatsApp gratis secara manual.');
  }
  if (a === 'sync-worker') {
    try {
      // Form ini hanya menampilkan URL Worker dan SYNC_SECRET.
      // Jangan membaca #ownerWaPhone karena elemen itu tidak ada pada panel ini.
      await S.saveReminderConfig({
        workerUrl: $('#workerUrl')?.value || '',
        syncSecret: $('#syncSecret')?.value || ''
      });
      const res = await S.syncInvoicesToWorker();
      toast(`Berhasil! ${res.invoiceCount} tagihan sudah tersimpan di Cloudflare.`);
    } catch (err) {
      toast(err.message || 'Gagal sinkron ke server');
    }
  }
  if (a === 'backup') {
    const blob = new Blob([JSON.stringify(await exportBackupPayload(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SAMOEDRA-ONE-BACKUP-${today()}.json`;
    link.click();
    URL.revokeObjectURL(url);
    toast('Backup diunduh');
  }
  if (a === 'export-masters') {
    const blob = new Blob([await exportMasterCSV()], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SAMOEDRA-ONE-MASTER-${today()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast('Ekspor master data berhasil');
  }
  if (a === 'import-masters') $('#masterImportFile').click();
  if (a === 'import-products') $('#productMasterImportFile').click();
  if (a === 'download-product-template') {
    const csv='jenis,nama,supplier,kode_produk,satuan,stok,harga_modal,harga_jual\r\nproduk,Contoh Air Mineral,,SKU001,dus,10,25000,30000\r\n';
    const url=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download='TEMPLATE-IMPOR-PRODUK-SAMOEDRA-ONE.csv';link.click();URL.revokeObjectURL(url);
    toast('Template impor produk diunduh. Isi data lalu simpan sebagai CSV UTF-8.');
  }
  if (a === 'import-product-report') $('#productReportImportFile').click();
  if (a === 'export-product-report') {
    const blob = new Blob([await exportProductReportCSV()], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SAMOEDRA-ONE-LAPORAN-PRODUK-${today()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast('Ekspor laporan produk berhasil');
  }
  if (a === 'restore') $('#restoreFile').click();
  if (a === 'close') {
    modal = null;
    await render();
  }
}

function findAttrTarget(e, attr) {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  for (const node of path) {
    if (node instanceof Element && node.hasAttribute(attr)) return node;
  }
  const el = e.target instanceof Element ? e.target : e.target?.parentElement;
  return el ? el.closest(`[${attr}]`) : null;
}

document.addEventListener('click', async (e) => {
  const copyEl = findAttrTarget(e, 'data-copy-ai');
  if (copyEl) {
    const index = Number(copyEl.getAttribute('data-copy-ai'));
    const message = aiMessages[index];
    if (!message) { toast('Pesan tidak ditemukan.'); return; }
    const textToCopy = String(message.content || '');
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(textToCopy);
      } else {
        const field = document.createElement('textarea');
        field.value = textToCopy;
        field.setAttribute('readonly', '');
        field.style.position = 'fixed';
        field.style.opacity = '0';
        document.body.append(field);
        field.select();
        const copied = document.execCommand('copy');
        field.remove();
        if (!copied) throw new Error('Salin tidak didukung browser');
      }
      toast('Pesan berhasil disalin.');
    } catch (_) { toast('Tidak bisa menyalin pesan.'); }
    return;
  }
  const pEl = findAttrTarget(e, 'data-page');
  const p = pEl?.dataset.page;
  if (p) {
    page = p;
    persistLastPage();
    search = '';
    modal = null;
    return render();
  }
  const removeRecipientEl = findAttrTarget(e, 'data-remove-recipient');
  if (removeRecipientEl) {
    await S.removeRecipient(removeRecipientEl.getAttribute('data-remove-recipient'));
    await render();
    toast('Nomor penerima dihapus dari daftar internal.');
    return;
  }
  const addPurchaseItemEl=findAttrTarget(e,'data-add-purchase-item');
  if(addPurchaseItemEl){const wrap=$('#purchaseRows');if(wrap){const products=await S.listProducts();const options=products.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+' ('+esc(x.distributorName||'Supplier')+')</option>').join('');const index=Number(wrap.dataset.nextIndex||1);const html='<div class="sale-line" data-purchase-row="'+index+'"><div class="formgrid">'+selectField('Produk','purchase_product_'+index,options)+field('Jumlah masuk','purchase_qty_'+index,'number',true,'min="1" step="1" value="1"')+field('Harga modal per satuan (Rp)','purchase_cost_'+index,'number',true,'min="0" step="1" value="0"')+'</div></div>';wrap.insertAdjacentHTML('beforeend',html);wrap.dataset.nextIndex=String(index+1);}return;}
  const addSaleItemEl=findAttrTarget(e,'data-add-sale-item');
  if(addSaleItemEl){
    const wrap=$('#saleRows');
    if(wrap){const products=(await S.listProducts()).filter(x=>Number(x.stock||0)>0&&Number(x.sellPrice||0)>0);const options=products.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+' — stok '+Number(x.stock||0)+' '+esc(x.unit||'pcs')+' — '+fmt(x.sellPrice)+'</option>').join('');const index=Number(wrap.dataset.nextIndex||1);const html='<div class="sale-line" data-sale-row="'+index+'"><div class="formgrid">'+selectField('Produk','sale_product_'+index,options)+field('Jumlah','sale_qty_'+index,'number',true,'min="1" step="1" value="1"')+'</div></div>';wrap.insertAdjacentHTML('beforeend',html);wrap.dataset.nextIndex=String(index+1);}
    return;
  }
  const addPromoProductEl=findAttrTarget(e,'data-add-promo-product');
  if(addPromoProductEl){
    const wrap=$('#promoProductRows');
    if(wrap){
      const [products,suppliers]=await Promise.all([S.listProducts(),S.listSuppliers()]);
      const options=products.map(x=>{const supplier=suppliers.find(s=>s.id===x.distributorId);return '<option value="'+esc(x.id)+'" data-supplier-name="'+esc(supplier?.name||x.distributorName||'Supplier belum terhubung')+'">'+esc(x.name)+' — '+esc(supplier?.name||x.distributorName||'Supplier belum terhubung')+'</option>';}).join('');
      const index=Number(wrap.dataset.nextIndex||1);
      wrap.insertAdjacentHTML('beforeend',promoProductRow(index,options));
      wrap.dataset.nextIndex=String(index+1);
    }
    return;
  }
  const addPromoGoodsEl=findAttrTarget(e,'data-add-promo-goods');
  if(addPromoGoodsEl){
    const wrap=$('#promoGoodsRows');
    if(wrap){
      const index=Number(wrap.dataset.nextIndex||1);
      wrap.insertAdjacentHTML('beforeend',promoGoodsRow(index));
      wrap.dataset.nextIndex=String(index+1);
    }
    return;
  }
  const aEl = findAttrTarget(e, 'data-action');
  const a = aEl?.dataset.action;
  if (a === 'print-page') { window.print(); return; }
  if (a) return action(a, aEl);


  const customerStatusEl=findAttrTarget(e,'data-toggle-promo-status');
  if(customerStatusEl){
    const id=customerStatusEl.getAttribute('data-toggle-promo-status');
    const next=customerStatusEl.getAttribute('data-next-status');
    try{await S.setPromoCustomerStatus(id,next);await render();toast('Status pelanggan: '+next);}catch(err){toast(err.message||'Gagal mengubah status');}
    return;
  }

  const promoEl=findAttrTarget(e,'data-redeem-promo');
  if(promoEl){
    const entry=(await S.listPromoEntries()).find(x=>x.id===promoEl.getAttribute('data-redeem-promo'));
    if(!entry)return toast('Catatan hadiah tidak ditemukan');
    const distributors=await S.listPromoDistributors();
    const leftItems=(entry.items||[]).map(it=>{const done=(entry.redeemedItems||[]).filter(y=>y.name===it.name&&(y.unit||'pcs')===(it.unit||'pcs')).reduce((n,y)=>n+y.quantity,0);return {name:it.name,unit:it.unit||'pcs',left:it.quantity-done};}).filter(x=>x.left>0);
    const itemFields=leftItems.map((it,index)=>field('Serahkan '+esc(it.name)+' ('+it.unit+', sisa '+it.left+')','single_item_'+index,'number',false,'min="0" max="'+it.left+'" value="0"')).join('');
    modalForm('Penukaran ke supplier','<div class="notice">Asal: <b>'+esc(entry.shop)+'</b> • '+esc(entry.brand)+'<br>Sisa uang: <b>'+fmt(entry.cashAmount-(entry.redeemedCash||0))+'</b></div><div class="formgrid" style="margin-top:12px">'+selectField('Supplier','supplier',distributors.map(x=>'<option value="'+esc(x.name)+'" '+(x.name===(entry.distributor||'')?'selected':'')+'>'+esc(x.name)+'</option>').join(''))+field('Tanggal penukaran','redemptionDate','date',true,'value="'+today()+'"')+field('Uang yang diserahkan (Rp)','cashHanded','number',false,'min="0" max="'+(entry.cashAmount-(entry.redeemedCash||0))+'" value="0"')+field('Uang pengganti diterima (Rp)','cashReplacement','number',false,'min="0" value="0"')+itemFields+'<div class="field full"><label>Barang pengganti diterima (nama=jumlah, satu per baris)</label><textarea name="replacementItemsText" rows="3" placeholder="Aquviva=7 botol"></textarea></div>'+field('Catatan','notes','text',false)+'</div>',
      f=>S.redeemPromoEntry(entry.id,{distributor:f.get('supplier'),redemptionDate:f.get('redemptionDate'),cashHanded:f.get('cashHanded')||0,cashReplacement:f.get('cashReplacement')||0,items:leftItems.map((it,index)=>({name:it.name,unit:it.unit,quantity:Number(f.get('single_item_'+index)||0)})).filter(x=>x.quantity>0),replacementItems:parseNameQuantityLines(f.get('replacementItemsText'),'Barang pengganti'),notes:f.get('notes')}));
    return;
  }

  const payEl = findAttrTarget(e, 'data-pay');
  const pay = payEl?.dataset.pay;
  if (pay) {
    const invoice = (await S.listInvoices()).find((x) => x.id === pay);
    const rem = Math.max(0, Number(invoice.total) - Number(invoice.paidAmount));
    modalForm(
      'Pembayaran supplier',
      `<div class="notice">Sisa tagihan: <b>${fmt(rem)}</b></div><div class="formgrid" style="margin-top:12px">${field('Nominal pembayaran (Rp)', 'amount', 'number', true, `max="${rem}" min="1"`)}${field('Tanggal pembayaran', 'date', 'date', true, `value="${today()}"`)}<div class="field full"><label>Catatan</label><input name="note"></div></div>`,
      async (f) => {
        const res = await S.addPayment(pay, f.get('amount'), f.get('date'), f.get('note'));
        await syncInvoicesAfterLocalSave();
        return res;
      }
    );
  }

  const paySaleEl=findAttrTarget(e,'data-pay-sale');
  if(paySaleEl){
    const sale=(await S.listSales()).find(x=>x.id===paySaleEl.getAttribute('data-pay-sale'));
    if(!sale)return toast('Penjualan tidak ditemukan');
    const remaining=Number(sale.balance??(sale.total-sale.paidAmount));
    modalForm('Terima pembayaran pelanggan','<div class="notice">Nota: <b>'+esc(sale.saleNumber)+'</b><br>Sisa piutang: <b>'+fmt(remaining)+'</b></div><div class="formgrid" style="margin-top:12px">'+field('Nominal diterima (Rp)','amount','number',true,'min="1" max="'+remaining+'"')+field('Tanggal pembayaran','date','date',true,'value="'+today()+'"')+field('Catatan','note','text',false)+'</div>',f=>S.addSalePayment(sale.id,f.get('amount'),f.get('date'),f.get('note')));
    return;
  }
  const dsEl = findAttrTarget(e, 'data-del-supplier');
  const ds = dsEl?.dataset.delSupplier;
  if (ds) {
    try {
      await S.removeSupplier(ds);
      toast('Supplier dihapus');
      render();
    } catch (x) {
      toast(x.message);
    }
  }

  const customerEditEl=findAttrTarget(e,'data-edit-customer');
  if(customerEditEl){
    const customer=(await S.listCustomers()).find(x=>x.id===customerEditEl.getAttribute('data-edit-customer'));
    if(!customer)return toast('Pelanggan tidak ditemukan');
    modalForm('Edit pelanggan','<div class="formgrid">'+field('Nama pelanggan / toko','name','text',true,'maxlength="120" value="'+esc(customer.name)+'"')+field('Nomor HP','phone','tel',false,'value="'+esc(customer.phone||'')+'"')+field('Alamat','address','text',false,'maxlength="180" value="'+esc(customer.address||'')+'"')+field('Catatan','notes','text',false,'value="'+esc(customer.notes||'')+'"')+'</div>',f=>S.updateCustomer(customer.id,{name:f.get('name'),phone:f.get('phone'),address:f.get('address'),notes:f.get('notes')}));
    return;
  }
  const productEditEl=findAttrTarget(e,'data-edit-product');
  if(productEditEl){
    const product=(await S.listProducts()).find(x=>x.id===productEditEl.getAttribute('data-edit-product'));
    if(!product)return toast('Produk tidak ditemukan');
    const suppliers=await S.listSuppliers();
    const supplierName=suppliers.find(x=>x.id===product.distributorId)?.name||product.distributorName||'-';
    const units=['botol','dus','pak','cup','pcs'];
    const unitOptions=units.map(x=>'<option value="'+x+'" '+(x===(product.unit||'pcs')?'selected':'')+'>'+({botol:'Botol',dus:'Dus / Karton',pak:'Pak',cup:'Cup',pcs:'Pcs'}[x])+'</option>').join('');
    modalForm('Edit produk','<div class="formgrid">'+field('Supplier','supplierName','text',false,'disabled value="'+esc(supplierName)+'"')+field('Nama produk','name','text',true,'maxlength="100" value="'+esc(product.name)+'"')+field('Kode produk / SKU','sku','text',false,'maxlength="50" value="'+esc(product.sku||'')+'"')+selectField('Satuan','unit',unitOptions)+field('Stok saat ini','stock','number',false,'disabled value="'+Number(product.stock||0)+'"')+field('Harga modal per satuan (Rp)','costPrice','number',true,'min="0" step="1" value="'+Number(product.costPrice||0)+'"')+field('Harga jual per satuan (Rp)','sellPrice','number',true,'min="0" step="1" value="'+Number(product.sellPrice||0)+'"')+'</div><div class="notice">Stok tidak diubah melalui form edit agar riwayat mutasi tetap akurat. Gunakan menu Stok untuk penyesuaian.</div>',f=>S.updateProduct(product.id,{name:f.get('name'),supplierId:product.distributorId,sku:f.get('sku'),unit:f.get('unit'),costPrice:f.get('costPrice'),sellPrice:f.get('sellPrice')}));
    return;
  }
  const customerDeleteEl=findAttrTarget(e,'data-del-customer');
  if(customerDeleteEl){
    try{await S.removePromoCustomer(customerDeleteEl.getAttribute('data-del-customer'));toast('Pelanggan dihapus');await render();}
    catch(err){toast(err.message||'Pelanggan tidak dapat dihapus');}
    return;
  }
  const productDeleteEl=findAttrTarget(e,'data-del-product');
  if(productDeleteEl){
    try{await S.removePromoProduct(productDeleteEl.getAttribute('data-del-product'));toast('Produk dihapus');await render();}
    catch(err){toast(err.message||'Produk tidak dapat dihapus');}
    return;
  }

  const multiReminderEl = findAttrTarget(e, 'data-send-multi-reminder');
  const multiReminderId = multiReminderEl?.getAttribute('data-send-multi-reminder');
  if (multiReminderId) {
    const invoice = (await S.listInvoices()).find((x) => x.id === multiReminderId);
    if (!invoice) return toast('Tagihan tidak ditemukan');
    const supplier = (await S.listSuppliers()).find((x) => x.id === invoice.supplierId);
    const [cfg, recipients] = await Promise.all([S.getReminderConfig(), S.listRecipients()]);
    const targets = reminderRecipients(cfg, recipients);
    if (!targets.length) {
      toast('Tambahkan nomor penerima di menu Pengaturan terlebih dahulu');
      page = 'settings';
      await render();
      return;
    }
    const msg = buildReminderMessage(invoice, supplier);
    modal = `<div class="modal" id="modal"><div class="modalbox"><div class="modalhead"><h3>Kirim pengingat ke beberapa nomor</h3><button class="close" data-action="close">✕</button></div><p class="muted">Pilih nomor satu per satu. WhatsApp akan terbuka dengan pesan yang sudah disiapkan; tekan tombol Kirim di WhatsApp untuk mengirim.</p><div class="section">${targets.map((r, index) => {
      const url = supplierWhatsAppUrl(r.phone, msg);
      return `<div class="actions" style="justify-content:space-between;margin-top:8px"><span><b>${esc(index + 1)}. ${esc(r.name)}</b><br><span class="muted">${esc(r.phone)}</span></span><a class="btn light small" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Buka WhatsApp</a></div>`;
    }).join('')}</div><div class="actions" style="margin-top:14px"><button class="btn light" type="button" data-action="close">Selesai</button></div></div></div>`;
    await render();
    return;
  }

  const prevEl = findAttrTarget(e, 'data-preview-reminder');
  const prevId = prevEl?.dataset.previewReminder;
  if (prevId) {
    const invoice = (await S.listInvoices()).find((x) => x.id === prevId);
    if (!invoice) return toast('Tagihan tidak ditemukan');
    const supplier = (await S.listSuppliers()).find((x) => x.id === invoice.supplierId);
    const msg = buildReminderMessage(invoice, supplier);
    modal = `<div class="modal" id="modal"><div class="modalbox"><div class="modalhead"><h3>Format Pesan Pengingat WA</h3><button class="close" data-action="close">✕</button></div><pre class="reminder-pre">${esc(msg)}</pre><div class="actions" style="margin-top:14px"><button class="btn light" type="button" data-action="close">Tutup</button></div></div></div>`;
    await render();
    return;
  }

  const receiptEl = findAttrTarget(e, 'data-view-invoice-receipt');
  const receiptId = receiptEl?.getAttribute('data-view-invoice-receipt');
  if (receiptId) {
    const invoice = (await S.listInvoices()).find(x => x.id === receiptId);
    if (!invoice?.receiptPhoto) return toast('Foto nota tidak ditemukan');
    modal = '<div class="modal" id="modal"><div class="modalbox"><div class="modalhead"><h3>Foto nota tagihan</h3><button class="close" data-action="close">✕</button></div><img src="'+invoice.receiptPhoto+'" alt="Foto nota tagihan" style="display:block;width:100%;height:auto;max-height:70vh;object-fit:contain;border-radius:12px"><div class="actions" style="margin-top:14px"><button class="btn light" type="button" data-action="close">Tutup</button></div></div></div>';
    await render();
    return;
  }

  const editInvoiceEl = findAttrTarget(e, 'data-edit-invoice');
  const editInvoiceId = editInvoiceEl?.getAttribute('data-edit-invoice');
  if (editInvoiceId) {
    const invoice = (await S.listInvoices()).find(x => x.id === editInvoiceId);
    if (!invoice) return toast('Tagihan tidak ditemukan');
    const suppliers = await S.listSuppliers();
    const supplierOptions = suppliers.map(s => '<option value="'+esc(s.id)+'" '+(s.id===invoice.supplierId?'selected':'')+'>'+esc(s.name)+'</option>').join('');
    modalForm('Edit tagihan supplier',
      '<div class="formgrid">'+selectField('Supplier','supplierId',supplierOptions)+field('Nomor tagihan','invoiceNumber','text',true,'maxlength="80" value="'+esc(invoice.invoiceNumber||'')+'"')+field('Tanggal tagihan','issueDate','date',true,'value="'+esc(invoice.issueDate||'')+'"')+field('Tanggal jatuh tempo','dueDate','date',true,'value="'+esc(invoice.dueDate||'')+'"')+field('Total tagihan (Rp)','total','number',true,'min="1" step="1" value="'+Number(invoice.total||0)+'"')+'<div class="field full"><label>Foto nota (opsional)</label><input name="receiptPhotoFile" type="file" accept="image/*" capture="environment"><small class="muted">'+(invoice.receiptPhoto?'Foto nota sudah tersimpan. Pilih foto baru untuk menggantinya.':'Ambil foto nota atau pilih dari galeri.')+'</small></div><div class="field full"><label>Catatan</label><textarea name="notes" rows="2">'+esc(invoice.notes||'')+'</textarea></div></div><div class="notice">Edit hanya tersedia sebelum ada pembayaran, pembelian, retur, atau penggunaan kredit supplier pada tagihan ini.</div>',
      async f => { const values=Object.fromEntries(f.entries()); const photo=await compressReceiptPhoto(f.get('receiptPhotoFile')); delete values.receiptPhotoFile; if(photo) { values.receiptPhoto=photo; const drive=await uploadReceiptPhotoToDrive(photo,values); if(drive) Object.assign(values,drive); } const result=await S.updateInvoice(editInvoiceId,values); await syncInvoicesAfterLocalSave(); return result; }
    );
    return;
  }

  const diEl = findAttrTarget(e, 'data-del-invoice');
  const di = diEl?.dataset.delInvoice;
  if (di) {
    if (confirm('Hapus faktur ini?')) {
      try {
        await S.removeInvoice(di);
        const cfg = await S.getReminderConfig();
        if (cfg.workerUrl) S.syncInvoicesToWorker().catch((error) => console.warn('Sinkronisasi pengingat tertunda:', error));
        toast('Faktur dihapus');
        render();
      } catch (x) {
        toast(x.message);
      }
    }
  }
});




let aiBusinessSyncTimer = null;
let aiBusinessSyncInFlight = null;

async function syncAiBusinessData() {
  if (aiBusinessSyncInFlight) return aiBusinessSyncInFlight;
  aiBusinessSyncInFlight = (async () => {
  const snapshot = await snapshotDatabase();
  const response = await fetch('/api/ai/sync', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: snapshot })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.error || 'Sinkronisasi data usaha ke Worker gagal.');
  const labels = {
    promoProducts: 'Produk', promoCustomers: 'Pelanggan', suppliers: 'Supplier',
    sales: 'Penjualan', purchases: 'Pembelian', invoices: 'Tagihan',
    cashflows: 'Arus kas', promoEntries: 'Promo/hadiah'
  };
  const counts = result.counts || {};
  const summary = Object.entries(labels)
    .map(([key, label]) => label + ' ' + Number(counts[key] || 0))
    .join(' • ');
  return result;
  })();
  try { return await aiBusinessSyncInFlight; }
  finally { aiBusinessSyncInFlight = null; }
}

function scheduleAiBusinessSync(showResult = false) {
  if (aiBusinessSyncTimer) clearTimeout(aiBusinessSyncTimer);
  aiBusinessSyncTimer = setTimeout(async () => {
    aiBusinessSyncTimer = null;
    try {
      const result = await syncAiBusinessData();
      if (showResult) toast('Data usaha tersinkron ke ChatGPT.');
      return result;
    } catch (error) {
      // A missing/expired AI login is expected; the next authorized sync will refresh the snapshot.
      console.info('Sinkronisasi data AI ditunda:', error?.message || error);
    }
  }, 1200);
}

window.addEventListener('samoedra-db-change', () => scheduleAiBusinessSync(false));

async function buildAiBusinessContext() {
  const d = await data();
  const total = (rows, pick) => rows.reduce((n, row) => n + Number(pick(row) || 0), 0);
  const balance = x => Math.max(0, Number(x.total || 0) - Number(x.returnedAmount || 0) - Number(x.paidAmount || 0) - Number(x.creditApplied || 0));
  const salesNet = total(d.sales, x => Math.max(0, Number(x.total || 0) - Number(x.returnedAmount || 0)));
  const salesPaid = total(d.sales, x => Number(x.paidAmount || 0));
  const receivables = total(d.sales, x => Math.max(0, Number(x.total || 0) - Number(x.returnedAmount || 0) - Number(x.paidAmount || 0)));
  const payables = total(d.invoices, balance);
  const invoiceNet = total(d.invoices, x => Math.max(0, Number(x.total || 0) - Number(x.returnedAmount || 0)));
  const invoicePaid = total(d.invoices, x => Number(x.paidAmount || 0) + Number(x.creditApplied || 0));
  const overdueRows = d.invoices.filter(x => daysUntilDue(x.dueDate) < 0 && balance(x) > 0);
  const dueRows = d.invoices.filter(x => daysUntilDue(x.dueDate) <= 7 && balance(x) > 0)
    .sort((a,b) => daysUntilDue(a.dueDate)-daysUntilDue(b.dueDate));
  const todaySales = total(d.sales.filter(x => x.date === today()), x => Math.max(0, Number(x.total || 0) - Number(x.returnedAmount || 0)));
  const income = total(d.cashflows.filter(x => x.type === 'income'), x => x.amount);
  const expense = total(d.cashflows.filter(x => x.type === 'expense'), x => x.amount);
  const stockValueUnits = total(d.products, x => Number(x.stock || 0));
  const noStock = d.products.filter(x => Number(x.stock || 0) <= 0).slice(0, 10).map(x => String(x.name || 'Produk').slice(0, 80));
  const supplierById = new Map(d.suppliers.map(x => [x.id, x.name]));
  const promoRows = d.promoEntries.slice().sort((a,b) => String(b.collectionDate||'').localeCompare(String(a.collectionDate||'')));
  const promoCash = total(d.promoEntries, x => x.cashAmount);
  const promoPending = d.promoEntries.filter(x => S.promoCustomerStatus(x) === 'Belum Tukar');
  const promoRedeemed = d.promoEntries.filter(x => S.promoCustomerStatus(x) === 'Sudah Tukar');
  const promoItems = new Map();
  for (const entry of d.promoEntries) for (const item of (entry.items || [])) {
    const key = String(item.name || 'Hadiah') + ' (' + String(item.unit || 'pcs') + ')';
    promoItems.set(key, (promoItems.get(key) || 0) + Math.max(0, Number(item.quantity || 0)));
  }
  const reminderCfg = d.reminderCfg || {};
  const decisionSignals = [];
  const zeroStockProducts = d.products.filter(x => Number(x.stock || 0) <= 0);
  const belowCostProducts = d.products.filter(x => Number(x.costPrice || 0) > 0 && Number(x.sellPrice || 0) > 0 && Number(x.sellPrice) < Number(x.costPrice));
  if (overdueRows.length) decisionSignals.push({prioritas:'TINGGI',topik:'Utang supplier terlambat',fakta:overdueRows.length+' tagihan terlambat dengan sisa '+payables+' rupiah total utang seluruh tagihan',tindakan:'Periksa daftar tagihan terlambat dan cocokkan jatuh tempo serta kemampuan kas sebelum membayar.'});
  if (dueRows.some(x => daysUntilDue(x.dueDate) >= 0)) decisionSignals.push({prioritas:'SEDANG',topik:'Tagihan mendekati jatuh tempo',fakta:dueRows.filter(x => daysUntilDue(x.dueDate) >= 0).length+' tagihan jatuh tempo dalam 7 hari',tindakan:'Susun prioritas pembayaran berdasarkan tanggal jatuh tempo dan sisa tagihan.'});
  if (receivables > 0) decisionSignals.push({prioritas:'TINGGI',topik:'Piutang pelanggan',fakta:'Sisa piutang tercatat '+receivables+' rupiah',tindakan:'Tinjau daftar penjualan yang belum lunas dan lakukan penagihan secara bertahap.'});
  if (zeroStockProducts.length) decisionSignals.push({prioritas:'TINGGI',topik:'Produk stok kosong',fakta:zeroStockProducts.length+' produk memiliki stok nol atau negatif: '+zeroStockProducts.slice(0,12).map(x=>String(x.name||'Tanpa nama')).join(', '),tindakan:'Periksa stok fisik dan riwayat barang masuk/keluar sebelum membuat pembelian.'});
  if (belowCostProducts.length) decisionSignals.push({prioritas:'TINGGI',topik:'Harga jual di bawah modal',fakta:belowCostProducts.length+' produk memiliki harga jual lebih rendah daripada harga modal',tindakan:'Periksa kembali harga modal, harga jual, diskon, dan satuan produk.'});
  if (promoPending.length) decisionSignals.push({prioritas:'SEDANG',topik:'Hadiah belum ditukar pelanggan',fakta:promoPending.length+' catatan hadiah berstatus Belum Tukar',tindakan:'Periksa catatan per toko dan jadwalkan penukaran sesuai kesepakatan.'});
  if (income - expense < 0) decisionSignals.push({prioritas:'SEDANG',topik:'Arus kas tercatat negatif',fakta:'Total pengeluaran tercatat melebihi pemasukan sebesar '+Math.abs(income-expense)+' rupiah pada seluruh periode data yang tersedia',tindakan:'Periksa periode pencatatan dan rincian pengeluaran; angka ini bukan otomatis laba/rugi usaha.'});
  const context = {
    tanggal: today(),
    usaha: String(d.profile || 'Perusahaan').slice(0, 100),
    fiturAplikasi: {
      ai: 'Asisten analisis usaha dan data aplikasi',
      pengingatWhatsApp: 'Pengingat otomatis tagihan supplier berdasarkan tanggal jatuh tempo; status konfigurasi dan data tagihan tersedia di bawah',
      promoHadiah: 'Pencatatan hadiah uang/barang dari toko, status penukaran ke pelanggan, dan riwayat penukaran ke supplier',
      produk: 'Master produk, merek, stok dan harga',
      pelangganSupplier: 'Master pelanggan dan supplier yang digunakan bersama oleh modul terkait'
    },
    biayaOperasionalTetap: {
      totalBulanan: Number(d.operatingCosts?.monthlyTotal||0),
      hariOperasionalPerBulan: Number(d.operatingCosts?.workingDays||26),
      estimasiBiayaPerHari: Math.round(Number(d.operatingCosts?.monthlyTotal||0)/Math.max(1,Number(d.operatingCosts?.workingDays||26))),
      targetLabaBersihBulanan: Number(d.operatingCosts?.netProfitTarget||0),
      komponen: ['Angsuran BNI','Angsuran FIF','Gaji Iwan','Gaji Pendi','Gaji Buk e','Solar','Air','Wi-Fi','Listrik'],
      catatan: 'Total merupakan angka agregat. Rincian nominal per komponen belum tersedia. Ini data acuan, bukan transaksi arus kas.'
    },
    penjualan: { jumlahTransaksi: d.sales.length, omzetBersihSemuaData: salesNet, sudahDibayar: salesPaid, piutangTersisa: receivables, omzetHariIni: todaySales },
    tagihanSupplier: {
      jumlahTagihan: d.invoices.length, totalBersih: invoiceNet, sudahDiselesaikan: invoicePaid, utangTersisa: payables,
      tagihanTerlambat: overdueRows.length,
      perluPerhatian: dueRows.slice(0, 20).map(x => ({
        supplier: supplierById.get(x.supplierId) || 'Supplier tidak ditemukan',
        nomorTagihan: String(x.invoiceNumber || '-').slice(0, 60),
        jatuhTempo: x.dueDate,
        sisaTagihan: balance(x),
        statusWaktu: daysUntilDue(x.dueDate) < 0 ? 'Terlambat' : daysUntilDue(x.dueDate) === 0 ? 'Jatuh tempo hari ini' : 'Dalam ' + daysUntilDue(x.dueDate) + ' hari'
      }))
    },
    pengingatWhatsApp: {
      aktif: reminderCfg.reminderEnabled !== false,
      workerSudahDiatur: Boolean(String(reminderCfg.workerUrl || '').trim()),
      nomorUtamaSudahDiatur: Boolean(String(reminderCfg.ownerWaPhone || '').trim()),
      jumlahPenerimaTerdaftar: d.recipients.length,
      aturanOtomatis: 'H-3 sebelum jatuh tempo, pada hari jatuh tempo, lalu setiap hari selama tagihan terlambat. Pengingat berhenti otomatis ketika sisa tagihan menjadi nol setelah pembayaran, retur, dan kredit supplier.',
      tagihanYangPerluDiingatkan: dueRows.slice(0, 30).map(x => ({
        supplier: supplierById.get(x.supplierId) || 'Supplier tidak ditemukan',
        nomorTagihan: String(x.invoiceNumber || '-').slice(0, 60),
        tanggalJatuhTempo: x.dueDate,
        sisaTagihan: balance(x),
        status: daysUntilDue(x.dueDate) < 0 ? 'Terlambat ' + Math.abs(daysUntilDue(x.dueDate)) + ' hari' : daysUntilDue(x.dueDate) === 0 ? 'Jatuh tempo hari ini' : 'Jatuh tempo dalam ' + daysUntilDue(x.dueDate) + ' hari'
      })),
      catatan: 'AI dapat membaca ringkasan konfigurasi dan tagihan dari perangkat ini. Nomor telepon, URL Worker, dan secret tidak dikirim ke AI. AI tidak mengubah konfigurasi atau mengirim WhatsApp.'
    },
    promoHadiah: {
      jumlahCatatanHadiah: d.promoEntries.length,
      totalNominalUangTercatat: promoCash,
      belumTukarKePelanggan: promoPending.length,
      sudahTukarKePelanggan: promoRedeemed.length,
      totalRiwayatPenukaranKeSupplier: d.promoRedemptions.length,
      akumulasiBarangPerProduk: [...promoItems].map(([produk,jumlah]) => ({ produk, jumlah })).slice(0, 30),
      catatanTerbaru: promoRows.slice(0, 30).map(x => ({
        toko: String(x.shop || '-').slice(0, 80),
        supplier: String(x.distributor || supplierById.get(x.distributorId) || '-').slice(0, 80),
        produk: String(x.product || x.brand || '-').slice(0, 80),
        tanggalDiterima: x.collectionDate || '-',
        uang: Number(x.cashAmount || 0),
        barang: (x.items || []).slice(0, 8).map(i => ({ nama: String(i.name || '-').slice(0, 60), jumlah: Number(i.quantity || 0), satuan: String(i.unit || 'pcs') })),
        statusTukarKePelanggan: S.promoCustomerStatus(x),
        statusPenukaranKeSupplier: S.promoEntryStatus(x),
        uangSudahDiserahkanKeSupplier: Number(x.redeemedCash || 0)
      }))
    },
    arusKasTercatat: { totalPemasukan: income, totalPengeluaran: expense, selisih: income - expense, catatan: 'Akumulasi seluruh transaksi arus kas yang tersimpan; bukan saldo kas saat ini dan bukan laba bersih.' },
    persediaan: { jumlahProduk: d.products.length, totalKuantitasStok: stockValueUnits, produkStokKosong: noStock, jumlahProdukDiBawahModal: belowCostProducts.length },
    analisisOtomatis: { sinyalPrioritas: decisionSignals, catatan: 'Sinyal dihitung secara deterministik dari database lokal saat pertanyaan dikirim. Rekomendasi bukan perintah transaksi.' },
    master: {
      jumlahSupplier: d.suppliers.length,
      jumlahPelanggan: d.customers.length,
      daftarSupplier: d.suppliers.slice(0, 45).map(x => ({ id: x.id, nama: String(x.name || '').slice(0, 100) })),
      daftarPelanggan: d.customers.slice(0, 45).map(x => ({ id: x.id, nama: String(x.name || '').slice(0, 100) })),
      daftarProduk: d.products.slice(0, 65).map(x => ({
        id: x.id, nama: String(x.name || '').slice(0, 100), merek: String(x.brand || '').slice(0, 80),
        supplier: String(x.distributorName || supplierById.get(x.distributorId) || '-').slice(0, 100),
        sku: String(x.sku || '').slice(0, 40), satuan: String(x.unit || 'pcs').slice(0, 20),
        stok: Number(x.stock || 0), hargaModal: Number(x.costPrice || 0), hargaJual: Number(x.sellPrice || 0)
      })),
      catatanDaftar: 'Daftar master yang dikirim dibatasi untuk konteks. Untuk pencarian lengkap, AI menjalankan pencarian lokal langsung ke database. Nomor telepon dan alamat tidak dikirim.'
    },
    catatan: 'Ringkasan dihitung dari data lokal pada perangkat ini saat pertanyaan dikirim. Tidak mengirim nomor telepon, alamat, token, secret, atau URL Worker. Catatan promo dibatasi 30 entri terbaru dan tagihan 20 entri terdekat.'
  };
  let serialized = JSON.stringify(context);
  if (serialized.length > 11500) {
    context.promoHadiah.catatanTerbaru = context.promoHadiah.catatanTerbaru.slice(0, 10);
    context.tagihanSupplier.perluPerhatian = context.tagihanSupplier.perluPerhatian.slice(0, 10);
    serialized = JSON.stringify(context);
  }
  return serialized.slice(0, 12000);
}

let sheetJsLoader = null;
async function readAiAttachment(file) {
  if (/\.xlsx$/i.test(file.name)) {
    if (!sheetJsLoader) {
      sheetJsLoader = new Promise((resolve, reject) => {
        if (window.XLSX) return resolve(window.XLSX);
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
        script.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error('Pustaka Excel tidak berhasil dimuat.'));
        script.onerror = () => reject(new Error('Gagal memuat pembaca Excel. Periksa koneksi internet lalu coba lagi.'));
        document.head.append(script);
      });
    }
    const XLSX = await sheetJsLoader;
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const firstSheet = workbook.SheetNames[0];
    if (!firstSheet) throw new Error('File Excel tidak memiliki sheet.');
    const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[firstSheet]);
    if (!csv.trim()) throw new Error('Sheet pertama Excel kosong.');
    return 'DATA EXCEL (' + firstSheet + '):\n' + csv.slice(0, 3000);
  }
  if (/\.(csv|txt)$/i.test(file.name)) return 'ISI FILE ' + file.name + ':\n' + (await file.text()).slice(0, 3000);
  throw new Error('Pilih file Excel .xlsx, CSV, atau TXT.');
}

async function handleAiDataCommand(question) {
  const parseAiFields = (raw) => Object.fromEntries(String(raw || '').split(';').map(part => {
    const at = part.indexOf('=');
    return at < 0 ? ['', ''] : [part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()];
  }).filter(([key]) => key));
  const promoItemsFromText = (raw) => String(raw || '').split(',').map(part => {
    const bits = part.split('|').map(x => x.trim());
    if (bits.length !== 3) throw Error('Format barang harus Nama|jumlah|satuan. Contoh: Teh Pucuk|2|karton');
    const quantity = Number(bits[1]);
    if (!bits[0] || !Number.isSafeInteger(quantity) || quantity <= 0 || !bits[2]) throw Error('Nama, jumlah, dan satuan barang harus valid.');
    return { name: bits[0], quantity, unit: bits[2] };
  });
  let promoMatch = question.match(/^\s*catat\s+hadiah\s*;([\s\S]+)$/i);
  if (promoMatch) {
    const fields = parseAiFields(promoMatch[1]);
    const shop = fields.toko || '', product = fields.produk || '', supplierName = fields.supplier || '';
    const cashAmount = fields.uang === undefined || fields.uang === '' ? 0 : Number(fields.uang);
    const items = fields.barang ? promoItemsFromText(fields.barang) : [];
    const suppliers = await S.listSuppliers();
    const supplier = supplierName ? suppliers.find(x => x.name.toLocaleLowerCase('id-ID') === supplierName.toLocaleLowerCase('id-ID')) : null;
    if (supplierName && !supplier) return 'Supplier '+supplierName+' belum terdaftar. Tambahkan melalui AI atau menu Supplier terlebih dahulu.';
    if (!shop || !product) return 'Format belum lengkap. Isi toko dan produk. Contoh: catat hadiah; toko=Toko Sri; produk=Aquviva; supplier=Mayora; uang=35000; barang=Botol|2|karton';
    if (!Number.isSafeInteger(cashAmount) || cashAmount < 0) return 'Nominal uang harus berupa angka rupiah tanpa titik.';
    const summary = 'Toko: '+shop+'\nProduk: '+product+'\nSupplier: '+(supplier || 'belum ditentukan')+'\nUang: '+fmt(cashAmount)+'\nBarang: '+(items.map(x=>x.name+' '+x.quantity+' '+x.unit).join(', ') || '-');
    if (!confirm('Konfirmasi catat hadiah Promo & Hadiah?\n\n'+summary)) return 'Pencatatan hadiah dibatalkan.';
    const row = await S.addPromoEntry({ shop, product, distributor: supplier?.name || '', distributorId: supplier?.id || '', cashAmount, items });
    return 'Catatan hadiah berhasil disimpan untuk '+row.shop+' — '+row.product+'. Status pelanggan: Belum Tukar.';
  }

  promoMatch = question.match(/^\s*status\s+hadiah\s*;([\s\S]+)$/i);
  if (promoMatch) {
    const fields = parseAiFields(promoMatch[1]);
    const shop = fields.toko || '', date = fields.tanggal || '';
    const status = /^(sudah\s*tukar|sudah)$/i.test(fields.status || '') ? 'Sudah Tukar' : /^(belum\s*tukar|belum)$/i.test(fields.status || '') ? 'Belum Tukar' : '';
    if (!shop || !status) return 'Format: status hadiah; toko=Nama Toko; tanggal=YYYY-MM-DD; status=Sudah Tukar atau Belum Tukar.';
    let rows = (await S.listPromoEntries()).filter(x => String(x.shop || '').trim().toLocaleLowerCase('id-ID') === shop.toLocaleLowerCase('id-ID'));
    if (date) rows = rows.filter(x => x.collectionDate === date);
    if (!rows.length) return 'Catatan hadiah untuk '+shop+(date?' tanggal '+date:'')+' tidak ditemukan.';
    if (rows.length > 1) return 'Ada '+rows.length+' catatan untuk '+shop+'. Tambahkan tanggal penerimaan, misalnya tanggal=2026-12-11, agar catatan yang tepat dipilih.';
    const row = rows[0];
    if (!confirm('Ubah status hadiah toko '+row.shop+' tanggal '+row.collectionDate+' menjadi '+status+'?')) return 'Perubahan status dibatalkan.';
    await S.setPromoCustomerStatus(row.id, status);
    return 'Status hadiah '+row.shop+' berhasil diubah menjadi '+status+'.';
  }

  promoMatch = question.match(/^\s*tukar\s+hadiah\s+ke\s+supplier\s*;([\s\S]+)$/i);
  if (promoMatch) {
    const fields = parseAiFields(promoMatch[1]);
    const shop = fields.toko || '', date = fields.tanggal || '', supplier = fields.supplier || '';
    const cashHanded = fields.uang === undefined || fields.uang === '' ? 0 : Number(fields.uang);
    const items = fields.barang ? promoItemsFromText(fields.barang) : [];
    const supplierRow = (await S.listSuppliers()).find(x => x.name.toLocaleLowerCase('id-ID') === supplier.toLocaleLowerCase('id-ID'));
    if (!shop || !supplier) return 'Format: tukar hadiah ke supplier; toko=Nama Toko; tanggal=YYYY-MM-DD; supplier=Nama Supplier; uang=35000; barang=Nama Barang|2|karton.';
    if (!supplierRow) return 'Supplier '+supplier+' belum terdaftar. Pilih supplier yang sudah ada di database.';
    if (!Number.isSafeInteger(cashHanded) || cashHanded < 0) return 'Nominal uang harus berupa angka rupiah tanpa titik.';
    let rows = (await S.listPromoEntries()).filter(x => String(x.shop || '').trim().toLocaleLowerCase('id-ID') === shop.toLocaleLowerCase('id-ID'));
    if (date) rows = rows.filter(x => x.collectionDate === date);
    if (!rows.length) return 'Catatan hadiah untuk '+shop+(date?' tanggal '+date:'')+' tidak ditemukan.';
    if (rows.length > 1) return 'Ada '+rows.length+' catatan untuk '+shop+'. Tambahkan tanggal penerimaan agar catatan yang tepat dipilih.';
    const row = rows[0];
    const summary = 'Toko: '+row.shop+' ('+row.collectionDate+')\nSupplier: '+supplier+'\nUang diserahkan: '+fmt(cashHanded)+'\nBarang: '+(items.map(x=>x.name+' '+x.quantity+' '+x.unit).join(', ') || '-');
    if (!confirm('Konfirmasi penukaran hadiah ke supplier?\n\n'+summary)) return 'Penukaran hadiah dibatalkan.';
    const redemption = await S.redeemPromoEntry(row.id, { distributor: supplierRow.name, cashHanded, items });
    return 'Penukaran hadiah berhasil dicatat untuk '+redemption.shop+' ke supplier '+redemption.distributor+'.';
  }
  const normalizedQuery = question.trim();
  const listMatch = normalizedQuery.match(/^\s*(?:daftar|lihat|tampilkan|cari)\s+(supplier|pelanggan|customer|produk)(?:\s+(.+))?\s*$/i);
  if (listMatch) {
    const kind=listMatch[1].toLowerCase(), term=String(listMatch[2]||'').trim().toLocaleLowerCase('id-ID');
    const [suppliers,customers,products]=await Promise.all([S.listSuppliers(),S.listCustomers(),S.listProducts()]);
    const rows=kind==='supplier'?suppliers:kind==='produk'?products:customers;
    const filtered=term?rows.filter(x=>[x.name,x.sku,x.brand,x.distributorName].some(v=>String(v||'').toLocaleLowerCase('id-ID').includes(term))):rows;
    const label=kind==='customer'?'pelanggan':kind;
    if(!filtered.length)return 'Tidak ada '+label+' yang cocok'+(term?' dengan kata kunci "'+term+'"':'')+'.';
    const shown=filtered.slice(0,100).map((x,i)=>kind==='produk'
      ? (i+1)+'. '+x.name+' | Supplier: '+(x.distributorName||suppliers.find(s=>s.id===x.distributorId)?.name||'-')+' | SKU: '+(x.sku||'-')+' | Stok: '+Number(x.stock||0)+' '+(x.unit||'pcs')+' | Modal: '+fmt(x.costPrice||0)+' | Jual: '+fmt(x.sellPrice||0)+' | ID: '+x.id
      : (i+1)+'. '+x.name+' | ID: '+x.id);
    return 'Data '+label+' ('+filtered.length+' data'+(filtered.length>100?', ditampilkan 100 pertama':'')+'):\n'+shown.join('\n');
  }
  let editMatch=normalizedQuery.match(/^\s*ubah\s+pelanggan\s*;([\s\\S]+)$/i);
  if(editMatch){
    const f=parseAiFields(editMatch[1]), oldName=f.nama||f.lama||'', newName=f.baru||f.nama_baru||'';
    const rows=await S.listCustomers(), matches=rows.filter(x=>x.name.toLocaleLowerCase('id-ID')===oldName.toLocaleLowerCase('id-ID'));
    if(matches.length!==1)return matches.length?'Nama pelanggan tidak unik. Gunakan nama yang lebih spesifik.':'Pelanggan tidak ditemukan.';
    if(!newName)return 'Format: ubah pelanggan; nama=Nama Lama; baru=Nama Baru.';
    if(!confirm('Ubah nama pelanggan "'+oldName+'" menjadi "'+newName+'"?'))return 'Perubahan pelanggan dibatalkan.';
    await S.updateCustomer(matches[0].id,{...matches[0],name:newName});
    return 'Nama pelanggan berhasil diperbarui menjadi '+newName+'.';
  }
  editMatch=normalizedQuery.match(/^\s*ubah\s+supplier\s*;([\s\\S]+)$/i);
  if(editMatch){
    const f=parseAiFields(editMatch[1]), oldName=f.nama||f.lama||'', newName=f.baru||f.nama_baru||'';
    const rows=await S.listSuppliers(), matches=rows.filter(x=>x.name.toLocaleLowerCase('id-ID')===oldName.toLocaleLowerCase('id-ID'));
    if(matches.length!==1)return matches.length?'Nama supplier tidak unik. Gunakan nama yang lebih spesifik.':'Supplier tidak ditemukan.';
    if(!newName)return 'Format: ubah supplier; nama=Nama Lama; baru=Nama Baru.';
    if(!confirm('Ubah supplier "'+oldName+'" menjadi "'+newName+'" dan sinkronkan nama supplier pada produk terkait?'))return 'Perubahan supplier dibatalkan.';
    await S.updateSupplier(matches[0].id,{...matches[0],name:newName});
    return 'Supplier berhasil diperbarui. Nama supplier pada produk terkait ikut disinkronkan.';
  }
  editMatch=normalizedQuery.match(/^\s*ubah\s+produk\s*;([\s\\S]+)$/i);
  if(editMatch){
    const f=parseAiFields(editMatch[1]), oldName=f.nama||f.lama||'';
    const rows=await S.listProducts(), matches=rows.filter(x=>x.name.toLocaleLowerCase('id-ID')===oldName.toLocaleLowerCase('id-ID'));
    if(matches.length!==1)return matches.length?'Ada beberapa produk bernama sama. Cari dulu dengan "cari produk Nama" dan gunakan nama unik.':'Produk tidak ditemukan.';
    const old=matches[0], supplierName=f.supplier;
    const suppliers=await S.listSuppliers();
    const supplier=supplierName?suppliers.find(x=>x.name.toLocaleLowerCase('id-ID')===supplierName.toLocaleLowerCase('id-ID')):suppliers.find(x=>x.id===old.distributorId);
    if(!supplier)return 'Supplier tidak ditemukan. Gunakan nama supplier yang sudah terdaftar.';
    const values={name:f.baru||f.nama_baru||old.name,supplierId:supplier.id,sku:f.sku??old.sku,unit:f.satuan??old.unit,costPrice:f.modal===undefined?old.costPrice:Number(f.modal),sellPrice:f.jual===undefined?old.sellPrice:Number(f.jual)};
    const summary='Nama: '+old.name+' → '+values.name+'\nSupplier: '+supplier.name+'\nSKU: '+(values.sku||'-')+'\nSatuan: '+values.unit+'\nModal: '+fmt(values.costPrice)+'\nJual: '+fmt(values.sellPrice)+'\nStok tetap: '+Number(old.stock||0);
    if(!confirm('Konfirmasi ubah data produk?\n\n'+summary))return 'Perubahan produk dibatalkan.';
    await S.updateProduct(old.id,values);
    return 'Data produk '+values.name+' berhasil diperbarui. Stok tidak diubah.';
  }
  let m = question.match(/^\s*(?:tolong\s+)?(?:tambahkan|tambah|buat)\s+supplier\s+(.{2,120})\s*$/i);
  if (m) {
    const name=m[1].trim();
    if (!confirm('Konfirmasi tambah supplier: '+name+'?')) return 'Penambahan supplier dibatalkan.';
    const row=await S.addSupplier(name);
    return 'Supplier '+row.name+' berhasil ditambahkan ke database.';
  }
  m = question.match(/^\s*(?:tolong\s+)?(?:tambahkan|tambah|buat)\s+(?:pelanggan|customer)\s+(.{2,120})\s*$/i);
  if (m) {
    const name=m[1].trim();
    if (!confirm('Konfirmasi tambah pelanggan: '+name+'?')) return 'Penambahan pelanggan dibatalkan.';
    const row=await S.addCustomer(name);
    return 'Pelanggan '+row.name+' berhasil ditambahkan ke database.';
  }
  m = question.match(/^\s*(?:tolong\s+)?(?:tambahkan|tambah|buat)\s+produk\s+(.{2,100}?)\s+(?:supplier|dari)\s+(.{2,120})\s*$/i);
  if (m) {
    const name=m[1].trim(), supplierName=m[2].trim();
    const suppliers=await S.listSuppliers();
    const supplier=suppliers.find(x=>x.name.toLocaleLowerCase('id-ID')===supplierName.toLocaleLowerCase('id-ID'));
    if(!supplier) return 'Supplier '+supplierName+' belum ada. Tambahkan supplier terlebih dahulu.';
    if (!confirm('Konfirmasi tambah produk '+name+' dengan supplier '+supplier.name+'?')) return 'Penambahan produk dibatalkan.';
    const row=await S.addProduct({name,supplierId:supplier.id});
    return 'Produk '+row.name+' berhasil ditambahkan.';
  }
  return '';
}

document.addEventListener('submit', async (e) => {
  if (e.target?.id !== 'aiChatForm') return;
  e.preventDefault();
  if (aiBusy) return;
  const input = $('#aiPrompt');
  const question = String(input?.value || '').trim();
  if (!question) return;
  try {
    const commandResult=await handleAiDataCommand(question);
    if(commandResult){aiMessages.push({role:'user',content:question},{role:'assistant',content:commandResult});await render();return;}
  } catch(error) { aiMessages.push({role:'user',content:question},{role:'assistant',content:'Data belum ditambahkan: '+(error?.message||'terjadi kesalahan')});await render();return; }
  const file=$('#aiFile')?.files?.[0];
  let fileContext='';
  if(file){
    if(file.size>1024*1024) { toast('File maksimal 1 MB.'); return; }
    try { fileContext='\n\n'+await readAiAttachment(file); }
    catch(error) { toast(error?.message || 'File tidak dapat dibaca.'); return; }
  }
  aiMessages.push({ role: 'user', content: question+(fileContext?'\n\n'+fileContext:'') });
  aiMessages = aiMessages.slice(-12);
  aiBusy = true;
  await render();
  try {
    try { await syncAiBusinessData(); }
    catch (syncError) { toast('Sinkronisasi ChatGPT belum berhasil: ' + (syncError?.message || 'periksa koneksi')); }
    const response = await fetch('/api/ai', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: aiMessages.slice(-12), context: await buildAiBusinessContext() }) });
    const type = response.headers.get('content-type') || '';
    if (!type.includes('application/json')) throw new Error(response.status === 401 || response.redirected ? 'Login AI belum aktif atau sesi berakhir. Buka tombol Login AI, masuk, lalu kirim ulang pertanyaan.' : 'Respons server tidak dikenali. Periksa konfigurasi Worker.');
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || 'AI gagal merespons.');
    aiMessages.push({ role: 'assistant', content: result.answer });
  } catch (error) {
    aiMessages.push({ role: 'assistant', content: 'Belum berhasil: '+(error?.message || 'periksa koneksi dan konfigurasi AI') });
  } finally { aiBusy = false; await render(); }
});

document.addEventListener('change', (e) => {
  if (e.target?.id === 'aiFile') {
    const label = $('#aiFileName');
    if (label) label.textContent = e.target.files?.[0] ? e.target.files[0].name+' • siap dilampirkan' : 'Lampirkan Excel, CSV, atau TXT · maks. 1 MB';
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'search') {
    search = e.target.value;
    const pos = e.target.selectionStart;
    render().then(() => {
      const x = $('#search');
      if (x) {
        x.focus();
        x.setSelectionRange(pos, pos);
      }
    });
  }
});

document.addEventListener('input', (e) => {
  if (e.target?.matches('[data-promo-supplier]')) {
    const list = $('#promoProductsList');
    if (!list) return;
    const selected = String(e.target.value || '').trim().toLocaleLowerCase('id-ID');
    for (const option of [...list.options]) {
      option.disabled = Boolean(selected) && String(option.dataset.distributor || '').toLocaleLowerCase('id-ID') !== selected;
    }
  }
});

document.addEventListener('change', async (e) => {
  if(e.target?.matches('select[name^="promo_unit_"]')&&e.target.value==='__add__'){
    const select=e.target;
    const name=String(prompt('Nama satuan baru (contoh: krat, dus, liter):')||'').trim();
    if(!name){select.value='';return;}
    const key=name.toLocaleLowerCase('id-ID');
    const values=promoUnitValues();
    if(!values.some(x=>x.toLocaleLowerCase('id-ID')===key)){
      values.push(name);
      try{localStorage.setItem('samoedra-promo-goods-units',JSON.stringify(values));}catch{}
    }
    for(const target of document.querySelectorAll('select[name^="promo_unit_"]')){
      let option=[...target.options].find(o=>o.value===key);
      if(!option){option=document.createElement('option');option.value=key;option.textContent=name;target.insertBefore(option,target.querySelector('option[value="__add__"]'));}
    }
    select.value=key;
  }
  if (e.target.id === 'productMasterImportFile' && e.target.files[0]) {
    try {
      const file=e.target.files[0];
      let csvText;
      if(/\.csv$/i.test(file.name)) {
        csvText=await file.text();
      } else if(/\.xlsx$/i.test(file.name)) {
        const XLSX=await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm');
        const workbook=XLSX.read(await file.arrayBuffer(),{type:'array'});
        const firstSheet=workbook.Sheets[workbook.SheetNames[0]];
        if(!firstSheet) throw new Error('File Excel tidak memiliki sheet yang bisa dibaca.');
        const rows=XLSX.utils.sheet_to_json(firstSheet,{header:1,defval:''});
        const count=Math.max(0,rows.length-1);
        const sample=rows.slice(1,4).map(row=>String(row[1]||'').trim()).filter(Boolean).join(', ');
        if(!count) throw new Error('Sheet Excel kosong.');
        if(!confirm('Pratinjau impor Excel\\n\\nSheet: '+workbook.SheetNames[0]+'\\nJumlah baris: '+count+'\\nContoh produk: '+(sample||'-')+'\\n\\nLanjutkan menyimpan? Data lama tidak dihapus.')) return;
        csvText=XLSX.utils.sheet_to_csv(firstSheet);
      } else {
        throw new Error('Pilih file Excel .xlsx atau CSV UTF-8.');
      }
      const result=await importMasterCSV(csvText,'produk');
      toast('Impor produk selesai: '+result.products+' produk baru; '+result.skipped+' data duplikat dilewati.');
      await render();
    } catch(x) { toast(x.message||'Impor produk gagal.'); }
    e.target.value='';
  }
  if (e.target.id === 'masterImportFile' && e.target.files[0]) {
    try {
      const file = e.target.files[0];
      if (!/\.csv$/i.test(file.name)) throw new Error('Pilih file CSV hasil ekspor Excel.');
      const result = await importMasterCSV(await file.text());
      toast(`Impor selesai: ${result.added} data baru, ${result.skipped} duplikat dilewati.`);
      await render();
    } catch (x) {
      toast(x.message || 'Impor master data gagal.');
    }
    e.target.value = '';
  }
  if (e.target.id === 'productReportImportFile' && e.target.files[0]) {
    try {
      const file = e.target.files[0];
      if (!/\.csv$/i.test(file.name)) throw new Error('Untuk tahap ini, simpan file Excel sebagai CSV UTF-8 terlebih dahulu.');
      const preview = previewProductReportCSV(await file.text());
      const message = 'Periksa sebelum import\n\nBaris: '+preview.totalRows+'\nProduk unik: '+preview.uniqueProducts+'\nJumlah terjual: '+preview.totalQuantity.toLocaleString('id-ID')+'\nTotal profit: Rp '+preview.totalProfit.toLocaleString('id-ID',{maximumFractionDigits:2})+'\nBaris penukaran/klaim supplier: '+preview.negativeRows+'\nNama produk berulang: '+preview.duplicateRows+'\n\nData akan disimpan sebagai laporan historis terpisah dan tidak mengubah transaksi atau stok. Lanjutkan?';
      if (confirm(message)) {
        const result = await saveProductReportRows(preview,file.name);
        toast('Import selesai: '+result.totalRows+' baris tersimpan.');
        await render();
      }
    } catch (x) {
      toast(x.message || 'Import laporan produk gagal.');
    }
    e.target.value = '';
  }
  if (e.target.id === 'restoreFile' && e.target.files[0]) {
    try {
      const raw = JSON.parse(await e.target.files[0].text());
      if (confirm('Pulihkan backup? Seluruh data lokal saat ini akan diganti.')) {
        await restoreBackupPayload(raw);
        toast('Backup berhasil dipulihkan');
        await render();
      }
    } catch (x) {
      toast(x.message || 'File backup tidak valid');
    }
    e.target.value = '';
  }
});

(async () => {
  try {
    await S.init();
    await S.seedHistoricalProductNames(KASIR_SAKU_PRODUCT_NAMES);
    await requestPersistentStorage();
    await render();
    // Refresh the Worker snapshot on app open, not only when the in-app AI is asked.
    scheduleAiBusinessSync(false);
  } catch (e) {
    $('#app').innerHTML = `<div class="wrap"><h2>Aplikasi gagal dimuat</h2><p>${esc(e.message)}</p><p>Periksa koneksi dan file aplikasi di repository.</p></div>`;
  }
})();
