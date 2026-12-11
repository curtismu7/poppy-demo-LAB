import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

import { createLocalIssuer, jwkThumbprint } from '../issuer/index.js';
import { createClientLoader } from '../issuer/client.js';

const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const b64u = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function agentKey() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const publicKey = ecdh.getPublicKey();
  const publicJwk = { kty: 'EC', crv: 'P-256', x: publicKey.subarray(1, 33).toString('base64url'), y: publicKey.subarray(33).toString('base64url') };
  return { publicJwk, privateKey: crypto.createPrivateKey({ key: { ...publicJwk, d: ecdh.getPrivateKey().toString('base64url') }, format: 'jwk' }) };
}

function sign(agent, payload, header = {}) {
  const input = `${b64u({ typ: 'client-authentication+jwt', alg: 'ES256', kid: 'agent-key', ...header })}.${b64u(payload)}`;
  return `${input}.${crypto.sign('sha256', Buffer.from(input), { key: agent.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

function assertion(agent, clientId, issuer, now, over = {}, header = {}) {
  const seconds = Math.floor(now() / 1000);
  return sign(agent, { iss: clientId, sub: clientId, aud: issuer, iat: seconds, exp: seconds + 60, jti: crypto.randomUUID(), ...over }, header);
}

async function listen(t, listener) {
  const server = http.createServer(listener);
  t.after(async () => {
    const closing = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    server.closeIdleConnections();
    await closing;
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function fixture(t, options = {}) {
  const responses = new Set();
  const retrieve = async (...args) => {
    const response = await fetch(...args);
    responses.add(response);
    return response;
  };
  t.after(async () => { for (const response of responses) if (!response.bodyUsed) await response.arrayBuffer(); });
  const agent = agentKey();
  let agentListener;
  const agentServer = await listen(t, (req, res) => agentListener(req, res));
  const clientId = `${agentServer.origin}/client.json`;
  const redirectUri = `${agentServer.origin}/cb`;
  const keys = { keys: [{ ...agent.publicJwk, kid: 'agent-key', alg: 'ES256', use: 'sig' }] };
  let metadataCalls = 0;
  let jwksCalls = 0;
  agentListener = (req, res) => {
    let document;
    if (req.url === '/client.json') { metadataCalls++; document = { client_id: clientId, redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'private_key_jwt', jwks_uri: `${agentServer.origin}/jwks.json`, scope: 'poppy accounts:read' }; }
    if (req.url === '/jwks.json') { jwksCalls++; document = keys; }
    if (!document) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(document));
  };
  const clock = { ms: Date.now(), now: () => clock.ms, advance: (n) => { clock.ms += n * 1000; } };
  let issuer = options.issuer ?? null;
  const asServer = issuer ? options.asServer : await listen(t, (req, res) => issuer.handler(req, res));
  const issuerOptions = { origin: asServer.origin, audience: 'https://company.example/poppy', now: clock.now, ...(!issuer ? { agentClientId: clientId, agentRedirectUri: redirectUri, ...options } : {}) };
  issuer = issuer ?? createLocalIssuer({ ...issuerOptions, origin: asServer.origin });
  const all = { agent, agentServer, asServer, issuer, clientId, redirectUri, clock: options.clock ?? clock, keys, retrieve, counts: () => ({ metadataCalls, jwksCalls }) };
  t.after(() => { if (!options.issuer) issuer.close(); });
  all.assertion = (over, header) => assertion(agent, clientId, asServer.origin, clock.now, over, header);
  all.form = (extra = {}) => ({ client_id: clientId, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: all.assertion(), ...extra });
  all.post = async (path, fields) => retrieve(`${asServer.origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
  all.par = async (extra = {}) => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const response = await all.post('/par', all.form({ response_type: 'code', redirect_uri: redirectUri, scope: 'poppy accounts:read', state: 'state-1', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'consent', ...extra }));
    return { response, verifier };
  };
  all.signIn = async ({ par = {}, consent = 'yes' } = {}) => {
    const pushed = await all.par(par);
    const pushedBody = await pushed.response.json();
    assert.equal(pushed.response.status, 201, JSON.stringify(pushedBody));
    const authorization = new URL(`${asServer.origin}/authorize`);
    authorization.search = new URLSearchParams({ client_id: clientId, request_uri: pushedBody.request_uri });
    const view = await retrieve(authorization);
    assert.equal(view.status, 200);
    const html = await view.text();
    assert.match(html, /name="consent"/);
    assert.match(html, new RegExp(`action="${asServer.origin}/authorize"`));
    // The browser submits only the exact form target; the two PAR parameters travel in its bound hidden fields.
    const callback = await retrieve(`${asServer.origin}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, request_uri: pushedBody.request_uri, consent }) });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('content-security-policy'), "default-src 'none'; base-uri 'none'");
    await callback.arrayBuffer();
    const location = new URL(callback.headers.get('location'));
    const tokenResponse = await all.post('/token', all.form({ grant_type: 'authorization_code', redirect_uri: redirectUri, code: location.searchParams.get('code'), code_verifier: pushed.verifier }));
    const tokens = await tokenResponse.json();
    assert.equal(tokenResponse.status, 200, JSON.stringify(tokens));
    return { pushed, pushedBody, location, tokens, verifier: pushed.verifier };
  };
  return all;
}

const payloadOf = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());

async function closeServer(server) {
  const closing = new Promise((resolve) => server.close(resolve));
  server.closeAllConnections();
  server.closeIdleConnections();
  await closing;
}

async function errorBody(response) {
  const body = await response.json();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('pragma'), 'no-cache');
  return body;
}

test('a declared-oversize local client document is cancelled before rejection', async () => {
  let cancelled = false;
  const loader = createClientLoader({ fetchImpl: async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 200, headers: { 'content-type': 'application/json', 'content-length': '65537' } }) });
  await assert.rejects(loader.clientDocument('http://127.0.0.1:5450/client.json'), /could not be loaded/);
  assert.equal(cancelled, true, 'the declared length is not enough: its live body must also be cancelled');
});

test('metadata and public ES256 JWKS are exact and contain no private key', async (t) => {
  const f = await fixture(t);
  for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
    const response = await f.retrieve(`${f.asServer.origin}${path}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
    const meta = await response.json();
    assert.equal(meta.issuer, f.asServer.origin);
    assert.equal(meta.authorization_endpoint, `${f.asServer.origin}/authorize`);
    assert.equal(meta.pushed_authorization_request_endpoint, `${f.asServer.origin}/par`);
    assert.equal(meta.token_endpoint, `${f.asServer.origin}/token`);
    assert.equal(meta.revocation_endpoint, `${f.asServer.origin}/revoke`);
    assert.deepEqual(meta.grant_types_supported, ['authorization_code', 'refresh_token']);
    assert.deepEqual(meta.response_types_supported, ['code']);
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['private_key_jwt']);
    assert.deepEqual(meta.token_endpoint_auth_signing_alg_values_supported, ['ES256']);
    assert.equal(meta.authorization_response_iss_parameter_supported, true);
  }
  const response = await f.retrieve(`${f.asServer.origin}/jwks`);
  const jwks = await response.json();
  assert.equal(jwks.keys.length, 1);
  assert.equal(jwks.keys[0].alg, 'ES256');
  assert.equal(jwks.keys[0].use, 'sig');
  assert.equal(jwks.keys[0].d, undefined);
  assert.ok(jwks.keys[0].kid);
});

test('issuer HTTP is loopback-only; HTTPS remains available for a named reference issuer', () => {
  assert.throws(() => createLocalIssuer({ origin: 'http://issuer.example' }), /loopback/);
  const local = createLocalIssuer({ origin: 'http://127.0.0.1:5453' });
  local.close();
  const secure = createLocalIssuer({ origin: 'https://issuer.example' });
  secure.close();
});

test('real loopback PAR, explicit consent, PKCE and unique ES256 delegated subjects', async (t) => {
  const f = await fixture(t);
  const first = await f.signIn();
  assert.equal(first.location.searchParams.get('state'), 'state-1');
  assert.equal(first.location.searchParams.get('iss'), f.asServer.origin);
  assert.equal(first.pushedBody.expires_in, 90);
  assert.match(first.pushedBody.request_uri, /^urn:ietf:params:oauth:request_uri:/);
  assert.equal(first.tokens.token_type, 'Bearer');
  const claims = payloadOf(first.tokens.access_token);
  assert.equal(typeof jwkThumbprint(f.agent.publicJwk), 'string');
  assert.equal(claims.iss, f.asServer.origin);
  assert.equal(claims.aud, 'https://company.example/poppy');
  assert.equal(claims.client_id, f.clientId);
  assert.equal(first.tokens.scope, 'poppy accounts:read');
  assert.equal(claims.scope, 'poppy accounts:read');
  assert.equal(claims.sub, 'pap-user-local-1-1');
  assert.ok(claims.exp > claims.iat);
  assert.ok(claims.jti);
  assert.equal(claims.cnf, undefined, 'Bearer tokens leave replaceable delegated Session keys out of cnf');
  assert.equal((await f.issuer.introspect(first.tokens.access_token)).active, true);
  assert.equal((await f.issuer.verifyAccessToken(first.tokens.access_token)).sub, claims.sub);
  const second = await f.signIn();
  assert.equal(payloadOf(second.tokens.access_token).sub, 'pap-user-local-1-2');
  assert.notEqual(first.tokens.refresh_token, second.tokens.refresh_token);
  assert.deepEqual(f.counts(), { metadataCalls: 1, jwksCalls: 1 });
});

test('a configured PAR resource survives consent and code exchange', async (t) => {
  const secondary = 'https://secondary.example/accounts';
  const f = await fixture(t, { resources: ['https://company.example/poppy', secondary] });
  const signedIn = await f.signIn({ par: { resource: secondary } });
  assert.equal(payloadOf(signedIn.tokens.access_token).aud, secondary, 'a selected resource is not replaced by the default audience');
  const refreshed = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: signedIn.tokens.refresh_token }));
  assert.equal(refreshed.status, 200);
  const rotated = await refreshed.json();
  assert.equal(payloadOf(rotated.access_token).aud, secondary, 'omitting refresh resource retains the issued resource');
  const restored = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: rotated.refresh_token, resource: 'https://company.example/poppy' }));
  assert.equal(restored.status, 200);
  assert.equal(payloadOf((await restored.json()).access_token).aud, 'https://company.example/poppy', 'explicit refresh can select another configured resource');
});

test('GET never issues a code, consent and malformed browser requests have safe errors', async (t) => {
  const f = await fixture(t);
  const pushed = await f.par();
  const requestUri = (await pushed.response.json()).request_uri;
  const authorization = new URL(`${f.asServer.origin}/authorize?client_id=${encodeURIComponent(f.clientId)}&request_uri=${encodeURIComponent(requestUri)}`);
  const view = await f.retrieve(authorization);
  // Chromium 152 rejects even an explicitly matching 'self'/URL policy on this query-bearing form document.
  // Omitting form-action leaves submission targets unrestricted by CSP, so the fixed action and strict PAR binding remain mandatory.
  assert.equal(view.headers.get('content-security-policy'), "default-src 'none'; base-uri 'none'");
  const html = await view.text();
  assert.match(html, new RegExp(`action="${f.asServer.origin}/authorize"`));
  const denied = await f.retrieve(`${f.asServer.origin}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'consent=no&client_id=' + encodeURIComponent(f.clientId) + '&request_uri=' + encodeURIComponent(requestUri) });
  assert.equal(denied.status, 302);
  assert.equal(denied.headers.get('content-security-policy'), "default-src 'none'; base-uri 'none'");
  const deniedLocation = new URL(denied.headers.get('location'));
  assert.equal(deniedLocation.searchParams.get('error'), 'access_denied');
  assert.equal(deniedLocation.searchParams.get('state'), 'state-1');
  assert.equal(deniedLocation.searchParams.get('iss'), f.asServer.origin);
  assert.equal(deniedLocation.searchParams.get('code'), null);
  const reused = await f.retrieve(authorization);
  assert.equal(reused.status, 400);
  await reused.arrayBuffer();
  const duplicateParameters = await f.retrieve(`${f.asServer.origin}/authorize?client_id=extra`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: f.clientId, request_uri: requestUri, consent: 'yes' }) });
  assert.equal(duplicateParameters.status, 400);
  await duplicateParameters.arrayBuffer();
  const direct = await f.retrieve(`${f.asServer.origin}/authorize?client_id=${encodeURIComponent(f.clientId)}&redirect_uri=${encodeURIComponent(f.redirectUri)}&response_type=code&scope=poppy&code_challenge_method=S256&code_challenge=abc#code=stolen`);
  assert.equal(direct.status, 400);
  assert.equal((await errorBody(direct)).error, 'invalid_request');
  const missing = await f.retrieve(`${f.asServer.origin}/authorize?client_id=${encodeURIComponent(f.clientId)}&request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3Amissing`);
  assert.equal(missing.status, 400);
  assert.equal((await errorBody(missing)).error, 'invalid_request_uri');
});

test("the Company's advertised accounts:read scope needs no invented mandatory poppy scope", async (t) => {
  const f = await fixture(t, { supportedScopes: ['accounts:read'] });
  const { response } = await f.par({ scope: 'accounts:read' });
  assert.equal(response.status, 201, await response.text());
  const metadata = await (await f.retrieve(`${f.asServer.origin}/.well-known/oauth-authorization-server`)).json();
  assert.deepEqual(metadata.scopes_supported, ['accounts:read']);
  const signedIn = await f.signIn({ par: { scope: 'accounts:read' } });
  assert.equal(signedIn.tokens.scope, 'accounts:read');
  assert.equal(payloadOf(signedIn.tokens.access_token).scope, 'accounts:read');
  assert.throws(() => createLocalIssuer({ origin: f.asServer.origin, supportedScopes: [] }), /supportedScopes must contain at least one scope/);
});

test('PAR validates PKCE, prompt, scopes, resource, redirect and duplicate parameters', async (t) => {
  const f = await fixture(t);
  const cases = [
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ prompt: 'none' }, 'invalid_request'],
    [{ scope: 'openid' }, 'invalid_scope'],
    [{ resource: 'https://unknown.example/poppy' }, 'invalid_target'],
    [{ redirect_uri: 'http://127.0.0.1:9/cb' }, 'invalid_request'],
  ];
  for (const [over, error] of cases) {
    const { response } = await f.par(over);
    assert.equal(response.status, 400);
    assert.equal((await errorBody(response)).error, error);
  }
  const base = { client_id: f.clientId, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: f.assertion(), response_type: 'code', redirect_uri: f.redirectUri, scope: 'poppy', code_challenge: crypto.randomBytes(32).toString('base64url'), code_challenge_method: 'S256', prompt: 'consent' };
  const duplicate = await f.retrieve(`${f.asServer.origin}/par`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(base).toString() + '&scope=openid' });
  assert.equal(duplicate.status, 400);
  assert.equal((await errorBody(duplicate)).error, 'invalid_request');
});

test('client assertions enforce typ, signature, aud, lifetime and global jti replay', async (t) => {
  const f = await fixture(t);
  const invalid = [
    [f.assertion({}, { typ: 'JWT' }), 'typ'],
    [f.assertion({}, { alg: 'none' }), 'alg'],
    [f.assertion({ aud: 'https://attacker.example' }), 'aud'],
    [f.assertion({ iss: f.redirectUri }), 'iss'],
    [f.assertion({ exp: Math.floor(f.clock.now() / 1000) - 1 }), 'expired'],
    [f.assertion({ iat: Math.floor(f.clock.now() / 1000) - 900, exp: Math.floor(f.clock.now() / 1000) - 600 }), 'stale'],
  ];
  for (const [client_assertion, label] of invalid) {
    const response = await f.post('/par', { client_id: f.clientId, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion, response_type: 'code', redirect_uri: f.redirectUri, scope: 'poppy', code_challenge: crypto.randomBytes(32).toString('base64url'), code_challenge_method: 'S256', prompt: 'consent' });
    assert.equal(response.status, 401, label);
    assert.equal((await errorBody(response)).error, 'invalid_client');
    assert.match(response.headers.get('www-authenticate'), /invalid_client/);
  }
  const repeated = f.assertion();
  for (let i = 0; i < 2; i++) {
    const response = await f.post('/par', { client_id: f.clientId, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: repeated, response_type: 'code', redirect_uri: f.redirectUri, scope: 'poppy', state: 'state-1', code_challenge: crypto.randomBytes(32).toString('base64url'), code_challenge_method: 'S256', prompt: 'consent' });
    assert.equal(response.status, i === 0 ? 201 : 401);
  }
  const another = agentKey();
  const wrongKey = assertion(another, f.clientId, f.asServer.origin, f.clock.now);
  const response = await f.post('/par', { client_id: f.clientId, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: wrongKey, response_type: 'code', redirect_uri: f.redirectUri, scope: 'poppy', code_challenge: crypto.randomBytes(32).toString('base64url'), code_challenge_method: 'S256', prompt: 'consent' });
  assert.equal(response.status, 401);
});

test('codes bind client, redirect and PKCE and expire and cannot be replayed', async (t) => {
  const f = await fixture(t);
  const signIn = await f.signIn();
  const { response: pushed, verifier } = await f.par();
  const requestUri = (await pushed.json()).request_uri;
  const callback = await f.retrieve(`${f.asServer.origin}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: f.clientId, request_uri: requestUri, consent: 'yes' }) });
  const code = new URL(callback.headers.get('location')).searchParams.get('code');
  const wrongRedirect = await f.post('/token', f.form({ grant_type: 'authorization_code', code, redirect_uri: 'http://127.0.0.1:9/cb', code_verifier: verifier }));
  assert.equal(wrongRedirect.status, 400);
  await wrongRedirect.arrayBuffer();
  const good = await f.post('/token', f.form({ grant_type: 'authorization_code', code, redirect_uri: f.redirectUri, code_verifier: verifier }));
  await good.arrayBuffer();
  assert.equal(good.status, 200);
  const replay = await f.post('/token', f.form({ grant_type: 'authorization_code', code, redirect_uri: f.redirectUri, code_verifier: verifier }));
  assert.equal(replay.status, 400);
  assert.equal((await errorBody(replay)).error, 'invalid_grant');
  const pkcePush = await f.par();
  const pkceUri = (await pkcePush.response.json()).request_uri;
  const pkceCallback = await f.retrieve(`${f.asServer.origin}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: f.clientId, request_uri: pkceUri, consent: 'yes' }) });
  const pkceCode = new URL(pkceCallback.headers.get('location')).searchParams.get('code');
  const badPkce = await f.post('/token', f.form({ grant_type: 'authorization_code', code: pkceCode, redirect_uri: f.redirectUri, code_verifier: crypto.randomBytes(32).toString('base64url') }));
  assert.equal((await errorBody(badPkce)).error, 'invalid_grant');
  const pkceReplay = await f.post('/token', f.form({ grant_type: 'authorization_code', code: pkceCode, redirect_uri: f.redirectUri, code_verifier: pkcePush.verifier }));
  assert.equal((await errorBody(pkceReplay)).error, 'invalid_grant');
  const expiredPush = await f.par();
  const expiredUri = (await expiredPush.response.json()).request_uri;
  const expiredAuth = await f.retrieve(`${f.asServer.origin}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: f.clientId, request_uri: expiredUri, consent: 'yes' }) });
  const expiredCode = new URL(expiredAuth.headers.get('location')).searchParams.get('code');
  f.clock.advance(3 * 60);
  const expired = await f.post('/token', f.form({ grant_type: 'authorization_code', code: expiredCode, redirect_uri: f.redirectUri, code_verifier: expiredPush.verifier }));
  assert.equal(expired.status, 400);
  assert.equal((await errorBody(expired)).error, 'invalid_grant');
  assert.equal((await f.issuer.introspect(signIn.tokens.access_token)).active, true);
});

test('refresh rotates, preserves subject, down-scopes, selects known resource and reacts to reuse', async (t) => {
  const secondary = 'https://secondary.example/accounts';
  const f = await fixture(t, { resources: ['https://company.example/poppy', secondary] });
  const first = await f.signIn();
  const original = payloadOf(first.tokens.access_token);
  const second = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: first.tokens.refresh_token, scope: 'poppy', resource: secondary }));
  const rotated = await second.json();
  assert.equal(second.status, 200, JSON.stringify(rotated));
  assert.notEqual(rotated.refresh_token, first.tokens.refresh_token);
  assert.equal(rotated.scope, 'poppy');
  const claims = payloadOf(rotated.access_token);
  assert.equal(claims.sub, original.sub);
  assert.equal(claims.scope, 'poppy');
  assert.equal(claims.aud, secondary, 'refresh actually selects the non-default configured resource');
  assert.equal((await f.issuer.introspect(first.tokens.access_token)).active, false);
  const restored = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: rotated.refresh_token, scope: 'poppy accounts:read' }));
  assert.equal(restored.status, 200, 'later refresh may use any scope from the original authorization');
  assert.equal(payloadOf((await restored.json()).access_token).scope, 'poppy accounts:read');
  const defaultScope = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: (await f.signIn()).tokens.refresh_token }));
  assert.equal(defaultScope.status, 200);
  assert.equal(payloadOf((await defaultScope.json()).access_token).scope, 'poppy accounts:read');
  for (const over of [{ scope: 'accounts:read' }, { scope: 'unknown' }, { resource: 'https://unknown.example' }]) {
    const independent = await f.signIn();
    const rejected = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: independent.tokens.refresh_token, ...over }));
    if (over.scope === 'accounts:read') { assert.equal(rejected.status, 200); await rejected.arrayBuffer(); }
    else {
      assert.equal(rejected.status, 400);
      assert.equal((await errorBody(rejected)).error, over.resource ? 'invalid_target' : 'invalid_scope');
      const retry = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: independent.tokens.refresh_token }));
      assert.equal(retry.status, 200, 'a rejected scope/resource must not consume a valid refresh token');
      await retry.arrayBuffer();
    }
  }
  const next = await f.signIn();
  const stillValid = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: next.tokens.refresh_token }));
  assert.equal(stillValid.status, 200);
  await stillValid.arrayBuffer();
  const reused = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: first.tokens.refresh_token }));
  await reused.arrayBuffer();
  assert.equal(reused.status, 400);
  assert.equal((await f.issuer.introspect(rotated.access_token)).active, false);
  const familyRevoked = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: rotated.refresh_token }));
  assert.equal(familyRevoked.status, 400);
  await familyRevoked.arrayBuffer();
});

test('two authenticated clients on the same issuer cannot consume, rotate or revoke each other\'s grants', async (t) => {
  const owner = await fixture(t, { agentClientId: undefined, agentRedirectUri: undefined });
  const attacker = await fixture(t, { issuer: owner.issuer, asServer: owner.asServer, clock: owner.clock });
  const first = await owner.signIn({ par: { scope: 'accounts:read' } });
  const stolenRefresh = first.tokens.refresh_token;
  const wrongRotation = await attacker.post('/token', attacker.form({ grant_type: 'refresh_token', refresh_token: stolenRefresh }));
  assert.equal(wrongRotation.status, 400);
  assert.equal((await wrongRotation.json()).error, 'invalid_grant');
  const wrongRevocation = await attacker.post('/revoke', attacker.form({ token: stolenRefresh, token_type_hint: 'refresh_token' }));
  assert.equal(wrongRevocation.status, 200);
  const validRefresh = await owner.post('/token', owner.form({ grant_type: 'refresh_token', refresh_token: stolenRefresh }));
  assert.equal(validRefresh.status, 200, 'a wrong-client attempt must not consume or revoke the owner grant');
  const rotated = await validRefresh.json();
  const attackerReuse = await attacker.post('/token', attacker.form({ grant_type: 'refresh_token', refresh_token: stolenRefresh }));
  assert.equal(attackerReuse.status, 400);
  const ownerCanRotate = await owner.post('/token', owner.form({ grant_type: 'refresh_token', refresh_token: rotated.refresh_token }));
  assert.equal(ownerCanRotate.status, 200, 'a cross-client replay must not trigger family invalidation');
  assert.equal(owner.issuer, attacker.issuer, 'both authenticated CIMD clients must share the actual issuer');
});

test('authenticated revocation cascades access and refresh grants', async (t) => {
  const f = await fixture(t);
  const first = await f.signIn();
  let response = await f.post('/revoke', f.form({ token: first.tokens.access_token, token_type_hint: 'access_token' }));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');
  assert.equal((await f.issuer.introspect(first.tokens.access_token)).active, false);
  response = await f.post('/token', f.form({ grant_type: 'refresh_token', refresh_token: first.tokens.refresh_token }));
  assert.equal(response.status, 400);
  await response.arrayBuffer();
  const second = await f.signIn();
  response = await f.post('/revoke', f.form({ token: second.tokens.refresh_token, token_type_hint: 'refresh_token' }));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');
  assert.equal((await f.issuer.introspect(second.tokens.access_token)).active, false);
  response = await f.post('/revoke', f.form({ token: 'not-a-token' }));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');
});

test('metadata fetching is loopback-only, bounded, never follows redirects and fails closed', async (t) => {
  const key = agentKey();
  let mode = 'big';
  let metadataCalls = 0;
  const server = await listen(t, (req, res) => {
    metadataCalls++;
    if (mode === 'big') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: 'x'.repeat(70_000) })); return; }
    if (mode === 'redirect') { res.writeHead(302, { location: 'https://auth.example/client.json' }).end(); return; }
    if (mode === 'slow') { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"client_id":'); setTimeout(() => res.end(), 75).unref(); return; }
  });
  t.after(() => closeServer(server.server));
  let issuer;
  const as = await listen(t, (req, res) => issuer.handler(req, res));
  issuer = createLocalIssuer({ origin: as.origin, fetchTimeoutMs: 30 });
  t.after(() => issuer.close());
  const clientId = `${server.origin}/client.json`;
  const request = () => fetch(`${as.origin}/par`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: assertion(key, clientId, as.origin, () => Date.now()), response_type: 'code', redirect_uri: `${server.origin}/cb`, scope: 'poppy', code_challenge: crypto.randomBytes(32).toString('base64url'), code_challenge_method: 'S256', prompt: 'consent' }) });
  for (const current of ['big', 'redirect', 'slow']) {
    mode = current;
    issuer.clearClientCache();
    const response = await request();
    assert.equal(response.status, 503, current);
    assert.equal((await errorBody(response)).error, 'invalid_client');
  }
  assert.equal(metadataCalls, 3);
  assert.match(issuer.clientLocationError('https://agent.example/client.json'), /loopback/);
  assert.throws(() => createLocalIssuer({ origin: 'http://127.0.0.1:5451', agentClientId: 'https://agent.example/client.json' }), /loopback/);
});

test('HTTP routes use no-store JSON for malformed, unsupported and oversized requests', async (t) => {
  const f = await fixture(t);
  for (const path of ['/', '/.well-known/oauth-authorization-server/extra']) {
    const response = await f.retrieve(`${f.asServer.origin}${path}`);
    assert.equal(response.status, 404);
    assert.equal((await errorBody(response)).error, 'not_found');
  }
  const method = await f.retrieve(`${f.asServer.origin}/token`);
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'POST');
  await method.arrayBuffer();
  const wrongType = await f.post('/par', {});
  assert.equal((await errorBody(wrongType)).error, 'invalid_client');
  const oversized = await f.retrieve(`${f.asServer.origin}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'x=' + 'a'.repeat(70_000) });
  assert.equal(oversized.status, 413);
  assert.equal((await errorBody(oversized)).error, 'invalid_request');
  const wrongContentType = await f.retrieve(`${f.asServer.origin}/token`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x'.repeat(70_000) });
  assert.equal(wrongContentType.status, 401);
  assert.equal((await errorBody(wrongContentType)).error, 'invalid_client');
  f.issuer.close();
  const closed = await f.retrieve(`${f.asServer.origin}/jwks`);
  assert.equal(closed.status, 404);
  await closed.arrayBuffer();
});
