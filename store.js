import * as db from './storage-idb.js';
const id=()=>crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2);
const today=()=>{
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const part=type=>parts.find(item=>item.type===type)?.value||'';
  return `${part('year')}-${part('month')}-${part('day')}`;
};
export const money=n=>new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(Number(n)||0);
export const dateNow=today;
function validIsoDate(value){
 const v=String(value||'');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
 const d=new Date(v+'T00:00:00Z');
 return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===v;
}
async function migrateDistributorMaster(){
 const data=await db.snapshot();
 const legacy=Array.isArray(data.promoDistributors)?data.promoDistributors:[];
 if(!legacy.length)return;
 const suppliers=[...data.suppliers],byName=new Map(suppliers.map(x=>[String(x.name||'').trim().toLocaleLowerCase('id-ID'),x]));
 const idMap=new Map(),writes=[];
 for(const old of legacy){
  const key=String(old.name||'').trim().toLocaleLowerCase('id-ID');
  if(!key)continue;
  let current=byName.get(key);
  if(!current){
   current={id:old.id,name:String(old.name).trim(),phone:old.phone||'',notes:old.notes||'',createdAt:old.createdAt||new Date().toISOString()};
   suppliers.push(current);byName.set(key,current);writes.push({store:'suppliers',row:current});
  }
  idMap.set(old.id,current);
 }
 for(const p of data.promoProducts){
  const target=idMap.get(p.distributorId)||byName.get(String(p.distributorName||'').trim().toLocaleLowerCase('id-ID'));
  if(target&&(p.distributorId!==target.id||p.distributorName!==target.name))writes.push({store:'promoProducts',row:{...p,distributorId:target.id,distributorName:target.name}});
 }
 for(const e of data.promoEntries){
  const target=idMap.get(e.distributorId)||byName.get(String(e.distributor||'').trim().toLocaleLowerCase('id-ID'));
  if(target&&(e.distributorId!==target.id||e.distributor!==target.name))writes.push({store:'promoEntries',row:{...e,distributorId:target.id,distributor:target.name}});
 }
 for(const r of data.promoRedemptions){
  const target=idMap.get(r.distributorId)||byName.get(String(r.distributor||'').trim().toLocaleLowerCase('id-ID'));
  if(target&&(r.distributorId!==target.id||r.distributor!==target.name))writes.push({store:'promoRedemptions',row:{...r,distributorId:target.id,distributor:target.name}});
 }
 if(writes.length)await db.putManyAtomic(writes);
}
export async function init(){
 const m=await db.all('meta');
 if(!m.some(x=>x.key==='businessName'))await db.put('meta',{id:'profile',key:'businessName',value:'BERKAH SAMOEDRA ALAM'});
 await migrateDistributorMaster();
 const oldPromo=await db.all('promoEntries');
 for(const entry of oldPromo){
  await ensurePromoMaster('promoCustomers',entry.shop);
  await ensurePromoMaster('promoBrands',entry.brand,{distributor:entry.distributor||''});
  const distributorName=String(entry.distributor||'').trim();
  let distributor=null;
  if(distributorName) distributor=await ensurePromoDistributor(distributorName);
  const productName=String(entry.product||entry.brand||'').trim();
  if(productName) {
   const product=await ensurePromoProduct(productName,distributor?.id||'');
   if(!entry.productId||!entry.distributorId) await db.put('promoEntries',{...entry,product:product.name,productId:product.id,distributorId:distributor?.id||null,distributor:distributor?.name||distributorName});
  }
 }
}
export const listSuppliers=()=>db.all('suppliers');export const listInvoices=()=>db.all('invoices');export const listPayments=()=>db.all('invoicePayments');export const listCashflows=()=>db.all('cashflows');
export function addSupplier(name,phone='',notes=''){
 return withSaleMutationLock(async()=>{
  name=String(name||'').trim();if(!name)throw Error('Nama supplier wajib diisi');
  if(name.length>120)throw Error('Nama maksimal 120 karakter');
  const old=(await listSuppliers()).find(s=>String(s.name||'').trim().toLocaleLowerCase('id-ID')===name.toLocaleLowerCase('id-ID'));
  if(old)throw Error('Supplier sudah terdaftar');
  const row={id:id(),name,phone:String(phone||'').trim(),notes:String(notes||'').trim(),createdAt:new Date().toISOString()};
  await db.put('suppliers',row);return row;
 });
}
export function updateSupplier(supplierId,values){
 return withSaleMutationLock(async()=>{
  const old=(await listSuppliers()).find(x=>x.id===supplierId);if(!old)throw Error('Supplier tidak ditemukan');
  const name=String(values.name||'').trim();if(!name)throw Error('Nama supplier wajib diisi');if(name.length>120)throw Error('Nama maksimal 120 karakter');
  if((await listSuppliers()).some(x=>x.id!==supplierId&&String(x.name||'').trim().toLocaleLowerCase('id-ID')===name.toLocaleLowerCase('id-ID')))throw Error('Nama supplier sudah digunakan');
  const row={...old,name,phone:String(values.phone??old.phone??'').trim(),notes:String(values.notes??old.notes??'').trim()};
  const products=await listProducts(),writes=products.filter(x=>x.distributorId===supplierId).map(x=>({store:'promoProducts',row:{...x,distributorName:name,updatedAt:new Date().toISOString()}}));
  await db.putManyAtomic([{store:'suppliers',row},...writes]);
  return row;
 });
}
export function addInvoice(v){return withSaleMutationLock(async()=>{const suppliers=await listSuppliers();if(!suppliers.some(s=>s.id===v.supplierId))throw Error('Pilih supplier');if(!validIsoDate(v.issueDate)||!validIsoDate(v.dueDate))throw Error('Tanggal faktur atau jatuh tempo tidak valid');if(v.dueDate<v.issueDate)throw Error('Tanggal jatuh tempo tidak boleh sebelum tanggal faktur');const rawNum=String(v.invoiceNumber||'').trim();const number=rawNum||`TAG-${Date.now().toString(36).toUpperCase()}`;if(rawNum&&(await listInvoices()).some(x=>x.supplierId===v.supplierId&&String(x.invoiceNumber||'').toLowerCase()===number.toLowerCase()))throw Error('Nomor faktur sudah ada untuk supplier ini');const total=Number(v.total);if(!Number.isSafeInteger(total)||total<=0||total>100000000000)throw Error('Nominal faktur tidak valid');const row={id:id(),supplierId:v.supplierId,invoiceNumber:number,issueDate:v.issueDate,dueDate:v.dueDate,total,paidAmount:0,status:'unpaid',notes:String(v.notes||'').trim(),receiptPhoto:String(v.receiptPhoto||''),createdAt:new Date().toISOString()};await db.put('invoices',row);return row;});}
async function addPaymentUnlocked(invoiceId,amount,date=today(),note=''){
 const n=Number(amount);
 if(!Number.isSafeInteger(n)||n<=0)throw Error('Nominal pembayaran tidak valid');if(!validIsoDate(date))throw Error('Tanggal pembayaran tidak valid');
 const p={id:id(),invoiceId,amount:n,paymentDate:date,note,createdAt:new Date().toISOString(),voided:false};
 const c={id:id(),type:'expense',category:'Pembayaran supplier',description:'Pembayaran faktur',amount:n,date,referenceType:'invoice_payment',referenceId:p.id};
 p.cashflowId=c.id;
 const database=await db.openDB();
 if(!database){
  const inv=(await listInvoices()).find(x=>x.id===invoiceId);
  if(!inv)throw Error('Faktur tidak ditemukan');
  if(n>inv.total-Number(inv.returnedAmount||0)-inv.paidAmount-Number(inv.creditApplied||0))throw Error('Pembayaran melebihi sisa tagihan setelah retur');
  c.description=`Pembayaran ${inv.invoiceNumber}`;
  const next={...inv,paidAmount:inv.paidAmount+n,status:inv.paidAmount+n+Number(inv.creditApplied||0)>=inv.total-Number(inv.returnedAmount||0)?'paid':'partial'};
  await db.putManyAtomic([{store:'invoices',row:next},{store:'invoicePayments',row:p},{store:'cashflows',row:c}]);
  return p;
 }
 return new Promise((resolve,reject)=>{
  try{
   const tx=database.transaction(['invoices','invoicePayments','cashflows'],'readwrite');
   const request=tx.objectStore('invoices').get(invoiceId);
   request.onsuccess=()=>{
    const inv=request.result;
    if(!inv){try{tx.abort();}catch(_){}reject(Error('Faktur tidak ditemukan'));return;}
    if(n>inv.total-Number(inv.returnedAmount||0)-inv.paidAmount-Number(inv.creditApplied||0)){try{tx.abort();}catch(_){}reject(Error('Pembayaran melebihi sisa tagihan setelah retur'));return;}
    c.description=`Pembayaran ${inv.invoiceNumber}`;
    const paid=inv.paidAmount+n;
    tx.objectStore('invoices').put({...inv,paidAmount:paid,status:paid+Number(inv.creditApplied||0)>=inv.total-Number(inv.returnedAmount||0)?'paid':'partial'});
    tx.objectStore('invoicePayments').put(p);
    tx.objectStore('cashflows').put(c);
   };
   request.onerror=()=>{try{tx.abort();}catch(_){}reject(request.error||Error('Gagal membaca faktur'));};
   tx.oncomplete=()=>resolve(p);
   tx.onerror=()=>reject(tx.error||Error('Transaksi pembayaran gagal.'));
   tx.onabort=()=>reject(tx.error||Error('Transaksi pembayaran dibatalkan.'));
  }catch(err){reject(err);}
 });
}
function withPaymentMutationLock(task){
 return withSaleMutationLock(task);
}
export function addPayment(invoiceId,amount,date=today(),note=''){
 return withPaymentMutationLock(()=>addPaymentUnlocked(invoiceId,amount,date,note));
}
export async function addCashflow(type,category,description,amount,date=today()){const n=Number(amount),kind=String(type||'');if(!['income','expense'].includes(kind))throw Error('Jenis arus kas tidak valid');if(!validIsoDate(date))throw Error('Tanggal arus kas tidak valid');if(!String(category||'').trim())throw Error('Kategori arus kas wajib diisi');if(!String(description||'').trim())throw Error('Keterangan arus kas wajib diisi');if(!Number.isSafeInteger(n)||n<=0)throw Error('Nominal tidak valid');const row={id:id(),type:kind,category:String(category).trim(),description:String(description).trim(),amount:n,date,referenceType:'manual',referenceId:null};await db.put('cashflows',row);return row;}
export function removeSupplier(sid){
 return withSaleMutationLock(async()=>{
  if((await listInvoices()).some(i=>i.supplierId===sid))throw Error('Supplier masih memiliki faktur dan tidak dapat dihapus');
  const [products,entries,redemptions]=await Promise.all([listPromoProducts(),listPromoEntries(),listPromoRedemptions()]);
  if(products.some(p=>p.distributorId===sid)||entries.some(e=>e.distributorId===sid)||redemptions.some(r=>r.distributorId===sid))throw Error('Supplier masih terhubung dengan produk atau riwayat Promo Claim dan tidak dapat dihapus');
  await db.remove('suppliers',sid);
 });
}
export function updateInvoice(iid,v){
 return withSaleMutationLock(async()=>{
  const old=(await listInvoices()).find(x=>x.id===iid);if(!old)throw Error('Faktur tidak ditemukan');
  const [payments,purchases,returns,applications,settlements]=await Promise.all([listPayments(),listPurchases(),listPurchaseReturns(),listSupplierCreditApplications(),listSupplierCreditSettlements()]);
  if(payments.some(p=>p.invoiceId===iid)||purchases.some(p=>p.invoiceId===iid)||returns.some(r=>r.invoiceId===iid)||applications.some(a=>a.targetInvoiceId===iid)||settlements.some(x=>x.invoiceId===iid))throw Error('Tagihan yang sudah memiliki riwayat pembayaran, pembelian, retur, atau kredit supplier tidak dapat diedit agar catatan keuangan tetap utuh');
  const suppliers=await listSuppliers();if(!suppliers.some(s=>s.id===v.supplierId))throw Error('Pilih supplier');
  if(!validIsoDate(v.issueDate)||!validIsoDate(v.dueDate))throw Error('Tanggal faktur atau jatuh tempo tidak valid');
  if(v.dueDate<v.issueDate)throw Error('Tanggal jatuh tempo tidak boleh sebelum tanggal faktur');
  const number=String(v.invoiceNumber||'').trim();if(!number)throw Error('Nomor tagihan wajib diisi');
  if((await listInvoices()).some(x=>x.id!==iid&&x.supplierId===v.supplierId&&String(x.invoiceNumber||'').toLowerCase()===number.toLowerCase()))throw Error('Nomor faktur sudah ada untuk supplier ini');
  const total=Number(v.total);if(!Number.isSafeInteger(total)||total<=0||total>100000000000)throw Error('Nominal faktur tidak valid');
  const row={...old,supplierId:v.supplierId,invoiceNumber:number,issueDate:v.issueDate,dueDate:v.dueDate,total,notes:String(v.notes||'').trim(),receiptPhoto:v.receiptPhoto===undefined?String(old.receiptPhoto||''):String(v.receiptPhoto||''),updatedAt:new Date().toISOString()};
  await db.put('invoices',row);return row;
 });
}
export function removeInvoice(iid){
 return withSaleMutationLock(async()=>{
  const [payments,purchases,returns,applications,settlements]=await Promise.all([listPayments(),listPurchases(),listPurchaseReturns(),listSupplierCreditApplications(),listSupplierCreditSettlements()]);
  if(payments.some(p=>p.invoiceId===iid))throw Error('Faktur memiliki riwayat pembayaran, termasuk yang dibatalkan, sehingga tidak dapat dihapus agar jejak transaksi tetap utuh');
  if(purchases.some(p=>p.invoiceId===iid)||returns.some(r=>r.invoiceId===iid))throw Error('Faktur sudah terhubung dengan transaksi pembelian atau retur dan tidak dapat dihapus');
  if(applications.some(a=>a.targetInvoiceId===iid)||settlements.some(x=>x.invoiceId===iid))throw Error('Faktur memiliki riwayat kredit supplier dan tidak dapat dihapus');
  await db.remove('invoices',iid);
 });
}
export async function profile(){return (await db.all('meta')).find(x=>x.key==='businessName')?.value||'BERKAH SAMOEDRA ALAM';}
export async function saveProfile(name){if(!name.trim())throw Error('Nama usaha wajib diisi');await db.put('meta',{id:'profile',key:'businessName',value:name.trim()});}
const DEFAULT_OPERATIONAL_COSTS={monthlyTotal:11240000,workingDays:26,netProfitTarget:15000000};
export async function getOperationalCosts(){
 const row=(await db.all('meta')).find(x=>x.key==='operationalCosts');
 if(!row){
  await db.put('meta',{id:'operationalCosts',key:'operationalCosts',value:{...DEFAULT_OPERATIONAL_COSTS,createdAt:new Date().toISOString()}});
  return {...DEFAULT_OPERATIONAL_COSTS};
 }
 const value=row.value&&typeof row.value==='object'?row.value:{};
 return {...DEFAULT_OPERATIONAL_COSTS,...value};
}
export async function saveOperationalCosts(values){
 const monthlyTotal=Number(values?.monthlyTotal),workingDays=Number(values?.workingDays),netProfitTarget=Number(values?.netProfitTarget);
 if(!Number.isSafeInteger(monthlyTotal)||monthlyTotal<0)throw Error('Total biaya bulanan tidak valid');
 if(!Number.isInteger(workingDays)||workingDays<1||workingDays>31)throw Error('Hari operasional harus 1–31');
 if(!Number.isSafeInteger(netProfitTarget)||netProfitTarget<0)throw Error('Target laba bersih tidak valid');
 const row={id:'operationalCosts',key:'operationalCosts',value:{monthlyTotal,workingDays,netProfitTarget,updatedAt:new Date().toISOString()}};
 await db.put('meta',row);
 return row.value;
}
export async function importData(data){return db.replaceAllAtomic(data);}

export async function listRecipients(){const row=(await db.all('meta')).find(x=>x.key==='reminderRecipients');return Array.isArray(row?.value)?row.value:[];}
function normalizeRecipientPhone(raw){
  let digits=String(raw||'').replace(/\D/g,'');
  if(digits.startsWith('0'))digits='62'+digits.slice(1);
  else if(digits.startsWith('8'))digits='62'+digits;
  if(digits.length<10||digits.length>15)throw Error('Nomor WhatsApp tidak valid. Periksa kembali kode negara dan jumlah digit.');
  return digits;
}
export async function addRecipient(name,phone){
  name=String(name||'').trim();
  if(!name)throw Error('Nama penerima wajib diisi');
  phone=normalizeRecipientPhone(phone);
  const list=await listRecipients();
  if(list.some(r=>normalizeRecipientPhone(r.phone)===phone))throw Error('Nomor WhatsApp sudah terdaftar');
  list.push({id:id(),name,phone});
  await db.put('meta',{id:'reminderRecipients',key:'reminderRecipients',value:list});
  return list;
}
export async function removeRecipient(rid){const list=(await listRecipients()).filter(x=>x.id!==rid);await db.put('meta',{id:'reminderRecipients',key:'reminderRecipients',value:list});return list;}

export async function getReminderConfig(){
  const row=(await db.all('meta')).find(x=>x.key==='reminderConfig');
  return Object.assign({
    ownerWaPhone:'',
    reminderEnabled:true,
    workerUrl:'',
    syncSecret:''
  }, row?.value||{});
}

export const listPurchases=()=>db.all('purchases');
export const listPurchaseItems=()=>db.all('purchaseItems');
async function createPurchaseUnlocked(values){
 const supplier=(await listSuppliers()).find(x=>x.id===values.supplierId);if(!supplier)throw Error('Pilih supplier');
 const date=values.date||today(),issueDate=values.invoiceDate||date,tempoDays=Number(values.tempoDays??14);if(!validIsoDate(date)||!validIsoDate(issueDate))throw Error('Tanggal pengiriman atau faktur tidak valid');if(!Number.isSafeInteger(tempoDays)||tempoDays<0||tempoDays>3650)throw Error('Tempo pembayaran harus bilangan bulat 0 sampai 3650 hari');const due=new Date(issueDate+'T00:00:00Z');due.setUTCDate(due.getUTCDate()+tempoDays);const dueDate=due.toISOString().slice(0,10);
 if(!Array.isArray(values.items)||!values.items.length)throw Error('Tambahkan minimal satu produk');
 const products=await listProducts(),items=[],writes=[],seen=new Map();let total=0;
 for(const raw of values.items){const product=products.find(x=>x.id===raw.productId&&x.distributorId===supplier.id);if(!product)throw Error('Produk tidak terdaftar pada supplier yang dipilih');const quantity=Number(raw.quantity),unitCost=Number(raw.unitCost);if(!Number.isSafeInteger(quantity)||quantity<=0)throw Error('Jumlah pembelian harus bilangan bulat lebih dari nol');if(!Number.isSafeInteger(unitCost)||unitCost<0)throw Error('Harga modal tidak valid');const lineTotal=quantity*unitCost;if(!Number.isSafeInteger(lineTotal))throw Error('Nilai pembelian terlalu besar');total+=lineTotal;seen.set(product.id,(seen.get(product.id)||0)+quantity);items.push({id:id(),productId:product.id,productName:product.name,quantity,unit:product.unit||'pcs',unitCost,lineTotal});}
 if(!Number.isSafeInteger(total)||total<=0)throw Error('Total pembelian harus lebih dari nol');
 const invoiceNumber=String(values.invoiceNumber||'').trim();if(invoiceNumber&&(await listInvoices()).some(x=>x.supplierId===supplier.id&&String(x.invoiceNumber||'').toLowerCase()===invoiceNumber.toLowerCase()))throw Error('Nomor faktur sudah terdaftar pada supplier ini');
 const purchaseId=id(),purchaseNumber='PO-'+date.replace(/-/g,'')+'-'+purchaseId.slice(0,6).toUpperCase(),invoiceId=id();
 const purchase={id:purchaseId,purchaseNumber,supplierId:supplier.id,supplierName:supplier.name,date,invoiceDate:issueDate,tempoDays,dueDate,total,invoiceNumber,invoiceId,notes:String(values.notes||'').trim(),createdAt:new Date().toISOString()};
 const invoice={id:invoiceId,supplierId:supplier.id,invoiceNumber:invoiceNumber||purchaseNumber,issueDate,dueDate,tempoDays,total,paidAmount:0,status:'unpaid',notes:'Pembelian '+purchaseNumber+(values.notes?' • '+String(values.notes).trim():''),purchaseId,createdAt:new Date().toISOString()};
 writes.push({store:'purchases',row:purchase},{store:'invoices',row:invoice});
 for(const item of items)writes.push({store:'purchaseItems',row:{...item,purchaseId}});
 for(const [productId,quantity] of seen){const product=products.find(x=>x.id===productId),oldStock=Number(product.stock||0),oldCost=Number(product.costPrice||0),addedCost=items.filter(x=>x.productId===productId).reduce((n,x)=>n+x.lineTotal,0),newStock=oldStock+quantity,weightedCost=newStock>0?Math.round((oldStock*oldCost+addedCost)/newStock):oldCost;if(!Number.isSafeInteger(newStock)||!Number.isSafeInteger(weightedCost))throw Error('Perhitungan stok atau modal tidak valid');writes.push({store:'promoProducts',row:{...product,stock:newStock,costPrice:weightedCost,updatedAt:new Date().toISOString()}});writes.push({store:'stockMovements',row:{id:id(),productId,type:'purchase',quantity,date,note:'Pembelian '+purchaseNumber,referenceId:purchaseId,createdAt:new Date().toISOString()}});}
 await db.putManyAtomic(writes);return {purchase,invoice};
}
export function createPurchase(values){return withSaleMutationLock(()=>createPurchaseUnlocked(values));}
export const listPurchaseReturns=()=>db.all('purchaseReturns');
export const listPurchaseReturnItems=()=>db.all('purchaseReturnItems');
async function createPurchaseReturnUnlocked(values){
 const purchase=(await listPurchases()).find(x=>x.id===values.purchaseId);if(!purchase)throw Error('Transaksi pembelian tidak ditemukan');
 const date=values.date||today();if(!validIsoDate(date)||date<purchase.date)throw Error('Tanggal retur pembelian tidak valid');
 if(!Array.isArray(values.items)||!values.items.length)throw Error('Pilih minimal satu barang yang dikembalikan');
 const [allItems,allReturns,allReturnItems,products,invoices,applications]=await Promise.all([listPurchaseItems(),listPurchaseReturns(),listPurchaseReturnItems(),listProducts(),listInvoices(),listSupplierCreditApplications()]);
 const original=allItems.filter(x=>x.purchaseId===purchase.id);if(!original.length)throw Error('Rincian pembelian tidak ditemukan');
 const already=allReturnItems.filter(x=>allReturns.some(r=>r.id===x.returnId&&r.purchaseId===purchase.id));
 const requested=[],stockWrites=[],movementWrites=[],requestedByItem=new Map(),stockDeducted=new Map();let returnTotal=0;
 for(const raw of values.items){
  const item=original.find(x=>x.id===raw.purchaseItemId);if(!item)throw Error('Barang retur tidak cocok dengan transaksi pembelian');
  const returned=already.filter(x=>x.purchaseItemId===item.id).reduce((n,x)=>n+Number(x.quantity||0),0),prior=requestedByItem.get(item.id)||0,quantity=Number(raw.quantity);
  if(!Number.isSafeInteger(quantity)||quantity<=0||quantity+prior>Number(item.quantity)-returned)throw Error('Jumlah retur melebihi sisa barang yang dibeli');
  const lineTotal=quantity*Number(item.unitCost||0);if(!Number.isSafeInteger(lineTotal)||lineTotal<0)throw Error('Nilai retur tidak valid');
  requestedByItem.set(item.id,prior+quantity);returnTotal+=lineTotal;
  requested.push({id:id(),purchaseItemId:item.id,productId:item.productId,productName:item.productName,quantity,unit:item.unit||'pcs',unitCost:item.unitCost,lineTotal});
  const product=products.find(p=>p.id===item.productId);if(!product)throw Error('Produk retur tidak ditemukan di master produk');
  const alreadyDeducted=stockDeducted.get(product.id)||0,next=Number(product.stock||0)-alreadyDeducted-quantity;if(!Number.isSafeInteger(next)||next<0)throw Error('Stok tidak cukup untuk mengembalikan barang ini');
  stockDeducted.set(product.id,alreadyDeducted+quantity);
  const existing=stockWrites.find(w=>w.row.id===product.id);
  if(existing)existing.row.stock=next;else stockWrites.push({store:'promoProducts',row:{...product,stock:next,updatedAt:new Date().toISOString()}});
  movementWrites.push({store:'stockMovements',row:{id:id(),productId:item.productId,type:'purchase_return',quantity:-quantity,date,note:'Retur pembelian '+purchase.purchaseNumber,referenceId:purchase.id,createdAt:new Date().toISOString()}});
 }
 if(!Number.isSafeInteger(returnTotal)||returnTotal<0||returnTotal>Number(purchase.total)-Number(purchase.returnedAmount||0))throw Error('Nilai retur melebihi sisa nilai pembelian');
 const invoice=invoices.find(x=>x.id===purchase.invoiceId);if(!invoice)throw Error('Tagihan supplier dari pembelian tidak ditemukan');
 const oldReturned=Number(purchase.returnedAmount||0),newReturned=oldReturned+returnTotal;
 const invoiceReturned=Number(invoice.returnedAmount||0)+returnTotal;
 if(invoiceReturned>Number(invoice.total))throw Error('Nilai retur melebihi nilai faktur supplier');
 const oldCreditApplied=Number(invoice.creditApplied||0);
 const oldGrossCredit=Math.max(0,Number(invoice.paidAmount||0)+oldCreditApplied-(Number(invoice.total)-Number(invoice.returnedAmount||0)));
 let creditToReverse=Math.min(returnTotal,oldCreditApplied);
 const applicationWrites=[],sourceInvoiceUpdates=new Map();
 for(const application of applications.filter(x=>x.targetInvoiceId===invoice.id).sort((x,y)=>String(y.date).localeCompare(String(x.date))||String(y.createdAt).localeCompare(String(x.createdAt)))){
  const available=Math.max(0,Number(application.amount||0)-Number(application.reversedAmount||0)),take=Math.min(available,creditToReverse);
  if(take<=0)continue;
  applicationWrites.push({store:'supplierCreditApplications',row:{...application,reversedAmount:Number(application.reversedAmount||0)+take,updatedAt:new Date().toISOString()}});
  const source=invoices.find(x=>x.id===application.sourceInvoiceId)||invoices.find(x=>x.id===allReturns.find(r=>r.id===application.purchaseReturnId)?.invoiceId);
  if(!source)throw Error('Faktur asal kredit untuk pembalikan retur tidak ditemukan');
  const updated=sourceInvoiceUpdates.get(source.id)||{...source};
  updated.supplierCredit=Number(updated.supplierCredit||0)+take;
  sourceInvoiceUpdates.set(source.id,updated);
  creditToReverse-=take;
  if(creditToReverse===0)break;
 }
 if(creditToReverse>0)throw Error('Riwayat kredit supplier tidak cukup untuk membalik pembayaran faktur ini');
 const creditApplied=oldCreditApplied-Math.min(returnTotal,oldCreditApplied);
 const grossCredit=Math.max(0,Number(invoice.paidAmount||0)+creditApplied-(Number(invoice.total)-invoiceReturned));
 const supplierCreditAdded=Math.max(0,grossCredit-oldGrossCredit);
 let supplierCredit=Math.max(0,Number(invoice.supplierCredit||0)+supplierCreditAdded);
 const nextPurchase={...purchase,returnedAmount:newReturned,updatedAt:new Date().toISOString()};
 const nextInvoice={...invoice,returnedAmount:invoiceReturned,creditApplied,supplierCredit,status:Number(invoice.paidAmount||0)+creditApplied>=Number(invoice.total)-invoiceReturned?'paid':Number(invoice.paidAmount||0)>0||creditApplied>0?'partial':'unpaid',updatedAt:new Date().toISOString()};
 const sourceUpdate=sourceInvoiceUpdates.get(invoice.id);
 if(sourceUpdate){supplierCredit=Number(sourceUpdate.supplierCredit||0)+supplierCreditAdded;nextInvoice.supplierCredit=supplierCredit;sourceInvoiceUpdates.delete(invoice.id);}
 const returnId=id(),returnNumber='RB-'+date.replace(/-/g,'')+'-'+returnId.slice(0,6).toUpperCase();
 const ret={id:returnId,returnNumber,purchaseId:purchase.id,purchaseNumber:purchase.purchaseNumber,supplierId:purchase.supplierId,supplierName:purchase.supplierName,invoiceId:invoice.id,date,total:returnTotal,notes:String(values.notes||'').trim(),supplierCredit:grossCredit,supplierCreditAdded,createdAt:new Date().toISOString()};
 await db.putManyAtomic([{store:'purchases',row:nextPurchase},{store:'invoices',row:nextInvoice},{store:'purchaseReturns',row:ret},...applicationWrites,...[...sourceInvoiceUpdates.values()].map(row=>({store:'invoices',row})),...requested.map(row=>({store:'purchaseReturnItems',row:{...row,returnId}})),...stockWrites,...movementWrites]);
 return {return:ret,purchase:nextPurchase,invoice:nextInvoice,items:requested};
}
export function createPurchaseReturn(values){return withSaleMutationLock(()=>createPurchaseReturnUnlocked(values));}
export const listSupplierCreditApplications=()=>db.all('supplierCreditApplications');
function creditAddedForReturn(ret,allReturns){
 if(Number.isSafeInteger(ret.supplierCreditAdded))return ret.supplierCreditAdded;
 const ordered=allReturns.filter(x=>x.invoiceId===ret.invoiceId).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.createdAt).localeCompare(String(b.createdAt)));
 let previous=0;
 for(const row of ordered){const current=Number(row.supplierCredit||0),added=Math.max(0,current-previous);if(row.id===ret.id)return added;previous=Math.max(previous,current);}
 return 0;
}
async function applySupplierCreditUnlocked(values){
 const target=(await listInvoices()).find(x=>x.id===values.invoiceId);if(!target)throw Error('Faktur tujuan tidak ditemukan');
 const date=values.date||today();if(!validIsoDate(date))throw Error('Tanggal penggunaan kredit tidak valid');
 const amount=Number(values.amount);if(!Number.isSafeInteger(amount)||amount<=0)throw Error('Nominal kredit tidak valid');
 const [returns,applications,settlements,invoices]=await Promise.all([listPurchaseReturns(),listSupplierCreditApplications(),listSupplierCreditSettlements(),listInvoices()]);
 const open=Number(target.total)-Number(target.returnedAmount||0)-Number(target.paidAmount||0)-Number(target.creditApplied||0);
 if(amount>open)throw Error('Penggunaan kredit melebihi sisa tagihan tujuan');
 const credits=returns.filter(r=>r.supplierId===target.supplierId).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.createdAt).localeCompare(String(b.createdAt)));
 const allocations=[];let remaining=amount;
 for(const ret of credits){
  const used=applications.filter(x=>x.purchaseReturnId===ret.id).reduce((n,x)=>n+Math.max(0,Number(x.amount||0)-Number(x.reversedAmount||0)),0)+settlements.filter(x=>x.purchaseReturnId===ret.id).reduce((n,x)=>n+Number(x.amount||0),0);
  const available=Math.max(0,creditAddedForReturn(ret,returns)-used);
  const take=Math.min(available,remaining);if(take>0){allocations.push({ret,amount:take});remaining-=take;}if(remaining===0)break;
 }
 if(remaining>0)throw Error('Saldo kredit supplier tidak mencukupi');
 const writes=[],sourceUpdates=new Map();
 for(const allocation of allocations){
  const source=invoices.find(x=>x.id===allocation.ret.invoiceId);if(!source)throw Error('Faktur asal kredit supplier tidak ditemukan');
  const current=sourceUpdates.get(source.id)||{...source};
  current.supplierCredit=Math.max(0,Number(current.supplierCredit||0)-allocation.amount);
  sourceUpdates.set(source.id,current);
  writes.push({store:'supplierCreditApplications',row:{id:id(),purchaseReturnId:allocation.ret.id,targetInvoiceId:target.id,supplierId:target.supplierId,amount:allocation.amount,date,note:String(values.note||'').trim(),createdAt:new Date().toISOString()}});
 }
 const nextTarget={...target,creditApplied:Number(target.creditApplied||0)+amount,status:Number(target.paidAmount||0)+Number(target.creditApplied||0)+amount>=Number(target.total)-Number(target.returnedAmount||0)?'paid':'partial',updatedAt:new Date().toISOString()};
 writes.push({store:'invoices',row:nextTarget});
 for(const row of sourceUpdates.values())writes.push({store:'invoices',row});
 await db.putManyAtomic(writes);
 return {invoice:nextTarget,applications:writes.filter(x=>x.store==='supplierCreditApplications').map(x=>x.row)};
}
export function applySupplierCredit(values){return withPaymentMutationLock(()=>applySupplierCreditUnlocked(values));}
export const listSupplierCreditSettlements=()=>db.all('supplierCreditSettlements');
async function settleSupplierCreditUnlocked(values){
 const source=(await listInvoices()).find(x=>x.id===values.invoiceId);if(!source)throw Error('Faktur asal kredit tidak ditemukan');
 const date=values.date||today();if(!validIsoDate(date))throw Error('Tanggal pengembalian uang supplier tidak valid');
 const amount=Number(values.amount);if(!Number.isSafeInteger(amount)||amount<=0)throw Error('Nominal pengembalian uang tidak valid');
 const [returns,applications,settlements,invoices]=await Promise.all([listPurchaseReturns(),listSupplierCreditApplications(),listSupplierCreditSettlements(),listInvoices()]);
 const eligible=returns.filter(r=>r.invoiceId===source.id).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.createdAt).localeCompare(String(b.createdAt)));
 const allocations=[];let remaining=amount;
 for(const ret of eligible){
  const used=applications.filter(x=>x.purchaseReturnId===ret.id).reduce((n,x)=>n+Math.max(0,Number(x.amount||0)-Number(x.reversedAmount||0)),0)+settlements.filter(x=>x.purchaseReturnId===ret.id).reduce((n,x)=>n+Number(x.amount||0),0);
  const available=Math.max(0,creditAddedForReturn(ret,returns)-used),take=Math.min(available,remaining);
  if(take>0){allocations.push({ret,amount:take});remaining-=take;}if(remaining===0)break;
 }
 if(remaining>0||amount>Number(source.supplierCredit||0))throw Error('Nominal melebihi saldo kredit supplier yang tersedia');
 const writes=[],created=[];
 for(const allocation of allocations){
  const settlementId=id(),cashflowId=id();
  const settlement={id:settlementId,purchaseReturnId:allocation.ret.id,invoiceId:source.id,supplierId:source.supplierId,amount:allocation.amount,date,cashflowId,note:String(values.note||'').trim(),createdAt:new Date().toISOString()};
  const cashflow={id:cashflowId,type:'income',category:'Pengembalian uang supplier',description:'Pengembalian kredit supplier '+source.invoiceNumber,amount:allocation.amount,date,referenceType:'supplier_credit_settlement',referenceId:settlementId};
  writes.push({store:'supplierCreditSettlements',row:settlement},{store:'cashflows',row:cashflow});created.push(settlement);
 }
 const nextSource={...source,supplierCredit:Number(source.supplierCredit||0)-amount,updatedAt:new Date().toISOString()};
 writes.push({store:'invoices',row:nextSource});
 await db.putManyAtomic(writes);
 return {invoice:nextSource,settlements:created};
}
export function settleSupplierCredit(values){return withPaymentMutationLock(()=>settleSupplierCreditUnlocked(values));}
export const listSales=()=>db.all('sales');
export const listSaleItems=()=>db.all('saleItems');
export const listSalePayments=()=>db.all('salePayments');
export const listStockMovements=()=>db.all('stockMovements');
async function adjustStockUnlocked(values){
 const product=(await listProducts()).find(x=>x.id===values.productId);if(!product)throw Error('Produk tidak ditemukan');
 const quantity=Number(values.quantity);if(!Number.isSafeInteger(quantity)||quantity===0)throw Error('Jumlah penyesuaian harus bilangan bulat dan tidak boleh nol');
 const date=values.date||today();if(!validIsoDate(date))throw Error('Tanggal penyesuaian tidak valid');
 const current=Number(product.stock||0),next=current+quantity;if(!Number.isSafeInteger(next)||next<0)throw Error('Stok akhir tidak boleh kurang dari nol');
 const note=String(values.note||'').trim();if(!note)throw Error('Alasan penyesuaian wajib diisi');
 const movement={id:id(),productId:product.id,type:'adjustment',quantity,date,note,createdAt:new Date().toISOString()};
 await db.putManyAtomic([{store:'promoProducts',row:{...product,stock:next,updatedAt:new Date().toISOString()}},{store:'stockMovements',row:movement}]);
 return {product:{...product,stock:next},movement};
}
export function adjustStock(values){return withSaleMutationLock(()=>adjustStockUnlocked(values));}
let saleMutationQueue=Promise.resolve();
function withSaleMutationLock(task){if(typeof navigator!=='undefined'&&navigator.locks&&typeof navigator.locks.request==='function')return navigator.locks.request('samoedra-one-sales-stock',{mode:'exclusive'},task);const result=saleMutationQueue.then(task,task);saleMutationQueue=result.catch(()=>{});return result;}
export function runExclusiveMutation(task){return withSaleMutationLock(task);}
async function createSaleUnlocked(values){
 const customer=(await listCustomers()).find(x=>x.id===values.customerId);if(!customer)throw Error('Pilih pelanggan');
 const date=values.date||today();if(!validIsoDate(date))throw Error('Tanggal penjualan tidak valid');
 if(!Array.isArray(values.items)||!values.items.length)throw Error('Tambahkan minimal satu produk');
 const products=await listProducts(),items=[],writes=[],seen=new Map();let total=0,costTotal=0;
 for(const raw of values.items){
  const product=products.find(x=>x.id===raw.productId);if(!product)throw Error('Produk tidak ditemukan');
  const quantity=Number(raw.quantity);if(!Number.isSafeInteger(quantity)||quantity<=0)throw Error('Jumlah produk harus bilangan bulat lebih dari nol');
  const current=seen.get(product.id)||0;seen.set(product.id,current+quantity);
  const unitPrice=raw.unitPrice===undefined?Number(product.sellPrice||0):Number(raw.unitPrice);if(!Number.isSafeInteger(unitPrice)||unitPrice<0)throw Error('Harga jual tidak valid');
  const costPrice=Number(product.costPrice||0),lineTotal=quantity*unitPrice,lineCost=quantity*costPrice;if(!Number.isSafeInteger(lineTotal)||!Number.isSafeInteger(lineCost))throw Error('Nilai transaksi terlalu besar');
  total+=lineTotal;costTotal+=lineCost;items.push({id:id(),productId:product.id,productName:product.name,supplierId:product.distributorId,supplierName:product.distributorName||'',quantity,unit:product.unit||'pcs',unitPrice,costPrice,lineTotal,lineCost});
 }
 for(const [productId,quantity] of seen){const product=products.find(x=>x.id===productId),stock=Number(product.stock||0);if(quantity>stock)throw Error('Stok '+product.name+' tidak cukup. Tersedia '+stock+' '+(product.unit||'pcs'));writes.push({store:'promoProducts',row:{...product,stock:stock-quantity,updatedAt:new Date().toISOString()}});}
 if(!Number.isSafeInteger(total)||total<=0)throw Error('Total penjualan harus lebih dari nol');
 const paidAmount=Number(values.paidAmount??total);if(!Number.isSafeInteger(paidAmount)||paidAmount<0||paidAmount>total)throw Error('Nominal pembayaran tidak valid atau melebihi total');
 const saleId=id(),saleNumber='SO-'+date.replace(/-/g,'')+'-'+saleId.slice(0,6).toUpperCase();
 const sale={id:saleId,saleNumber,customerId:customer.id,customerName:customer.name,date,total,costTotal,profit:total-costTotal,paidAmount,balance:total-paidAmount,status:paidAmount>=total?'paid':paidAmount>0?'partial':'unpaid',notes:String(values.notes||'').trim(),createdAt:new Date().toISOString()};
 writes.push({store:'sales',row:sale});for(const item of items)writes.push({store:'saleItems',row:{...item,saleId}});
 for(const [productId,quantity] of seen)writes.push({store:'stockMovements',row:{id:id(),productId,type:'sale',quantity:-quantity,date,note:'Penjualan '+saleNumber,referenceId:saleId,createdAt:new Date().toISOString()}});
 if(paidAmount>0){const payment={id:id(),saleId,amount:paidAmount,paymentDate:date,note:'Pembayaran saat penjualan',createdAt:new Date().toISOString()};writes.push({store:'salePayments',row:payment});writes.push({store:'cashflows',row:{id:id(),type:'income',category:'Penjualan',description:'Penjualan '+saleNumber+' - '+customer.name,amount:paidAmount,date,referenceType:'sale_payment',referenceId:payment.id}});}
 await db.putManyAtomic(writes);return sale;
}
export function createSale(values){return withSaleMutationLock(()=>createSaleUnlocked(values));}
async function addSalePaymentUnlocked(saleId,amount,date=today(),note=''){
 const n=Number(amount);if(!Number.isSafeInteger(n)||n<=0)throw Error('Nominal pembayaran tidak valid');if(!validIsoDate(date))throw Error('Tanggal pembayaran tidak valid');
 const sale=(await listSales()).find(x=>x.id===saleId);if(!sale)throw Error('Penjualan tidak ditemukan');const returned=Number(sale.returnedAmount||0),refunded=Number(sale.refundedAmount||0),balance=Number(sale.balance??(Number(sale.total)-returned-Number(sale.paidAmount||0)+refunded));if(n>balance)throw Error('Pembayaran melebihi sisa piutang setelah retur');
 const payment={id:id(),saleId,amount:n,paymentDate:date,note:String(note||'').trim(),createdAt:new Date().toISOString()},paid=Number(sale.paidAmount)+n,newBalance=Number(sale.total)-returned-paid+refunded;
 await db.putManyAtomic([{store:'sales',row:{...sale,paidAmount:paid,balance:newBalance,status:newBalance<=0?'paid':'partial',updatedAt:new Date().toISOString()}},{store:'salePayments',row:payment},{store:'cashflows',row:{id:id(),type:'income',category:'Pelunasan penjualan',description:'Pembayaran '+sale.saleNumber,amount:n,date,referenceType:'sale_payment',referenceId:payment.id}}]);return payment;
}
export function addSalePayment(saleId,amount,date=today(),note=''){return withSaleMutationLock(()=>addSalePaymentUnlocked(saleId,amount,date,note));}
export const listSalesReturns=()=>db.all('salesReturns');
export const listSalesReturnItems=()=>db.all('salesReturnItems');
async function createSalesReturnUnlocked(values){
 const sale=(await listSales()).find(x=>x.id===values.saleId);if(!sale)throw Error('Nota penjualan tidak ditemukan');
 const date=values.date||today();if(!validIsoDate(date))throw Error('Tanggal retur tidak valid');
 if(!Array.isArray(values.items)||!values.items.length)throw Error('Pilih minimal satu barang yang diretur');
 const [allItems,allReturns,allReturnItems,products]=await Promise.all([listSaleItems(),listSalesReturns(),listSalesReturnItems(),listProducts()]);
 const original=allItems.filter(x=>x.saleId===sale.id);
 if(!original.length)throw Error('Rincian nota tidak ditemukan');
 const already=allReturnItems.filter(x=>allReturns.some(r=>r.id===x.returnId&&r.saleId===sale.id));
 const requested=[],stockWrites=[],movementWrites=[],requestedByItem=new Map();let returnTotal=0,returnCost=0;
 for(const raw of values.items){
  const item=original.find(x=>x.id===raw.saleItemId);if(!item)throw Error('Barang retur tidak cocok dengan nota');
  const returned=already.filter(x=>x.saleItemId===item.id).reduce((n,x)=>n+Number(x.quantity||0),0);
  const remaining=Number(item.quantity)-returned,quantity=Number(raw.quantity),alreadyRequested=requestedByItem.get(item.id)||0;
  if(!Number.isSafeInteger(quantity)||quantity<=0||quantity+alreadyRequested>remaining)throw Error('Jumlah retur melebihi sisa barang yang boleh diretur');
  const lineTotal=quantity*Number(item.unitPrice||0),lineCost=quantity*Number(item.costPrice||0);
  if(!Number.isSafeInteger(lineTotal)||!Number.isSafeInteger(lineCost))throw Error('Nilai retur terlalu besar');
  requestedByItem.set(item.id,alreadyRequested+quantity);returnTotal+=lineTotal;returnCost+=lineCost;
  requested.push({id:id(),saleItemId:item.id,productId:item.productId,productName:item.productName,quantity,unit:item.unit||'pcs',unitPrice:item.unitPrice,costPrice:item.costPrice,lineTotal,lineCost});
  const product=products.find(p=>p.id===item.productId);if(!product)throw Error('Produk retur tidak ditemukan di master produk');
  const next=Number(product.stock||0)+quantity;if(!Number.isSafeInteger(next))throw Error('Stok setelah retur tidak valid');
  const existing=stockWrites.find(w=>w.row.id===product.id);
  if(existing)existing.row.stock+=quantity;else stockWrites.push({store:'promoProducts',row:{...product,stock:next,updatedAt:new Date().toISOString()}});
  movementWrites.push({store:'stockMovements',row:{id:id(),productId:item.productId,type:'return',quantity,date,note:'Retur penjualan '+sale.saleNumber,referenceId:sale.id,createdAt:new Date().toISOString()}});
 }
 const oldReturned=Number(sale.returnedAmount||0),oldRefunded=Number(sale.refundedAmount||0),oldBalance=Number(sale.balance??(Number(sale.total)-Number(sale.paidAmount||0)-oldReturned+oldRefunded));
 const availableValue=Number(sale.total)-oldReturned;if(returnTotal>availableValue)throw Error('Nilai retur melebihi nilai nota yang tersisa');
 const minRefund=Math.max(0,returnTotal-oldBalance),maxRefund=Math.min(returnTotal,Number(sale.paidAmount||0)-oldRefunded);
 const refundAmount=Number(values.refundAmount??minRefund);
 if(!Number.isSafeInteger(refundAmount)||refundAmount<minRefund||refundAmount>maxRefund)throw Error('Nominal pengembalian uang harus antara '+minRefund+' dan '+Math.max(minRefund,maxRefund));
 const newReturned=oldReturned+returnTotal,newRefunded=oldRefunded+refundAmount;
 const newBalance=Number(sale.total)-newReturned-Number(sale.paidAmount||0)+newRefunded;
 const newReturnedCost=Number(sale.returnedCostTotal||0)+returnCost;
 const nextSale={...sale,returnedAmount:newReturned,refundedAmount:newRefunded,returnedCostTotal:newReturnedCost,balance:newBalance,profit:Number(sale.total)-newReturned-(Number(sale.costTotal||0)-newReturnedCost),status:newBalance<=0?'paid':Number(sale.paidAmount||0)>newRefunded?'partial':'unpaid',updatedAt:new Date().toISOString()};
 const returnId=id(),returnNumber='RT-'+date.replace(/-/g,'')+'-'+returnId.slice(0,6).toUpperCase();
 const ret={id:returnId,returnNumber,saleId:sale.id,saleNumber:sale.saleNumber,customerId:sale.customerId,customerName:sale.customerName,date,total:returnTotal,refundAmount,creditApplied:returnTotal-refundAmount,notes:String(values.notes||'').trim(),createdAt:new Date().toISOString()};
 const writes=[{store:'sales',row:nextSale},{store:'salesReturns',row:ret},...requested.map(row=>({store:'salesReturnItems',row:{...row,returnId}})),...stockWrites,...movementWrites];
 if(refundAmount>0)writes.push({store:'cashflows',row:{id:id(),type:'expense',category:'Retur penjualan',description:'Pengembalian dana '+returnNumber+' - '+sale.customerName,amount:refundAmount,date,referenceType:'sales_return',referenceId:returnId}});
 await db.putManyAtomic(writes);return {return:ret,sale:nextSale,items:requested};
}
export function createSalesReturn(values){return withSaleMutationLock(()=>createSalesReturnUnlocked(values));}
export async function saveReminderConfig(cfg){
  const cur=await getReminderConfig();
  const next={
    ownerWaPhone:String(cfg.ownerWaPhone??cur.ownerWaPhone??'').trim(),
    reminderEnabled:Boolean(cfg.reminderEnabled??cur.reminderEnabled),
    workerUrl:String(cfg.workerUrl??cur.workerUrl??'').trim(),
    syncSecret:String(cfg.syncSecret??cur.syncSecret??'').trim()
  };
  await db.put('meta',{id:'reminderConfig',key:'reminderConfig',value:next});
  return next;
}

export async function syncInvoicesToWorker(){
  const cfg=await getReminderConfig();
  if(!cfg.workerUrl)throw Error('URL Cloudflare Worker belum diisi. Data tetap tersimpan di HP.');
  if(!cfg.syncSecret)throw Error('SYNC_SECRET belum diisi. Data tagihan tersimpan di HP, tetapi belum dikirim ke server.');
  let workerUrl;
  try { workerUrl=new URL(cfg.workerUrl); } catch (_) { throw Error('URL Cloudflare Worker tidak valid.'); }
  if(workerUrl.protocol!=='https:')throw Error('URL Cloudflare Worker wajib menggunakan HTTPS.');
  const [suppliers,invoices,recipients]=await Promise.all([listSuppliers(),listInvoices(),listRecipients()]);
  const endpoint=workerUrl.origin.replace(/\/+$/,'')+'/api/sync-invoices';
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),20000);
  let res,json;
  try {
    res=await fetch(endpoint,{
      method:'POST',
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+cfg.syncSecret},
      signal:controller.signal,
      body:JSON.stringify({
        ownerWaPhone:cfg.ownerWaPhone,
        recipients: recipients.length ? recipients : (cfg.ownerWaPhone ? [{name:'Pemilik',phone:cfg.ownerWaPhone}] : []),
        reminderEnabled:cfg.reminderEnabled,
        syncedAt:new Date().toISOString(),
        suppliers,
        invoices: invoices.map(({receiptPhoto, ...invoice}) => invoice)
      })
    });
    json=await res.json().catch(()=>({}));
  } catch(error) {
    if(error.name==='AbortError')throw Error('Sinkronisasi melewati batas waktu 20 detik. Data tetap tersimpan di HP.');
    throw Error('Tidak dapat terhubung ke Cloudflare Worker. Periksa internet dan URL. Data tetap tersimpan di HP.');
  } finally { clearTimeout(timeout); }
  if(!res.ok)throw Error(json.error||`Sinkronisasi ditolak server (HTTP ${res.status}). Data tetap tersimpan di HP.`);
  if(json.ok!==true||!Number.isInteger(json.invoiceCount))throw Error('Server memberi respons tidak valid. Status sinkronisasi belum dapat dipastikan.');
  if(json.invoiceCount!==invoices.length)throw Error(`Jumlah tagihan di server (${json.invoiceCount}) tidak sama dengan data HP (${invoices.length}).`);
  return {...json,localInvoiceCount:invoices.length,synced:true};
}


// PROMO CLAIM: pembukuan pelanggan dan klaim distributor dipisahkan.
export const listPromoEntries=()=>db.all('promoEntries');
export const listPromoRedemptions=()=>db.all('promoRedemptions');
export const listPromoCustomers=()=>db.all('promoCustomers');
export const listCustomers=()=>listPromoCustomers();
export function addCustomer(name,phone='',address='',notes=''){
 return withSaleMutationLock(async()=>{
  name=String(name||'').trim();if(!name)throw Error('Nama pelanggan wajib diisi');if(name.length>120)throw Error('Nama pelanggan maksimal 120 karakter');
  const rows=await listCustomers();if(rows.some(x=>String(x.name||'').trim().toLocaleLowerCase('id-ID')===name.toLocaleLowerCase('id-ID')))throw Error('Pelanggan sudah terdaftar');
  const row={id:id(),name,phone:String(phone||'').trim(),address:String(address||'').trim(),notes:String(notes||'').trim(),createdAt:new Date().toISOString()};await db.put('promoCustomers',row);return row;
 });
}
export function updateCustomer(customerId,values){
 return withSaleMutationLock(async()=>{
  const old=(await listCustomers()).find(x=>x.id===customerId);if(!old)throw Error('Pelanggan tidak ditemukan');
  const name=String(values.name||'').trim();if(!name)throw Error('Nama pelanggan wajib diisi');
  if((await listCustomers()).some(x=>x.id!==customerId&&String(x.name||'').trim().toLocaleLowerCase('id-ID')===name.toLocaleLowerCase('id-ID')))throw Error('Nama pelanggan sudah digunakan');
  const row={...old,name,phone:String(values.phone||'').trim(),address:String(values.address||'').trim(),notes:String(values.notes||'').trim()};await db.put('promoCustomers',row);return row;
 });
}
export function addPromoCustomer(name){
 return withSaleMutationLock(async()=>{
  const clean=String(name||'').trim();
  if(!clean)throw Error('Nama pelanggan wajib diisi');
  if(clean.length>120)throw Error('Nama pelanggan maksimal 120 karakter');
  const old=(await listPromoCustomers()).find(x=>String(x.name||'').trim().toLocaleLowerCase('id-ID')===clean.toLocaleLowerCase('id-ID'));
  if(old)throw Error('Pelanggan sudah terdaftar');
  const row={id:id(),name:clean,createdAt:new Date().toISOString()};
  await db.put('promoCustomers',row);return row;
 });
}
export const listPromoBrands=()=>db.all('promoBrands');
// Satu master untuk pemasok faktur dan distributor promo. Store lama hanya untuk migrasi/backup.
export const listPromoDistributors=()=>listSuppliers();
export const listPromoProducts=()=>db.all('promoProducts');
export function removePromoCustomer(customerId){
 return withSaleMutationLock(async()=>{
  const customer=(await listPromoCustomers()).find(x=>x.id===customerId);
  if(!customer)throw Error('Pelanggan tidak ditemukan');
  const used=(await listPromoEntries()).some(x=>String(x.shop||'').trim().toLocaleLowerCase('id-ID')===String(customer.name||'').trim().toLocaleLowerCase('id-ID'))||(await listSales()).some(x=>x.customerId===customerId);
  if(used)throw Error('Pelanggan masih memiliki riwayat transaksi atau hadiah promo dan tidak dapat dihapus');
  await db.remove('promoCustomers',customerId);
 });
}
export function removePromoProduct(productId){
 return withSaleMutationLock(async()=>{
  const product=(await listPromoProducts()).find(x=>x.id===productId);
  if(!product)throw Error('Produk tidak ditemukan');
  const used=(await listPromoEntries()).some(x=>x.productId===productId||(String(x.product||x.brand||'').trim().toLocaleLowerCase('id-ID')===String(product.name||'').trim().toLocaleLowerCase('id-ID')&&String(x.distributorId||'')===String(product.distributorId||'')));
  const [saleItems,purchaseItems,salesReturnItems,purchaseReturnItems,stockMovements]=await Promise.all([listSaleItems(),listPurchaseItems(),listSalesReturnItems(),listPurchaseReturnItems(),listStockMovements()]);
  const usedInTransactions=[...saleItems,...purchaseItems,...salesReturnItems,...purchaseReturnItems].some(x=>x.productId===productId);
  const hasStockHistory=stockMovements.some(x=>x.productId===productId);
  if(used||usedInTransactions||hasStockHistory||Number(product.stock||0)>0)throw Error('Produk masih memiliki stok atau riwayat transaksi/mutasi dan tidak dapat dihapus');
  await db.remove('promoProducts',productId);
 });
}
export async function addPromoDistributor(name){return addSupplier(name);}
async function ensurePromoDistributor(name){
 const clean=String(name||'').trim();if(!clean)return null;
 const old=(await listPromoDistributors()).find(x=>x.name.toLowerCase()===clean.toLowerCase());
 if(old)return old;
 return addSupplier(clean);
}
export const listProducts=()=>listPromoProducts();
function validNonNegativeMoney(value,label){const n=Number(value);if(!Number.isSafeInteger(n)||n<0||n>100000000000)throw Error(label+' tidak valid');return n;}
export function addProduct(values){
 return withSaleMutationLock(async()=>{
  const name=String(values.name||'').trim(),supplierId=String(values.supplierId||'');if(!name)throw Error('Nama produk wajib diisi');
  const supplier=(await listSuppliers()).find(x=>x.id===supplierId);if(!supplier)throw Error('Pilih supplier produk');
  const unit=String(values.unit||'pcs').trim();if(!unit||unit.length>30)throw Error('Satuan produk tidak valid');
  if((await listProducts()).some(x=>x.distributorId===supplierId&&String(x.name||'').trim().toLocaleLowerCase('id-ID')===name.toLocaleLowerCase('id-ID')&&String(x.unit||'pcs').trim().toLocaleLowerCase('id-ID')===unit.toLocaleLowerCase('id-ID')))throw Error('Produk dengan nama dan satuan ini sudah terdaftar pada supplier');
  const stock=Number(values.stock??0);if(!Number.isSafeInteger(stock)||stock<0)throw Error('Stok awal harus berupa bilangan bulat nol atau lebih');
  const costPrice=validNonNegativeMoney(values.costPrice??0,'Harga modal'),sellPrice=validNonNegativeMoney(values.sellPrice??0,'Harga jual');
  const row={id:id(),name,distributorId:supplier.id,distributorName:supplier.name,sku:String(values.sku||'').trim(),unit,stock,costPrice,sellPrice,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  const writes=[{store:'promoProducts',row}];if(stock>0)writes.push({store:'stockMovements',row:{id:id(),productId:row.id,type:'adjustment',quantity:stock,date:today(),note:'Stok awal',createdAt:new Date().toISOString()}});
  await db.putManyAtomic(writes);return row;
 });
}
export function updateProduct(productId,values){
 return withSaleMutationLock(async()=>{
  const old=(await listProducts()).find(x=>x.id===productId);if(!old)throw Error('Produk tidak ditemukan');
  const name=String(values.name||'').trim();if(!name)throw Error('Nama produk wajib diisi');
  const supplierId=String(values.supplierId||old.distributorId||''),supplier=(await listSuppliers()).find(x=>x.id===supplierId);if(!supplier)throw Error('Pilih supplier produk');
  const unit=String(values.unit||old.unit||'pcs').trim();if(!unit||unit.length>30)throw Error('Satuan produk tidak valid');
  const duplicate=(await listProducts()).some(x=>x.id!==productId&&x.distributorId===supplierId&&String(x.name||'').trim().toLocaleLowerCase('id-ID')===name.toLocaleLowerCase('id-ID')&&String(x.unit||'pcs').trim().toLocaleLowerCase('id-ID')===unit.toLocaleLowerCase('id-ID'));if(duplicate)throw Error('Produk dengan nama dan satuan ini sudah terdaftar pada supplier');
  const stock=Number(old.stock??0),costPrice=validNonNegativeMoney(values.costPrice??old.costPrice??0,'Harga modal'),sellPrice=validNonNegativeMoney(values.sellPrice??old.sellPrice??0,'Harga jual');
  const row={...old,name,distributorId:supplierId,distributorName:supplier.name,sku:String(values.sku??old.sku??'').trim(),unit,costPrice,sellPrice,stock,updatedAt:new Date().toISOString()};await db.put('promoProducts',row);return row;
 });
}
export async function adjustProductStock(productId,quantityDelta,note='Penyesuaian stok'){
 const delta=Number(quantityDelta);if(!Number.isSafeInteger(delta)||delta===0)throw Error('Perubahan stok harus bilangan bulat bukan nol');
 const product=(await listProducts()).find(x=>x.id===productId);if(!product)throw Error('Produk tidak ditemukan');
 const next=Number(product.stock||0)+delta;if(next<0)throw Error('Stok tidak mencukupi');
 const row={...product,stock:next,updatedAt:new Date().toISOString()};
 await db.putManyAtomic([{store:'promoProducts',row},{store:'stockMovements',row:{id:id(),productId,type:'adjustment',quantity:delta,date:today(),note:String(note||'Penyesuaian stok').trim(),createdAt:new Date().toISOString()}}]);return row;
}
export function addPromoProduct(name,distributorId){
 return withSaleMutationLock(async()=>{
  const clean=String(name||'').trim();
  if(!clean)throw Error('Nama produk wajib diisi');
  const distributor=(await listPromoDistributors()).find(x=>x.id===distributorId);
  if(!distributor)throw Error('Pilih supplier produk');
  const old=(await listPromoProducts()).find(x=>x.distributorId===distributorId&&x.name.toLowerCase()===clean.toLowerCase());
  if(old)throw Error('Produk sudah terdaftar pada supplier ini');
  const row={id:id(),name:clean,distributorId,distributorName:distributor.name,createdAt:new Date().toISOString()};
  await db.put('promoProducts',row);return row;
 });
}
async function ensurePromoProduct(name,distributorId){
 const clean=String(name||'').trim();if(!clean)return null;
 const old=(await listPromoProducts()).find(x=>x.distributorId===(distributorId||'')&&x.name.toLowerCase()===clean.toLowerCase());
 if(old)return old;
 if(!distributorId)return null;
 return addPromoProduct(clean,distributorId);
}

async function ensurePromoMaster(store,name,extra={}) {
 const clean=String(name||'').trim();
 if(!clean) return null;
 const rows=await db.all(store);
 const old=rows.find(x=>String(x.name||'').toLowerCase()===clean.toLowerCase());
 if(old) return old;
 const row={id:id(),name:clean,...extra,createdAt:new Date().toISOString()};
 await db.put(store,row);
 return row;
}
function validPromoDate(value){
 const v=String(value||'');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
 const d=new Date(v+'T00:00:00Z');
 return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===v;
}
const itemKey=x=>String(x.name||'').trim().toLowerCase()+'::'+String(x.unit||'pcs').trim().toLowerCase();
function normalizePromoItems(rawItems,{allowZero=false}={}) {
 const items=[];
 for(const raw of (Array.isArray(rawItems)?rawItems:[])){
  const name=String(raw.name||'').trim(),unit=String(raw.unit||'pcs').trim(),quantity=Number(raw.quantity);
  if(!name||!unit||!Number.isSafeInteger(quantity)||(allowZero?quantity<0:quantity<=0))throw Error('Nama, jumlah, dan satuan hadiah barang harus valid');
  if(quantity===0)continue;
  const old=items.find(x=>itemKey(x)===itemKey({name,unit}));
  if(old)old.quantity+=quantity;else items.push({name,quantity,unit});
 }
 return items;
}
export async function addPromoEntry(v){
 const shop=String(v.shop||'').trim(),brand=String(v.product||v.brand||'').trim();
 let distributor=String(v.distributor||'').trim(),distributorId=String(v.distributorId||'');
 if(!shop||!brand)throw Error('Nama toko dan produk wajib diisi');
 let distributorRow=distributorId?(await listPromoDistributors()).find(x=>x.id===distributorId):null;
 if(distributorId&&!distributorRow)throw Error('Supplier tidak ditemukan');
 if(distributorRow)distributor=distributorRow.name;
 if(distributor&&!distributorRow)distributorRow=await ensurePromoDistributor(distributor);
 let productRow=v.productId?(await listPromoProducts()).find(x=>x.id===v.productId):null;
 if(v.productId&&!productRow)throw Error('Produk tidak ditemukan');
 if(productRow&&productRow.distributorId!==distributorRow?.id)throw Error('Produk tidak sesuai dengan distributor yang dipilih');
 if(!productRow&&distributorRow)productRow=await ensurePromoProduct(brand,distributorRow.id);
 if(!distributorRow&&productRow){distributorRow=(await listPromoDistributors()).find(x=>x.id===productRow.distributorId);distributor=distributorRow?.name||'';distributorId=distributorRow?.id||'';}

 const collectionDate=v.collectionDate||today();if(!validPromoDate(collectionDate))throw Error('Tanggal penerimaan hadiah tidak valid');
 const cash=Number(v.cashAmount||0);if(!Number.isSafeInteger(cash)||cash<0)throw Error('Nominal uang tidak valid');
 const items=normalizePromoItems(v.items);
 if(cash===0&&!items.length)throw Error('Isi nominal uang atau hadiah barang');
 await ensurePromoMaster('promoCustomers',shop);
 await ensurePromoMaster('promoBrands',brand,{distributor});
 const row={id:id(),shop,brand,product:brand,productId:productRow?.id||null,distributorId:distributorRow?.id||null,distributor,collectionDate,cashAmount:cash,items,redeemedCash:0,redeemedItems:[],customerStatus:'Belum Tukar',customerSettledAt:null,notes:String(v.notes||'').trim(),createdAt:new Date().toISOString()};
 await db.put('promoEntries',row);return row;
}
export function addPromoEntriesBatch(values){
 return withSaleMutationLock(async()=>{
  const shop=String(values.shop||'').trim();
  const collectionDate=values.collectionDate||today();
  const notes=String(values.notes||'').trim();
  const requested=Array.isArray(values.entries)?values.entries:[];
  if(!shop)throw Error('Pilih toko atau pelanggan');
  if(!(await listCustomers()).some(x=>String(x.name||'').trim()===shop))throw Error('Pelanggan tidak ditemukan di database utama');
  if(!validPromoDate(collectionDate))throw Error('Tanggal penerimaan hadiah tidak valid');
  if(!requested.length)throw Error('Tambahkan minimal satu produk');
  const products=await listProducts(),suppliers=await listSuppliers(),brandRows=await db.all('promoBrands');
  const seenProducts=new Set(),writes=[],createdBrands=new Set(),rows=[];
  for(const raw of requested){
   const productId=String(raw.productId||'');
   const product=products.find(x=>x.id===productId);
   if(!product)throw Error('Pilih produk dari master produk');
   if(seenProducts.has(product.id))throw Error('Produk yang sama dipilih lebih dari sekali. Gabungkan hadiah pada satu baris produk.');
   seenProducts.add(product.id);
   const supplier=suppliers.find(x=>x.id===product.distributorId);
   if(!supplier)throw Error('Supplier untuk produk '+product.name+' belum terhubung di master produk');
   const cash=Number(raw.cashAmount||0);
   if(!Number.isSafeInteger(cash)||cash<0)throw Error('Nominal uang untuk '+product.name+' tidak valid');
   const items=normalizePromoItems(raw.items);
   if(cash===0&&!items.length)throw Error('Isi nominal uang atau hadiah barang untuk '+product.name);
   const row={id:id(),shop,brand:product.name,product:product.name,productId:product.id,distributorId:supplier.id,distributor:supplier.name,collectionDate,cashAmount:cash,items,redeemedCash:0,redeemedItems:[],customerStatus:'Belum Tukar',customerSettledAt:null,notes,createdAt:new Date().toISOString()};
   rows.push(row);
   const brandKey=String(product.name).trim().toLocaleLowerCase('id-ID');
   if(!brandRows.some(x=>String(x.name||'').trim().toLocaleLowerCase('id-ID')===brandKey)&&!createdBrands.has(brandKey)){
    createdBrands.add(brandKey);
    writes.push({store:'promoBrands',row:{id:id(),name:product.name,distributor:supplier.name,createdAt:new Date().toISOString()}});
   }
   writes.push({store:'promoEntries',row});
  }
  await db.putManyAtomic(writes);
  return rows;
 });
}
export function promoCustomerStatus(e){return e.customerStatus==='Sudah Tukar'?'Sudah Tukar':'Belum Tukar';}
export async function setPromoCustomerStatus(entryId,status){
 if(!['Belum Tukar','Sudah Tukar'].includes(status))throw Error('Status penukaran pelanggan tidak valid');
 const rows=await listPromoEntries(),entry=rows.find(x=>x.id===entryId);
 if(!entry)throw Error('Catatan hadiah tidak ditemukan');
 const next={...entry,customerStatus:status,customerSettledAt:status==='Sudah Tukar'?new Date().toISOString():null};
 await db.put('promoEntries',next);return next;
}
export function promoEntryStatus(e){
 const totals=new Map(),done=new Map();
 for(const x of (e.items||[])){const k=itemKey(x);totals.set(k,(totals.get(k)||0)+Math.max(0,Number(x.quantity||0)));}
 for(const x of (e.redeemedItems||[])){const k=itemKey(x);done.set(k,(done.get(k)||0)+Math.max(0,Number(x.quantity||0)));}
 const cashTotal=Math.max(0,Number(e.cashAmount||0)),cashDone=Math.max(0,Number(e.redeemedCash||0));
 const allCash=cashDone>=cashTotal,allItems=[...totals].every(([k,q])=>(done.get(k)||0)>=q);
 const any=cashDone>0||[...done.values()].some(q=>q>0);
 return allCash&&allItems?'Sudah ditukar':any?'Sebagian ditukar':'Belum ditukar';
}
async function redeemPromoEntryUnlocked(entryId,v){
 const rows=await listPromoEntries(),e=rows.find(x=>x.id===entryId);if(!e)throw Error('Catatan hadiah tidak ditemukan');
 const cash=Number(v.cashHanded||0),replacement=Number(v.cashReplacement||0);if(!Number.isSafeInteger(cash)||cash<0||cash>e.cashAmount-(e.redeemedCash||0))throw Error('Nominal uang melebihi sisa hadiah');if(!Number.isSafeInteger(replacement)||replacement<0)throw Error('Nominal pengganti tidak valid');
 const items=normalizePromoItems(v.items,{allowZero:true});
 for(const x of items){const total=(e.items||[]).filter(y=>itemKey(y)===itemKey(x)).reduce((n,y)=>n+Number(y.quantity||0),0),done=(e.redeemedItems||[]).filter(y=>itemKey(y)===itemKey(x)).reduce((n,y)=>n+Number(y.quantity||0),0);if(x.quantity>total-done)throw Error('Jumlah '+x.name+' '+x.unit+' melebihi sisa');}
 if(!cash&&!items.length)throw Error('Isi hadiah uang atau barang yang diserahkan');
 const redemptionDate=v.redemptionDate||today();if(!validPromoDate(redemptionDate))throw Error('Tanggal penukaran tidak valid');
 const replacementItems=normalizePromoItems(v.replacementItems);
 const distributor=String(v.distributor||e.distributor||'').trim();
 if(!distributor)throw Error('Nama distributor wajib diisi');
 if(e.distributor&&e.distributor.toLowerCase()!==distributor.toLowerCase())throw Error('Hadiah dari '+e.shop+' sudah tercatat untuk distributor '+e.distributor);
 const distributorRow=await ensurePromoDistributor(distributor);
 const productRow=await ensurePromoProduct(e.product||e.brand,distributorRow.id);
 const r={id:id(),entryId,shop:e.shop,brand:e.brand,product:e.product||e.brand,productId:productRow?.id||e.productId||null,distributorId:distributorRow.id,distributor,redemptionDate,cashHanded:cash,cashReplacement:replacement,itemsHanded:items,replacementItems,notes:String(v.notes||''),createdAt:new Date().toISOString()};
 const next={...e,product:e.product||e.brand,productId:productRow?.id||e.productId||null,distributorId:distributorRow.id,distributor,redeemedCash:(e.redeemedCash||0)+cash,redeemedItems:[...(e.redeemedItems||[])]};
 for(const x of items){const old=next.redeemedItems.find(y=>itemKey(y)===itemKey(x));if(old)old.quantity+=x.quantity;else next.redeemedItems.push({...x});}
 await db.putManyAtomic([{store:'promoEntries',row:next},{store:'promoRedemptions',row:r}]);return r;
}
async function redeemPromoBatchUnlocked(v) {
 const entries=await listPromoEntries(),allocations=[],seen=new Set();
 for(const a of (Array.isArray(v.allocations)?v.allocations:[])){
  const e=entries.find(x=>x.id===a.entryId);if(!e)throw Error('Asal hadiah tidak ditemukan');
  if(seen.has(e.id))throw Error('Catatan toko yang sama muncul dua kali dalam satu penukaran');seen.add(e.id);
  const cash=Number(a.cashHanded??0),replacement=Number(a.cashReplacement??0),cashLeft=Math.max(0,Number(e.cashAmount||0)-Number(e.redeemedCash||0));
  if(!Number.isSafeInteger(cash)||cash<0||cash>cashLeft)throw Error('Nominal uang untuk '+e.shop+' melebihi sisa hadiah');
  if(!Number.isSafeInteger(replacement)||replacement<0)throw Error('Nominal pengganti uang tidak valid');
  const items=normalizePromoItems(a.items,{allowZero:true});
  for(const x of items){const total=(e.items||[]).filter(y=>itemKey(y)===itemKey(x)).reduce((n,y)=>n+Number(y.quantity||0),0),done=(e.redeemedItems||[]).filter(y=>itemKey(y)===itemKey(x)).reduce((n,y)=>n+Number(y.quantity||0),0);if(x.quantity>total-done)throw Error('Jumlah '+x.name+' '+x.unit+' dari '+e.shop+' melebihi sisa');}
  const replacements=normalizePromoItems(a.replacementItems);
  if(!cash&&!items.length){if(replacement||replacements.length)throw Error('Catat dulu hadiah yang diserahkan dari '+e.shop+' sebelum mencatat penggantinya');continue;}
  allocations.push({entryId:e.id,shop:e.shop,brand:e.brand,distributor:e.distributor||'',collectionDate:e.collectionDate,cashHanded:cash,cashReplacement:replacement,itemsHanded:items,replacementItems:replacements});
 }
 if(!allocations.length)throw Error('Pilih minimal satu hadiah yang diserahkan atau pengganti yang diterima');
 const batchId=id(),date=v.redemptionDate||today(),distributor=String(v.distributor||'').trim();
 if(!distributor)throw Error('Nama distributor wajib diisi');
 const distributorRow=await ensurePromoDistributor(distributor);
 const conflicting=allocations.find(x=>x.distributor&&x.distributor.toLowerCase()!==distributor.toLowerCase());
 if(conflicting)throw Error('Hadiah dari '+conflicting.shop+' tercatat untuk distributor '+conflicting.distributor+'. Pisahkan penukaran berdasarkan distributor.');
 if(!validPromoDate(date))throw Error('Tanggal penukaran tidak valid');
 const totalCash=allocations.reduce((n,x)=>n+x.cashHanded,0),totalReplacement=allocations.reduce((n,x)=>n+x.cashReplacement,0),allItems=new Map(),allReplacement=new Map();
 for(const a of allocations){for(const x of a.itemsHanded){const k=itemKey(x),old=allItems.get(k);if(old)old.quantity+=x.quantity;else allItems.set(k,{...x});}for(const x of a.replacementItems){const k=itemKey(x),old=allReplacement.get(k);if(old)old.quantity+=x.quantity;else allReplacement.set(k,{...x});}}
 const redemption={id:batchId,batchId,distributor,redemptionDate:date,shop:allocations.length===1?allocations[0].shop:allocations.length+' toko',brand:[...new Set(allocations.map(x=>x.brand))].join(', '),cashHanded:totalCash,cashReplacement:totalReplacement,itemsHanded:[...allItems.values()],replacementItems:[...allReplacement.values()],allocations,notes:String(v.notes||''),createdAt:new Date().toISOString()};
 const writes=[{store:'promoRedemptions',row:redemption}];
 for(const a of allocations){
  const e=entries.find(x=>x.id===a.entryId);
  const productRow=await ensurePromoProduct(e.product||e.brand,distributorRow.id);
  const next={...e,product:e.product||e.brand,productId:productRow?.id||e.productId||null,distributorId:distributorRow.id,distributor,redeemedCash:(e.redeemedCash||0)+a.cashHanded,redeemedItems:[...(e.redeemedItems||[]).map(x=>({...x}))]};
  for(const x of a.itemsHanded){const old=next.redeemedItems.find(y=>itemKey(y)===itemKey(x));if(old)old.quantity+=x.quantity;else next.redeemedItems.push({...x});}
  writes.push({store:'promoEntries',row:next});
 }
 await db.putManyAtomic(writes);return redemption;
}

// Serialisasi penukaran agar dua aksi bersamaan tidak menghitung sisa dari data lama.
// Web Locks melindungi antar-tab pada browser yang mendukung; antrean lokal menjadi fallback.
let promoMutationQueue = Promise.resolve();
async function withPromoMutationLock(task) {
  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    return navigator.locks.request('samoedra-one-promo-redemption', { mode: 'exclusive' }, task);
  }
  const result = promoMutationQueue.then(task, task);
  promoMutationQueue = result.catch(() => {});
  return result;
}

export function redeemPromoEntry(entryId, values) {
  return withPromoMutationLock(() => redeemPromoEntryUnlocked(entryId, values));
}

export function redeemPromoBatch(values) {
  return withPromoMutationLock(() => redeemPromoBatchUnlocked(values));
}


// Arsip nama produk historis Kasir Saku; disimpan di meta agar tidak mengubah master stok aktif.
export async function seedHistoricalProductNames(names){
 const existing=(await db.all('meta')).find(x=>x.key==='kasirSakuProductNames');
 if(existing)return {seeded:false,count:Array.isArray(existing.value)?existing.value.length:0};
 const seen=new Set(),cleaned=[];
 for(const raw of (Array.isArray(names)?names:[])){
  const name=String(raw??'').trim(),k=name.toLocaleLowerCase('id-ID');
  if(!name||seen.has(k))continue;
  seen.add(k);cleaned.push(name);
 }
 const row={id:'kasirSakuProductNames',key:'kasirSakuProductNames',value:cleaned,source:'Kasir Saku 2022–2026',importedAt:new Date().toISOString()};
 await db.put('meta',row);
 return {seeded:true,count:cleaned.length};
}
export async function listHistoricalProductNames(){
 const row=(await db.all('meta')).find(x=>x.key==='kasirSakuProductNames');
 return Array.isArray(row?.value)?row.value:[];
}
