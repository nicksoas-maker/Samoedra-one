import * as db from './storage-idb.js';

const makeId = () => globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2));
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
  const aliases = { type: 'jenis', name: 'nama' };
  for (let i = 0; i < headers.length; i++) headers[i] = aliases[headers[i]] || headers[i];
  const required = ['jenis', 'nama', 'distributor'];
  if (!required.every(x => headers.includes(x))) throw new Error('Kolom wajib: jenis,nama,distributor. Unduh template dari SAMOEDRA ONE.');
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
  const rows = [['jenis', 'nama', 'distributor']];
  for (const x of data.suppliers) rows.push(['supplier', x.name, '']);
  for (const x of data.promoCustomers) rows.push(['pelanggan', x.name, '']);
  for (const x of data.promoDistributors) rows.push(['distributor', x.name, '']);
  for (const x of data.promoProducts) {
    const distributor = data.promoDistributors.find(d => d.id === x.distributorId);
    rows.push(['produk', x.name, distributor?.name || x.distributorName || '']);
  }
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export async function importMasterCSV(text) {
  const rows = parseCSV(text);
  const data = await db.snapshot();
  const existing = {
    supplier: new Set(data.suppliers.map(x => key(x.name))),
    pelanggan: new Set(data.promoCustomers.map(x => key(x.name))),
    distributor: new Map(data.promoDistributors.map(x => [key(x.name), x])),
    produk: new Set(data.promoProducts.map(x => key(x.distributorId) + '::' + key(x.name)))
  };
  const staged = { suppliers: [], promoCustomers: [], promoDistributors: [], promoProducts: [] };
  const normalized = rows.map(r => {
    const type = key(r.jenis).replace('customer', 'pelanggan').replace('product', 'produk');
    if (!['supplier', 'pelanggan', 'distributor', 'produk'].includes(type)) throw new Error('Jenis pada baris ' + r._line + ' tidak dikenal: ' + r.jenis);
    const name = clean(r.nama), distributorName = clean(r.distributor);
    if (!name) throw new Error('Nama pada baris ' + r._line + ' wajib diisi.');
    if (type === 'produk' && !distributorName) throw new Error('Kolom distributor wajib untuk produk pada baris ' + r._line + '.');
    return { type, name, distributorName, line: r._line };
  });

  // Buat master distributor lebih dahulu agar produk boleh merujuk baris distributor di bawahnya.
  for (const r of normalized.filter(x => x.type === 'distributor')) {
    const k = key(r.name);
    if (existing.distributor.has(k)) continue;
    const item = { id: makeId(), name: r.name, createdAt: new Date().toISOString() };
    existing.distributor.set(k, item);
    staged.promoDistributors.push(item);
  }
  for (const r of normalized) {
    if (r.type === 'distributor') continue;
    if (r.type === 'supplier') {
      const k = key(r.name); if (existing.supplier.has(k)) continue;
      existing.supplier.add(k); staged.suppliers.push({ id: makeId(), name: r.name, phone: '', notes: '', createdAt: new Date().toISOString() });
    } else if (r.type === 'pelanggan') {
      const k = key(r.name); if (existing.pelanggan.has(k)) continue;
      existing.pelanggan.add(k); staged.promoCustomers.push({ id: makeId(), name: r.name, createdAt: new Date().toISOString() });
    } else if (r.type === 'produk') {
      const distributor = existing.distributor.get(key(r.distributorName));
      if (!distributor) throw new Error('Distributor "' + r.distributorName + '" untuk produk "' + r.name + '" belum terdaftar (baris ' + r.line + ').');
      const k = key(distributor.id) + '::' + key(r.name); if (existing.produk.has(k)) continue;
      existing.produk.add(k);
      staged.promoProducts.push({ id: makeId(), name: r.name, distributorId: distributor.id, distributorName: distributor.name, createdAt: new Date().toISOString() });
    }
  }
  const records = [];
  for (const [store, items] of Object.entries(staged)) for (const row of items) records.push({ store, row });
  if (records.length) await db.putManyAtomic(records);
  return {
    added: Object.values(staged).reduce((n, list) => n + list.length, 0),
    suppliers: staged.suppliers.length,
    customers: staged.promoCustomers.length,
    distributors: staged.promoDistributors.length,
    products: staged.promoProducts.length,
    skipped: normalized.length - Object.values(staged).reduce((n, list) => n + list.length, 0)
  };
}
