# SAMOEDRA ONE — Cloudflare Worker Pengingat Otomatis WhatsApp

Folder ini berisi implementasi sisi server untuk mengirim pengingat tagihan otomatis ke **WhatsApp pribadi pemilik aplikasi** menggunakan **Cloudflare Worker Cron Triggers** dan **WhatsApp Cloud API resmi (Meta)**.

## Keamanan & Arsitektur
- Token WhatsApp Cloud API (`WHATSAPP_TOKEN`), `WHATSAPP_PHONE_NUMBER_ID`, dan `SYNC_SECRET` disimpan sebagai **Secret** di server Cloudflare, **tidak pernah** ditaruh di kode JavaScript frontend.
- Pengiriman berjalan otomatis di server sesuai jadwal Cron meskipun browser/aplikasi ditutup.
- Deduplikasi (`REM_SENT:<invoiceId>:<tanggalWIB>:<sisaTagihan>`) mencegah pengiriman pesan ganda pada tanggal pengingat yang sama, dan otomatis memperbarui pengingat jika nominal sisa tagihan berubah setelah pembayaran sebagian.
- Jika tagihan sudah lunas (`sisa <= 0`), pengingat langsung berhenti.

## Langkah Deploy Cloudflare Worker
1. Buat KV Namespace baru di Cloudflare Workers & Pages, lalu masukkan `id`-nya ke `wrangler.toml` (`REMINDER_KV`).
2. Pasang secret di server:
   - `npx wrangler secret put WHATSAPP_TOKEN`
   - `npx wrangler secret put WHATSAPP_PHONE_NUMBER_ID`
   - `npx wrangler secret put SYNC_SECRET` *(opsional)*
3. Jalankan `npx wrangler deploy`.
4. Di aplikasi **SAMOEDRA ONE**, buka menu **Pengaturan**, isi **Nomor WhatsApp Pemilik**, **URL Cloudflare Worker**, dan **Sync Secret Token** (jika dipakai), lalu tekan **Sinkronkan tagihan ke server sekarang**.
