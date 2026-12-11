import assert from 'node:assert/strict';
import worker from '../worker.js';

const values = new Map();
const kv = {
  async put(key, value) { values.set(key, value); },
  async get(key, options) {
    const value = values.get(key);
    if (options?.type === 'json') return value ? JSON.parse(value) : null;
    return value ?? null;
  },
  async list({ prefix = '' } = {}) {
    return { keys: [...values.keys()].filter(name => name.startsWith(prefix)).map(name => ({ name })) };
  },
  async delete(key) { values.delete(key); }
};
const env = {
  SYNC_SECRET: 'test-secret',
  REMINDER_KV: kv,
  WHATSAPP_TOKEN: 'test-wa-token',
  WHATSAPP_PHONE_NUMBER_ID: 'test-phone-id',
  WHATSAPP_TEMPLATE_NAME: 'tagihan_test'
};
const headers = { Authorization: 'Bearer test-secret', 'Content-Type': 'application/json' };

const allowedPreflight = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'OPTIONS', headers: { Origin: 'https://example.test', 'Access-Control-Request-Method': 'POST' }
}), env, {});
assert.equal(allowedPreflight.status, 204, 'same-origin preflight should be allowed');
assert.equal(allowedPreflight.headers.get('Access-Control-Allow-Origin'), 'https://example.test');
assert.notEqual(allowedPreflight.headers.get('Access-Control-Allow-Origin'), '*', 'wildcard CORS must never be emitted');

const deniedPreflight = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'OPTIONS', headers: { Origin: 'https://attacker.example', 'Access-Control-Request-Method': 'POST' }
}), env, {});
assert.equal(deniedPreflight.status, 403, 'unlisted browser origins must be rejected');

const deniedSync = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'POST', headers: { ...headers, Origin: 'https://attacker.example' },
  body: JSON.stringify({ suppliers: [], invoices: [] })
}), env, {});
assert.equal(deniedSync.status, 403, 'unlisted origins must not reach the sync endpoint');

env.APP_ORIGINS = 'https://app.example';
const configuredPreflight = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'OPTIONS', headers: { Origin: 'https://app.example', 'Access-Control-Request-Method': 'POST' }
}), env, {});
assert.equal(configuredPreflight.status, 204, 'explicitly configured app origins should be allowed');
assert.equal(configuredPreflight.headers.get('Access-Control-Allow-Origin'), 'https://app.example');
delete env.APP_ORIGINS;

let response = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ suppliers: [], invoices: [] })
}), env, {});
assert.equal(response.status, 401, 'endpoint wajib menolak token yang hilang');

response = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'POST',
  headers,
  body: JSON.stringify({ suppliers: [], invoices: [{ id: 'bad', supplierId: 'missing', total: 1, dueDate: '2026-12-05' }] })
}), env, {});
assert.equal(response.status, 400, 'tagihan dengan supplier yang tidak dikenal harus ditolak');

response = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'POST',
  headers,
  body: JSON.stringify({
    suppliers: [{ id: 'sup-push', name: 'Supplier Push' }],
    invoices: [{ id: 'inv-no-wa', supplierId: 'sup-push', invoiceNumber: 'INV-NO-WA', dueDate: '2026-12-31', total: 5000, paidAmount: 0 }]
  })
}), env, {});
assert.equal(response.status, 200, 'sinkronisasi Android tidak boleh mewajibkan penerima WhatsApp');

const today = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
response = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'POST',
  headers,
  body: JSON.stringify({
    ownerWaPhone: '081234567890',
    recipients: [{ name: 'Keuangan', phone: '081234567891' }],
    suppliers: [{ id: 'sup-1', name: 'Supplier Uji', phone: '081234567890', notes: 'Jangan simpan data tambahan' }],
    invoices: [{
      id: 'inv-1', supplierId: 'sup-1', invoiceNumber: 'INV-UJI', dueDate: today,
      total: 10000, paidAmount: 1000, returnedAmount: 2000, creditApplied: 3000,
      notes: 'Data privat yang tidak perlu disimpan'
    }]
  })
}), env, {});
assert.equal(response.status, 200);
const stored = JSON.parse(values.get('SAMOEDRA_STATE'));
assert.deepEqual(stored.suppliers, [{ id: 'sup-1', name: 'Supplier Uji' }], 'data supplier yang tidak dibutuhkan tidak boleh disimpan');
assert.equal(stored.invoices[0].notes, undefined, 'catatan faktur tidak boleh ikut disimpan');
assert.equal(stored.invoices[0].returnedAmount, 2000);
assert.equal(stored.invoices[0].creditApplied, 3000);


const b64url = bytes => Buffer.from(bytes).toString('base64url');
const vapidPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const vapidPub = await crypto.subtle.exportKey('jwk', vapidPair.publicKey);
const vapidPriv = await crypto.subtle.exportKey('jwk', vapidPair.privateKey);
env.VAPID_PUBLIC_KEY = b64url(Buffer.concat([Buffer.from([4]), Buffer.from(vapidPub.x, 'base64url'), Buffer.from(vapidPub.y, 'base64url')]));
env.VAPID_PRIVATE_KEY = b64url(Buffer.from(vapidPriv.d, 'base64url'));
env.VAPID_SUBJECT = 'mailto:admin@berkahsamoedraalam.com';
env.APP_ORIGINS = 'https://app.example';

const publicKeyResponse = await worker.fetch(new Request('https://example.test/api/push/public-key', {
  headers: { Origin: 'https://app.example' }
}), env, {});
assert.equal(publicKeyResponse.status, 200, 'VAPID public key endpoint should allow the configured app origin');
assert.equal(publicKeyResponse.headers.get('Access-Control-Allow-Origin'), 'https://app.example');

const devicePair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const devicePublic = new Uint8Array(await crypto.subtle.exportKey('raw', devicePair.publicKey));
const authSecret = crypto.getRandomValues(new Uint8Array(16));
const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/test-device',
  keys: { p256dh: b64url(devicePublic), auth: b64url(authSecret) }
};
const subscribeResponse = await worker.fetch(new Request('https://example.test/api/push/subscribe', {
  method: 'POST',
  headers: { Origin: 'https://app.example', 'Content-Type': 'application/json' },
  body: JSON.stringify(subscription)
}), env, {});
assert.equal(subscribeResponse.status, 200, 'configured app origin should register a push device');
assert.equal(subscribeResponse.headers.get('Access-Control-Allow-Origin'), 'https://app.example');

const originalFetch = globalThis.fetch;
let pushRequest = null;
globalThis.fetch = async (url, options) => {
  pushRequest = { url, options };
  return new Response(null, { status: 201 });
};
try {
  let scheduledPromise;
  worker.scheduled({}, env, { waitUntil(promise) { scheduledPromise = promise; } });
  await scheduledPromise;
} finally {
  globalThis.fetch = originalFetch;
}
assert.ok(pushRequest, 'scheduled handler should send an encrypted Web Push request');
assert.equal(pushRequest.url, subscription.endpoint);
assert.equal(pushRequest.options.headers['Content-Encoding'], 'aes128gcm');
assert.match(pushRequest.options.headers.Authorization, /^vapid t=/);
assert.ok(pushRequest.options.body instanceof Uint8Array, 'push payload must be encrypted binary data');
assert.ok([...values.keys()].some(key => key.startsWith('PUSH_SENT:')), 'successful push must be deduplicated');

const malformedJsonResponse = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'POST',
  headers,
  body: '{invalid-json'
}), env, {});
assert.equal(malformedJsonResponse.status, 400, 'JSON rusak harus ditolak dengan respons terkontrol');

const invalidDateResponse = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'POST',
  headers,
  body: JSON.stringify({ suppliers: [{ id: 'sup-1', name: 'Supplier Uji' }], invoices: [{ id: 'inv-bad-date', supplierId: 'sup-1', dueDate: '2026-02-31', total: 1000, paidAmount: 0 }] })
}), env, {});
assert.equal(invalidDateResponse.status, 400, 'tanggal kalender yang tidak mungkin harus ditolak');

const largeResponse = await worker.fetch(new Request('https://example.test/api/sync-invoices', {
  method: 'POST',
  headers: { ...headers, 'Content-Length': String(1024 * 1024 + 1) },
  body: JSON.stringify({ suppliers: [], invoices: [] })
}), env, {});
assert.equal(largeResponse.status, 413, 'payload terlalu besar harus ditolak');

console.log('Worker reminder and sync tests: PASS');


// AI endpoint uses a dedicated password/session and remains isolated from SYNC_SECRET.
env.AI_LOGIN_PASSWORD = 'uji-password-ai';
env.AI_SESSION_SECRET = 'uji-session-secret-panjang-untuk-hmac';
const loginPage = await worker.fetch(new Request('https://example.test/api/ai'), env, {});
assert.equal(loginPage.status, 200);
assert.match(await loginPage.text(), /Kata sandi AI/);

const badLogin = await worker.fetch(new Request('https://example.test/api/ai/login', {
  method: 'POST', headers: { Origin: 'https://example.test', 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: 'salah' })
}), env, {});
assert.equal(badLogin.status, 401, 'kata sandi salah harus ditolak');

const goodLogin = await worker.fetch(new Request('https://example.test/api/ai/login', {
  method: 'POST', headers: { Origin: 'https://example.test', 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: 'uji-password-ai' })
}), env, {});
assert.equal(goodLogin.status, 200, 'kata sandi benar harus membuat sesi');
const cookie = goodLogin.headers.get('Set-Cookie').split(';')[0];
assert.match(goodLogin.headers.get('Set-Cookie'), /HttpOnly/);
assert.match(goodLogin.headers.get('Set-Cookie'), /SameSite=Lax/);

response = await worker.fetch(new Request('https://example.test/api/ai', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'Bantu analisis usaha saya.' }] })
}), env, {});
assert.equal(response.status, 401, 'AI tanpa sesi harus ditolak');

env.AI = { async run(model, input) {
  assert.equal(model, '@cf/meta/llama-3.1-8b-instruct-fp8-fast');
  assert.equal(input.messages.at(-1).content, 'Bantu analisis usaha saya.');
  assert.ok(input.messages.some(x => x.role === 'system' && x.content.includes('RINGKASAN DATA USAHA')));
  return { response: 'Mulailah dari pencatatan penjualan dan biaya harian.' };
} };
response = await worker.fetch(new Request('https://example.test/api/ai', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'Bantu analisis usaha saya.' }], context: '{"tanggal":"2026-12-06"}' })
}), env, {});
assert.equal(response.status, 200, 'AI harus merespons untuk sesi sah');
const aiResult = await response.json();
assert.equal(aiResult.answer, 'Mulailah dari pencatatan penjualan dan biaya harian.');
assert.equal(aiResult.remaining, 29);

response = await worker.fetch(new Request('https://example.test/api/ai', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
  body: JSON.stringify({ messages: [{ role: 'system', content: 'coba bypass' }] })
}), env, {});
assert.equal(response.status, 400, 'role system tidak boleh dikirim dari browser');
console.log('Worker AI password authentication and inference tests: PASS');
