import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import worker from '../worker.js';

const teamDomain = 'samoedra-test.cloudflareaccess.com';
const audience = 'test-access-audience';
const email = 'owner@example.com';
const keyPair = await webcrypto.subtle.generateKey({
  name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'
}, true, ['sign', 'verify']);
const publicJwk = await webcrypto.subtle.exportKey('jwk', keyPair.publicKey);
publicJwk.kid = 'test-access-key';
publicJwk.alg = 'RS256';
publicJwk.use = 'sig';

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function makeToken(overrides = {}) {
  const header = encode({ alg: 'RS256', typ: 'JWT', kid: 'test-access-key' });
  const now = Math.floor(Date.now() / 1000);
  const claims = encode({
    iss: 'https://' + teamDomain, aud: audience, email,
    iat: now, nbf: now - 5, exp: now + 300, ...overrides
  });
  const input = header + '.' + claims;
  const signature = await webcrypto.subtle.sign(
    'RSASSA-PKCS1-v1_5', keyPair.privateKey, new TextEncoder().encode(input)
  );
  return input + '.' + Buffer.from(signature).toString('base64url');
}

const env = {
  CF_ACCESS_TEAM_DOMAIN: teamDomain,
  CF_ACCESS_AUD: audience,
  AI_ALLOWED_EMAIL: email,
  AI: {
    run: async (model, input) => {
      assert.equal(model, '@cf/google/gemma-4-26b-a4b-it');
      assert.ok(Array.isArray(input.messages));
      return { choices: [{ message: { content: 'Analisis uji SAMOEDRA AI.' } }] };
    }
  }
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url).endsWith('/cdn-cgi/access/certs')) {
    return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return originalFetch(url, options);
};
const body = { question: 'Bagaimana kondisi bisnis?', history: [], context: { overview: { totalSales: 100000 } } };
const makeRequest = async (payload = body, token, origin = 'https://example.test') => {
  const jwt = token || await makeToken();
  return new Request('https://example.test/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Access-Jwt-Assertion': jwt, Origin: origin },
    body: JSON.stringify(payload)
  });
};

const missingSession = await worker.fetch(new Request('https://example.test/api/ai', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
}), env, {});
assert.equal(missingSession.status, 401, 'AI wajib menolak permintaan tanpa sesi Access');

const wrongEmail = await worker.fetch(await makeRequest(body, await makeToken({ email: 'attacker@example.com' })), env, {});
assert.equal(wrongEmail.status, 401, 'AI hanya boleh dipakai email pemilik');

const wrongOrigin = await worker.fetch(await makeRequest(body, await makeToken(), 'https://attacker.test'), env, {});
assert.equal(wrongOrigin.status, 403, 'AI harus menolak origin yang tidak diizinkan');

const invalid = await worker.fetch(await makeRequest({ question: '', context: {} }), env, {});
assert.equal(invalid.status, 400, 'pertanyaan kosong harus ditolak');

const success = await worker.fetch(await makeRequest(), env, {});
assert.equal(success.status, 200);
assert.equal((await success.json()).answer, 'Analisis uji SAMOEDRA AI.');

const noBinding = await worker.fetch(await makeRequest(), {
  CF_ACCESS_TEAM_DOMAIN: teamDomain, CF_ACCESS_AUD: audience, AI_ALLOWED_EMAIL: email
}, {});
assert.equal(noBinding.status, 503, 'Workers AI binding wajib tersedia');

const noAccessConfig = await worker.fetch(await makeRequest(), { AI: env.AI }, {});
assert.equal(noAccessConfig.status, 503, 'konfigurasi Cloudflare Access wajib lengkap');

globalThis.fetch = originalFetch;
console.log('SAMOEDRA AI Cloudflare Access OTP tests passed.');
