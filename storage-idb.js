const DB_NAME = 'samoedra_one_db';
const DB_VERSION = 4;
const STORES = ['meta', 'suppliers', 'invoices', 'invoicePayments', 'cashflows', 'promoEntries', 'promoRedemptions', 'promoCustomers', 'promoBrands', 'promoDistributors', 'promoProducts'];
const LS_PREFIX = 'samoedra_one_v2_fallback_';

let cachedDB = null;
let useFallbackStorage = false;

function readFallback(store) {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LS_PREFIX + store);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeFallback(store, rows) {
  if (typeof localStorage === 'undefined') {
    throw new Error('Penyimpanan lokal tidak tersedia di browser ini.');
  }
  localStorage.setItem(LS_PREFIX + store, JSON.stringify(rows));
}

export function getStorageMode() {
  return useFallbackStorage ? 'LOCAL-BACKUP' : 'INDEXEDDB';
}

export function openDB() {
  if (useFallbackStorage) {
    return Promise.resolve(null);
  }
  if (cachedDB) {
    return Promise.resolve(cachedDB);
  }
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      useFallbackStorage = true;
      resolve(null);
      return;
    }

    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      useFallbackStorage = true;
      resolve(null);
      return;
    }

    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) {
          const os = db.createObjectStore(s, { keyPath: 'id' });
          if (s === 'invoices') os.createIndex('supplierId', 'supplierId');
          if (s === 'invoicePayments') {
            os.createIndex('invoiceId', 'invoiceId');
            os.createIndex('cashflowId', 'cashflowId');
          }
          if (s === 'cashflows') os.createIndex('date', 'date');
        }
      }
    };

    req.onblocked = () => {
      useFallbackStorage = true;
      resolve(null);
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try { db.close(); } catch (_) {}
        if (cachedDB === db) cachedDB = null;
      };
      db.onclose = () => {
        if (cachedDB === db) cachedDB = null;
      };
      cachedDB = db;
      resolve(db);
    };

    req.onerror = () => {
      useFallbackStorage = true;
      resolve(null);
    };
  });
}

export async function requestPersistentStorage() {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      if (typeof navigator.storage.persisted === 'function') {
        const alreadyPersisted = await navigator.storage.persisted();
        if (alreadyPersisted) return true;
      }
      return await navigator.storage.persist();
    }
  } catch (_) {
    // Abaikan jika browser menolak atau tidak mendukung persistent storage
  }
  return false;
}

export async function all(store) {
  const db = await openDB();
  if (!db) return readFallback(store);

  return new Promise((res, rej) => {
    try {
      const tx = db.transaction(store, 'readonly');
      const r = tx.objectStore(store).getAll();
      r.onsuccess = () => res(r.result || []);
      r.onerror = () => rej(r.error);
      tx.onabort = () => rej(tx.error || new Error(`Transaksi baca ${store} dibatalkan.`));
    } catch (err) {
      cachedDB = null;
      useFallbackStorage = true;
      res(readFallback(store));
    }
  });
}

export async function put(store, row) {
  const db = await openDB();
  if (!db) {
    const list = readFallback(store);
    const idx = list.findIndex((x) => x && x.id === row.id);
    if (idx >= 0) list[idx] = row;
    else list.push(row);
    writeFallback(store, list);
    return row;
  }

  return new Promise((res, rej) => {
    try {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(row);
      tx.oncomplete = () => res(row);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error || new Error(`Transaksi tulis ${store} dibatalkan.`));
    } catch (err) {
      cachedDB = null;
      useFallbackStorage = true;
      const list = readFallback(store);
      const idx = list.findIndex((x) => x && x.id === row.id);
      if (idx >= 0) list[idx] = row;
      else list.push(row);
      writeFallback(store, list);
      res(row);
    }
  });
}

export async function remove(store, id) {
  const db = await openDB();
  if (!db) {
    const list = readFallback(store).filter((x) => x && x.id !== id);
    writeFallback(store, list);
    return;
  }

  return new Promise((res, rej) => {
    try {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(id);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error || new Error(`Transaksi hapus ${store} dibatalkan.`));
    } catch (err) {
      cachedDB = null;
      useFallbackStorage = true;
      const list = readFallback(store).filter((x) => x && x.id !== id);
      writeFallback(store, list);
      res();
    }
  });
}

export async function snapshot() {
  const out = {};
  for (const s of STORES) out[s] = await all(s);
  return out;
}

export async function replaceAllAtomic(data) {
  const db = await openDB();
  if (!db) {
    const previous = {};
    try {
      for (const s of STORES) {
        previous[s] = typeof localStorage === 'undefined' ? null : localStorage.getItem(LS_PREFIX + s);
      }
      for (const s of STORES) {
        writeFallback(s, Array.isArray(data[s]) ? data[s] : []);
      }
      return true;
    } catch (err) {
      for (const s of STORES) {
        try {
          if (typeof localStorage !== 'undefined' && Object.prototype.hasOwnProperty.call(previous, s)) {
            if (previous[s] === null) localStorage.removeItem(LS_PREFIX + s);
            else localStorage.setItem(LS_PREFIX + s, previous[s]);
          }
        } catch (_) {}
      }
      throw new Error('Pemulihan backup gagal disimpan. Data sebelumnya dipertahankan sebisa mungkin; periksa ruang penyimpanan perangkat.');
    }
  }

  return new Promise((res, rej) => {
    try {
      const tx = db.transaction(STORES, 'readwrite');
      for (const s of STORES) {
        const os = tx.objectStore(s);
        os.clear();
        (data[s] || []).forEach((x) => os.put(x));
      }
      tx.oncomplete = () => res(true);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error || new Error('Transaksi pemulihan data dibatalkan.'));
    } catch (err) {
      cachedDB = null;
      useFallbackStorage = true;
      const previous = {};
      try {
        for (const s of STORES) {
          previous[s] = typeof localStorage === 'undefined' ? null : localStorage.getItem(LS_PREFIX + s);
        }
        for (const s of STORES) {
          writeFallback(s, Array.isArray(data[s]) ? data[s] : []);
        }
        res(true);
      } catch (fallbackError) {
        for (const s of STORES) {
          try {
            if (typeof localStorage !== 'undefined' && Object.prototype.hasOwnProperty.call(previous, s)) {
              if (previous[s] === null) localStorage.removeItem(LS_PREFIX + s);
              else localStorage.setItem(LS_PREFIX + s, previous[s]);
            }
          } catch (_) {}
        }
        rej(new Error('Pemulihan backup gagal disimpan. Data sebelumnya dipertahankan sebisa mungkin; periksa ruang penyimpanan perangkat.'));
      }
    }
  });
}

export async function putManyAtomic(records) {
  const db = await openDB();
  if (!db) {
    const grouped = {}, previous = {};
    for (const {store,row} of records) {
      if (!STORES.includes(store)) throw new Error('Penyimpanan tidak dikenal: '+store);
      if (!grouped[store]) {
        previous[store] = typeof localStorage === 'undefined' ? null : localStorage.getItem(LS_PREFIX + store);
        grouped[store] = readFallback(store);
      }
      const list = grouped[store], index = list.findIndex(x => x && x.id === row.id);
      if (index >= 0) list[index] = row; else list.push(row);
    }
    try {
      for (const [store, rows] of Object.entries(grouped)) writeFallback(store, rows);
    } catch (err) {
      for (const [store, raw] of Object.entries(previous)) {
        try {
          if (typeof localStorage !== 'undefined') {
            if (raw === null) localStorage.removeItem(LS_PREFIX + store);
            else localStorage.setItem(LS_PREFIX + store, raw);
          }
        } catch (_) {}
      }
      throw new Error('Penukaran gagal disimpan. Perubahan dibatalkan; periksa ruang penyimpanan perangkat.');
    }
    return true;
  }
  return new Promise((resolve,reject) => {
    try {
      const stores = [...new Set(records.map(x=>x.store))];
      const tx = db.transaction(stores,'readwrite');
      for (const {store,row} of records) tx.objectStore(store).put(row);
      tx.oncomplete=()=>resolve(true);
      tx.onerror=()=>reject(tx.error);
      tx.onabort=()=>reject(tx.error||new Error('Penukaran promo dibatalkan.'));
    } catch (err) { reject(err); }
  });
}
