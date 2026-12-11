// ES256 JOSE primitives for the local issuer. Node's createECDH is intentional: EC generateKeyPair has crashed some supported CI runtimes.
import crypto from 'node:crypto';

const JSON_BYTES = /^[A-Za-z0-9_-]+$/;
export const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const encode = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export function generateEs256Key(kid = crypto.randomUUID()) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const pub = ecdh.getPublicKey();
  const publicJwk = { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') };
  const privateJwk = { ...publicJwk, d: ecdh.getPrivateKey().toString('base64url') };
  return { privateKey: crypto.createPrivateKey({ key: privateJwk, format: 'jwk' }), privateJwk, publicJwk: { ...publicJwk, kid, alg: 'ES256', use: 'sig' } };
}

export function decodeJws(token) {
  if (typeof token !== 'string' || token.length > 16_384) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((part) => JSON_BYTES.test(part))) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!object(header) || !object(payload) || 'crit' in header || 'b64' in header) return null;
    if (Buffer.from(parts[0], 'base64url').toString('base64url') !== parts[0] || Buffer.from(parts[1], 'base64url').toString('base64url') !== parts[1]) return null;
    return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], 'base64url') };
  } catch { return null; }
}

export function validPublicEc(jwk) {
  if (!object(jwk) || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || 'd' in jwk) return false;
  return ['x', 'y'].every((member) => typeof jwk[member] === 'string' && JSON_BYTES.test(jwk[member]) && Buffer.from(jwk[member], 'base64url').length === 32 && Buffer.from(jwk[member], 'base64url').toString('base64url') === jwk[member]);
}

export function verifyEs256(decoded, jwk) {
  try {
    if (!decoded || decoded.signature.length !== 64 || !validPublicEc(jwk)) return false;
    const publicKey = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
    return crypto.verify('sha256', Buffer.from(decoded.signingInput), { key: publicKey, dsaEncoding: 'ieee-p1363' }, decoded.signature);
  } catch { return false; }
}

export function signEs256(privateKey, header, payload) {
  const input = `${encode(header)}.${encode(payload)}`;
  const signature = crypto.sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${signature.toString('base64url')}`;
}

/** RFC 7638 SHA-256 thumbprint: a confirmation key hash, not a client secret. */
export function jwkThumbprint(jwk) {
  if (!validPublicEc(jwk)) return null;
  return crypto.createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url');
}
