const DB_NAME = 'samoedra_one_db';
const DB_VERSION = 1;

const STORES = [
  'meta',
  'suppliers',
  'invoices',
  'invoicePayments',
  'cashflows'
];

// Meminta browser mempertahankan penyimpanan aplikasi
export async function requestPersistentStorage() {
  try {
    if (navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
    return false;
  } catch {
    return false;
  }
}

// Membuka database
export function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;

      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) {
          const os = db.createObjectStore(s, {
            keyPath: 'id'
          });

          if (s === 'invoices') {
            os.createIndex('supplierId', 'supplierId');
          }

          if (s === 'invoicePayments') {
            os.createIndex('invoiceId', 'invoiceId');
            os.createIndex('cashflowId', 'cashflowId');
          }

          if (s === 'cashflows') {
            os.createIndex('date', 'date');
          }
        }
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };

    req.onerror = () => {
      reject(req.error || new Error('Database gagal dibuka'));
    };

    req.onblocked = () => {
      reject(new Error(
        'Database sedang digunakan tab lain. Tutup tab aplikasi lainnya.'
      ));
    };
  });
}

// Membaca semua data
export async function all(store) {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();

    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);

    tx.oncomplete = () => db.close();

    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };

    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('Pembacaan data dibatalkan'));
    };
  });
}

// Menyimpan data
export async function put(store, row) {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');

    tx.objectStore(store).put(row);

    tx.oncomplete = () => {
      db.close();
      resolve(row);
    };

    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Data gagal disimpan'));
    };

    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('Penyimpanan dibatalkan'));
    };
  });
}

// Menghapus data
export async function remove(store, id) {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');

    tx.objectStore(store).delete(id);

    tx.oncomplete = () => {
      db.close();
      resolve();
    };

    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };

    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('Penghapusan dibatalkan'));
    };
  });
}

// Backup seluruh database
export async function snapshot() {
  const out = {};

  for (const s of STORES) {
    out[s] = await all(s);
  }

  return out;
}

// Memulihkan seluruh database dari backup
export async function replaceAllAtomic(data) {
  const db = await openDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES, 'readwrite');

    for (const s of STORES) {
      const os = tx.objectStore(s);

      os.clear();

      (data[s] || []).forEach(item => {
        os.put(item);
      });
    }

    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };

    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };

    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('Pemulihan backup dibatalkan'));
    };
  });
}
