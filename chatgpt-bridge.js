import * as S from './store.js';

const APP_LABEL = 'SAMOEDRA ONE — HUBUNGKAN CHATGPT';
const safe = (value, max = 100) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const number = value => Number(value || 0);
const money = value => 'Rp' + Math.round(number(value)).toLocaleString('id-ID');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());

async function createChatGPTBrief() {
  const [products, customers, suppliers, invoices, sales, purchases, cashflows, promoEntries, promoRedemptions] = await Promise.all([
    S.listProducts(), S.listCustomers(), S.listSuppliers(), S.listInvoices(),
    S.listSales(), S.listPurchases(), S.listCashflows(), S.listPromoEntries(), S.listPromoRedemptions()
  ]);
  const supplierById = new Map(suppliers.map(row => [row.id, row.name]));
  const outstanding = invoices.filter(row =>
    number(row.total) - number(row.returnedAmount) - number(row.paidAmount) - number(row.creditApplied) > 0
  );
  const payable = outstanding.reduce((sum, row) =>
    sum + Math.max(0, number(row.total) - number(row.returnedAmount) - number(row.paidAmount) - number(row.creditApplied)), 0);
  const receivable = sales.reduce((sum, row) =>
    sum + Math.max(0, number(row.balance ?? (number(row.total) - number(row.paidAmount)))), 0);
  const pendingPromo = promoEntries.filter(row => {
    return S.promoCustomerStatus(row) !== 'Sudah Tukar';
  });
  const brief = {
    tanggal: today(),
    sumber: 'Database lokal SAMOEDRA ONE pada perangkat saat tombol ditekan',
    ringkasan: {
      jumlahProduk: products.length, jumlahPelanggan: customers.length, jumlahSupplier: suppliers.length,
      jumlahPenjualan: sales.length, jumlahPembelian: purchases.length, jumlahTagihan: invoices.length,
      tagihanBelumLunas: outstanding.length, totalSisaUtangSupplier: payable,
      totalSisaPiutangPelanggan: receivable, catatanPromoHadiah: promoEntries.length,
      hadiahBelumTukar: pendingPromo.length, riwayatPenukaranSupplier: promoRedemptions.length,
      totalPemasukanKas: cashflows.filter(x => x.type === 'income').reduce((n,x)=>n+number(x.amount),0),
      totalPengeluaranKas: cashflows.filter(x => x.type === 'expense').reduce((n,x)=>n+number(x.amount),0)
    },
    produk: products.slice(0, 100).map(x => ({
      nama: safe(x.name), merek: safe(x.brand), supplier: safe(x.distributorName || supplierById.get(x.distributorId)),
      satuan: safe(x.unit || 'pcs'), stok: number(x.stock), hargaModal: number(x.costPrice), hargaJual: number(x.sellPrice)
    })),
    pelanggan: customers.slice(0, 100).map(x => safe(x.name)),
    supplier: suppliers.slice(0, 100).map(x => safe(x.name)),
    tagihanBelumLunas: outstanding.slice(0, 50).map(x => ({
      supplier: safe(supplierById.get(x.supplierId) || 'Supplier tidak diketahui'),
      jatuhTempo: safe(x.dueDate), total: number(x.total),
      sisa: Math.max(0, number(x.total)-number(x.returnedAmount)-number(x.paidAmount)-number(x.creditApplied))
    })),
    promoHadiahTerbaru: promoEntries.slice(-40).reverse().map(x => ({
      toko: safe(x.shop), produk: safe(x.product || x.brand), supplier: safe(x.distributor),
      tanggal: safe(x.collectionDate), uang: number(x.cashAmount),
      barang: (x.items || []).slice(0, 8).map(i => ({ nama: safe(i.name), jumlah: number(i.quantity), satuan: safe(i.unit || 'pcs') })),
      status: S.promoCustomerStatus(x)
    })),
    batasan: 'Data pribadi seperti nomor HP, alamat, token, password, secret, dan URL server tidak disertakan. Daftar dibatasi agar pesan tetap ringkas.'
  };
  return brief;
}

function toast(message) {
  let node = document.querySelector('[data-chatgpt-bridge-toast]');
  if (!node) {
    node = document.createElement('div');
    node.dataset.chatgptBridgeToast = '1';
    Object.assign(node.style, {
      position: 'fixed', left: '16px', right: '16px', bottom: '86px', zIndex: '99999',
      padding: '12px 14px', borderRadius: '12px', background: '#10243b', color: '#fff',
      boxShadow: '0 8px 28px #0003', fontSize: '13px', lineHeight: '1.45'
    });
    document.body.append(node);
  }
  node.textContent = message;
  clearTimeout(node._timer);
  node._timer = setTimeout(() => node.remove(), 4200);
}

async function shareToChatGPT() {
  const button = document.querySelector('[data-chatgpt-bridge]');
  if (button) { button.disabled = true; button.textContent = 'Menyiapkan data terbaru…'; }
  try {
    const brief = await createChatGPTBrief();
    const text = [
      'Saya mengirim ringkasan data terbaru dari SAMOEDRA ONE.',
      'Tolong baca data JSON berikut, lalu bantu analisis usaha. Jangan mengarang data yang tidak tersedia.',
      'Jika ada angka yang belum jelas, jelaskan keterbatasannya.',
      '',
      JSON.stringify(brief, null, 2)
    ].join('\n');
    if (navigator.share) {
      await navigator.share({ title: APP_LABEL, text });
      toast('Menu berbagi dibuka. Pilih ChatGPT untuk mengirim data.');
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast('Data tersalin. Buka ChatGPT lalu tempelkan pesan.');
    } else {
      const field = document.createElement('textarea');
      field.value = text;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.append(field);
      field.select();
      const copied = document.execCommand('copy');
      field.remove();
      if (!copied) throw new Error('Fitur berbagi dan salin tidak tersedia pada browser ini.');
      toast('Data tersalin. Buka ChatGPT lalu tempelkan pesan.');
    }
  } catch (error) {
    if (error?.name === 'AbortError') return;
    toast('Belum berhasil menyiapkan data: ' + (error?.message || 'periksa penyimpanan aplikasi.'));
  } finally {
    if (button?.isConnected) {
      button.disabled = false;
      button.textContent = '↗ KIRIM DATA KE CHATGPT';
    }
  }
}

function installBridgeButton() {
  const home = document.querySelector('.neo-home');
  const hero = home?.querySelector('.neo-ai-hero');
  if (!home || !hero || home.querySelector('[data-chatgpt-bridge]')) return;
  const row = document.createElement('div');
  row.dataset.chatgptBridgeRow = '1';
  Object.assign(row.style, {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
    gap: '8px', width: '100%', margin: '0 0 12px', alignItems: 'stretch'
  });
  if (!document.getElementById('chatgpt-bridge-compact-style')) {
    const style = document.createElement('style');
    style.id = 'chatgpt-bridge-compact-style';
    style.textContent = '.neo-ai-hero .neo-ai-action{display:none!important}.neo-ai-hero .neo-ai-title{font-size:16px!important;line-height:1.15!important;overflow-wrap:anywhere!important}.neo-ai-hero{grid-template-columns:minmax(0,1fr)!important;grid-template-rows:auto!important;column-gap:0!important}';
    document.head.append(style);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.chatgptBridge = '1';
  button.textContent = '↗ KIRIM DATA KE CHATGPT';
  Object.assign(button.style, {
    display: 'flex', width: '100%', minWidth: '0', minHeight: '62px', margin: '0',
    padding: '8px 9px', alignItems: 'center', justifyContent: 'center',
    border: '1px solid #b9d5f4', borderRadius: '12px', background: '#edf6ff',
    color: '#0759b4', fontWeight: '800', fontSize: '10px', lineHeight: '1.25',
    letterSpacing: '.1px', textAlign: 'center', whiteSpace: 'normal', cursor: 'pointer'
  });
  button.setAttribute('aria-label', 'Siapkan dan bagikan data terbaru SAMOEDRA ONE ke ChatGPT');
  hero.parentNode.insertBefore(row, hero);
  row.append(hero, button);
  Object.assign(hero.style, { width: '100%', minWidth: '0', minHeight: '62px', height: '62px', margin: '0', boxSizing: 'border-box' });
}

document.addEventListener('click', event => {
  const button = event.target.closest?.('[data-chatgpt-bridge]');
  if (button) shareToChatGPT();
});
const observer = new MutationObserver(installBridgeButton);
observer.observe(document.getElementById('app') || document.body, { childList: true, subtree: true });
installBridgeButton();
