import assert from 'node:assert/strict';

class MemoryStorage {
  #data = new Map();
  getItem(key) { return this.#data.has(key) ? this.#data.get(key) : null; }
  setItem(key, value) { this.#data.set(key, String(value)); }
  removeItem(key) { this.#data.delete(key); }
  clear() { this.#data.clear(); }
}
globalThis.localStorage = new MemoryStorage();

const S = await import('../store.js');

await assert.rejects(
  S.addPromoEntry({ shop: 'Toko Salah', brand: 'Aquviva', collectionDate: '2026-02-31', cashAmount: 1000 }),
  /Tanggal penerimaan/
);

const sri = await S.addPromoEntry({
  shop: 'Toko Sri', brand: 'Aquviva', distributor: 'Distributor A',
  collectionDate: '2026-12-01', cashAmount: 35000,
  items: [{ name: 'Botol Aquviva 700ml', quantity: 7 }]
});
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

console.log('Promo Claim data tests: PASS');
