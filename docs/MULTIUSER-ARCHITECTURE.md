# Fondasi Multi-Pengguna SAMOEDRA ONE

Status: rancangan fondasi. Belum diterapkan ke Worker produksi dan belum mengubah data pengguna.

## Temuan audit saat ini

- Data transaksi, master, dan pengaturan usaha dibaca/tulis melalui IndexedDB di browser (storage-idb.js, DB versi 11).
- Fallback localStorage tersedia untuk kondisi browser tanpa IndexedDB.
- Worker saat ini memiliki sesi khusus Asisten AI dan endpoint sinkronisasi tagihan untuk pengingat WhatsApp. Endpoint itu memakai satu SYNC_SECRET, bukan sistem akun staf atau penyimpanan transaksi bersama.
- KV pengingat bukan database transaksi relasional dan tidak boleh menjadi database utama multi-tenant.
- Backup/restore JSON mencakup store transaksi lama. Migrasi harus menjaga kemampuan backup dan pemulihan tersebut.

## Arsitektur sasaran

1. Cloudflare D1 menjadi sumber data server untuk transaksi dan master.
2. Akun pengguna terpisah dari akun usaha. Satu pengguna dapat menjadi anggota beberapa usaha; satu usaha dapat memiliki banyak pengguna.
3. Isolasi tenant wajib di server. Setiap query dibatasi business_id dari sesi dan membership terverifikasi, bukan nilai bebas dari browser.
4. Role berbasis izin: owner, admin, manager, cashier, sales, warehouse, viewer. Hak akses ditegakkan pada setiap API, bukan hanya menyembunyikan tombol.
5. Sesi aman: token acak berentropi tinggi melalui cookie HttpOnly, Secure, SameSite=Lax; server menyimpan hash token, expiry, revocation, dan perlindungan CSRF untuk aksi tulis.
6. Audit log untuk perubahan penting, undangan, role, transaksi, retur, void, dan ekspor data.
7. Transaksi atomik dan idempotency untuk mencegah stok terpotong dua kali atau nota ganda saat jaringan lambat/retry.
8. IndexedDB tetap menjadi cache/offline layer, bukan sumber kebenaran lintas perangkat. Sinkronisasi membutuhkan antrean perubahan, versi record, deteksi konflik, dan retry.

## Skema fondasi

schema/multi-tenant-v1.sql menambahkan tabel akun usaha, pengguna, membership, sesi, undangan, pembatasan login, audit, dan idempotency. Skema ini belum menambahkan tenant_id ke tabel transaksi lama. Itu ditunda sampai migrasi data dan aturan akses tiap entitas dipetakan dan diuji.

## Migrasi tanpa kehilangan data

1. Backup JSON lokal yang tervalidasi dari setiap perangkat.
2. Buat akun usaha dan pemilik awal di server.
3. Impor master lebih dahulu; buat pemetaan ID lokal ke ID server dan pertahankan ID lama sebagai external_id selama masa migrasi.
4. Impor transaksi bertahap dalam transaksi D1, validasi foreign key, saldo, stok, dan nomor nota.
5. Bandingkan jumlah record dan total nilai per jenis transaksi sebelum/sesudah impor.
6. Jalankan mode baca-banding sebelum server menjadi sumber utama.
7. Aktifkan sinkronisasi bertahap per usaha; jangan hapus IndexedDB lokal sampai verifikasi dan backup pemulihan berhasil.
8. Sediakan rollback ke mode lokal tanpa menghapus salinan data lokal.

## Keamanan dan kesiapan publik

- Jangan menyimpan password asli atau secret di browser.
- Password di-hash dengan password KDF yang kuat di server; jangan memakai hash cepat biasa.
- Login, pendaftaran, reset password, dan undangan diberi rate limit serta respons yang tidak membocorkan keberadaan email.
- CORS dibatasi ke domain aplikasi; endpoint mutasi memeriksa origin/CSRF dan autentikasi.
- Semua akses record memeriksa membership dan izin pada setiap request.
- Jangan aktifkan pendaftaran publik, multi-tenant, atau sinkronisasi produksi sebelum pengujian isolasi antar-usaha, pemulihan backup, konkurensi stok, dan audit keamanan lulus.

## Tahap implementasi berikutnya

- Validasi skema D1 di lingkungan uji terpisah.
- Implementasikan auth/session dan membership Worker dengan tes negatif lintas-tenant.
- Petakan tabel IndexedDB ke tabel D1 dan definisikan izin tiap aksi.
- Implementasikan API transaksi atomik dan idempotency.
- Implementasikan antrean offline/sinkronisasi serta UI login, pemilih usaha, undangan, dan manajemen pengguna.
