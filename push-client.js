import { getReminderConfig } from './store.js';

function eventElement(event) {
  const target = event.target instanceof Element
    ? event.target
    : event.target?.parentElement;
  return target || null;
}

function findActionButton(event, action) {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  for (const node of path) {
    if (node instanceof Element && node.matches?.('[data-action="' + action + '"]')) return node;
  }
  return eventElement(event)?.closest?.('[data-action="' + action + '"]') || null;
}

async function readJsonResponse(response, fallbackMessage) {
  let data;
  try {
    data = await response.json();
  } catch (_) {
    throw new Error(fallbackMessage + ' (Respons server bukan JSON, HTTP ' + response.status + ').');
  }
  if (!response.ok) {
    throw new Error(data?.error || fallbackMessage + ' (HTTP ' + response.status + ').');
  }
  return data;
}

function getWorkerBase(config, allowCurrentOrigin = false) {
  const raw = String(config?.workerUrl || (allowCurrentOrigin ? location.origin : '')).trim();
  if (!raw) throw new Error('URL Cloudflare Worker belum diisi. Isi URL Worker lalu simpan terlebih dahulu.');
  let url;
  try { url = new URL(raw); } catch (_) {
    throw new Error('URL Cloudflare Worker tidak valid. Gunakan alamat lengkap https://....workers.dev');
  }
  if (url.protocol !== 'https:') throw new Error('URL Cloudflare Worker harus menggunakan HTTPS.');
  return url.origin.replace(/\/+$/, '');
}

function decodeVapidPublicKey(value) {
  const key = String(value || '').trim();
  if (!key) throw new Error('Public key VAPID kosong di Cloudflare.');
  const base64 = key.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    if (bytes.length !== 65) throw new Error('panjang kunci bukan 65 byte');
    return bytes;
  } catch (error) {
    throw new Error('Public key VAPID tidak valid: ' + (error?.message || 'format Base64URL salah') + '.');
  }
}

async function enableSamoedraPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Browser ini belum mendukung notifikasi push. Gunakan Chrome Android dan instal SAMOEDRA ONE.');
  }

  // Panggil permintaan izin langsung dari aksi tombol agar tidak kehilangan aktivasi pengguna.
  const permissionRequest = Notification.requestPermission();
  const permission = await permissionRequest;
  if (permission !== 'granted') {
    throw new Error('Izin notifikasi belum diberikan. Aktifkan izin notifikasi SAMOEDRA ONE di pengaturan browser.');
  }

  const config = await getReminderConfig();
  const workerBase = getWorkerBase(config, true);
  const registration = await navigator.serviceWorker.ready;

  let keyResponse;
  try {
    keyResponse = await fetch(workerBase + '/api/push/public-key', { cache: 'no-store' });
  } catch (_) {
    throw new Error('Tidak bisa menghubungi Cloudflare Worker. Periksa koneksi internet dan URL Worker.');
  }
  const keyData = await readJsonResponse(keyResponse, 'Gagal mengambil public key VAPID dari Cloudflare.');
  const applicationServerKey = decodeVapidPublicKey(keyData.publicKey);

  let subscription = await registration.pushManager.getSubscription();

  // Jika public key VAPID di Cloudflare pernah diganti, langganan lama
  // masih terikat pada key sebelumnya. Lepas langganan lama agar perangkat
  // mendaftar ulang dengan public key yang sekarang.
  if (subscription) {
    const oldKey = subscription.options?.applicationServerKey;
    const oldBytes = oldKey ? new Uint8Array(oldKey) : null;
    const sameKey = oldBytes && oldBytes.length === applicationServerKey.length &&
      oldBytes.every((byte, index) => byte === applicationServerKey[index]);
    if (!sameKey) {
      const removed = await subscription.unsubscribe().catch(() => false);
      if (!removed) {
        throw new Error('Langganan notifikasi lama masih memakai kunci VAPID berbeda dan gagal dilepas. Buka pengaturan situs Chrome, hapus izin/notifikasi SAMOEDRA ONE, lalu aktifkan kembali.');
      }
      subscription = null;
    }
  }

  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey
      });
    } catch (error) {
      throw new Error('Browser gagal mendaftarkan perangkat ke layanan push: ' + (error?.message || 'coba ulangi') + '.');
    }
  }

  let response;
  try {
    response = await fetch(workerBase + '/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(subscription.toJSON())
    });
  } catch (_) {
    throw new Error('Perangkat sudah meminta langganan push, tetapi gagal menghubungi Worker untuk menyimpan pendaftaran. Periksa koneksi lalu tekan aktifkan lagi.');
  }
  const result = await readJsonResponse(response, 'Pendaftaran notifikasi ke Cloudflare gagal.');
  if (!result.ok) throw new Error(result.error || 'Pendaftaran notifikasi gagal.');
  return 'Notifikasi Android berhasil diaktifkan dan perangkat sudah terdaftar di Cloudflare.';
}

document.addEventListener('click', async event => {
  const button = findActionButton(event, 'enable-android-push');
  if (!button || button.disabled) return;
  button.disabled = true;
  const oldText = button.textContent;
  button.textContent = 'Mengaktifkan…';
  try {
    alert(await enableSamoedraPush());
  } catch (error) {
    alert(error?.message || 'Notifikasi gagal diaktifkan.');
  } finally {
    button.disabled = false;
    button.textContent = oldText;
  }
});

document.addEventListener('click', async event => {
  const button = findActionButton(event, 'test-android-push');
  if (!button || button.disabled) return;
  button.disabled = true;
  const oldText = button.textContent;
  button.textContent = 'Mengirim tes…';
  try {
    const config = await getReminderConfig();
    const workerBase = getWorkerBase(config);
    if (!config.syncSecret) {
      throw new Error('SYNC_SECRET belum diisi di pengaturan pengingat. Isi lalu tekan Simpan & sinkronkan tagihan.');
    }
    let response;
    try {
      response = await fetch(workerBase + '/api/push/test', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + config.syncSecret }
      });
    } catch (_) {
      throw new Error('Tidak bisa menghubungi Cloudflare Worker. Periksa koneksi internet dan URL Worker.');
    }
    const result = await readJsonResponse(response, 'Tes notifikasi gagal.');
    if (!result.attempted) {
      throw new Error(result.message || 'Belum ada perangkat yang terdaftar. Tekan Aktifkan notifikasi Android terlebih dahulu.');
    }
    if (!result.sent) {
      const detail = result.failed ? ' Pengiriman gagal pada ' + result.failed + ' perangkat.' : '';
      throw new Error((result.message || 'Worker belum berhasil mengirim notifikasi.') + detail + ' Periksa VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, dan VAPID_SUBJECT di Cloudflare.');
    }
    alert('Tes notifikasi berhasil dikirim ke ' + result.sent + ' perangkat. Periksa panel notifikasi HP.');
  } catch (error) {
    alert(error?.message || 'Tes notifikasi gagal.');
  } finally {
    button.disabled = false;
    button.textContent = oldText;
  }
});
