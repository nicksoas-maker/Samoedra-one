# SAMOEDRA ONE — Enterprise Readiness Audit

Tanggal audit: 2026-12-07  
Basis audit: branch `main` yang menjadi dasar PR #20. Dokumen ini membedakan kondisi kode yang ditemukan dari target desain arsitektur.

## Ringkasan status

SAMOEDRA ONE memiliki fondasi aplikasi operasional yang sudah mencakup sejumlah alur usaha, penyimpanan lokal IndexedDB, modul transaksi, Worker pengingat, backup/restore, dan beberapa pengujian otomatis. Namun, repository saat ini **belum dapat dinyatakan siap sebagai ERP/DMS multi-perusahaan untuk perusahaan besar**.

## Temuan yang didukung kode saat ini

1. **Aplikasi web/PWA:** `index.html` memuat `app.js` dan `app.css`; service worker menyimpan aset aplikasi untuk akses offline.
2. **Penyimpanan operasional:** modul `storage-idb.js` dan `store.js` mengelola data lokal di browser/perangkat. Ini bukan server database bersama untuk banyak cabang/perangkat.
3. **Fondasi multi-user masih berupa rancangan:** `schema/multi-tenant-v1.sql` menyebut dirinya proposal aditif dan belum diterapkan. Tabel transaksi lama belum dipetakan dengan `tenant_id`.
4. **Dokumentasi arsitektur mengharuskan migrasi bertahap:** backup, pemetaan ID, impor master/transaksi, rekonsiliasi saldo dan stok, mode baca-banding, lalu sinkronisasi per perusahaan. Data lokal tidak boleh dihapus sebelum pemulihan terverifikasi.
5. **Hak akses:** `docs/ROLE-PERMISSIONS.md` menyatakan matriks izin adalah spesifikasi sebelum implementasi API. Menyembunyikan menu di frontend bukan kontrol keamanan; server harus memvalidasi sesi, membership, izin, dan cakupan data.
6. **Worker saat ini:** `worker.js` menangani alur pengingat WhatsApp dan endpoint terkait; itu belum sama dengan backend transaksi ERP lengkap.
7. **Kesiapan distribusi enterprise belum terbukti:** belum ditemukan implementasi lengkap yang mengikat multi-company, multi-branch, multi-warehouse, alokasi stok, order-to-cash, procure-to-pay, picking/packing, delivery proof, dan audit finansial sebagai satu workflow server-side.

## Prinsip target produk

- Multi-tenant isolation: setiap query dan mutasi wajib terikat tenant dari sesi server.
- Multi-company/branch/warehouse: organisasi, cabang, gudang, dan lokasi stok menjadi entitas yang jelas.
- Master data: produk memiliki atribut merek, kategori, SKU/barcode, satuan dan konversi satuan; pelanggan dan supplier terpisah.
- Order-to-cash: sales order → reservasi/alokasi stok → picking → packing → surat jalan/pengiriman → faktur → penerimaan pembayaran → rekonsiliasi.
- Procure-to-pay: purchase request/order → penerimaan → pemeriksaan → tagihan supplier → pembayaran.
- Inventory ledger: seluruh stok masuk/keluar/transfer/adjustment/retur tercatat sebagai pergerakan yang dapat diaudit; saldo bukan angka yang diedit langsung.
- Kontrol internal: role-based permissions, approval limits, audit trail, idempotency, dan pembatasan akses cabang.
- Offline-first yang aman: antrean perubahan, konflik sinkronisasi, retry idempoten, dan indikator status sinkronisasi.
- Reporting: laporan operasional dan keuangan harus berasal dari transaksi terverifikasi, bukan agregasi browser yang tidak terotorisasi.

## Tahapan implementasi wajib

### Tahap A — Presentasi dan pengalaman pengguna
- Design system responsif, kontras/typography, ukuran kontrol sentuh, navigasi per peran.
- Dashboard berbeda sesuai role, bukan seluruh fitur ditampilkan ke semua pengguna.
- Form dan tabel memiliki validasi, empty/error/loading state, serta dukungan cetak.

### Tahap B — Domain dan workflow
- Petakan entitas, status, aturan transisi, serta siapa yang boleh menjalankan setiap aksi.
- Rancang order-to-cash dan procure-to-pay dengan dokumen yang saling terhubung.
- Tetapkan stock ledger, reservasi stok, retur, transfer, dan stock opname.
- Tambahkan multi-satuan dan konversi satuan secara eksplisit.

### Tahap C — Backend multi-tenant
- Implementasikan auth/session server, tenant membership, role/permission enforcement, audit log.
- Migrasikan data secara bertahap dari IndexedDB ke server dengan backup, mapping ID, reconciliation, read-compare, dan rollback.
- Pastikan setiap tabel bisnis memiliki relasi tenant/cabang yang konsisten dan setiap endpoint menegakkan isolasi.
- Terapkan transaksi atomik dan idempotency pada stok, pembayaran, retur, dan posting dokumen.

### Tahap D — Verifikasi dan kesiapan produksi
- Tes negatif lintas-tenant dan lintas-cabang.
- Tes konkurensi stok, duplikasi request, kegagalan jaringan, konflik offline, dan pemulihan backup.
- Uji aksesibilitas, ukuran layar, printer thermal, performa dataset besar, dan keamanan API.
- Deploy hanya setelah semua gerbang uji lulus dan migrasi dapat dipulihkan.

## Keputusan rilis

PR #20 hanya mengubah presentasi/navigasi tahap awal. Jangan menganggap perubahan visual sebagai sertifikasi kesiapan enterprise. Jangan aktifkan pendaftaran publik, sinkronisasi server, atau migrasi produksi sebelum Tahap B–D dirancang, diimplementasikan, dan diuji.
