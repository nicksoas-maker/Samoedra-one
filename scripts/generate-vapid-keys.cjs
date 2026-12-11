import { generateKeyPairSync } from 'node:crypto';

const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'sec1', format: 'der' }
});
const pub = publicKey.subarray(-65);
const jwk = privateKey;
const d = jwk.subarray(jwk.length - 32);
const b64url = value => Buffer.from(value).toString('base64url');
console.log('VAPID_PUBLIC_KEY=' + b64url(pub));
console.log('VAPID_PRIVATE_KEY=' + b64url(d));
console.log('VAPID_SUBJECT=mailto:admin@your-domain.example');
