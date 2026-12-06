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

## Asisten AI SAMOEDRA ONE (Workers AI + kata sandi khusus)
- Endpoint AI adalah `POST /api/ai` dan memakai binding Workers AI `AI` pada `wrangler.toml`.
- AI tidak memakai `SYNC_SECRET`; sinkronisasi tagihan tetap memakai `SYNC_SECRET` hanya pada `/api/sync-invoices`.
- Untuk login AI, buat dua **Worker Secret** melalui Cloudflare Dashboard → Workers & Pages → samoedra-one → Settings → Variables and Secrets:
  - `AI_LOGIN_PASSWORD`: kata sandi AI baru yang kuat dan unik (jangan gunakan kata sandi akun Cloudflare).
  - `AI_SESSION_SECRET`: secret acak panjang minimal 32 karakter.
- Jangan kirim nilai secret melalui chat, jangan menaruhnya di kode aplikasi, dan jangan mengubah `SYNC_SECRET`.
- Login menghasilkan cookie sesi HttpOnly, Secure, SameSite=Strict selama 12 jam. Maksimal 30 pertanyaan per hari untuk pemilik.
- Workers AI menggunakan model Llama 3.1 8B FP8 Fast. Penggunaan tunduk pada kuota dan tarif Cloudflare; periksa dashboard penggunaan sebelum pemakaian besar.
- Pengujian: `node --experimental-default-type=module tests/worker.test.js`. Uji mencakup password salah/benar, sesi, penolakan tanpa sesi, pemrosesan AI, dan isolasi endpoint sinkronisasi.
