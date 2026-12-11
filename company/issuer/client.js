// Bounded CIMD and JWKS retrieval. Redirects are errors, not invitations to fetch another origin.
import { object, validPublicEc, jwkThumbprint } from './crypto.js';

export const MAX_DOCUMENT_BYTES = 64 * 1024;

export function loopbackHostname(hostname) {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

export function clientUrlProblem(value) {
  let url;
  try { url = new URL(value); } catch { return 'client_id must be a URL'; }
  if (url.protocol !== 'http:' || !loopbackHostname(url.hostname)) return 'client metadata must use HTTP on a loopback host';
  if (url.username || url.password || url.hash || url.search) return 'client metadata URL must not contain credentials, query or fragment';
  if (!url.port) return 'client metadata URL must name a local port';
  if (!url.pathname || url.pathname === '/' || /%(?:2f|5c)/i.test(url.pathname) || /[?#\\]/.test(url.pathname)) return 'client metadata URL must name a local document';
  return null;
}

function validClient(document, clientId, expectedRedirect) {
  if (!object(document) || document.client_id !== clientId) return null;
  if (document.token_endpoint_auth_method !== 'private_key_jwt') return null;
  if (document.token_endpoint_auth_signing_alg !== undefined && document.token_endpoint_auth_signing_alg !== 'ES256') return null;
  if (!Array.isArray(document.redirect_uris) || !document.redirect_uris.every((uri) => typeof uri === 'string' && clientUrlProblem(uri) === null)) return null;
  if (expectedRedirect && (document.redirect_uris.length !== 1 || document.redirect_uris[0] !== expectedRedirect)) return null;
  if (!Array.isArray(document.response_types) || document.response_types.includes('code') !== true) return null;
  if (document.grant_types !== undefined && (!Array.isArray(document.grant_types) || !document.grant_types.every((grant) => ['authorization_code', 'refresh_token'].includes(grant)))) return null;
  let jwks;
  try { jwks = new URL(document.jwks_uri); } catch { return null; }
  if (jwks.origin !== new URL(clientId).origin || clientUrlProblem(jwks.href) !== null) return null;
  return { clientId, jwksUri: jwks.href, redirectUris: [...document.redirect_uris], scopes: typeof document.scope === 'string' ? document.scope : null };
}

export function createClientLoader({ fetchImpl, maxDocumentBytes = MAX_DOCUMENT_BYTES, fetchTimeoutMs = 2_000 }) {
  const clients = new Map();
  const keys = new Map();

  async function document(uri) {
    if (clientUrlProblem(uri) !== null) throw new Error('local document URL is not permitted');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), fetchTimeoutMs);
    try {
      const response = await fetchImpl(uri, { redirect: 'error', signal: controller.signal, headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error('document is unavailable');
      const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (type !== 'application/json' && !type?.endsWith('+json')) throw new Error('document is not JSON');
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxDocumentBytes) {
        await response.body?.cancel().catch(() => {});
        throw new Error('document is too large');
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('document has no bounded body');
      const chunks = [];
      let length = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > maxDocumentBytes) throw new Error('document is too large');
          chunks.push(value);
        }
      } finally {
        if (length > maxDocumentBytes) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      try { return JSON.parse(Buffer.concat(chunks, length).toString('utf8')); }
      catch { throw new Error('document is not valid JSON'); }
    } catch (error) {
      throw new Error('local client document could not be loaded', { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  // Negative caching does not exist: recovery from a down or rotating agent takes only a new request.
  async function loadClient(clientId) {
    if (clients.has(clientId)) return clients.get(clientId);
    const client = validClient(await document(clientId), clientId, null);
    if (!client) throw new Error('client metadata is not accepted');
    clients.set(clientId, client);
    return client;
  }

  async function loadKeys(client) {
    const cached = keys.get(client.clientId);
    if (cached && cached.uri === client.jwksUri) return cached;
    const body = await document(client.jwksUri);
    if (!object(body) || !Array.isArray(body.keys) || body.keys.length > 32) throw new Error('client JWKS is not accepted');
    const selected = body.keys.filter((jwk) => validPublicEc(jwk) && jwk.alg === 'ES256' && jwk.use === 'sig' && typeof jwk.kid === 'string' && jwk.kid.length > 0 && jwk.kid.length <= 256 && !/[\u0000-\u001f]/.test(jwk.kid));
    if (selected.length !== body.keys.length) throw new Error('client JWKS contains an unusable key');
    const byKid = new Map(selected.map((jwk) => [jwk.kid, Object.freeze(jwk)]));
    if (byKid.size !== selected.length) throw new Error('client JWKS has duplicate key ids');
    const set = { uri: client.jwksUri, byKid, thumbprints: new Set(selected.map(jwkThumbprint)) };
    keys.set(client.clientId, set);
    return set;
  }

  return {
    clients,
    keys,
    loadClient,
    loadKeys,
    clientDocument: document,
    clear() { clients.clear(); keys.clear(); },
    close() { this.clear(); },
  };
}
