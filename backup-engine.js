import * as db from './storage-idb.js';
const STORES=['meta','suppliers','invoices','invoicePayments','cashflows','promoEntries','promoRedemptions','promoCustomers','promoBrands','promoDistributors','promoProducts','sales','saleItems','salePayments','stockMovements','purchases','purchaseItems','salesReturns','salesReturnItems','purchaseReturns','purchaseReturnItems','supplierCreditApplications','supplierCreditSettlements'];
export async function exportBackupPayload(){
 const data=await db.snapshot();
 // Backward-compatible backup: expose the shared supplier master as promo distributors too.
 const distributorRows=new Map();
 for(const x of [...(data.promoDistributors||[]),...(data.suppliers||[])])if(x&&x.id)distributorRows.set(x.id,{id:x.id,name:x.name,createdAt:x.createdAt||new Date().toISOString()});
 data.promoDistributors=[...distributorRows.values()];
 return {appName:'SAMOEDRA ONE',version:10,schemaVersion:10,exportedAt:new Date().toISOString(),businessName:data.meta.find(x=>x.key==='businessName')?.value||'BERKAH SAMOEDRA ALAM',data};
}
export function validateBackupPayload(raw){if(!raw||raw.appName!=='SAMOEDRA ONE'||![1,2,3,4,5,6,7,8,9,10].includes(raw.schemaVersion)||!raw.data)throw Error('File backup bukan SAMOEDRA ONE yang kompatibel');const d={};for(const s of STORES){d[s]=Array.isArray(raw.data[s])?raw.data[s]:((raw.schemaVersion<3&&(s==='promoCustomers'||s==='promoBrands'))||(raw.schemaVersion<4&&(s==='promoDistributors'||s==='promoProducts'))||(raw.schemaVersion===1&&(s==='promoEntries'||s==='promoRedemptions'))||(raw.schemaVersion<5&&['sales','saleItems','salePayments','stockMovements'].includes(s))||(raw.schemaVersion<6&&['purchases','purchaseItems'].includes(s))||(raw.schemaVersion<7&&['salesReturns','salesReturnItems'].includes(s))||(raw.schemaVersion<8&&['purchaseReturns','purchaseReturnItems'].includes(s))||(raw.schemaVersion<9&&s==='supplierCreditApplications')||(raw.schemaVersion<10&&s==='supplierCreditSettlements')?[]:null);if(!Array.isArray(d[s]))throw Error(`Data ${s} tidak valid`);}if(raw.schemaVersion<9){const previous=new Map();for(const r of d.purchaseReturns.slice().sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.createdAt).localeCompare(String(b.createdAt)))){const old=previous.get(r.invoiceId)||0,current=Number(r.supplierCredit||0);r.supplierCreditAdded=Math.max(0,current-old);previous.set(r.invoiceId,Math.max(old,current));}}const ids={};for(const s of STORES){ids[s]=new Set();for(const x of d[s]){if(!x||typeof x.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(x.id)||ids[s].has(x.id))throw Error(`ID ${s} tidak valid atau ganda`);ids[s].add(x.id);}}for(const i of d.invoices){if(!ids.suppliers.has(i.supplierId)||!Number.isSafeInteger(i.total)||i.total<=0||!Number.isSafeInteger(i.paidAmount)||i.paidAmount<0||i.paidAmount>i.total||!Number.isSafeInteger(Number(i.returnedAmount||0))||Number(i.returnedAmount||0)<0||Number(i.returnedAmount||0)>i.total)throw Error('Data faktur tidak konsisten');}for(const p of d.invoicePayments){if(!ids.invoices.has(p.invoiceId)||!Number.isSafeInteger(p.amount)||p.amount<=0)throw Error('Riwayat pembayaran tidak valid');}for(const c of d.cashflows){if(!Number.isSafeInteger(c.amount)||c.amount<=0)throw Error('Arus kas tidak valid');}
for(const p of d.promoEntries){
 if(typeof p.shop!=='string'||!p.shop.trim()||typeof p.brand!=='string'||!p.brand.trim())throw Error('Asal toko atau merek hadiah promo tidak valid');
 if(typeof p.collectionDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.collectionDate)||!Number.isFinite(Date.parse(p.collectionDate+'T00:00:00Z'))||new Date(p.collectionDate+'T00:00:00Z').toISOString().slice(0,10)!==p.collectionDate)throw Error('Tanggal hadiah promo di backup tidak valid');
 if((p.customerStatus!==undefined&&!['Belum Tukar','Sudah Tukar'].includes(p.customerStatus))||!Number.isSafeInteger(p.cashAmount)||p.cashAmount<0||!Number.isSafeInteger(p.redeemedCash||0)||(p.redeemedCash||0)<0||(p.redeemedCash||0)>p.cashAmount)throw Error('Nominal hadiah promo di backup tidak valid');
 for(const key of ['items','redeemedItems']){
  if(p[key]!==undefined&&!Array.isArray(p[key]))throw Error('Daftar barang promo di backup tidak valid');
  for(const x of p[key]||[])if(!x||typeof x.name!=='string'||!x.name.trim()||(x.unit!==undefined&&(typeof x.unit!=='string'||!x.unit.trim()))||!Number.isSafeInteger(x.quantity)||x.quantity<=0)throw Error('Jumlah barang promo di backup tidak valid');
 }
 const totals=new Map();for(const x of p.items||[]){const k=String(x.name).toLowerCase()+'::'+String(x.unit||'pcs').toLowerCase();totals.set(k,(totals.get(k)||0)+x.quantity);}
 const done=new Map();for(const x of p.redeemedItems||[]){const k=String(x.name).toLowerCase()+'::'+String(x.unit||'pcs').toLowerCase();done.set(k,(done.get(k)||0)+x.quantity);}
 for(const [name,q] of done)if(q>(totals.get(name)||0))throw Error('Jumlah barang yang sudah ditukar melebihi hadiah asal: '+name);
}
for(const r of d.promoRedemptions){
 if(typeof r.distributor!=='string'||!r.distributor.trim()||typeof r.redemptionDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.redemptionDate)||!Number.isFinite(Date.parse(r.redemptionDate+'T00:00:00Z'))||new Date(r.redemptionDate+'T00:00:00Z').toISOString().slice(0,10)!==r.redemptionDate)throw Error('Tanggal atau distributor riwayat promo di backup tidak valid');
 if(!Number.isSafeInteger(r.cashHanded)||r.cashHanded<0||!Number.isSafeInteger(r.cashReplacement)||r.cashReplacement<0)throw Error('Nominal riwayat promo di backup tidak valid');
 const validateRewardList=(items,label)=>{
  if(items!==undefined&&!Array.isArray(items))throw Error(label+' tidak valid');
  for(const x of items||[])if(!x||typeof x.name!=='string'||!x.name.trim()||(x.unit!==undefined&&(typeof x.unit!=='string'||!x.unit.trim()))||!Number.isSafeInteger(x.quantity)||x.quantity<=0)throw Error(label+' tidak valid');
 };
 validateRewardList(r.itemsHanded,'Barang hadiah yang diserahkan');
 validateRewardList(r.replacementItems,'Barang pengganti riwayat promo');
 if(r.allocations!==undefined&&!Array.isArray(r.allocations))throw Error('Rincian alokasi penukaran promo tidak valid');
 for(const a of r.allocations||[]){
  if(!ids.promoEntries.has(a.entryId)||!Number.isSafeInteger(a.cashHanded)||a.cashHanded<0||!Number.isSafeInteger(a.cashReplacement)||a.cashReplacement<0)throw Error('Asal atau nominal alokasi penukaran promo tidak valid');
  validateRewardList(a.itemsHanded,'Barang yang diserahkan per toko');
  validateRewardList(a.replacementItems,'Barang pengganti per toko');
 }
 if(r.entryId!==undefined&&!ids.promoEntries.has(r.entryId))throw Error('Asal riwayat penukaran promo tidak ditemukan');
}
for(const s of ['promoCustomers','promoBrands','promoDistributors','promoProducts'])for(const x of d[s])if(typeof x.name!=='string'||!x.name.trim())throw Error('Database master '+s+' tidak valid');
for(const p of d.promoProducts)if(typeof p.distributorId!=='string'||(!ids.promoDistributors.has(p.distributorId)&&!ids.suppliers.has(p.distributorId)))throw Error('Relasi produk dan distributor pada backup tidak valid');
for(const e of d.promoEntries){if(e.distributorId&&!ids.promoDistributors.has(e.distributorId)&&!ids.suppliers.has(e.distributorId))throw Error('Distributor hadiah promo tidak ditemukan');if(e.productId&&!ids.promoProducts.has(e.productId))throw Error('Produk hadiah promo tidak ditemukan');if(e.productId&&e.distributorId&&d.promoProducts.find(p=>p.id===e.productId)?.distributorId!==e.distributorId)throw Error('Produk tidak sesuai dengan distributor pada hadiah promo');}

for(const p of d.promoProducts){
 if(p.stock!==undefined&&(!Number.isSafeInteger(p.stock)||p.stock<0))throw Error('Stok produk pada backup tidak valid');
 if(p.costPrice!==undefined&&(!Number.isSafeInteger(p.costPrice)||p.costPrice<0))throw Error('Harga modal produk pada backup tidak valid');
 if(p.sellPrice!==undefined&&(!Number.isSafeInteger(p.sellPrice)||p.sellPrice<0))throw Error('Harga jual produk pada backup tidak valid');
}
for(const s of d.sales){
 if(typeof s.saleNumber!=='string'||!s.saleNumber.trim()||!ids.promoCustomers.has(s.customerId)||!Number.isSafeInteger(s.total)||s.total<=0||!Number.isSafeInteger(s.paidAmount)||s.paidAmount<0||s.paidAmount>s.total||typeof s.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s.date)||!Number.isFinite(Date.parse(s.date+'T00:00:00Z'))||new Date(s.date+'T00:00:00Z').toISOString().slice(0,10)!==s.date)throw Error('Data penjualan pada backup tidak valid');
 if(s.balance!==undefined&&(!Number.isSafeInteger(s.balance)||s.balance!==s.total-s.paidAmount-Number(s.returnedAmount||0)+Number(s.refundedAmount||0)))throw Error('Saldo piutang penjualan pada backup tidak konsisten');
 if(s.profit!==undefined&&(!Number.isSafeInteger(s.costTotal)||s.profit!==s.total-Number(s.returnedAmount||0)-(s.costTotal-Number(s.returnedCostTotal||0))))throw Error('Perhitungan laba penjualan pada backup tidak konsisten');
}
const saleItemTotals=new Map(),salePaymentTotals=new Map();
for(const i of d.saleItems){
 if(!ids.sales.has(i.saleId)||!ids.promoProducts.has(i.productId)||!Number.isSafeInteger(i.quantity)||i.quantity<=0||!Number.isSafeInteger(i.unitPrice)||i.unitPrice<0||!Number.isSafeInteger(i.lineTotal)||i.lineTotal<0||(i.lineCost!==undefined&&(!Number.isSafeInteger(i.lineCost)||i.lineCost<0)))throw Error('Rincian penjualan pada backup tidak valid');
 const t=saleItemTotals.get(i.saleId)||{total:0,cost:0};t.total+=i.lineTotal;t.cost+=Number(i.lineCost||0);saleItemTotals.set(i.saleId,t);
}
for(const s of d.sales){const t=saleItemTotals.get(s.id);if(t&&(t.total!==s.total||(s.costTotal!==undefined&&t.cost!==s.costTotal)))throw Error('Total nota tidak sesuai dengan rincian penjualan pada backup');}
for(const p of d.salePayments){
 if(!ids.sales.has(p.saleId)||!Number.isSafeInteger(p.amount)||p.amount<=0)throw Error('Pembayaran penjualan pada backup tidak valid');
 salePaymentTotals.set(p.saleId,(salePaymentTotals.get(p.saleId)||0)+p.amount);
}
for(const s of d.sales){const paid=salePaymentTotals.get(s.id)||0;if(d.salePayments.some(p=>p.saleId===s.id)&&paid!==s.paidAmount)throw Error('Akumulasi pembayaran tidak sesuai dengan saldo penjualan pada backup');}
for(const m of d.stockMovements){
 if(!ids.promoProducts.has(m.productId)||!Number.isSafeInteger(m.quantity)||m.quantity===0||!['sale','purchase','adjustment','return','purchase_return'].includes(m.type)||(m.date!==undefined&&(!/^\d{4}-\d{2}-\d{2}$/.test(m.date)||!Number.isFinite(Date.parse(m.date+'T00:00:00Z'))||new Date(m.date+'T00:00:00Z').toISOString().slice(0,10)!==m.date)))throw Error('Mutasi stok pada backup tidak valid');
}
const purchaseItemTotals=new Map();
for(const p of d.purchases){if(typeof p.purchaseNumber!=='string'||!p.purchaseNumber.trim())throw Error('Nomor pembelian pada backup tidak valid');if(!ids.suppliers.has(p.supplierId))throw Error('Supplier pembelian pada backup tidak ditemukan: '+String(p.supplierId));if(!Number.isSafeInteger(p.total)||p.total<=0)throw Error('Total pembelian pada backup tidak valid');if(typeof p.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||!Number.isFinite(Date.parse(p.date+'T00:00:00Z'))||new Date(p.date+'T00:00:00Z').toISOString().slice(0,10)!==p.date)throw Error('Tanggal pembelian pada backup tidak valid: '+String(p.date));}
for(const i of d.purchaseItems){if(!ids.purchases.has(i.purchaseId)||!ids.promoProducts.has(i.productId)||!Number.isSafeInteger(i.quantity)||i.quantity<=0||!Number.isSafeInteger(i.unitCost)||i.unitCost<0||!Number.isSafeInteger(i.lineTotal)||i.lineTotal<0)throw Error('Rincian pembelian pada backup tidak valid');purchaseItemTotals.set(i.purchaseId,(purchaseItemTotals.get(i.purchaseId)||0)+i.lineTotal);}
for(const p of d.purchases){const total=purchaseItemTotals.get(p.id);if(total!==undefined&&total!==p.total)throw Error('Total pembelian tidak sesuai dengan rincian barang pada backup');}
for(const st of d.supplierCreditSettlements){if(!ids.purchaseReturns.has(st.purchaseReturnId)||!ids.invoices.has(st.invoiceId)||!ids.suppliers.has(st.supplierId)||!ids.cashflows.has(st.cashflowId)||!Number.isSafeInteger(st.amount)||st.amount<=0||typeof st.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(st.date))throw Error('Pengembalian uang supplier pada backup tidak valid');const ret=d.purchaseReturns.find(x=>x.id===st.purchaseReturnId),invoice=d.invoices.find(x=>x.id===st.invoiceId),cash=d.cashflows.find(x=>x.id===st.cashflowId);if(ret.invoiceId!==st.invoiceId||ret.supplierId!==st.supplierId||invoice.supplierId!==st.supplierId||cash.type!=='income'||cash.amount!==st.amount||cash.referenceType!=='supplier_credit_settlement'||cash.referenceId!==st.id)throw Error('Hubungan pengembalian uang supplier tidak konsisten');}
for(const a of d.supplierCreditApplications){if(!ids.purchaseReturns.has(a.purchaseReturnId)||!ids.invoices.has(a.targetInvoiceId)||!ids.suppliers.has(a.supplierId)||!Number.isSafeInteger(a.amount)||a.amount<=0||!Number.isSafeInteger(Number(a.reversedAmount||0))||Number(a.reversedAmount||0)<0||Number(a.reversedAmount||0)>a.amount||typeof a.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(a.date))throw Error('Penggunaan kredit supplier pada backup tidak valid');const ret=d.purchaseReturns.find(x=>x.id===a.purchaseReturnId),target=d.invoices.find(x=>x.id===a.targetInvoiceId);if(ret.supplierId!==a.supplierId||target.supplierId!==a.supplierId)throw Error('Kredit supplier tidak boleh digunakan lintas supplier');}
for(const r of d.purchaseReturns){const allocated=d.supplierCreditApplications.filter(a=>a.purchaseReturnId===r.id).reduce((n,a)=>n+Math.max(0,a.amount-Number(a.reversedAmount||0)),0)+d.supplierCreditSettlements.filter(a=>a.purchaseReturnId===r.id).reduce((n,a)=>n+a.amount,0);if(allocated>Number(r.supplierCreditAdded||0))throw Error('Penggunaan kredit melebihi saldo retur supplier');}
for(const inv of d.invoices){const applied=d.supplierCreditApplications.filter(a=>a.targetInvoiceId===inv.id).reduce((n,a)=>n+Math.max(0,a.amount-Number(a.reversedAmount||0)),0);if(Number(inv.creditApplied||0)!==applied)throw Error('Akumulasi penggunaan kredit supplier tidak konsisten');if(applied>Math.max(0,Number(inv.total)-Number(inv.returnedAmount||0)-Number(inv.paidAmount||0)))throw Error('Penggunaan kredit melebihi sisa tagihan supplier');}
for(const r of d.purchaseReturns){if(!ids.purchases.has(r.purchaseId)||!ids.suppliers.has(r.supplierId)||typeof r.returnNumber!=='string'||!r.returnNumber.trim()||!Number.isSafeInteger(r.total)||r.total<0||!Number.isSafeInteger(Number(r.supplierCreditAdded||0))||Number(r.supplierCreditAdded||0)<0||typeof r.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!Number.isFinite(Date.parse(r.date+'T00:00:00Z'))||new Date(r.date+'T00:00:00Z').toISOString().slice(0,10)!==r.date)throw Error('Data retur pembelian pada backup tidak valid');}
const returnedPurchaseQty=new Map();
for(const i of d.purchaseReturnItems){const ret=d.purchaseReturns.find(r=>r.id===i.returnId),item=d.purchaseItems.find(x=>x.id===i.purchaseItemId);if(!ret||!item||ret.purchaseId!==item.purchaseId||item.productId!==i.productId||!ids.promoProducts.has(i.productId)||!Number.isSafeInteger(i.quantity)||i.quantity<=0||!Number.isSafeInteger(i.lineTotal)||i.lineTotal!==i.quantity*Number(i.unitCost))throw Error('Rincian retur pembelian pada backup tidak valid');returnedPurchaseQty.set(i.purchaseItemId,(returnedPurchaseQty.get(i.purchaseItemId)||0)+i.quantity);}
for(const [itemId,qty] of returnedPurchaseQty){const item=d.purchaseItems.find(x=>x.id===itemId);if(qty>item.quantity)throw Error('Jumlah retur pembelian melebihi jumlah barang pada nota');}
for(const r of d.purchaseReturns){const total=d.purchaseReturnItems.filter(i=>i.returnId===r.id).reduce((n,i)=>n+i.lineTotal,0);if(total!==r.total)throw Error('Total retur pembelian tidak sesuai rincian');}
for(const p of d.purchases){const returned=d.purchaseReturns.filter(r=>r.purchaseId===p.id).reduce((n,r)=>n+r.total,0);if(Number(p.returnedAmount||0)!==returned)throw Error('Akumulasi retur pembelian tidak konsisten');}
for(const inv of d.invoices){const sourceReturns=d.purchaseReturns.filter(r=>r.invoiceId===inv.id),returned=sourceReturns.reduce((n,r)=>n+r.total,0),grossCredit=Math.max(0,Number(inv.paidAmount||0)+Number(inv.creditApplied||0)-(Number(inv.total||0)-returned)),allocated=sourceReturns.reduce((n,r)=>n+d.supplierCreditApplications.filter(a=>a.purchaseReturnId===r.id).reduce((m,a)=>m+Math.max(0,a.amount-Number(a.reversedAmount||0)),0)+d.supplierCreditSettlements.filter(a=>a.purchaseReturnId===r.id).reduce((m,a)=>m+a.amount,0),0),applied=d.supplierCreditApplications.filter(a=>a.targetInvoiceId===inv.id).reduce((n,a)=>n+Math.max(0,a.amount-Number(a.reversedAmount||0)),0);if(Number(inv.returnedAmount||0)!==returned)throw Error('Akumulasi retur tagihan supplier tidak konsisten');if(Number(inv.supplierCredit||0)!==Math.max(0,grossCredit-allocated))throw Error('Kredit supplier setelah penggunaan tidak konsisten');if(Number(inv.creditApplied||0)!==applied)throw Error('Akumulasi kredit yang digunakan tidak konsisten');}

for(const r of d.salesReturns){if(!ids.sales.has(r.saleId)||typeof r.returnNumber!=='string'||!r.returnNumber.trim()||!Number.isSafeInteger(r.total)||r.total<=0||!Number.isSafeInteger(r.refundAmount)||r.refundAmount<0||r.refundAmount>r.total||typeof r.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!Number.isFinite(Date.parse(r.date+'T00:00:00Z'))||new Date(r.date+'T00:00:00Z').toISOString().slice(0,10)!==r.date)throw Error('Data retur penjualan pada backup tidak valid');}
const returnedQuantityBySaleItem=new Map();
for(const i of d.salesReturnItems){
 const ret=d.salesReturns.find(r=>r.id===i.returnId),saleItem=d.saleItems.find(x=>x.id===i.saleItemId);
 if(!ret||!saleItem||ret.saleId!==saleItem.saleId||saleItem.productId!==i.productId||!ids.promoProducts.has(i.productId)||!Number.isSafeInteger(i.quantity)||i.quantity<=0||!Number.isSafeInteger(i.lineTotal)||i.lineTotal!==i.quantity*Number(i.unitPrice)||!Number.isSafeInteger(i.lineCost)||i.lineCost!==i.quantity*Number(i.costPrice))throw Error('Rincian retur penjualan pada backup tidak valid');
 returnedQuantityBySaleItem.set(i.saleItemId,(returnedQuantityBySaleItem.get(i.saleItemId)||0)+i.quantity);
}
for(const [saleItemId,quantity] of returnedQuantityBySaleItem){const saleItem=d.saleItems.find(x=>x.id===saleItemId);if(quantity>saleItem.quantity)throw Error('Jumlah retur melebihi jumlah barang pada nota');}
for(const r of d.salesReturns){const total=d.salesReturnItems.filter(i=>i.returnId===r.id).reduce((n,i)=>n+i.lineTotal,0);if(total!==r.total)throw Error('Total retur tidak sesuai dengan rincian barang pada backup');}
for(const s of d.sales){const returns=d.salesReturns.filter(r=>r.saleId===s.id),returned=returns.reduce((n,r)=>n+r.total,0),refunded=returns.reduce((n,r)=>n+r.refundAmount,0);if(s.returnedAmount!==undefined&&s.returnedAmount!==returned)throw Error('Akumulasi retur penjualan tidak konsisten');if(s.refundedAmount!==undefined&&s.refundedAmount!==refunded)throw Error('Akumulasi pengembalian dana tidak konsisten');if(s.balance!==undefined&&s.balance!==s.total-returned-s.paidAmount+refunded)throw Error('Saldo piutang setelah retur tidak konsisten');}

return d;}
export async function restoreBackupPayload(raw){const data=validateBackupPayload(raw);await db.replaceAllAtomic(data);}
