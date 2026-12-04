import * as S from './store.js';
import { requestPersistentStorage, getStorageMode } from './storage-idb.js';
import { exportBackupPayload, restoreBackupPayload } from './backup-engine.js';

const APP_VERSION = 'V2';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let page = 'dashboard';
let modal = null;
let search = '';

const nav = [
  ['dashboard', '⌂', 'Beranda'],
  ['suppliers', '♙', 'Supplier'],
  ['invoices', '▤', 'Tagihan'],
  ['cashflow', '⇄', 'Kas'],
  ['reports', '▥', 'Laporan'],
  ['settings', '⚙', 'Setelan']
];

const today = () => new Date().toISOString().slice(0, 10);
const fmt = S.money;

function toast(msg) {
  const n = document.createElement('div');
  n.className = 'toast';
  n.textContent = msg;
  document.body.append(n);
  setTimeout(() => n.remove(), 2600);
}

function dueInvoices(invoices) {
  const base = new Date(today() + 'T00:00:00');
  return invoices
    .filter((i) => i.paidAmount < i.total && i.dueDate)
    .map((i) => {
      const due = new Date(i.dueDate + 'T00:00:00');
      const daysUntilDue = Math.round((due - base) / 86400000);
      return { ...i, daysUntilDue };
    })
    .filter((i) => i.daysUntilDue <= 3)
    .sort((a, b) => a.daysUntilDue - b.daysUntilDue);
}

function dueBadge(days) {
  if (days < 0) return ['Terlambat ' + Math.abs(days) + ' hari', 'overdue'];
  if (days === 0) return ['Jatuh tempo hari ini', 'partial'];
  return ['H-' + days + ' (' + days + ' hari lagi)', ''];
}

function personalReminderText(invoice, supplier) {
  const [label] = dueBadge(invoice.daysUntilDue);
  const notePart = invoice.notes ? '\nCatatan: ' + invoice.notes : '';
  return 'PENGINGAT BAYAR TAGIHAN — SAMOEDRA ONE\n' +
    'Supplier: ' + (supplier?.name || 'Supplier') + '\n' +
    'Status: ' + label + '\n' +
    'Jatuh tempo: ' + invoice.dueDate + '\n' +
    'Sisa tagihan: ' + fmt(invoice.total - invoice.paidAmount) +
    notePart;
}

function status(i) {
  if (i.paidAmount >= i.total) return ['Lunas', 'paid'];
  if (i.dueDate < today()) return ['Terlambat', 'overdue'];
  if (i.paidAmount > 0) return ['Sebagian', 'partial'];
  return ['Belum bayar', ''];
}

async function data() {
  const [suppliers, invoices, payments, cashflows, profile] = await Promise.all([
    S.listSuppliers(),
    S.listInvoices(),
    S.listPayments(),
    S.listCashflows(),
    S.profile()
  ]);
  return { suppliers, invoices, payments, cashflows, profile };
}

function table(headers, rows, empty = 'Belum ada data.') {
  return `<div class="panel table-wrap">${rows.length ? `<table><thead><tr>${headers.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` : `<div class="empty">${empty}</div>`}</div>`;
}

function stat(label, value, sub = '') {
  return `<div class="card"><div class="stat-label">${label}</div><div class="stat">${value}</div><div class="stat-sub">${sub}</div></div>`;
}

async function render() {
  const d = await data();
  let content = '';

  if (page === 'dashboard') {
    const outstanding = d.invoices.reduce((a, i) => a + i.total - i.paidAmount, 0);
    const overdue = d.invoices.filter((i) => status(i)[1] === 'overdue').reduce((a, i) => a + i.total - i.paidAmount, 0);
    const due = d.invoices.filter((i) => i.dueDate === today() && i.paidAmount < i.total).reduce((a, i) => a + i.total - i.paidAmount, 0);
    const income = d.cashflows.filter((x) => x.type === 'income').reduce((a, x) => a + x.amount, 0);
    const expense = d.cashflows.filter((x) => x.type === 'expense').reduce((a, x) => a + x.amount, 0);
    const cash = income - expense;
    const recent = [...d.invoices].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
    const reminders = dueInvoices(d.invoices);
    const reminderRows = reminders.map((i) => {
      const s = d.suppliers.find((x) => x.id === i.supplierId);
      const [label, cls] = dueBadge(i.daysUntilDue);
      return `<tr><td><b>${esc(s?.name || 'Supplier')}</b><div class="muted">${esc(i.notes || 'Tagihan supplier')}</div></td><td>${esc(i.dueDate)}<div><span class="badge ${cls}">${label}</span></div></td><td class="amount">${fmt(i.total - i.paidAmount)}</td><td><div class="actions"><button class="btn small" data-pay="${i.id}">Bayar</button><button class="btn light small" data-copy-reminder="${i.id}">Salin</button></div></td></tr>`;
    });

    const reminderBanner = reminders.length
      ? `<div class="section reminder-alert"><b>🔔 Pengingat Pribadi:</b> Ada <b>${reminders.length} tagihan</b> yang terlambat atau jatuh tempo dalam 3 hari ke depan.</div>`
      : '';

    content = `<div class="welcome"><div><h1>Selamat datang 👋</h1><div class="muted">Ringkasan usaha ${esc(d.profile)}</div></div><button class="btn gold" data-action="new-invoice">+ Catat tagihan</button></div>${reminderBanner}<div class="grid">${stat('Total tagihan belum lunas', fmt(outstanding), 'Sisa seluruh tagihan supplier')}${stat('Jatuh tempo hari ini', fmt(due), 'Perlu dibayar hari ini')}${stat('Tagihan terlambat', fmt(overdue), 'Sudah melewati tanggal jatuh tempo')}${stat('Arus kas bersih tercatat', fmt(cash), 'Pemasukan dikurangi pengeluaran')}</div><div class="section"><div class="section-head"><h2>Pengingat jatuh tempo</h2><span class="muted">Terlambat, hari ini &amp; H-3</span></div>${table(['Supplier / Catatan', 'Jatuh tempo', 'Sisa tagihan', 'Aksi'], reminderRows, 'Aman — tidak ada tagihan jatuh tempo dalam 3 hari ke depan.')}</div><div class="section"><div class="section-head"><h2>Tagihan terbaru</h2><button class="btn light small" data-page="invoices">Lihat semua</button></div>${table(['Supplier / Catatan', 'Jatuh tempo', 'Total', 'Sisa', 'Status'], recent.map((i) => {
      const s = d.suppliers.find((x) => x.id === i.supplierId);
      return `<tr><td><b>${esc(s?.name || 'Supplier')}</b><div class="muted">${esc(i.notes || 'Tagihan supplier')}</div></td><td>${esc(i.dueDate)}</td><td>${fmt(i.total)}</td><td class="amount">${fmt(i.total - i.paidAmount)}</td><td><span class="badge ${status(i)[1]}">${status(i)[0]}</span></td></tr>`;
    }))}</div><div class="section notice">Data tersimpan di browser/perangkat ini. Lakukan backup secara berkala melalui menu Setelan. Data belum tersinkron otomatis ke perangkat lain.</div>`;
  } else if (page === 'suppliers') {
    const rows = d.suppliers
      .filter((x) => x.name.toLowerCase().includes(search.toLowerCase()))
      .map((s) => `<tr><td><b>${esc(s.name)}</b><div class="muted">${esc(s.notes)}</div></td><td>${esc(s.phone || '-')}</td><td>${d.invoices.filter((i) => i.supplierId === s.id).length}</td><td><button class="btn danger small" data-del-supplier="${s.id}">Hapus</button></td></tr>`);

    content = `<div class="welcome"><div><h1>Supplier</h1><div class="muted">Database pemasok usaha</div></div><button class="btn gold" data-action="new-supplier">+ Supplier</button></div><div class="section-head"><input class="search" id="search" placeholder="Cari supplier..." value="${esc(search)}"></div>${table(['Nama supplier', 'Telepon', 'Jumlah faktur', 'Aksi'], rows, 'Belum ada supplier. Tambahkan supplier pertama.')}`;
  } else if (page === 'invoices') {
    const rows = d.invoices
      .filter((i) => (d.suppliers.find((s) => s.id === i.supplierId)?.name || '').toLowerCase().includes(search.toLowerCase()) || (i.notes || '').toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => b.dueDate.localeCompare(a.dueDate))
      .map((i) => {
        const s = d.suppliers.find((x) => x.id === i.supplierId);
        return `<tr><td><b>${esc(s?.name || '-')}</b><div class="muted">${esc(i.notes || 'Tagihan supplier')}</div></td><td>${esc(i.issueDate)}</td><td>${esc(i.dueDate)}</td><td>${fmt(i.total)}</td><td>${fmt(i.total - i.paidAmount)}</td><td><span class="badge ${status(i)[1]}">${status(i)[0]}</span></td><td><div class="actions">${i.paidAmount < i.total ? `<button class="btn small" data-pay="${i.id}">Bayar</button><button class="btn light small" data-copy-reminder="${i.id}">Salin</button>` : ''} <button class="btn danger small" data-del-invoice="${i.id}">Hapus</button></div></td></tr>`;
      });

    content = `<div class="welcome"><div><h1>Tagihan supplier</h1><div class="muted">Catat faktur, pantau jatuh tempo, dan pembayaran</div></div><button class="btn gold" data-action="new-invoice">+ Tagihan</button></div><div class="section-head"><input class="search" id="search" placeholder="Cari supplier / catatan" value="${esc(search)}"></div>${table(['Supplier / Faktur', 'Tanggal faktur', 'Jatuh tempo', 'Total', 'Sisa', 'Status', 'Aksi'], rows, 'Belum ada tagihan supplier.')}`;
  } else if (page === 'cashflow') {
    const rows = d.cashflows
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((c) => `<tr><td>${esc(c.date)}</td><td><span class="badge ${c.type === 'income' ? 'paid' : 'overdue'}">${c.type === 'income' ? 'Pemasukan' : 'Pengeluaran'}</span></td><td>${esc(c.category)}</td><td>${esc(c.description)}</td><td class="amount">${c.type === 'income' ? '+' : '−'} ${fmt(c.amount)}</td></tr>`);

    content = `<div class="welcome"><div><h1>Arus kas</h1><div class="muted">Catatan pemasukan dan pengeluaran</div></div><button class="btn gold" data-action="new-cashflow">+ Catat kas</button></div>${table(['Tanggal', 'Jenis', 'Kategori', 'Keterangan', 'Nominal'], rows, 'Belum ada catatan kas.')}`;
  } else if (page === 'reports') {
    const inc = d.cashflows.filter((x) => x.type === 'income').reduce((a, x) => a + x.amount, 0);
    const exp = d.cashflows.filter((x) => x.type === 'expense').reduce((a, x) => a + x.amount, 0);
    const open = d.invoices.reduce((a, x) => a + x.total - x.paidAmount, 0);

    content = `<div class="welcome"><div><h1>Laporan</h1><div class="muted">Ringkasan berdasarkan transaksi yang dicatat</div></div></div><div class="grid">${stat('Total pemasukan', fmt(inc), 'Semua catatan pemasukan')}${stat('Total pengeluaran', fmt(exp), 'Termasuk pembayaran supplier')}${stat('Selisih kas', fmt(inc - exp), 'Pemasukan − pengeluaran')}${stat('Sisa tagihan supplier', fmt(open), 'Belum termasuk kewajiban yang belum dicatat')}</div><div class="section notice">Laporan ini berdasarkan data yang dimasukkan ke aplikasi. Pastikan seluruh transaksi sudah dicatat agar hasilnya akurat.</div>`;
  } else if (page === 'settings') {
    content = `<div class="welcome"><div><h1>Setelan & Backup</h1><div class="muted">Kelola identitas usaha dan keamanan data</div></div></div><div class="card"><div class="field"><label>Nama usaha</label><input id="businessName" value="${esc(d.profile)}"></div><div class="actions" style="margin-top:12px"><button class="btn" data-action="save-profile">Simpan nama usaha</button></div></div><div class="section card"><h3>Backup & pemulihan</h3><p class="muted">Backup menyimpan data supplier, tagihan, pembayaran, dan arus kas dalam file JSON.</p><div class="actions"><button class="btn gold" data-action="backup">Unduh backup JSON</button><button class="btn light" data-action="restore">Pulihkan backup</button><input id="restoreFile" type="file" accept="application/json,.json" hidden></div></div><div class="section notice">Penting: data hanya tersimpan di browser/perangkat ini. Hapus data browser atau berganti perangkat dapat membuat data tidak tersedia. Selalu simpan backup di tempat aman. ${APP_VERSION} belum memiliki sinkronisasi cloud.</div>`;
  }

  $('#app').innerHTML = `<header class="topbar"><div class="brand">SAMOEDRA ONE<small>ONE PLATFORM. TOTAL BUSINESS CONTROL.</small></div><div style="font-size:11px;color:#b8c5d5">${APP_VERSION} • ${getStorageMode()}</div></header><main class="wrap">${content}<div class="footer">SAMOEDRA ONE • BERKAH SAMOEDRA ALAM</div></main><nav class="bottomnav">${nav.map(([p, ic, t]) => `<button class="navbtn ${page === p ? 'active' : ''}" data-page="${p}"><span>${ic}</span>${t}</button>`).join('')}</nav>${modal || ''}`;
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
      try {
        await submit(new FormData(e.target));
        search = '';
        modal = null;
        await render();
        toast('Data berhasil disimpan');
      } catch (err) {
        const msg = err?.message || 'Terjadi kesalahan saat menyimpan data';
        if (feedback) {
          feedback.textContent = msg;
          feedback.hidden = false;
        }
        toast(msg);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    };
  });
}

function field(label, name, type = 'text', required = true, extra = '') {
  return `<div class="field"><label>${label}</label><input name="${name}" type="${type}" ${required ? 'required' : ''} ${extra}></div>`;
}

function selectField(label, name, options) {
  return `<div class="field"><label>${label}</label><select name="${name}" required>${options}</select></div>`;
}

async function action(a) {
  const d = await data();
  if (a === 'new-supplier') {
    modalForm(
      'Tambah supplier',
      `<div class="formgrid">${field('Nama supplier', 'name')}${field('Nomor telepon', 'phone', 'tel', false)}<div class="field full"><label>Catatan</label><textarea name="notes" rows="2"></textarea></div></div>`,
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
      `<div class="formgrid">${selectField('Supplier', 'supplierId', d.suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join(''))}${field('Tanggal faktur', 'issueDate', 'date', true, `value="${today()}"`)}${field('Tanggal jatuh tempo', 'dueDate', 'date', true, `value="${today()}"`)}${field('Total tagihan (Rp)', 'total', 'number', true, 'min="1" step="1"')}<div class="field full"><label>Catatan</label><textarea name="notes" rows="2"></textarea></div></div>`,
      (f) => S.addInvoice(Object.fromEntries(f.entries()))
    );
  }
  if (a === 'new-cashflow') {
    modalForm(
      'Catat arus kas',
      `<div class="formgrid">${selectField('Jenis', 'type', '<option value="income">Pemasukan</option><option value="expense">Pengeluaran</option>')}${field('Kategori', 'category')}${field('Nominal (Rp)', 'amount', 'number', true, 'min="1" step="1"')}${field('Tanggal', 'date', 'date', true, `value="${today()}"`)}<div class="field full">${field('Keterangan', 'description', 'text', false)}</div></div>`,
      (f) => S.addCashflow(f.get('type'), f.get('category'), f.get('description'), f.get('amount'), f.get('date'))
    );
  }
  if (a === 'save-profile') {
    await S.saveProfile($('#businessName').value);
    await render();
    toast('Nama usaha disimpan');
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
  const pEl = findAttrTarget(e, 'data-page');
  const p = pEl?.dataset.page;
  if (p) {
    page = p;
    search = '';
    modal = null;
    return render();
  }
  const aEl = findAttrTarget(e, 'data-action');
  const a = aEl?.dataset.action;
  if (a) return action(a);
  const payEl = findAttrTarget(e, 'data-pay');
  const pay = payEl?.dataset.pay;
  if (pay) {
    const invoice = (await S.listInvoices()).find((x) => x.id === pay);
    modalForm(
      'Pembayaran supplier',
      `<div class="notice">Sisa tagihan: <b>${fmt(invoice.total - invoice.paidAmount)}</b></div><div class="formgrid" style="margin-top:12px">${field('Nominal pembayaran (Rp)', 'amount', 'number', true, `max="${invoice.total - invoice.paidAmount}" min="1"`)}${field('Tanggal pembayaran', 'date', 'date', true, `value="${today()}"`)}<div class="field full"><label>Catatan</label><input name="note"></div></div>`,
      (f) => S.addPayment(pay, f.get('amount'), f.get('date'), f.get('note'))
    );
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
  const copyEl = findAttrTarget(e, 'data-copy-reminder');
  const copyId = copyEl?.dataset.copyReminder;
  if (copyId) {
    const invoice = (await S.listInvoices()).find((x) => x.id === copyId);
    if (!invoice) return toast('Tagihan tidak ditemukan');
    const supplier = (await S.listSuppliers()).find((x) => x.id === invoice.supplierId);
    const base = new Date(today() + 'T00:00:00');
    const due = new Date(invoice.dueDate + 'T00:00:00');
    const daysUntilDue = Math.round((due - base) / 86400000);
    const text = personalReminderText({ ...invoice, daysUntilDue }, supplier);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        toast('Pengingat disalin ke clipboard');
      } else {
        prompt('Salin teks pengingat berikut:', text);
      }
    } catch (_) {
      prompt('Salin teks pengingat berikut:', text);
    }
    return;
  }
  const diEl = findAttrTarget(e, 'data-del-invoice');
  const di = diEl?.dataset.delInvoice;
  if (di) {
    if (confirm('Hapus faktur ini?')) {
      try {
        await S.removeInvoice(di);
        toast('Faktur dihapus');
        render();
      } catch (x) {
        toast(x.message);
      }
    }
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

document.addEventListener('change', async (e) => {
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
    await requestPersistentStorage();
    await render();
  } catch (e) {
    $('#app').innerHTML = `<div class="wrap"><h2>Aplikasi gagal dimuat</h2><p>${esc(e.message)}</p><p>Periksa koneksi dan file aplikasi di repository.</p></div>`;
  }
})();
