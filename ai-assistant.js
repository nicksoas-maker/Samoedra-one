import * as S from './store.js';

const money = (n) => 'Rp' + Math.round(Number(n) || 0).toLocaleString('id-ID');
const sum = (rows, fn) => rows.reduce((total, row) => total + Number(fn(row) || 0), 0);

export async function buildBusinessContext(data) {
  const [saleItems, salesReturnItems, purchaseItems] = await Promise.all([
    S.listSaleItems(), S.listSalesReturnItems(), S.listPurchaseItems()
  ]);
  const returnedBySaleItem = new Map();
  for (const item of salesReturnItems) {
    returnedBySaleItem.set(item.saleItemId, (returnedBySaleItem.get(item.saleItemId) || 0) + Number(item.quantity || 0));
  }
  const productSales = new Map();
  for (const item of saleItems) {
    const quantity = Math.max(0, Number(item.quantity || 0) - (returnedBySaleItem.get(item.id) || 0));
    const current = productSales.get(item.productName) || { quantity: 0, revenue: 0, grossProfit: 0 };
    current.quantity += quantity;
    current.revenue += quantity * Number(item.unitPrice || 0);
    current.grossProfit += quantity * (Number(item.unitPrice || 0) - Number(item.costPrice || 0));
    productSales.set(item.productName, current);
  }
  const suppliers = new Map((data.suppliers || []).map(x => [x.id, x.name]));
  const supplierPurchases = new Map();
  for (const p of data.purchases || []) {
    const name = p.supplierName || suppliers.get(p.supplierId) || 'Supplier tidak diketahui';
    supplierPurchases.set(name, (supplierPurchases.get(name) || 0) + Math.max(0, Number(p.total || 0) - Number(p.returnedAmount || 0)));
  }
  const outstandingBills = (data.invoices || []).filter(i => {
    const net = Math.max(0, Number(i.total || 0) - Number(i.returnedAmount || 0));
    return net - Number(i.paidAmount || 0) - Number(i.creditApplied || 0) > 0;
  }).map(i => ({
    supplier: suppliers.get(i.supplierId) || 'Supplier tidak diketahui',
    invoice: i.invoiceNumber || '-',
    dueDate: i.dueDate || '-',
    remaining: Math.max(0, Number(i.total || 0) - Number(i.returnedAmount || 0) - Number(i.paidAmount || 0) - Number(i.creditApplied || 0))
  }));
  const income = sum((data.cashflows || []).filter(x => x.type === 'income'), x => x.amount);
  const expenses = sum((data.cashflows || []).filter(x => x.type !== 'income'), x => x.amount);
  const products = (data.products || []).map(p => ({
    product: p.name, supplier: p.distributorName || suppliers.get(p.distributorId) || '-',
    stock: Number(p.stock || 0), unit: p.unit || 'pcs',
    costPrice: Number(p.costPrice || 0), sellPrice: Number(p.sellPrice || 0),
    stockValue: Number(p.stock || 0) * Number(p.costPrice || 0)
  }));
  const salesTotal = sum(data.sales || [], x => Number(x.total || 0) - Number(x.returnedAmount || 0));
  const grossProfit = sum(data.sales || [], x => x.profit ?? (Number(x.total || 0) - Number(x.costTotal || 0)));
  const customerReceivables = sum(data.sales || [], x => Math.max(0, Number(x.balance ?? (Number(x.total || 0) - Number(x.paidAmount || 0)))));
  const supplierPayables = sum(outstandingBills, x => x.remaining);
  const historicalRows = data.productReportRows || [];
  return {
    business: data.profile || 'BERKAH SAMOEDRA ALAM',
    generatedAt: new Date().toISOString(),
    note: 'Ringkasan dibuat dari database lokal aplikasi. Nilai laba adalah laba kotor transaksi tercatat, bukan laba bersih setelah seluruh biaya.',
    overview: {
      totalSales: salesTotal, grossProfit, customerReceivables, supplierPayables,
      purchaseTotal: sum(data.purchases || [], x => Number(x.total || 0) - Number(x.returnedAmount || 0)),
      inventoryValue: sum(products, x => x.stockValue),
      cashIncomeRecorded: income, cashExpensesRecorded: expenses, netRecordedCashflow: income - expenses,
      salesTransactions: (data.sales || []).length, purchaseTransactions: (data.purchases || []).length,
      productsTracked: products.length, suppliersTracked: (data.suppliers || []).length,
      openSupplierBills: outstandingBills.length
    },
    bestSellingProducts: [...productSales.entries()].map(([product, v]) => ({ product, ...v }))
      .sort((a,b) => b.revenue-a.revenue).slice(0,15),
    inventoryWatchlist: products.filter(x => x.stock <= 5).sort((a,b) => a.stock-b.stock).slice(0,20),
    supplierPurchaseRanking: [...supplierPurchases.entries()].map(([supplier,total])=>({supplier,total}))
      .sort((a,b)=>b.total-a.total).slice(0,15),
    outstandingSupplierBills: outstandingBills.sort((a,b)=>a.dueDate.localeCompare(b.dueDate)).slice(0,20),
    historicalProductReport: {
      importedRows: historicalRows.length,
      totalQuantitySold: sum(historicalRows, x => x.quantitySold),
      totalProfitAsImported: sum(historicalRows, x => x.totalProfit),
      claimOrExchangeRows: historicalRows.filter(x => x.classification === 'supplier_reward_exchange').length,
      note: 'Laporan historis impor ditampilkan terpisah dan tidak dijumlahkan ke transaksi berjalan agar tidak terjadi penghitungan ganda.'
    }
  };
}

export async function askBusinessAI(question, history, context, config) {
  const workerUrl = String(config?.workerUrl || '').trim().replace(/\/+$/, '');
  const endpoint = workerUrl ? workerUrl + '/api/ai' : '/api/ai';
  const response = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history: (history || []).slice(-8), context })
  });
  const contentType = response.headers.get('content-type') || '';
  if (response.redirected || !contentType.includes('application/json')) {
    if (response.url && typeof window !== 'undefined') window.location.assign(response.url);
    throw new Error('Login OTP Cloudflare Access diperlukan. Selesaikan login yang terbuka, lalu kirim pertanyaan lagi.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'SAMOEDRA AI belum dapat menjawab. Periksa konfigurasi Worker.');
  if (!result.answer) throw new Error('AI tidak mengembalikan jawaban. Coba lagi.');
  return result.answer;
}
