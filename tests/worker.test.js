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

env.OPENAI_API_KEY = 'test-key-must-be-ignored';
env.OPENAI_MODEL = 'gpt-4.1-mini';
env.AI = { async run(model, input) {
  assert.equal(model, '@cf/meta/llama-3.1-8b-instruct-fp8-fast');
  assert.equal(input.messages.at(-1).content, 'Bantu analisis usaha saya.');
  assert.ok(input.messages.some(x => x.role === 'system' && x.content.includes('RINGKASAN DATA USAHA')));
  assert.ok(input.messages.some(x => x.role === 'system' && x.content.includes('AI SUPER MANAGER')),'AI system prompt harus memakai peran AI SUPER MANAGER');
  assert.ok(input.messages.some(x => x.role === 'system' && x.content.includes('Jangan menyebut omzet sebagai keuntungan')),'AI harus membedakan omzet, laba, dan saldo kas');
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


// ChatGPT business bridge: owner-session sync, private-field filtering, and OAuth/MCP access.
const syncBridge = await worker.fetch(new Request('https://example.test/api/ai/sync', {
  method: 'POST',
  headers: { Origin: 'https://example.test', Cookie: cookie, 'Content-Type': 'application/json' },
  body: JSON.stringify({ data: {
    suppliers: [{ id: 'sup-ai', name: 'Supplier AI', phone: '08123456789', address: 'Alamat privat' }],
    sales: [{ id: 'sale-ai', total: 125000, customerName: 'Toko Uji', email: 'rahasia@example.test' }],
    promoEntries: [{ id: 'promo-ai', product: 'Teh Pucuk', quantity: 4, token: 'jangan-simpan' }]
  } })
}), env, {});
assert.equal(syncBridge.status, 200, 'owner AI session should sync business snapshot');
const bridgeSnapshot = JSON.parse(values.get('AI_BUSINESS_DATA'));
assert.equal(bridgeSnapshot.data.suppliers[0].phone, undefined, 'sync must strip supplier phone');
assert.equal(bridgeSnapshot.data.suppliers[0].address, undefined, 'sync must strip supplier address');
assert.equal(bridgeSnapshot.data.sales[0].email, undefined, 'sync must strip email');
assert.equal(bridgeSnapshot.data.promoEntries[0].token, undefined, 'sync must strip token');
assert.equal(bridgeSnapshot.data.sales[0].total, 125000, 'sync should preserve business amounts');

const oauthResource = await worker.fetch(new Request('https://example.test/.well-known/oauth-protected-resource'), env, {});
assert.equal(oauthResource.status, 200);
assert.equal((await oauthResource.json()).authorization_servers[0], 'https://example.test');
const oauthServer = await worker.fetch(new Request('https://example.test/.well-known/oauth-authorization-server'), env, {});
assert.equal(oauthServer.status, 200);
const oauthServerData = await oauthServer.json();
assert.equal(oauthServerData.authorization_endpoint, 'https://example.test/oauth/authorize');
assert.equal(oauthServerData.code_challenge_methods_supported.includes('S256'), true);

const clientResponse = await worker.fetch(new Request('https://example.test/oauth/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_name: 'ChatGPT test', redirect_uris: ['https://chatgpt.com/oauth/callback'] })
}), env, {});
assert.equal(clientResponse.status, 201, 'dynamic client registration should work');
const oauthClient = await clientResponse.json();
const verifier = 'A'.repeat(43);
const verifierDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
const challenge = Buffer.from(verifierDigest).toString('base64url');
const oauthResourceUri = 'https://example.test/mcp';
const authorizeForm = new URLSearchParams({
  client_id: oauthClient.client_id, redirect_uri: 'https://chatgpt.com/oauth/callback',
  code_challenge: challenge, state: 'state-test', resource: oauthResourceUri, password: 'uji-password-ai'
});
const authorizeResponse = await worker.fetch(new Request('https://example.test/oauth/authorize', {
  method: 'POST', headers: { Origin: 'https://example.test', 'Content-Type': 'application/x-www-form-urlencoded' },
  body: authorizeForm.toString()
}), env, {});
assert.equal(authorizeResponse.status, 302, 'correct AI password should authorize OAuth');
const callbackUrl = new URL(authorizeResponse.headers.get('Location'));
assert.equal(callbackUrl.searchParams.get('state'), 'state-test');
const tokenForm = new URLSearchParams({
  grant_type: 'authorization_code', code: callbackUrl.searchParams.get('code'),
  client_id: oauthClient.client_id, redirect_uri: 'https://chatgpt.com/oauth/callback',
  code_verifier: verifier, resource: oauthResourceUri
});
const tokenResponse = await worker.fetch(new Request('https://example.test/oauth/token', {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: tokenForm.toString()
}), env, {});
assert.equal(tokenResponse.status, 200, 'valid PKCE verifier should exchange code for access token');
const oauthToken = await tokenResponse.json();

const mcpInit = await worker.fetch(new Request('https://example.test/mcp', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
}), env, {});
assert.equal((await mcpInit.json()).result.serverInfo.name, 'samoedra-one');
const mcpTools = await worker.fetch(new Request('https://example.test/mcp', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
}), env, {});
assert.equal((await mcpTools.json()).result.tools.length, 3, 'MCP should expose three read-only tools');

const unauthenticatedTool = await worker.fetch(new Request('https://example.test/mcp', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_business_summary', arguments: {} } })
}), env, {});
const unauthenticatedToolData = await unauthenticatedTool.json();
assert.ok(unauthenticatedToolData.result._meta['mcp/www_authenticate'], 'protected tool should request OAuth');
const authorizedTool = await worker.fetch(new Request('https://example.test/mcp', {
  method: 'POST', headers: { Authorization: 'Bearer ' + oauthToken.access_token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_business_summary', arguments: {} } })
}), env, {});
const authorizedToolData = await authorizedTool.json();
assert.equal(authorizedTool.status, 200);
assert.match(authorizedToolData.result.content[0].text, /"sales":1/, 'summary should report the synced sales record');
const searchTool = await worker.fetch(new Request('https://example.test/mcp', {
  method: 'POST', headers: { Authorization: 'Bearer ' + oauthToken.access_token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'search_business_records', arguments: { table: 'sales', q: 'sale-ai' } } })
}), env, {});
const searchToolData = await searchTool.json();
assert.match(searchToolData.result.content[0].text, /sale-ai/, 'authorized MCP search should return matching business records');

console.log('ChatGPT business bridge sync, privacy, OAuth PKCE and MCP tests: PASS');
