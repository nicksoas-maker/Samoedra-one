import { getReminderConfig } from './store.js';
async function enableSamoedraPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Browser ini belum mendukung notifikasi push. Gunakan Chrome Android dan instal SAMOEDRA ONE.');
  }
  const config = await getReminderConfig();
  const workerBase = String(config.workerUrl || location.origin).replace(/\/+$/,'');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Izin notifikasi belum diberikan. Aktifkan izin notifikasi SAMOEDRA ONE di pengaturan browser.');
  const registration = await navigator.serviceWorker.ready;
  const keyResponse = await fetch(workerBase + '/api/push/public-key', {cache:'no-store'});
  const keyData = await keyResponse.json();
  if (!keyResponse.ok || !keyData.publicKey) throw new Error(keyData.error || 'Kunci notifikasi belum dipasang di Cloudflare.');
  const applicationServerKey = Uint8Array.from(atob(keyData.publicKey.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) subscription = await registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey});
  const response = await fetch(workerBase + '/api/push/subscribe', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(subscription.toJSON())
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || 'Pendaftaran notifikasi gagal.');
  return 'Notifikasi Android berhasil diaktifkan pada perangkat ini.';
}
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action="enable-android-push"]');
  if (!button) return;
  button.disabled = true;
  const oldText = button.textContent;
  button.textContent = 'Mengaktifkan…';
  try {
    const message = await enableSamoedraPush();
    alert(message);
  } catch (error) {
    alert(error.message || 'Notifikasi gagal diaktifkan.');
  } finally {
    button.disabled = false;
    button.textContent = oldText;
  }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action="test-android-push"]');
  if (!button) return;
  button.disabled = true;
  const oldText = button.textContent;
  button.textContent = 'Mengirim tes…';
  try {
    const config = await getReminderConfig();
    const workerBase = String(config.workerUrl || '').trim().replace(/\/+$/, '');
    if (!workerBase || !config.syncSecret) throw new Error('Isi URL Worker dan SYNC_SECRET, lalu tekan Simpan & sinkronkan tagihan terlebih dahulu.');
    const response = await fetch(workerBase + '/api/push/test', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + config.syncSecret }
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Tes notifikasi gagal.');
    if (!result.attempted) throw new Error(result.message || 'Belum ada perangkat yang terdaftar. Aktifkan notifikasi Android terlebih dahulu.');
    if (!result.sent) throw new Error('Tes gagal dikirim. Periksa konfigurasi VAPID di Cloudflare.');
    alert('Tes notifikasi berhasil dikirim ke ' + result.sent + ' perangkat. Cek panel notifikasi HP.');
  } catch (error) {
    alert(error.message || 'Tes notifikasi gagal.');
  } finally {
    button.disabled = false;
    button.textContent = oldText;
  }
});
