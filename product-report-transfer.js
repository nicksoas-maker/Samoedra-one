import * as db from './storage-idb.js';

const clean = value => String(value ?? '').trim();
const key = value => clean(value).toLocaleLowerCase('id-ID');
const csvCell = value => '"' + String(value ?? '').replace(/"/g, '""') + '"';

function parseRows(input) {
  const text = String(input ?? '').replace(/^\uFEFF/, '');
  const rows=[]; let row=[], cell='', quoted=false;
  let comma=0,semicolon=0,tab=0,headerQuote=false;
  for(let i=0;i<text.length&&text[i]!=='\n'&&text[i]!=='\r';i++){
    if(text[i]==='"'&&text[i+1]==='"'&&headerQuote){i++;continue;}
    if(text[i]==='"')headerQuote=!headerQuote;
    else if(!headerQuote&&text[i]===',')comma++;
    else if(!headerQuote&&text[i]===';')semicolon++;
    else if(!headerQuote&&text[i]==='\t')tab++;
  }
  const delimiter=semicolon>comma&&semicolon>=tab?';':tab>comma&&tab>semicolon?'\t':',';
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'&&text[i+1]==='"'){cell+='"';i++;}
      else if(ch==='"')quoted=false;
      else cell+=ch;
    }else if(ch==='"'&&cell==='')quoted=true;
    else if(ch===delimiter){row.push(cell);cell='';}
    else if(ch==='\n'||ch==='\r'){
      if(ch==='\r'&&text[i+1]==='\n')i++;
      row.push(cell);cell='';
      if(row.some(x=>clean(x)))rows.push(row);
      row=[];
    }else cell+=ch;
  }
  if(quoted)throw new Error('CSV tidak valid: tanda kutip belum ditutup.');
  row.push(cell);if(row.some(x=>clean(x)))rows.push(row);
  if(rows.length<2)throw new Error('File harus berisi header dan minimal satu baris data.');
  const headers=rows.shift().map(x=>key(x).replace(/\s+/g,' '));
  const find=(names)=>headers.findIndex(h=>names.includes(h));
  const ix={
    name:find(['nama produk','produk','product name']),
    unit:find(['satuan','unit']),
    quantity:find(['jumlah terjual','jumlah','qty','quantity sold']),
    profit:find(['total profit','profit','laba'])
  };
  if(Object.values(ix).some(v=>v<0))throw new Error('Kolom wajib: Nama Produk, Satuan, Jumlah Terjual, Total Profit.');
  const records=rows.map((values,index)=>{
    const productName=clean(values[ix.name]),unit=clean(values[ix.unit]);
    const parseNumber = raw => {
      let value=clean(raw).replace(/\s/g,'').replace(/^Rp/i,'');
      const comma=value.lastIndexOf(','),dot=value.lastIndexOf('.');
      if(comma>=0&&dot>=0){
        if(comma>dot)value=value.replace(/\./g,'').replace(',','.');
        else value=value.replace(/,/g,'');
      }else if(comma>=0){
        const parts=value.split(',');
        value=parts.length===2&&parts[1].length!==3?value.replace(',','.'):value.replace(/,/g,'');
      }else if((value.match(/\./g)||[]).length>1)value=value.replace(/\./g,'');
      return Number(value);
    };
    const quantity=parseNumber(values[ix.quantity]);
    const totalProfit=parseNumber(values[ix.profit]);
    if(!productName||!unit||!Number.isSafeInteger(quantity)||quantity<0||!Number.isFinite(totalProfit))throw new Error('Data tidak valid pada baris '+(index+2)+'. Periksa nama, satuan, jumlah terjual, dan profit.');
    return {rowNumber:index+2,productName,unit,quantitySold:quantity,totalProfit,classification:totalProfit<0?'supplier_reward_exchange':'sales'};
  });
  return records;
}

function fingerprint(text) {
  let h=2166136261;
  for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,16777619);}
  return (h>>>0).toString(16).padStart(8,'0');
}

export function previewProductReportCSV(text) {
  const records=parseRows(text);
  const totalProfit=records.reduce((n,x)=>n+x.totalProfit,0);
  const totalQuantity=records.reduce((n,x)=>n+x.quantitySold,0);
  const negative=records.filter(x=>x.totalProfit<0);
  const names=new Map();for(const x of records){const k=key(x.productName);names.set(k,(names.get(k)||0)+1);}
  return {records,totalRows:records.length,totalQuantity,totalProfit,negativeRows:negative.length,negativeProfit:negative.reduce((n,x)=>n+x.totalProfit,0),duplicateRows:records.length-names.size,uniqueProducts:names.size};
}

export async function saveProductReportRows(preview,sourceFile='laporan-produk.csv') {
  if(!preview||!Array.isArray(preview.records)||!preview.records.length)throw new Error('Tidak ada data laporan untuk disimpan.');
  const sourceText=preview.records.map(x=>[x.productName,x.unit,x.quantitySold,x.totalProfit].join('|')).join('\n');
  const batchId=fingerprint(sourceText);
  const importedAt=new Date().toISOString();
  const records=preview.records.map((x,index)=>({
    id:'product-report-'+batchId+'-'+String(index+1).padStart(4,'0'),
    batchId,rowNumber:x.rowNumber,productName:x.productName,unit:x.unit,
    quantitySold:x.quantitySold,totalProfit:x.totalProfit,
    classification:x.classification,sourceFile:String(sourceFile).slice(0,180),importedAt
  }));
  await db.putManyAtomic(records.map(row=>({store:'productReportRows',row})));
  return { ...preview, batchId, importedAt };
}

export async function listProductReportRows(){return db.all('productReportRows');}

export async function exportProductReportCSV() {
  const rows=await listProductReportRows();
  const header=['Nama Produk','Satuan','Jumlah Terjual','Total Profit','Klasifikasi','Nama File Sumber','Batch'];
  const lines=[header,...rows.map(x=>[x.productName,x.unit,x.quantitySold,x.totalProfit,x.classification==='supplier_reward_exchange'?'Penukaran hadiah/klaim supplier':'Penjualan produk',x.sourceFile,x.batchId])];
  return '\uFEFF'+lines.map(line=>line.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
