// A deliberately small, disposable OAuth 2.0/CIMD authorization server for PAP loopback conformance tests.
// It is not a public or multi-tenant identity provider. No passwords, external identity, HS256 or dynamic CIMD registration.
import crypto from 'node:crypto';
import { generateEs256Key, decodeJws, signEs256, verifyEs256 } from './crypto.js';
import { createClientLoader, clientUrlProblem } from './client.js';

const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const REQUEST_PREFIX = 'urn:ietf:params:oauth:request_uri:';
const BOUNDED_MAP = 512;
const FORM_TYPE = 'application/x-www-form-urlencoded';
const HTML_TYPE = 'text/html; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';
const VALID_GRANTS = ['authorization_code', 'refresh_token'];
const integer = (value) => typeof value === 'number' && Number.isSafeInteger(value);
const token = () => crypto.randomBytes(32).toString('base64url');
const nowSeconds = (now) => Math.floor(now() / 1000);
const htmlEscape = (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

class IssuerError extends Error {
  constructor(status, code, description) {
    super(description);
    this.status = status;
    this.code = code;
  }
}

function boundedSet(map, key, value, limit = BOUNDED_MAP) {
  if (!map.has(key) && map.size >= limit) map.delete(map.keys().next().value);
  map.set(key, value);
}

function send(res, status, body, headers = {}) {
  if (res.headersSent) return res.destroy();
  const text = body === null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const isHtml = typeof body === 'string' && /^\s*<!doctype html>/i.test(text);
  res.writeHead(status, {
    'content-type': isHtml ? HTML_TYPE : JSON_TYPE,
    'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // A response that replaces the consent document MUST NOT inherit its form-action permission.
    'content-security-policy': "default-src 'none'; base-uri 'none'",
    'content-length': Buffer.byteLength(text), ...headers,
  });
  res.end(text);
}

function failure(res, error) {
  const headers = {};
  if (error.code === 'invalid_client') headers['www-authenticate'] = `error="invalid_client"`;
  return send(res, error.status, { error: error.code, error_description: error.description }, headers);
}

async function formBody(req) {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== FORM_TYPE) return null;
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > 64 * 1024) { req.resume(); throw new IssuerError(413, 'invalid_request', 'form is too large'); }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64 * 1024) throw new IssuerError(413, 'invalid_request', 'form is too large');
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof IssuerError) throw error;
    throw new IssuerError(400, 'invalid_request', 'form could not be read');
  }
  const text = Buffer.concat(chunks, size).toString('utf8');
  if (Buffer.byteLength(text) !== size) throw new IssuerError(400, 'invalid_request', 'form is not UTF-8');
  const fields = new URLSearchParams(text);
  const result = Object.create(null);
  for (const [key, value] of fields) {
    if (Object.hasOwn(result, key)) throw new IssuerError(400, 'invalid_request', 'each form field must appear once');
    result[key] = value;
  }
  return result;
}

function redirectAuthorization(res, parameters, code, description) {
  const callback = new URL(parameters.redirect_uri);
  callback.searchParams.set('error', code);
  callback.searchParams.set('error_description', description);
  if (parameters.state !== undefined) callback.searchParams.set('state', parameters.state);
  callback.searchParams.set('iss', parameters.issuer);
  return send(res, 302, null, { location: callback.href });
}

/**
 * Local reference AS. `origin` is the exact external issuer URL (including an optional path).
 * `handler` is passed to node:http's createServer; `close` clears only this issuer's memory.
 * Optional subject is a deterministic local account prefix. Every sign-in gets a new delegated subject;
 * refresh preserves it. `audience` and `resources` are configured, never taken from an untrusted CIMD document.
 */
export function createLocalIssuer({
  origin,
  fetchImpl = fetch,
  now = () => Date.now(),
  agentClientId,
  agentRedirectUri,
  audience = 'https://company.example/poppy',
  resources = [audience],
  supportedScopes = ['poppy', 'accounts:read'],
  subject = 'pap-user-local-1',
  parLifetimeSeconds = 90,
  codeLifetimeSeconds = 120,
  accessLifetimeSeconds = 300,
  fetchTimeoutMs = 2_000,
  maxDocumentBytes,
  protectedResources = [],
} = {}) {
  if (typeof origin !== 'string') throw new TypeError('origin is required');
  const issuer = origin.replace(/\/$/, '');
  const asUrl = new URL(issuer);
  if (!['http:', 'https:'].includes(asUrl.protocol) || asUrl.username || asUrl.password || asUrl.search || asUrl.hash) throw new TypeError('origin must be a URL without query, credentials or fragment');
  // A named HTTPS issuer is allowed; the deliberately configured HTTP exception is restricted to loopback.
  if (asUrl.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(asUrl.hostname) && !/^127(\.\d{1,3}){3}$/.test(asUrl.hostname)) throw new TypeError('local issuer HTTP origin must be loopback');
  if (agentClientId && clientUrlProblem(agentClientId) !== null) throw new TypeError('agentClientId must be a loopback client metadata URL');
  if (typeof audience !== 'string' || audience.length === 0 || !Array.isArray(resources) || resources.length === 0 || !resources.includes(audience) || !resources.every((r) => typeof r === 'string' && r.length > 0)) throw new TypeError('audience must be one of the configured resources');
  if (typeof subject !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(subject)) throw new TypeError('subject must be a deterministic local identifier');
  if (!Array.isArray(supportedScopes) || supportedScopes.length === 0 || !supportedScopes.every((s) => typeof s === 'string' && /^\S+$/.test(s))) throw new TypeError('supportedScopes must contain at least one scope');
  for (const seconds of [parLifetimeSeconds, codeLifetimeSeconds, accessLifetimeSeconds]) if (!integer(seconds) || seconds < 1) throw new TypeError('token lifetimes must be positive seconds');

  const key = generateEs256Key();
  const loader = createClientLoader({ fetchImpl, fetchTimeoutMs, ...(maxDocumentBytes ? { maxDocumentBytes } : {}) });
  const assertions = new Map();
  const pars = new Map();
  const codes = new Map();
  const refreshIndex = new Map();
  const tokens = new Map();
  const consumedPars = new Map();
  let subjectCounter = 0;
  let closed = false;

  const metadata = Object.freeze({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    pushed_authorization_request_endpoint: `${issuer}/par`,
    revocation_endpoint: `${issuer}/revoke`,
    jwks_uri: `${issuer}/jwks`,
    grant_types_supported: [...VALID_GRANTS],
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['private_key_jwt'],
    token_endpoint_auth_signing_alg_values_supported: ['ES256'],
    revocation_endpoint_auth_methods_supported: ['private_key_jwt'],
    revocation_endpoint_auth_signing_alg_values_supported: ['ES256'],
    authorization_response_iss_parameter_supported: true,
    require_pushed_authorization_requests: true,
    scopes_supported: [...supportedScopes],
    protected_resources: [...protectedResources],
  });

  function prune(seconds) {
    for (const [replayKey, expiry] of assertions) if (expiry <= seconds) assertions.delete(replayKey);
    for (const [key, par] of pars) if (par.expires <= seconds) pars.delete(key);
    for (const [key, code] of codes) if (code.expires <= seconds) codes.delete(key);
    for (const [key, expiry] of consumedPars) if (expiry <= seconds) consumedPars.delete(key);
    for (const [key, entry] of refreshIndex) if (entry.grant.expires <= seconds) refreshIndex.delete(key);
    for (const [key, access] of tokens) if (access.revoked || access.expires <= seconds) tokens.delete(key);
  }

  async function clientFor(clientId, redirectUri) {
    if (typeof clientId !== 'string' || clientUrlProblem(clientId) !== null) throw new IssuerError(401, 'invalid_client', 'client authentication failed');
    if (agentClientId && clientId !== agentClientId) throw new IssuerError(401, 'invalid_client', 'client authentication failed');
    let client;
    try { client = await loader.loadClient(clientId); }
    catch { throw new IssuerError(503, 'invalid_client', 'client metadata is unavailable'); }
    if (agentRedirectUri && (client.redirectUris.length !== 1 || client.redirectUris[0] !== agentRedirectUri)) throw new IssuerError(401, 'invalid_client', 'client authentication failed');
    if (redirectUri && !client.redirectUris.includes(redirectUri)) throw new IssuerError(400, 'invalid_request', 'redirect_uri does not match the client metadata');
    return client;
  }

  async function authenticate(form) {
    if (!form || form.client_assertion_type !== ASSERTION_TYPE || typeof form.client_assertion !== 'string' || typeof form.client_id !== 'string') throw new IssuerError(401, 'invalid_client', 'client authentication failed');
    let client;
    try {
      const decoded = decodeJws(form.client_assertion);
      const { header, payload } = decoded ?? {};
      if (!decoded || decoded.signature.length !== 64 || header.typ !== 'client-authentication+jwt' || header.alg !== 'ES256' || typeof header.kid !== 'string') throw new Error('assertion shape');
      const seconds = nowSeconds(now);
      prune(seconds);
      if (payload.iss !== form.client_id || payload.sub !== form.client_id || payload.aud !== issuer || !integer(payload.iat) || !integer(payload.exp) || typeof payload.jti !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(payload.jti)) throw new Error('assertion claims');
      if (payload.exp <= seconds || payload.iat > seconds + 30 || payload.exp - payload.iat > 300) throw new Error('assertion lifetime');
      if (assertions.has(`${form.client_id}\0${header.kid}\0${payload.jti}`)) throw new Error('assertion replay');
      client = await clientFor(form.client_id);
      const keySet = await loader.loadKeys(client);
      const jwk = keySet.byKid.get(header.kid);
      if (!jwk || !verifyEs256(decoded, jwk)) throw new Error('assertion signature');
      boundedSet(assertions, `${form.client_id}\0${header.kid}\0${payload.jti}`, payload.exp);
      return { client, decoded, jwk };
    } catch (error) {
      if (error instanceof IssuerError) throw error;
      throw new IssuerError(401, 'invalid_client', 'client authentication failed');
    }
  }

  async function par(req, res) {
    const fields = await formBody(req);
    const { client } = await authenticate(fields);
    if (!fields || fields.response_type !== 'code' || fields.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(fields.code_challenge ?? '') || fields.prompt !== 'consent') throw new IssuerError(400, 'invalid_request', 'PAR requires code, S256 and prompt=consent');
    await clientFor(client.clientId, fields.redirect_uri);
    if (!fields.redirect_uri || !client.redirectUris.includes(fields.redirect_uri)) throw new IssuerError(400, 'invalid_request', 'PAR requires one exact configured redirect_uri');
    if (fields.resource !== undefined && !resources.includes(fields.resource)) throw new IssuerError(400, 'invalid_target', 'resource is not configured');
    if (typeof fields.state !== 'string' || fields.state.length > 512) throw new IssuerError(400, 'invalid_request', 'state is required');
    const scopes = Array.from(new Set((fields.scope ?? '').split(' ').filter(Boolean)));
    if (!scopes.length || scopes.some((scope) => !supportedScopes.includes(scope))) throw new IssuerError(400, 'invalid_scope', 'scope must contain only supported scopes');
    const loginHint = fields.login_hint;
    if (loginHint !== undefined && (typeof loginHint !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(loginHint))) throw new IssuerError(400, 'invalid_request', 'login_hint is not accepted');
    prune(nowSeconds(now));
    const requestUri = REQUEST_PREFIX + token();
    boundedSet(pars, requestUri, {
      clientId: client.clientId, redirectUri: fields.redirect_uri, scope: scopes.join(' '), state: fields.state,
      codeChallenge: fields.code_challenge, expires: nowSeconds(now) + parLifetimeSeconds, loginHint, resource: fields.resource ?? audience,
    });
    return send(res, 201, { request_uri: requestUri, expires_in: parLifetimeSeconds });
  }

  function authorizeParameters(url, posted) {
    const clientId = posted ? posted.client_id : url.searchParams.get('client_id');
    const requestUri = posted ? posted.request_uri : url.searchParams.get('request_uri');
    if (!clientId || !requestUri || (posted ? url.searchParams.size !== 0 : url.searchParams.size !== 2)) throw new IssuerError(400, 'invalid_request', 'authorize accepts the PAR client id and request uri exactly once');
    if (agentClientId && clientId !== agentClientId) throw new IssuerError(400, 'invalid_request_uri', 'request is not available');
    const par = pars.get(requestUri);
    if (!par || par.clientId !== clientId || par.expires <= nowSeconds(now) || consumedPars.has(requestUri)) throw new IssuerError(400, 'invalid_request_uri', 'request_uri was not found or has expired');
    return { par, requestUri, clientId };
  }

  async function authorize(req, res, url, rawUrl) {
    if (rawUrl.includes('#')) throw new IssuerError(400, 'invalid_request', 'fragments are not accepted');
    if (req.method === 'GET') {
      const { par, requestUri, clientId } = authorizeParameters(url, false);
      // Chromium 152 rejected every tested form-action variant, including a matching 'self'. Leave it unset for this
      // loopback-only consent: the fixed action is escaped, active content is disabled, and the POST must bind exact PAR fields.
      return send(res, 200, `<!doctype html><html lang="en"><meta charset="utf-8"><title>Local PAP consent</title><body><main><h1>Local example consent</h1><p>Allow this local personal agent to use scopes <strong>${htmlEscape(par.scope)}</strong>.</p><p>This is a deterministic example, not a password or a real identity.</p><form method="post" action="${htmlEscape(`${issuer}/authorize`)}"><input type="hidden" name="client_id" value="${htmlEscape(clientId)}"><input type="hidden" name="request_uri" value="${htmlEscape(requestUri)}"><label><input type="checkbox" name="consent" value="yes" required> I consent to this local example sign-in.</label><button type="submit">Continue</button></form></main></body></html>`, { 'content-security-policy': "default-src 'none'; base-uri 'none'" });
    }
    const fields = await formBody(req);
    if (!fields || Object.keys(fields).length !== 3) throw new IssuerError(400, 'invalid_request', 'consent is not bound to this pushed request');
    const { par, requestUri } = authorizeParameters(url, fields);
    if (fields.consent !== 'yes') {
      pars.delete(requestUri);
      boundedSet(consumedPars, requestUri, par.expires);
      return redirectAuthorization(res, { redirect_uri: par.redirectUri, state: par.state, issuer }, 'access_denied', 'the local consent was not granted');
    }
    pars.delete(requestUri);
    boundedSet(consumedPars, requestUri, par.expires);
    const code = token();
    const account = par.loginHint ?? `${subject}-${++subjectCounter}`;
    boundedSet(codes, code, { ...par, expires: nowSeconds(now) + codeLifetimeSeconds, sub: account, sid: crypto.randomUUID(), used: false });
    const callback = new URL(par.redirectUri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', par.state);
    callback.searchParams.set('iss', issuer);
    return send(res, 302, null, { location: callback.href });
  }

  function issue(grant) {
    const seconds = nowSeconds(now);
    const jti = crypto.randomUUID();
    const accessToken = signEs256(key.privateKey, { typ: 'at+jwt', alg: 'ES256', kid: key.publicJwk.kid }, {
      iss: issuer, sub: grant.sub, aud: grant.resource, client_id: grant.clientId, scope: grant.scope,
      iat: seconds, exp: seconds + accessLifetimeSeconds, jti, sid: grant.sid,
    });
    const refreshToken = token();
    boundedSet(refreshIndex, refreshToken, { grant, used: false });
    grant.refreshToken = refreshToken;
    grant.accessJti = jti;
    grant.expires = seconds + 2_592_000;
    boundedSet(tokens, jti, { grant, expires: seconds + accessLifetimeSeconds, revoked: false });
    return { access_token: accessToken, token_type: 'Bearer', expires_in: accessLifetimeSeconds, scope: grant.scope, refresh_token: refreshToken };
  }

  function invalidate(grant) {
    grant.family.revoked = true;
    for (const [jti, record] of tokens) if (record.grant.family === grant.family) { record.revoked = true; tokens.delete(jti); }
  }

  async function tokenEndpoint(req, res) {
    const fields = await formBody(req);
    const { client } = await authenticate(fields);
    if (!VALID_GRANTS.includes(fields.grant_type)) throw new IssuerError(400, 'unsupported_grant_type', 'only authorization_code and refresh_token are supported');
    if (fields.grant_type === 'authorization_code') {
      if (typeof fields.code !== 'string' || typeof fields.code_verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(fields.code_verifier)) throw new IssuerError(400, 'invalid_grant', 'authorization code or PKCE verifier is invalid');
      const code = codes.get(fields.code);
      if (!code || code.clientId !== client.clientId || code.expires <= nowSeconds(now) || code.used) throw new IssuerError(400, 'invalid_grant', 'authorization code is invalid');
      if (code.redirectUri !== fields.redirect_uri) throw new IssuerError(400, 'invalid_grant', 'authorization code is invalid');
      code.used = true;
      const challenge = crypto.createHash('sha256').update(fields.code_verifier).digest('base64url');
      const a = Buffer.from(code.codeChallenge);
      const b = Buffer.from(challenge);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { codes.delete(fields.code); throw new IssuerError(400, 'invalid_grant', 'authorization code is invalid'); }
      codes.delete(fields.code);
      const family = { revoked: false };
      const grant = { id: crypto.randomUUID(), family, clientId: client.clientId, sub: code.sub, sid: code.sid, scope: code.scope, originalScope: code.scope, resource: code.resource };
      prune(nowSeconds(now));
      return send(res, 200, issue(grant));
    }
    if (fields.client_id !== client.clientId || typeof fields.refresh_token !== 'string' || fields.code !== undefined || fields.code_verifier !== undefined) throw new IssuerError(400, 'invalid_grant', 'refresh token is invalid');
    const entry = refreshIndex.get(fields.refresh_token);
    if (!entry) throw new IssuerError(400, 'invalid_grant', 'refresh token is invalid');
    const { grant } = entry;
    // Ownership precedes reused-token family revocation: another client must never revoke this grant.
    if (grant.clientId !== client.clientId || grant.family.revoked || grant.expires <= nowSeconds(now)) throw new IssuerError(400, 'invalid_grant', 'refresh token is invalid');
    if (entry.used) { invalidate(grant); throw new IssuerError(400, 'invalid_grant', 'refresh token is invalid'); }
    const originalScopes = grant.originalScope.split(' ');
    // RFC 6749 section 6: omission keeps the original scope, not the previous narrowed response's scope.
    const scopes = fields.scope === undefined ? originalScopes : Array.from(new Set(fields.scope.split(' ').filter(Boolean)));

    if (!scopes.length || scopes.some((scope) => !originalScopes.includes(scope))) throw new IssuerError(400, 'invalid_scope', 'refresh scope must be a subset of the original grant');
    const resource = fields.resource ?? grant.resource;
    if (!resources.includes(resource)) throw new IssuerError(400, 'invalid_target', 'resource is not configured');
    entry.used = true;
    const replacement = { ...grant, scope: scopes.join(' '), resource };
    for (const [jti, record] of tokens) if (record.grant === grant) tokens.delete(jti);
    return send(res, 200, issue(replacement));
  }

  async function revoke(req, res) {
    const fields = await formBody(req);
    const { client } = await authenticate(fields);
    if (typeof fields.token !== 'string' || (fields.token_type_hint !== undefined && !['access_token', 'refresh_token'].includes(fields.token_type_hint))) throw new IssuerError(400, 'unsupported_token_type', 'only access_token and refresh_token are supported');
    const decoded = decodeJws(fields.token);
    if (decoded?.header.alg === 'ES256' && decoded.header.kid === key.publicJwk.kid && verifyEs256(decoded, key.publicJwk)) {
      const record = tokens.get(decoded.payload.jti);
      if (record?.grant.clientId === client.clientId && record.grant.sub === decoded.payload.sub) invalidate(record.grant);
      return send(res, 200, null);
    }
    const entry = refreshIndex.get(fields.token);
    if (entry?.grant.clientId === client.clientId) invalidate(entry.grant);

    return send(res, 200, null);
  }

  function introspect(value) {
    const decoded = decodeJws(value);
    if (!decoded || decoded.header.alg !== 'ES256' || decoded.header.kid !== key.publicJwk.kid || !verifyEs256(decoded, key.publicJwk)) return { active: false };
    const claims = decoded.payload;
    const record = tokens.get(claims.jti);
    if (!record || record.revoked || record.grant.family.revoked || record.expires <= nowSeconds(now) || claims.iss !== issuer || record.grant.sub !== claims.sub) return { active: false };

    return { active: true, ...claims };
  }

  async function handler(req, res) {
    try {
      if (closed || typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//') || req.url.length > 8192) return send(res, 404, { error: 'not_found' });
      const path = String(new URL(req.url, 'http://local.invalid').pathname);
      const prefix = asUrl.pathname === '/' ? '' : asUrl.pathname.replace(/\/$/, '');
      const suffix = path.slice(prefix.length);
      if (!path.startsWith(prefix) || (prefix && !path.startsWith(`${prefix}/`) && path !== prefix)) return send(res, 404, { error: 'not_found' });
      const routes = { '/.well-known/oauth-authorization-server': 'metadata', '/.well-known/openid-configuration': 'metadata', '/jwks': 'jwks', '/par': 'par', '/authorize': 'authorize', '/token': 'token', '/revoke': 'revoke' };
      const route = routes[suffix];
      if (!route) return send(res, 404, { error: 'not_found' });
      if (route === 'metadata' || route === 'jwks') {
        if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed' }, { allow: 'GET' });
        return send(res, 200, route === 'metadata' ? metadata : { keys: [key.publicJwk] }, { 'cache-control': 'public, max-age=60' });
      }
      if (route === 'authorize' && !['GET', 'POST'].includes(req.method)) return send(res, 405, { error: 'method_not_allowed' }, { allow: 'GET, POST' });
      if (route !== 'authorize' && req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
      if (route === 'par') return await par(req, res);
      if (route === 'authorize') return await authorize(req, res, new URL(req.url, issuer), req.url);
      if (route === 'token') return await tokenEndpoint(req, res);
      return await revoke(req, res);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (error instanceof IssuerError) return failure(res, error);
      return send(res, 500, { error: 'server_error', error_description: 'local issuer could not handle the request' });
    }
  }

  return {
    handler,
    metadata,
    publicJwk: key.publicJwk,
    issuer,
    options: Object.freeze({ origin: issuer, audience, agentClientId, agentRedirectUri, resources: [...resources] }),
    introspect,
    isActiveAccessJti(jti) {
      const record = tokens.get(jti);
      return Boolean(record && !record.revoked && !record.grant.family.revoked && record.expires > nowSeconds(now));
    },
    verifyAccessToken(value) {
      const result = introspect(value);
      if (!result.active) throw new Error('access token is inactive');
      const { active, ...claims } = result;
      return claims;
    },
    clientLocationError: clientUrlProblem,
    clearClientCache() { loader.clear(); },
    close() { closed = true; loader.close(); assertions.clear(); pars.clear(); codes.clear(); refreshIndex.clear(); tokens.clear(); consumedPars.clear(); },
  };
}

export { generateEs256Key, decodeJws, signEs256, jwkThumbprint, verifyEs256, validPublicEc } from './crypto.js';
export { clientUrlProblem } from './client.js';
