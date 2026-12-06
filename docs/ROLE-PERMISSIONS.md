# Matriks Hak Akses SAMOEDRA ONE

Status: spesifikasi sebelum implementasi API. Tidak mengaktifkan login atau sinkronisasi produksi.

## Prinsip wajib

1. **Tolak secara default.** Endpoint hanya boleh berjalan jika sesi valid, akun aktif, membership usaha aktif, dan izin untuk aksi tersebut lolos.
2. **Server adalah penentu.** Menyembunyikan menu/tombol di browser bukan kontrol keamanan.
3. **Konteks usaha dari sesi.** Jangan menerima `business_id` dari payload sebagai bukti akses. Verifikasi membership pada setiap permintaan.
4. **Pisahkan lihat, buat, ubah, hapus, setujui, dan ekspor.** Hak baca tidak otomatis memberi hak mengubah atau menghapus.
5. **Audit perubahan sensitif.** Catat aktor, usaha, aksi, objek, waktu, dan request ID; jangan simpan password, token sesi, atau secret ke log.
6. **Batasi data sesuai penugasan.** Jika akses dibatasi ke transaksi milik sendiri/cabang tertentu, filter harus dilakukan di query server, bukan di browser.
7. **Aksi finansial dan stok harus atomik.** Perubahan pembayaran, retur, void, dan penyesuaian stok perlu validasi saldo/stok, idempotency, dan audit.

## Kamus izin

| Kode izin | Arti |
|---|---|
| dashboard.read | Melihat ringkasan usaha |
| customers.read / customers.write | Melihat / mengelola data pelanggan |
| products.read / products.write | Melihat / mengelola produk beserta atribut merek, kategori, satuan, dan harga |
| suppliers.read / suppliers.write | Melihat / mengelola supplier |
| sales.read / sales.create / sales.update | Melihat / membuat / mengubah transaksi penjualan |
| sales.void | Membatalkan/void penjualan dengan alasan dan audit |
| sales.discount.approve | Menyetujui diskon di luar batas pengguna |
| payments.read / payments.create / payments.refund | Melihat / mencatat / mengembalikan pembayaran |
| purchases.read / purchases.create / purchases.update | Melihat / membuat / mengubah pembelian |
| supplier_bills.read / supplier_bills.pay | Melihat tagihan supplier / mencatat pembayaran tagihan |
| inventory.read / inventory.adjust | Melihat stok / melakukan penyesuaian stok |
| inventory.transfer | Memindahkan stok antar lokasi jika fitur lokasi diaktifkan |
| returns.read / returns.create / returns.approve | Melihat / mengajukan / menyetujui retur |
| reports.read | Melihat laporan operasional dan keuangan |
| reports.export | Mengunduh/mengekspor laporan |
| backups.export / backups.restore | Membuat backup / memulihkan backup |
| settings.manage | Mengubah pengaturan usaha |
| users.read / users.invite / users.manage | Melihat anggota / mengundang / mengubah status dan peran anggota |
| audit.read | Melihat jejak audit |
| business.manage | Mengubah identitas, status, dan pengaturan kepemilikan usaha |

## Matriks peran

Tanda ✓ berarti izin diberikan. Tanda — berarti ditolak. Hak khusus tetap memerlukan validasi batas nominal, alasan, dan audit.

| Area | Owner | Admin | Manager | Cashier | Sales | Warehouse | Viewer |
|---|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Pelanggan | ✓ | ✓ | ✓ | Lihat | Lihat | — | Lihat |
| Produk & atribut merek | ✓ | ✓ | ✓ | Lihat | Lihat | Lihat | Lihat |
| Supplier | ✓ | ✓ | ✓ | Lihat | — | Lihat | Lihat |
| Penjualan | ✓ | ✓ | ✓ | Buat/lihat | Buat/lihat* | Lihat | Lihat |
| Void penjualan | ✓ | ✓ | Persetujuan | — | — | — | — |
| Diskon khusus | ✓ | ✓ | Persetujuan | — | — | — | — |
| Pembayaran pelanggan | ✓ | ✓ | ✓ | Catat/lihat | Catat* | — | Lihat |
| Pembelian | ✓ | ✓ | ✓ | — | — | Buat/lihat* | Lihat |
| Tagihan & pembayaran supplier | ✓ | ✓ | ✓ | — | — | Lihat | Lihat |
| Persediaan | ✓ | ✓ | ✓ | Lihat | Lihat* | Kelola | Lihat |
| Retur | ✓ | ✓ | Setujui | Ajukan | Ajukan* | Ajukan | Lihat |
| Laporan | ✓ | ✓ | ✓ | Terbatas | Terbatas* | Stok | Lihat |
| Ekspor laporan | ✓ | ✓ | ✓ | — | — | — | — |
| Backup & restore | ✓ | ✓ | — | — | — | — | — |
| Anggota & peran | ✓ | ✓** | — | — | — | — | — |
| Pengaturan usaha | ✓ | ✓ | Terbatas | — | — | — | — |
| Audit log | ✓ | ✓ | Terbatas | — | — | — | — |
| Kepemilikan usaha | ✓ | — | — | — | — | — | — |

Keterangan:
- *Sales, pembelian, pembayaran, retur, dan laporan untuk Sales/Warehouse harus dibatasi sesuai penugasan dan kebutuhan kerja. Pembatasan ini wajib diterapkan di server.
- **Admin tidak boleh mengangkat pengguna menjadi Owner, mengalihkan kepemilikan, atau menutup/menghapus usaha.
- Cashier dapat menjalankan transaksi kasir, tetapi tidak boleh mengubah harga master, menghapus transaksi, atau memulihkan backup.
- Warehouse dapat mengelola penerimaan dan penyesuaian stok sesuai kebijakan, tetapi tidak dapat melihat data keuangan sensitif atau mencatat pembayaran supplier.
- Viewer hanya baca; tidak memiliki izin mutasi atau ekspor secara default.

## Aturan operasional tambahan

- **Penjualan dan Kasir:** memakai mesin transaksi, nomor nota, validasi stok, dan perhitungan yang sama. Perbedaan mode tidak boleh menghasilkan hak akses berbeda secara tidak sengaja.
- **Pembayaran:** pencatatan pembayaran tidak sama dengan hak refund. Refund harus izin terpisah dan wajib menyimpan alasan.
- **Retur dan void:** tidak menghapus jejak transaksi. Gunakan status dan transaksi pembalik yang dapat diaudit.
- **Produk dan merek:** merek adalah atribut data produk yang dikelola dari menu Produk; bukan menu utama terpisah.
- **Pelanggan:** tetap entitas/master terpisah dari Produk.
- **Backup/restore:** restore berpotensi mengganti banyak data; hanya Owner/Admin, wajib konfirmasi ulang, validasi file, dan audit.
- **Peran tidak cukup untuk semua kebijakan:** batas diskon, batas refund, cakupan cabang, dan batas nominal harus menjadi policy konfigurasi yang tervalidasi server.

## Syarat sebelum rilis

Belum boleh mengaktifkan login multi-pengguna sampai tersedia dan lulus pengujian:
- tanpa sesi, sesi kedaluwarsa, sesi dicabut, akun nonaktif;
- pengguna usaha A mencoba membaca/mengubah data usaha B;
- role ditolak untuk setiap endpoint terlarang, walau dipanggil langsung tanpa UI;
- admin mencoba mengambil alih Owner;
- request duplikat untuk nota, pembayaran, retur, dan mutasi stok;
- CSRF, origin yang tidak diizinkan, pembatasan percobaan login, dan pemulihan akun;
- backup, restore, migrasi, dan rollback tanpa kehilangan data lokal.

Dokumen ini adalah kontrak desain untuk implementasi berikutnya, bukan bukti bahwa izin sudah aktif di aplikasi.
