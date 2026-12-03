const DB_NAME = 'samoedra_one_db';
const DB_VERSION = 1;
const STORES = ['meta', 'suppliers', 'invoices', 'invoicePayments', 'cashflows'];

export function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB tidak didukung di browser ini.'));
      return;
    }

    const req = indexedDB.open(DB_NAME, DB_VERSION);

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
      reject(new Error('Database sedang digunakan oleh tab atau sesi lain. Tutup tab lama lalu coba lagi.'));
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };

    req.onerror = () => reject(req.error || new Error('Gagal membuka database IndexedDB.'));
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
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).getAll();
    r.onsuccess = () => res(r.result || []);
    r.onerror = () => rej(r.error);
    tx.onabort = () => rej(tx.error || new Error(`Transaksi baca ${store} dibatalkan.`));
    tx.oncomplete = () => db.close();
  });
}

export async function put(store, row) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(row);
    tx.oncomplete = () => {
      db.close();
      res(row);
    };
    tx.onerror = () => {
      db.close();
      rej(tx.error);
    };
    tx.onabort = () => {
      db.close();
      rej(tx.error || new Error(`Transaksi tulis ${store} dibatalkan.`));
    };
  });
}

export async function remove(store, id) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    tx.oncomplete = () => {
      db.close();
      res();
    };
    tx.onerror = () => {
      db.close();
      rej(tx.error);
    };
    tx.onabort = () => {
      db.close();
      rej(tx.error || new Error(`Transaksi hapus ${store} dibatalkan.`));
    };
  });
}

export async function snapshot() {
  const out = {};
  for (const s of STORES) out[s] = await all(s);
  return out;
}

export async function replaceAllAtomic(data) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORES, 'readwrite');
    for (const s of STORES) {
      const os = tx.objectStore(s);
      os.clear();
      (data[s] || []).forEach((x) => os.put(x));
    }
    tx.oncomplete = () => {
      db.close();
      res(true);
    };
    tx.onerror = () => {
      db.close();
      rej(tx.error);
    };
    tx.onabort = () => {
      db.close();
      rej(tx.error || new Error('Transaksi pemulihan data dibatalkan.'));
    };
  });
}
