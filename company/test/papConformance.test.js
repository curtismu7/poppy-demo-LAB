import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createCompanyApp } from '../src/app.js';
import { genEc, signEs256, thumb, buildWorld } from './helpers.js';
import { createLocalIssuer } from '../issuer/index.js';

const TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('a dynamically discovered CIMD document is refused while streaming past its byte cap', async (t) => {
  const world = buildWorld();
  let agentOrigin;
  let ended = false;
  agentOrigin = await listen(t, (req, res) => {
    if (req.url !== '/client.json') return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write(JSON.stringify({ client_id: `${agentOrigin}/client.json`, redirect_uris: [`${agentOrigin}/cb`], jwks_uri: `${agentOrigin}/jwks.json`, padding: '' }).slice(0, -1));
    res.write('x'.repeat(70 * 1024));
    res.end('}');
    ended = true;
  });
  const config = { ...world.config, agentClientId: 'http://127.0.0.1:9/client.json', agentJwksUri: 'http://127.0.0.1:9/jwks.json', discoverAgentKeys: true, supported_versions: {}, enablePapResources: true, enablePapMe: true };
  const company = await listen(t, createCompanyApp({ config, fetchImpl: world.fetchImpl, now: world.clk.now }));
  const response = await fetch(`${company}/poppy/api/v1/tasks`, { headers: { 'poppy-version': '1.0', 'poppy-session': world.session({ htu: `${company}/poppy/api/v1/tasks` }, { delegation: world.delegation({ iss: `${agentOrigin}/client.json` }, { header: { kid: 'agent-key' } }) }) } });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error_description, /agent keys/);
  assert.equal(ended, false, 'an oversized local client document is not drained into memory before rejection');
});

test('CIMD, consent, PAR/PKCE, signed resources, refresh and revocation interoperate over HTTP', { timeout: 10_000 }, async (t) => {
  const agent = genEc(); const delegated = genEc();
  let issuer; let agentOrigin; let companyHandler;
  const as = await listen(t, (req, res) => issuer.handler(req, res));
  const company = await listen(t, (req, res) => companyHandler(req, res));
  issuer = createLocalIssuer({ origin: as, audience: company, protectedResources: [company] });
  t.after(() => issuer.close());
  // Revocation lives in the disposable issuer; this bundled reference pair introspects its signed-token identifier locally.
  const config = { origin: company, issuer: as, issuerJwksUri: `${as}/jwks`, audience: company, agentClientId: 'http://127.0.0.1:9/client.json', agentJwksUri: 'http://127.0.0.1:9/jwks.json', allowLoopback: true, allowLocalEs256: true, discoverAgentKeys: true, supported_versions: {}, enablePapResources: true, enablePapMe: true, isRevokedToken: (jti) => !issuer.isActiveAccessJti(jti) };
  companyHandler = createCompanyApp({ config, fetchImpl: fetch });
  agentOrigin = await listen(t, (req, res) => {
    const documents = { '/client.json': { client_id: `${agentOrigin}/client.json`, redirect_uris: [`${agentOrigin}/cb`], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'private_key_jwt', jwks_uri: `${agentOrigin}/jwks.json`, scope: 'accounts:read' }, '/jwks.json': { keys: [{ ...agent.publicJwk, kid: 'agent-key', alg: 'ES256', use: 'sig' }] } };
    if (!documents[req.url]) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(documents[req.url]));
  });
  const clientId = `${agentOrigin}/client.json`;
  function assertion() {
    const iat = Math.floor(Date.now() / 1000);
    return signEs256({ typ: 'client-authentication+jwt', alg: 'ES256', kid: 'agent-key' }, { iss: clientId, sub: clientId, aud: as, iat, exp: iat + 60, jti: crypto.randomUUID() }, agent.privateKey);
  }
  async function oauth(path, fields) { return fetch(`${as}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_assertion_type: TYPE, client_assertion: assertion(), ...fields }) }); }
  const verifier = crypto.randomBytes(32).toString('base64url');
  const par = await oauth('/par', { response_type: 'code', redirect_uri: `${agentOrigin}/cb`, scope: 'accounts:read', state: 'one', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'consent' });
  assert.equal(par.status, 201, await par.clone().text());
  const uri = (await par.json()).request_uri;
  const authorize = `${as}/authorize?${new URLSearchParams({ client_id: clientId, request_uri: uri })}`;
  assert.match(await (await fetch(authorize)).text(), /Local example consent/);
  const consent = await fetch(`${as}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, request_uri: uri, consent: 'yes' }) });
  assert.equal(consent.status, 302);
  const callback = new URL(consent.headers.get('location'));
  assert.equal(callback.searchParams.get('state'), 'one');
  const tokenResponse = await oauth('/token', { grant_type: 'authorization_code', code: callback.searchParams.get('code'), code_verifier: verifier, redirect_uri: `${agentOrigin}/cb` });
  const tokens = await tokenResponse.json();
  assert.equal(tokenResponse.status, 200, JSON.stringify(tokens));
  const delegation = signEs256({ typ: 'poppy-delegation+jwt', alg: 'ES256', kid: 'agent-key' }, { iss: clientId, jti: 'delegation-1', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, cnf: { jwk: delegated.publicJwk } }, agent.privateKey);
  let sequence = 0;
  async function resource(path, { method = 'GET', accessToken, input } = {}) {
    const iat = Math.floor(Date.now() / 1000);
    const session = signEs256({ typ: 'poppy-session+jwt', alg: 'ES256', kid: thumb(delegated.publicJwk), poppy_dlg: delegation }, { iss: clientId, aud: as, sid: 'session-one', sub: 'person-one', jti: `request-${++sequence}`, iat, htm: method, htu: `${company}${path}`, ...(accessToken ? { ath: crypto.createHash('sha256').update(accessToken).digest('base64url') } : {}) }, delegated.privateKey);
    return fetch(`${company}${path}`, { method, headers: { 'poppy-version': '1.0', 'poppy-session': session, ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), ...(input ? { 'content-type': 'application/json' } : {}) }, ...(input ? { body: JSON.stringify(input) } : {}) });
  }
  assert.equal((await resource('/poppy/api/v1/tasks')).status, 200);
  const created = await resource('/poppy/conversations', { method: 'POST', accessToken: tokens.access_token, input: { id: 'new-one', message: { author: { type: 'agent' }, text: 'Hello' } } });
  assert.equal(created.status, 201, await created.text());
  const me = await resource('/poppy/api/v1/me', { accessToken: tokens.access_token });
  assert.equal(me.status, 200);
  assert.ok((await me.json()).person);
  const refreshed = await oauth('/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, resource: company });
  const rotated = await refreshed.json();
  assert.equal(refreshed.status, 200, JSON.stringify(rotated));
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);
  assert.equal((await issuer.introspect(tokens.access_token)).active, false);
  assert.equal((await resource('/poppy/api/v1/me', { accessToken: tokens.access_token })).status, 401);
  assert.equal((await resource('/poppy/api/v1/me', { accessToken: rotated.access_token })).status, 200);
  const replay = await oauth('/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
  assert.equal(replay.status, 400);
  assert.equal((await resource('/poppy/api/v1/me', { accessToken: rotated.access_token })).status, 401);
});
