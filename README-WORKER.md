# SAMOEDRA ONE — Cloudflare Worker Pengingat Otomatis WhatsApp

Folder ini berisi implementasi sisi server untuk mengirim pengingat tagihan otomatis ke **WhatsApp pribadi pemilik aplikasi** menggunakan **Cloudflare Worker Cron Triggers** dan **WhatsApp Cloud API resmi (Meta)**.

## Keamanan & Arsitektur
- Token WhatsApp Cloud API (`WHATSAPP_TOKEN`), `WHATSAPP_PHONE_NUMBER_ID`, dan `SYNC_SECRET` disimpan sebagai **Secret** di server Cloudflare, **tidak pernah** ditaruh di kode JavaScript frontend.
- Pengingat terjadwal hanya memakai **template WhatsApp yang sudah disetujui Meta**. Worker tidak mengirim pesan teks bebas untuk pengingat proaktif, sehingga tidak mengandalkan jendela layanan 24 jam.
- Template harus memiliki 7 variabel body berurutan: nama supplier, nomor tagihan, tanggal jatuh tempo, total bersih setelah retur, total penyelesaian (pembayaran tunai + kredit supplier), sisa tagihan, dan status. Nama/language template dikonfigurasi lewat `WHATSAPP_TEMPLATE_NAME` dan `WHATSAPP_TEMPLATE_LANGUAGE`.
- Pengiriman berjalan otomatis di server sesuai jadwal Cron meskipun browser/aplikasi ditutup.
- Isolasi KV preview belum dikonfigurasi/terverifikasi. Jangan deploy atau menguji sinkronisasi pada preview sampai namespace khusus dibuat dan `preview_id` berbeda dari namespace produksi di `wrangler.toml`.
- Deduplikasi per tagihan, tanggal WIB, sisa tagihan, dan nomor penerima (`REM_SENT:<invoiceId>:<tanggalWIB>:<sisaTagihan>:<recipientPhone>`) menandai pesan yang berhasil dikirim per penerima pada tanggal pengingat yang sama, dan membuat kunci baru jika nominal sisa tagihan berubah setelah pembayaran sebagian. Karena penyimpanan KV bersifat eventual consistency, mekanisme ini bukan jaminan exactly-once saat terjadi eksekusi bersamaan.
- Perhitungan bersih: `total bersih = total faktur - retur`; `penyelesaian = pembayaran tunai + kredit supplier`; `sisa = max(0, total bersih - penyelesaian)`. Jika tagihan sudah lunas (`sisa <= 0`), pengingat langsung berhenti.
- Endpoint sinkronisasi wajib memakai Bearer `SYNC_SECRET`, membatasi payload maksimal 1 MB, memvalidasi relasi supplier/tagihan dan tanggal kalender, serta hanya menyimpan kolom minimum yang diperlukan untuk pengingat (tanpa nomor telepon supplier, catatan, atau metadata faktur lainnya).

## Langkah Deploy Cloudflare Worker
1. Buat KV Namespace produksi baru/yang memang ditujukan untuk aplikasi ini, lalu masukkan `id`-nya ke `wrangler.toml` (`REMINDER_KV`). Untuk preview, buat namespace kedua yang terpisah dan isi `preview_id` berbeda; jangan gunakan ID produksi untuk preview.
2. Pasang secret di server:
   - `npx wrangler secret put WHATSAPP_TOKEN`
   - `npx wrangler secret put WHATSAPP_PHONE_NUMBER_ID`
   - `npx wrangler secret put SYNC_SECRET` *(wajib untuk endpoint sinkronisasi)*
   - Atur variable Worker `WHATSAPP_TEMPLATE_NAME` dan `WHATSAPP_TEMPLATE_LANGUAGE` sesuai nama serta bahasa template yang sudah disetujui Meta.
   - Ajukan template kategori Utility di WhatsApp Manager dengan body persis berikut (7 placeholder):
     `Pengingat tagihan. Supplier: {{1}}. Nomor: {{2}}. Jatuh tempo: {{3}}. Total bersih setelah retur: {{4}}. Penyelesaian (pembayaran + kredit): {{5}}. Sisa: {{6}}. Status: {{7}}. Mohon siapkan pembayaran.`
   - Jangan aktifkan pengingat otomatis sebelum template disetujui Meta.
3. Jalankan `npx wrangler deploy`.
4. Di aplikasi **SAMOEDRA ONE**, buka menu **Pengaturan**, isi **Nomor WhatsApp Pemilik**, **URL Cloudflare Worker**, dan **Sync Secret Token** (wajib), lalu tekan **Sinkronkan tagihan ke server sekarang**.

## SAMOEDRA AI V1 (Draft)
- Halaman AI berada di menu **Lainnya → SAMOEDRA AI**.
- AI menerima ringkasan bisnis read-only dari browser: omzet dan laba kotor transaksi, stok, pembelian supplier, tagihan supplier, piutang, arus kas, serta ringkasan laporan produk historis.
- Nomor telepon, alamat, dan catatan pribadi pelanggan/supplier tidak dimasukkan ke ringkasan AI.
- Endpoint `POST /api/ai` dilindungi Cloudflare Access OTP. Worker memverifikasi tanda tangan JWT, issuer, audience, masa berlaku, dan email pemilik yang diizinkan.
- Buat aplikasi Self-hosted Cloudflare Access dengan Application URL Worker dan path `/api/ai`, aktifkan One-time PIN, lalu buat policy Allow hanya untuk email pemilik.
- Atur Worker variables `CF_ACCESS_TEAM_DOMAIN` (contoh `nama-akun.cloudflareaccess.com`), `CF_ACCESS_AUD` (AUD Tag dari aplikasi Access), dan `AI_ALLOWED_EMAIL` (email pemilik).
- Wrangler membutuhkan binding Workers AI:
  ```toml
  [ai]
  binding = "AI"
  ```
- Model awal: `@cf/google/gemma-4-26b-a4b-it`. Cloudflare mendokumentasikan alokasi gratis 10.000 Neurons per hari pada Workers Free; pemakaian di atas kuota tidak diproses pada paket Free sampai kuota harian reset. Periksa dashboard Cloudflare untuk pemakaian aktual.
- Sebelum digunakan, konfigurasi Cloudflare Access OTP dan tiga Worker variables di atas. `SYNC_SECRET` tetap hanya untuk Sync Tagihan.
- Percakapan tidak disimpan ke database; riwayat chat hanya berada sementara di memori halaman dan hilang saat halaman dimuat ulang.
- Jangan aktifkan di produksi sebelum pengujian endpoint dan tampilan Android selesai.
