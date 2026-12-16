import * as db from './storage-idb.js';
import { runExclusiveMutation } from './store.js';

const makeId = () => globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2));
const localDate = () => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Jakarta', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(new Date());
  const get = type => parts.find(x => x.type === type)?.value || '';
  return get('year') + '-' + get('month') + '-' + get('day');
};
const clean = value => String(value ?? '').trim();
const key = value => clean(value).toLocaleLowerCase('id-ID');

function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  let comma = 0, semicolon = 0, tab = 0, inHeaderQuote = false;
  for (let i = 0; i < input.length && input[i] !== '\n' && input[i] !== '\r'; i++) {
    if (input[i] === '"' && input[i + 1] === '"' && inHeaderQuote) { i++; continue; }
    if (input[i] === '"') inHeaderQuote = !inHeaderQuote;
    else if (!inHeaderQuote && input[i] === ',') comma++;
    else if (!inHeaderQuote && input[i] === ';') semicolon++;
    else if (!inHeaderQuote && input[i] === '\t') tab++;
  }
  const delimiter = semicolon > comma && semicolon >= tab ? ';' : tab > comma && tab > semicolon ? '\t' : ',';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(x => clean(x))) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (quoted) throw new Error('Format CSV tidak valid: tanda kutip belum ditutup.');
  row.push(cell);
  if (row.some(x => clean(x))) rows.push(row);
  if (!rows.length) throw new Error('File CSV kosong.');
  const headers = rows.shift().map(x => key(x).replace(/^\uFEFF/, ''));
  const aliases = { type: 'jenis', name: 'nama', phone: 'no_hp', address: 'alamat', notes: 'catatan', sku: 'kode_produk', unit: 'satuan', stock: 'stok', cost: 'harga_modal', sell: 'harga_jual' };
  for (let i = 0; i < headers.length; i++) headers[i] = aliases[headers[i]] || headers[i];
  const required = ['jenis', 'nama'];
  if (!required.every(x => headers.includes(x)) || (!headers.includes('supplier') && !headers.includes('distributor'))) throw new Error('Kolom wajib: jenis,nama,supplier. Unduh template dari SAMOEDRA ONE.');
  if (!headers.includes('supplier') && headers.includes('distributor')) headers[headers.indexOf('distributor')] = 'supplier';
  return rows.map((values, index) => {
    const record = {};
    headers.forEach((h, i) => record[h] = values[i] ?? '');
    return { ...record, _line: index + 2 };
  });
}

function csvCell(value) {
  const text = String(value ?? '');
  return '"' + text.replace(/"/g, '""') + '"';
}

export async function exportMasterCSV() {
  const data = await db.snapshot();
  const rows = [['jenis','nama','supplier','no_hp','alamat','catatan','kode_produk','satuan','stok','harga_modal','harga_jual']];
  for (const x of data.suppliers) rows.push(['supplier',x.name,'',x.phone||'','',x.notes||'','','','','','']);
  for (const x of data.promoCustomers) rows.push(['pelanggan',x.name,'',x.phone||'',x.address||'',x.notes||'','','','','','']);
  for (const x of data.promoProducts) {
    const supplier = data.suppliers.find(d => d.id === x.distributorId) || data.promoDistributors.find(d => d.id === x.distributorId);
    rows.push(['produk',x.name,supplier?.name||x.distributorName||'','','','',x.sku||'',x.unit||'pcs',x.stock??0,x.costPrice??0,x.sellPrice??0]);
  }
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function importMasterCSV(text) {
  return runExclusiveMutation(async () => {
  const rows = parseCSV(text);
  const data = await db.snapshot();
  const existing = {
    supplier: new Set(data.suppliers.map(x => key(x.name))),
    pelanggan: new Set(data.promoCustomers.map(x => key(x.name))),
    distributor: new Map([...data.suppliers, ...data.promoDistributors].map(x => [key(x.name), x])),
    produk: new Set(data.promoProducts.map(x => key(x.distributorId) + '::' + key(x.name) + '::' + key(x.unit || 'pcs')))
  };
  const staged = { suppliers: [], promoCustomers: [], promoProducts: [], stockMovements: [] };
  const normalized = rows.map(r => {
    const type = key(r.jenis).replace('customer', 'pelanggan').replace('product', 'produk');
    if (!['supplier', 'distributor', 'pelanggan', 'produk'].includes(type)) throw new Error('Jenis pada baris ' + r._line + ' tidak dikenal: ' + r.jenis);
    const name = clean(r.nama), distributorName = clean(r.supplier || r.distributor);
    if (!name) throw new Error('Nama pada baris ' + r._line + ' wajib diisi.');
    if (type === 'produk' && !distributorName) throw new Error('Kolom supplier wajib untuk produk pada baris ' + r._line + '.');
    return { type, name, distributorName, phone:clean(r.no_hp), address:clean(r.alamat), notes:clean(r.catatan), sku:clean(r.kode_produk), unit:clean(r.satuan)||'pcs', stock:clean(r.stok)===''?0:Number(r.stok), costPrice:clean(r.harga_modal)===''?0:Number(r.harga_modal), sellPrice:clean(r.harga_jual)===''?0:Number(r.harga_jual), line:r._line };
  });

  // Supplier dan distributor adalah satu master; baris lama keduanya digabungkan.
  for (const r of normalized.filter(x => x.type === 'distributor' || x.type === 'supplier' || (x.type === 'produk' && !x.distributorName))) {
    // Produk tanpa supplier dimasukkan ke supplier penampung agar tetap kompatibel
    // dengan modul stok, pembelian, dan promo yang membutuhkan relasi supplier.
    const supplierName = (r.type === 'produk' && !r.distributorName) ? 'Belum Ditentukan' : r.name;
    const k = key(supplierName);
    if (existing.distributor.has(k)) continue;
    const item = { id: makeId(), name: supplierName, phone:r.phone, notes:r.notes, createdAt: new Date().toISOString() };
    existing.distributor.set(k, item);
    existing.supplier.add(k);
    staged.suppliers.push(item);
  }
  for (const r of normalized) {
    if (r.type === 'distributor' || r.type === 'supplier') continue;
    if (r.type === 'pelanggan') {
      const k = key(r.name); if (existing.pelanggan.has(k)) continue;
      existing.pelanggan.add(k); staged.promoCustomers.push({ id:makeId(),name:r.name,phone:r.phone,address:r.address,notes:r.notes,createdAt:new Date().toISOString() });
    } else if (r.type === 'produk') {
      const distributor = existing.distributor.get(key(r.distributorName || 'Belum Ditentukan'));
      if (!distributor) throw new Error('Supplier "' + r.distributorName + '" untuk produk "' + r.name + '" belum terdaftar (baris ' + r.line + ').');
      const k = key(distributor.id) + '::' + key(r.name) + '::' + key(r.unit); if (existing.produk.has(k)) continue;
      existing.produk.add(k);
      if(!Number.isSafeInteger(r.stock)||r.stock<0||!Number.isSafeInteger(r.costPrice)||r.costPrice<0||!Number.isSafeInteger(r.sellPrice)||r.sellPrice<0)throw new Error('Stok atau harga produk tidak valid pada baris '+r.line+'.');
      const productId=makeId();
      staged.promoProducts.push({id:productId,name:r.name,distributorId:distributor.id,distributorName:distributor.name,sku:r.sku,unit:r.unit,stock:r.stock,costPrice:r.costPrice,sellPrice:r.sellPrice,createdAt:new Date().toISOString()});
      if(r.stock>0)staged.stockMovements.push({id:makeId(),productId,type:'adjustment',quantity:r.stock,date:localDate(),note:'Stok awal dari impor Excel/CSV',createdAt:new Date().toISOString()});
    }
  }
  const records = [];
  for (const [store, items] of Object.entries(staged)) for (const row of items) records.push({ store, row });
  if (records.length) await db.putManyAtomic(records);
  const masterAdded=staged.suppliers.length+staged.promoCustomers.length+staged.promoProducts.length;
  return {
    added: masterAdded,
    suppliers: staged.suppliers.length,
    customers: staged.promoCustomers.length,
    distributors: staged.suppliers.length,
    products: staged.promoProducts.length,
    skipped: normalized.length - masterAdded
  };
  });
}
