import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createPapClient, revokeGrant, PapClientError } from '../src/papClient.js';
import { generateEs256Key, jwkThumbprint, decodeJws } from '../src/jose.js';
import { verifyEs256 } from './helpers.js';

const listen = (listener) => new Promise((resolve) => {
  const server = http.createServer(listener);
  server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
});
const close = (server) => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
const stateConversationId = (sessions, workspace) => sessions.get(workspace).steps.findLast((step) => step.kind === 'pap' && step.action === 'conversations').response.body.conversation_id;

const key = generateEs256Key();
const agent = { privateKey: key.privateKey, kid: jwkThumbprint(key.publicJwk) };
const agentKid = agent.kid;
const clientId = 'https://agent.example/client.json';
const delegatedKey = generateEs256Key();
const objectBody = async (req) => {
  let value = '';
  for await (const part of req) value += part;
  return JSON.parse(value);
};
const formBody = async (req) => new URLSearchParams(await new Response(req).text());

async function fixture(t, { firstStatus = 401, refreshError, forceAccessToken = true, holdToken = false, fetchImpl = (...args) => fetch(...args), response401, challenge401 = true } = {}) {
  const requests = [];
  const tokenForms = [];
  const revocationForms = [];
  let tokenNumber = 0;
  let endpoints;
  let issuerMeta;
  let releaseToken;
  const tokenGate = holdToken ? new Promise((resolve) => { releaseToken = resolve; }) : null;
  const { server, origin } = await listen(async (req, res) => {
    if (req.url === '/token') {
      const form = await formBody(req);
      tokenForms.push(form);
      if (refreshError) { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: refreshError })); return; }
      tokenNumber += 1;
      if (tokenGate) await tokenGate;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        access_token: `access-${tokenNumber}`, refresh_token: `refresh-${tokenNumber}`,
        token_type: 'Bearer', expires_in: 60, scope: form.get('scope'),
      }));
      return;
    }
    if (req.url === '/revoke') {
      revocationForms.push(await formBody(req));
      res.writeHead(200).end();
      return;
    }
    if (req.url === '/.well-known/oauth-protected-resource') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ resource: `${origin}/poppy` }));
      return;
    }
    const resource = { method: req.method, url: req.url, headers: req.headers, path: new URL(req.url, origin).pathname };
    if (req.method === 'POST') resource.body = await objectBody(req);
    requests.push(resource);
    if (req.url.startsWith('/poppy/api/v1/tasks')) {
      if (req.headers.authorization) { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_request' })); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ feedback: { endpoint: endpoints.feedback } }));
      return;
    }
    const invalid = !response401 && forceAccessToken && (requests.length === 1 && firstStatus === 401 || req.headers.authorization === 'Bearer stale');
    if (invalid) {
      res.writeHead(401, { 'content-type': 'application/json', ...(challenge401 ? { 'www-authenticate': 'Bearer error="invalid_token"' } : {}) }).end(response401 ?? JSON.stringify({ error: 'invalid_token' }));
      return;
    }
    res.writeHead(req.method === 'POST' && req.url === '/poppy/conversations' ? 201 : 200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, echo: resource.body ?? null }));
  });
  t.after(() => close(server));
  const issuer = `${origin}/as/tenant`;
  const resource = `${origin}/poppy`;
  const poppyUrl = `${origin}/poppy/1.0.json`;
  const discovery = {
    origin,
    resource: { resource },
    poppy: {
      protocol_version: '1.0', requested_version: '1.0',
      tasks: { service_metadata: `${origin}/poppy/api/v1/tasks` },
      agent: { protocols: [{ type: 'poppy', service_metadata: `${origin}/poppy/conversations` }] },
      services: { feedback: { service_metadata: `${origin}/poppy/api/v1/feedback` } },
    },
  };
  endpoints = {
    tasks: `${origin}/poppy/api/v1/tasks`, conversations: `${origin}/poppy/conversations`,
    feedback: `${origin}/poppy/api/v1/feedback`,
    poppyUrl,
  };
  issuerMeta = {
    issuer, token_endpoint: `${origin}/token`, revocation_endpoint: `${origin}/revoke`,
    protected_resources: [{ resource_metadata: `${origin}/.well-known/oauth-protected-resource` }],
  };
  const grant = { accessToken: 'stale', refreshToken: 'refresh-0', scope: 'accounts:read', resource };
  const session = {
    grant,
    getIdentity() {
      return { sub: 'usr-existing-random', sid: 'sid-existing', delegatedKey, clientId, issuer, scope: 'accounts:read', resource };
    },
    setGrant(next) {
      this.grant = next;
      // A direct client test is intentionally not coupled to the Express session store.
      if (forceAccessToken) args.accessToken = next?.accessToken;
    },
  };
  const args = { session, discovery, issuerMeta, url: endpoints.conversations, method: 'POST', body: { id: 'request-one', message: { author: { type: 'agent' }, text: 'hello' } } };
  const client = createPapClient({ agent, fetchImpl });
  return { client, args, session, grant, discovery, issuerMeta, requests, tokenForms, revocationForms, endpoints, resource, issuer, origin, poppyUrl, releaseToken };
}

test('POST signs a real Session with query-free htu and a fresh delegation; same-session retry has new jti and ath', async (t) => {
  const f = await fixture(t);
  f.args.url = `${f.endpoints.conversations}?requested=one`;
  f.args.body = { ...f.args.body, wait: '0' };
  const first = await f.client.requestResource(f.args);
  assert.equal(first.status, 200, 'a pre-1.0 fallback is not a hidden test server');
  assert.equal(f.tokenForms.length, 1);
  const form = f.tokenForms[0];
  assert.equal(form.get('grant_type'), 'refresh_token');
  assert.equal(form.get('refresh_token'), 'refresh-0');
  assert.equal(form.get('scope'), 'accounts:read');
  assert.equal(form.get('resource'), f.resource);
  const assertion = verifyEs256(form.get('client_assertion'), key.publicJwk);
  assert.equal(assertion.ok, true);
  assert.equal(assertion.payload.aud, f.issuer);
  assert.equal(assertion.payload.jti.length > 10, true);
  assert.equal(f.requests.length, 2, 'exactly one retry');
  assert.deepEqual(f.requests.map((r) => r.url), [f.args.url.slice(f.origin.length), f.args.url.slice(f.origin.length)]);
  const sessions = f.requests.map((r) => decodeJws(r.headers['poppy-session']));
  assert.equal(sessions[0].payload.htu, f.endpoints.conversations, 'the actual request query is not signed into htu');
  assert.equal(sessions[0].payload.htm, 'POST');
  assert.equal(sessions[0].payload.sub, 'usr-existing-random');
  assert.equal(sessions[0].payload.sid, 'sid-existing');
  assert.notEqual(sessions[0].payload.jti, sessions[1].payload.jti);
  assert.equal(sessions[1].payload.ath, crypto.createHash('sha256').update('access-1').digest('base64url'));
  assert.equal(verifyEs256(f.requests[1].headers['poppy-session'], decodeJws(sessions[1].header.poppy_dlg).payload.cnf.jwk).ok, true);
  assert.equal(verifyEs256(sessions[1].header.poppy_dlg, key.publicJwk).ok, true);
  assert.equal(decodeJws(sessions[1].header.poppy_dlg).payload.cnf.jwk.d, undefined);
  assert.equal(f.requests[0].headers['poppy-version'], '1.0');
  assert.equal(f.requests[1].headers['poppy-version'], '1.0');
  assert.equal(f.session.grant.refreshToken, 'refresh-1');
});

test('tasks never carry an access token and are available signed out', async (t) => {
  const f = await fixture(t);
  f.args = { ...f.args, url: f.endpoints.tasks, method: 'GET', body: undefined, accessToken: undefined };
  const response = await f.client.requestResource(f.args);
  assert.equal(response.status, 200);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].headers.authorization, undefined);
  assert.equal(decodeJws(f.requests[0].headers['poppy-session']).payload.ath, undefined);
  f.session.grant = { accessToken: 'must-not-be-sent', refreshToken: 'refresh' };
  await f.client.requestResource(f.args);
  assert.equal(f.requests[1].headers.authorization, undefined);
  assert.equal(f.tokenForms.length, 0);
});

test('a signed-out POST conversation is allowed, while its optional access token is never invented', async (t) => {
  const f = await fixture(t, { forceAccessToken: false });
  for (const accessToken of [undefined, 'signed-in-access']) {
    const r = await f.client.requestResource({ ...f.args, accessToken });
    assert.equal(r.status, 201, await r.text());
    const sent = f.requests.at(-1);
    assert.equal(sent.headers.authorization, accessToken ? `Bearer ${accessToken}` : undefined);
    assert.equal(sent.body.message.author.type, 'agent');
  }
  assert.equal(f.tokenForms.length, 0);
});

test('invalid_grant clears the grant and returns that response without retrying the resource', async (t) => {
  const f = await fixture(t, { refreshError: 'invalid_grant' });
  f.args.url = f.endpoints.feedback;
  f.args.body = { task: 'Example', description: 'Not supported' };
  const r = await f.client.requestResource(f.args);
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'invalid_grant' });
  assert.equal(f.requests.length, 1);
  assert.equal(f.tokenForms.length, 1);
  assert.equal(f.session.grant, null);
});

test('version comes from the selected discovery document and cross-origin descendants are refused without a socket', async (t) => {
  const f = await fixture(t);
  f.args.url = f.endpoints.tasks;
  f.args.method = 'GET';
  f.args.body = undefined;
  f.args.accessToken = undefined;
  f.discovery.poppy.requested_version = '1.1';
  await f.client.requestResource(f.args);
  assert.equal(f.requests[0].headers['poppy-version'], '1.1');
  const evil = 'http://127.0.0.1:1/poppy/api/v1/feedback';
  f.discovery.poppy.services.feedback.service_metadata = evil;
  await assert.rejects(() => f.client.requestResource({ ...f.args, method: 'POST', url: evil, body: { task: 'x', description: 'x' } }), (e) => e instanceof PapClientError && e.code === 'resource_url_not_advertised');
  const escaped = f.endpoints.feedback.replace('/feedback', '/%66eedback');
  await assert.rejects(() => f.client.requestResource({ ...f.args, method: 'POST', url: escaped, body: { task: 'x', description: 'x' } }), (e) => e instanceof PapClientError && e.code === 'resource_url_not_advertised');
});

test('refresh retains the grant scope/resource when later configuration changes', async (t) => {
  const f = await fixture(t);
  f.session.getIdentity = () => ({ sub: 'usr-existing-random', sid: 'sid-existing', delegatedKey, clientId, issuer: f.issuer, scope: 'new-scope', resource: 'https://other.invalid/' });
  await f.client.requestResource(f.args);
  assert.equal(f.tokenForms[0].get('scope'), 'accounts:read');
  assert.equal(f.tokenForms[0].get('resource'), f.resource);
});

test('refresh endpoint metadata and registered-client assertions are preserved', async (t) => {
  const f = await fixture(t);
  f.session.getIdentity = () => ({ sub: 'usr-existing-random', sid: 'sid-existing', delegatedKey, clientId: '00000000-0000-4000-8000-000000000000', issuer: f.issuer, scope: 'accounts:read', assertionAud: 'endpoint', assertionTyp: 'JWT' });
  await f.client.requestResource(f.args);
  const a = decodeJws(f.tokenForms[0].get('client_assertion'));
  assert.equal(a.header.alg, 'ES256');
  assert.equal(a.header.kid, agent.kid);
  assert.equal(a.header.typ, 'JWT');
  assert.equal(a.payload.iss, '00000000-0000-4000-8000-000000000000');
  assert.equal(a.payload.aud, `${f.origin}/token`, 'endpoint-audience refresh names the actual token endpoint');
  assert.notEqual(f.tokenForms[0].get('client_id'), clientId);
});

test('revocation on the reusable client preserves the issuer authentication behavior', async (t) => {
  const f = await fixture(t);
  const promise = f.client.revokeGrant({ session: f.session, discovery: f.discovery, issuerMeta: { issuer: f.issuer, revocation_endpoint: `${f.origin}/revoke` } });
  assert.equal(f.session.grant, null, 'local logout is immediate, before the HTTP response');
  assert.equal((await promise).status, 200);
});

// Kept separate from the app adapter test: this client uses real key material and no mocked fetch.
test('standalone revokeGrant helper supports registered assertions and clears the session synchronously', async (t) => {
  const f = await fixture(t);
  f.session.getIdentity = () => ({ sub: 'usr-existing-random', sid: 'sid-existing', delegatedKey, clientId: 'registered-client', issuer: f.issuer, assertionAud: 'endpoint', assertionTyp: 'JWT' });
  const r = await revokeGrant({ agent, fetchImpl: fetch, session: f.session, discovery: f.discovery, issuerMeta: { issuer: f.issuer, revocation_endpoint: `${f.origin}/revoke` } });
  assert.equal(r.status, 200);
  assert.equal(f.revocationForms.length, 1);
  assert.equal(f.revocationForms[0].get('token'), 'refresh-0');
  assert.equal(f.revocationForms[0].get('token_type_hint'), 'refresh_token');
  assert.equal(f.revocationForms[0].get('client_id'), 'registered-client');
  assert.equal(decodeJws(f.revocationForms[0].get('client_assertion')).payload.aud, `${f.origin}/revoke`, 'endpoint-audience revocation names the actual revocation endpoint');
  assert.equal(decodeJws(f.revocationForms[0].get('client_assertion')).header.typ, 'JWT');
  assert.equal(f.session.grant, null);
});

test('a refresh already in flight cannot restore a grant that signout cleared', async (t) => {
  const f = await fixture(t, { holdToken: true });
  const pending = f.client.requestResource(f.args);
  while (!f.tokenForms.length) await new Promise((resolve) => setImmediate(resolve));
  const revocation = f.client.revokeGrant({ session: f.session, discovery: f.discovery, issuerMeta: f.issuerMeta });
  assert.equal(f.session.grant, null);
  f.releaseToken();
  const response = await pending;
  assert.equal(response.status, 401, 'a stale refresh never authorizes a new resource attempt');
  assert.deepEqual(await response.json(), { error: 'invalid_token' }, 'the original refusal remains readable when its refresh loses to signout');
  assert.equal(f.requests.length, 1);
  assert.equal((await revocation).status, 200);
  assert.equal(f.session.grant, null);
});

test('two concurrent calls on the same stale grant share one refresh and one winning access token', async (t) => {
  const f = await fixture(t, { holdToken: true });
  const stale = f.session.grant;
  const responsesPending = Promise.all([
    f.client.requestResource(f.args),
    f.client.requestResource({ ...f.args, body: { id: 'second', message: { author: { type: 'agent' }, text: 'second' } } }),
  ]);
  while (!f.tokenForms.length) await new Promise((resolve) => setImmediate(resolve));
  f.releaseToken();
  const responses = await responsesPending;
  assert.deepEqual(responses.map((response) => response.status), [201, 201]);
  assert.equal(f.tokenForms.length, 1, 'both callers await the same refresh');
  assert.notEqual(f.session.grant, stale);
  assert.equal(f.session.grant.accessToken, 'access-1');
  assert.equal(f.session.grant.refreshToken, 'refresh-1');
  assert.ok(f.requests.every((request) => ['Bearer stale', 'Bearer access-1'].includes(request.headers.authorization)));
});

test('a large 401 body is inspected with a bounded clone and the actual refusal remains readable', async (t) => {
  const payload = '{"error":"invalid_token","padding":"' + 'x'.repeat(128 * 1024);
  let original;
  const f = await fixture(t, {
    // The standardized challenge says this oversized body is refreshable; its body still needs
    // only bounded inspection. A full clone.text() fails the test to prove the memory bound.
    response401: payload,
    challenge401: true,
    fetchImpl: async (url, options) => {
      if (!String(url).endsWith('/poppy/conversations')) return fetch(url, options);
      if (new URL(url).pathname === '/poppy/conversations' && options.headers?.authorization === 'Bearer access-1') return fetch(url, options);
      original = new Response(payload, { status: 401, headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer error="invalid_token"' } });
      const clone = original.clone.bind(original);
      original.clone = () => {
        const inspected = clone();
        inspected.text = async () => { throw new Error('an unbounded clone.text() is refused by this regression'); };
        return inspected;
      };
      return original;
    },
  });
  const response = await f.client.requestResource(f.args);
  assert.equal(f.tokenForms.length, 1, 'the bounded clone and standard challenge identify one refresh');
  assert.equal(f.tokenForms[0].get('refresh_token'), 'refresh-0', 'the refresh was sent through the real HTTP fixture');
  assert.equal(response.status, 201, 'the rotated access token makes the real conversation-creation retry succeed');
  original.clone = Response.prototype.clone;
  assert.ok((await original.text()).startsWith('{"error":"invalid_token","padding":"'), 'the actual original refusal is not consumed by inspection');
});

test('failed refresh reads chunked and declared oversized OAuth errors with the same cap', async (t) => {
  const largeError = JSON.stringify({ error: 'temporarily_unavailable', padding: 'x'.repeat(128 * 1024) });
  for (const [label, streamed] of [['chunked', true], ['declared content-length', false]]) {
    const f = await fixture(t, { fetchImpl: async (url, options) => {
      if (!String(url).endsWith('/token')) return fetch(url, options);
      if (streamed) {
        const bytes = new TextEncoder().encode(largeError); let offset = 0;
        return new Response(new ReadableStream({ pull(controller) {
          if (offset >= bytes.length) return controller.close();
          controller.enqueue(bytes.subarray(offset, offset += 8 * 1024));
        } }), { status: 503, headers: { 'content-type': 'application/json' } });
      }
      return new Response(largeError, { status: 503, headers: { 'content-type': 'application/json' } });
    } });
    const response = await f.client.requestResource(f.args);
    assert.equal(response.status, 400, label);
    assert.deepEqual(await response.json(), { error: 'upstream_error' }, `${label}: an unreadable upstream body is not assigned an invented OAuth error code`);
  }
});

test('PAP adapter rejects clipped Company success and error responses instead of proxying clipping text', async (t) => {
  const { createApp } = await import('../src/app.js');
  const { createHealth } = await import('../src/health.js');
  const { createSessions } = await import('../src/sessions.js');
  const { discover } = await import('../src/discover.js');
  const agentBase = 'http://127.0.0.1:5450';
  const companyOrigin = 'https://company.invalid';
  const issuer = 'https://issuer.invalid/as';
  const run = async ({ action, status, expectedStatus, expectedBody }) => {
    let companyCalls = 0;
    let metadataCalls = 0;
    const appFetch = async (input) => {
      const url = String(input);
      if (url === `${companyOrigin}/.well-known/poppy.json`) return Response.json({ protocol_version: '1.0', organization: { domain: 'company.invalid' }, auth: { issuer, scopes: {} }, agent: { protocols: [{ type: 'poppy', endpoint: `${companyOrigin}/poppy/conversations` }] }, tasks: { endpoint: `${companyOrigin}/poppy/api/v1/tasks` } });
      if (url === `${companyOrigin}/.well-known/oauth-protected-resource`) return Response.json({ resource: companyOrigin, authorization_servers: [issuer] });
      if (url === `${issuer}/.well-known/oauth-authorization-server`) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, code_challenge_methods_supported: ['S256'] });
      if (url === `${companyOrigin}/poppy/api/v1/tasks` && ++metadataCalls === 1) return Response.json({ feedback: { endpoint: `${companyOrigin}/poppy/api/v1/tasks/feedback` } });
      if ([`${companyOrigin}/poppy/conversations/conversation/events`, `${companyOrigin}/poppy/api/v1/tasks`].includes(url)) { companyCalls += 1; return new Response('x'.repeat((action === 'events' ? 400 : 300) * 1024 + (action === 'events' ? 50_000 : 1)), { status }); }
      throw new Error(`unexpected request: ${url}`);
    };
    const sessions = createSessions();
    const seeded = sessions.get('bounded-pap');
    seeded.config = { origin: companyOrigin, issuer, issuerClaim: issuer, client: { id: `${agentBase}/client.json` }, tokenEndpoint: `${issuer}/token` };
    seeded.discovery = await discover(companyOrigin, { fetchImpl: appFetch });
    seeded.issuerMeta = { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, code_challenge_methods_supported: ['S256'] };
    seeded.delegated = key;
    const app = createApp({ agent: { privateKey: key.privateKey, publicJwk: key.publicJwk, kid: agentKid }, baseUrl: agentBase, sessions, health: createHealth({ runChecks: async () => [], intervalMs: 3_600_000 }), fetchImpl: appFetch, log() {} });
    const { server: appServer, origin: appOrigin } = await listen(app);
    t.after(() => close(appServer));
    const response = await fetch(`${appOrigin}/api/call`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'bounded-pap' }, body: JSON.stringify(action === 'events' ? { action, conversation_id: 'conversation' } : { action }) });
    const body = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify({ body, step: sessions.get('bounded-pap').steps.at(-1) }).slice(0, 1000));
    assert.deepEqual(body, expectedBody);
    assert.equal(companyCalls, 1, `Company returned ${status} exactly once`);
    assert.equal(sessions.get('bounded-pap').steps.at(-1).response.body.error, expectedBody.error);
  };
  const tooLarge = { error: 'response_too_large', message: 'The Company response exceeds the permitted size limit.' };
  await run({ action: 'events', status: 202, expectedStatus: 502, expectedBody: tooLarge });
  await run({ action: 'events', status: 400, expectedStatus: 400, expectedBody: { error: 'upstream_error' } });
  await run({ action: 'tasks', status: 200, expectedStatus: 502, expectedBody: tooLarge });
});

test('the actual agent reads a maximum-size auxiliary-content event with its bounded metadata margin', async (t) => {
  const { createApp } = await import('../src/app.js');
  const { createHealth } = await import('../src/health.js');
  const { createSessions } = await import('../src/sessions.js');
  const { discover } = await import('../src/discover.js');
  const { createCompanyApp } = await import('../../company/src/app.js');
  const { buildWorld } = await import('../../company/test/helpers.js');
  const base = 'https://agent.example';
  const identity = { sid: 'auxiliary-sid', delegatedKey, clientId, issuer: 'https://auth.example/env1/as' };
  const appFetch = async (url, init) => String(url) === `${base}/jwks.json`
    ? Response.json({ keys: [{ ...key.publicJwk, kid: agentKid, alg: 'ES256', use: 'sig' }] })
    : fetch(url, init);
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const world = buildWorld({ origin, agentClientId: clientId, agentJwksUri: `${base}/jwks.json`, agent });
  server.on('request', createCompanyApp({ config: { ...world.config, supported_versions: { '1.0': `${origin}/.well-known/poppy.json` } }, fetchImpl: appFetch, now: world.clk.now }));
  t.after(() => close(server));
  const companyDiscovery = await (await fetch(`${origin}/.well-known/poppy.json`)).json();
  const discovery = { origin, resource: { resource: origin }, poppy: { ...companyDiscovery, requested_version: '1.0' } };
  const client = createPapClient({ agent, fetchImpl: appFetch, now: world.clk.now });
  const sessions = createSessions();
  const seeded = sessions.get('auxiliary-event');
  identity.sub = sessions.userId('auxiliary-event', identity.issuer);
  const session = { grant: null, getIdentity: () => identity };
  const auxiliary = { id: 'auxiliary-boundary', message: { author: { type: 'agent' }, text: 'maximum auxiliary event', data: { retained: '' }, context: { retained: true }, extensions: { 'example.invalid/proof': { retained: true } } } };
  const prefixLength = Buffer.byteLength(JSON.stringify(auxiliary));
  auxiliary.message.data.retained = 'x'.repeat(400 * 1024 - prefixLength);
  assert.equal(Buffer.byteLength(JSON.stringify(auxiliary)), 400 * 1024, 'the request reaches, but does not exceed, the inclusive bounded transport cap');
  const created = await client.requestResource({ session, discovery, issuerMeta: { issuer: identity.issuer }, url: `${origin}/poppy/conversations`, method: 'POST', body: auxiliary });
  const createdBody = await created.clone().json();
  assert.equal(created.status, 201, JSON.stringify(createdBody).slice(0, 200));
  const conversationId = createdBody.conversation_id;
  // Create the actual Express app with the same reusable session's signed-out identity.
  // Its small /api/call selection envelope then exercises the real PAP event-response reader.
  seeded.config = { origin, issuer: identity.issuer, issuerClaim: identity.issuer, client: { id: clientId }, tokenEndpoint: `${identity.issuer}/token` };
  seeded.sid = identity.sid;
  seeded.delegated = delegatedKey;
  seeded.discovery = discovery;
  seeded.issuerMeta = { issuer: identity.issuer };
  const app = createApp({ agent: { privateKey: key.privateKey, publicJwk: key.publicJwk, kid: agentKid }, baseUrl: base, sessions, health: createHealth({ runChecks: async () => [], intervalMs: 3_600_000 }), fetchImpl: appFetch, log() {}, now: world.clk.now });
  const { server: appServer, origin: appOrigin } = await listen(app);
  t.after(() => close(appServer));
  const response = await fetch(`${appOrigin}/api/call`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'auxiliary-event' }, body: JSON.stringify({ action: 'events', conversation_id: conversationId }) });
  const page = await response.json();
  assert.equal(response.status, 202, JSON.stringify(page).slice(0, 200));
  assert.deepEqual(page.events[0].message.data.retained, auxiliary.message.data.retained, 'all auxiliary content survives real storage and the real agent response reader');
  assert.ok(Buffer.byteLength(JSON.stringify(page)) > 400 * 1024, 'the event metadata is outside the request content bound');
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 401 * 1024, 'the event page remains within the explicit bounded metadata margin');
});

test('typed app routes complete actual discovery, issuer sign-in, tasks and signout', async (t) => {
  const { completeLocalSignIn } = await import('./localSignIn.js');
  const { createApp } = await import('../src/app.js');
  const { createCompanyApp } = await import('../../company/src/app.js');
  const { createLocalIssuer } = await import('../../company/issuer/index.js');
  const { createHealth } = await import('../src/health.js');
  const { createSessions } = await import('../src/sessions.js');
  const port = await new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const agentBase = `http://127.0.0.1:${port}`;
  const agentObject = { privateKey: key.privateKey, publicJwk: key.publicJwk, kid: agentKid };
  const sessions = createSessions();
  const app = createApp({ agent: agentObject, baseUrl: agentBase, sessions, health: createHealth({ runChecks: async () => [], intervalMs: 3_600_000 }), fetchImpl: fetch, log() {} });
  const appServer = await new Promise((resolve) => { const s = http.createServer(app).listen(port, '127.0.0.1', () => resolve(s)); });
  t.after(() => close(appServer));
  const companyProbe = await new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const companyOrigin = `http://127.0.0.1:${companyProbe}`;
  const asProbe = await new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const asOrigin = `http://127.0.0.1:${asProbe}`;
  const localIssuer = createLocalIssuer({ origin: asOrigin, agentClientId: `${agentBase}/client.json`, agentRedirectUri: `${agentBase}/cb`, audience: companyOrigin, resources: [companyOrigin], protectedResources: [companyOrigin], supportedScopes: ['accounts:read'] });
  const asServer = http.createServer(localIssuer.handler);
  await new Promise((resolve) => asServer.listen(asProbe, '127.0.0.1', resolve));
  const asPort = asServer.address().port;
  t.after(() => { localIssuer.close(); return close(asServer); });
  const companyServer = http.createServer(createCompanyApp({ config: { origin: companyOrigin, issuer: asOrigin, issuerJwksUri: `${asOrigin}/jwks`, audience: companyOrigin, agentJwksUri: `${agentBase}/jwks.json`, agentClientId: `${agentBase}/client.json`, supported_versions: { '1.0': `${companyOrigin}/.well-known/poppy.json` }, enablePapMe: true, allowLocalEs256: true, allowLoopback: true, orgName: 'Reference Company' } }));
  await new Promise((resolve) => companyServer.listen(companyProbe, '127.0.0.1', resolve));
  t.after(() => close(companyServer));
  const post = (path, body) => fetch(`${agentBase}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'pap-e2e' }, body: JSON.stringify(body ?? {}) });
  const signIn = async (extra = {}) => {
    let response = await post('/api/discover', { origin: companyOrigin, issuer: asOrigin });
    assert.equal(response.status, 200, await response.text());
    response = await post('/api/authorize', { scope: 'accounts:read', ...extra });
    const authorization = await response.json();
    assert.equal(response.status, 200, JSON.stringify(authorization));
    await completeLocalSignIn(authorization);
  };
  await signIn();
  const parStep = sessions.get('pap-e2e').steps.find((step) => step.kind === 'par');
  const localPar = new URLSearchParams(parStep.request.body);
  assert.equal(localPar.get('prompt'), 'consent', 'the opted-in local issuer receives its required explicit consent');
  assert.equal(localPar.has('resource'), false, 'the default flow retains its no-resource parameter behavior');
  const firstSid = sessions.get('pap-e2e').sid;
  let response = await post('/api/call', { action: 'tasks' });
  assert.equal(response.status, 200, await response.text());
  response = await post('/api/call', { action: 'conversations', id: 'first-account', text: 'First account' });
  assert.equal(response.status, 201, await response.text());
  // Unknown actions and caller-selected resource targets are refused without becoming an outbound URL.
  response = await post('/api/call', { action: 'unknown', url: 'https://not-discovered.invalid/' });
  assert.equal(response.status, 400);
  response = await post('/api/call', { action: 'events', conversation_id: '../other', url: 'https://not-discovered.invalid/' });
  assert.equal(response.status, 400);
  response = await post('/api/signout');
  const loggedOut = await response.json();
  assert.equal(loggedOut.ok, true);
  await signIn({ resource: true });
  assert.notEqual(sessions.get('pap-e2e').sid, firstSid, 'a different access-token subject never inherits the previous local account Session binding');
  assert.equal(sessions.get('pap-e2e').papRoutes, null, 'rediscovery never leaves cached routes from earlier service metadata');
  const resourcePar = new URLSearchParams(sessions.get('pap-e2e').steps.filter((step) => step.kind === 'par').at(-1).request.body);
  assert.equal(resourcePar.get('resource'), companyOrigin, 'explicit opt-in reaches the local issuer');
  assert.equal(sessions.get('pap-e2e').grant.resource, companyOrigin, 'the accepted PAR resource is retained through consent and code exchange');
  assert.equal(sessions.get('pap-e2e').token.claims.aud, companyOrigin);
  response = await post('/api/call', { action: 'conversations', id: 'second-account', text: 'A distinct new local account' });
  assert.equal(response.status, 201, await response.text());
  const largeText = 'x'.repeat(64_000);
  const secondAccount = stateConversationId(sessions, 'pap-e2e');
  response = await post('/api/call', { action: 'messages', conversation_id: secondAccount, id: 'large-one', text: largeText });
  assert.equal(response.status, 202, await response.text());
  response = await post('/api/call', { action: 'messages', conversation_id: secondAccount, id: 'large-two', text: largeText });
  assert.equal(response.status, 202, await response.text());
  response = await post('/api/call', { action: 'events', conversation_id: secondAccount });
  const firstPage = await response.json();
  assert.equal(response.status, 202);
  assert.ok(Array.isArray(firstPage.events), JSON.stringify(firstPage).slice(0, 200));
  assert.equal(firstPage.has_more, true);
  const seen = [...firstPage.events];
  let cursor = firstPage.cursor;
  while (cursor) {
    response = await post('/api/call', { action: 'events', conversation_id: secondAccount, cursor });
    const page = await response.json();
    assert.equal(response.status, 202);
    assert.ok(Array.isArray(page.events), JSON.stringify(page).slice(0, 200));
    seen.push(...page.events);
    cursor = page.has_more ? page.cursor : null;
  }
  assert.equal(seen.filter((event) => event.message?.text === largeText).length, 2);
  const unicodeText = 'é'.repeat(64_000);
  assert.equal(unicodeText.length, 64_000, 'the review’s maximum-length non-ASCII example stays within the character contract');
  response = await post('/api/call', { action: 'messages', conversation_id: secondAccount, id: 'unicode-boundary', text: unicodeText });
  assert.equal(response.status, 202, await response.text());
  let unicodeMessage;
  cursor = null;
  do {
    response = await post('/api/call', { action: 'events', conversation_id: secondAccount, ...(cursor ? { cursor } : {}) });
    const page = await response.json();
    assert.equal(response.status, 202);
    unicodeMessage ??= page.events.find((event) => event.type === 'message' && event.message?.id === 'unicode-boundary');
    cursor = page.has_more ? page.cursor : null;
  } while (cursor && !unicodeMessage);
  assert.equal(unicodeMessage?.message.text, unicodeText, 'the maximum-length non-ASCII message is stored and readable verbatim through its cursor page');
  const supplementaryText = '\u{1F680}'.repeat(32_000);
  response = await post('/api/call', { action: 'messages', conversation_id: secondAccount, id: 'supplementary-boundary', text: supplementaryText });
  assert.equal(response.status, 202, await response.text());
  const escapedText = '\u0000'.repeat(64_000);
  const escapedEnvelope = { action: 'messages', conversation_id: secondAccount, id: `escape-${'e'.repeat(200)}`, text: escapedText };
  assert.ok(Buffer.byteLength(JSON.stringify(escapedEnvelope)) > 128 * 1024, 'a valid message’s JSON escapes exceed the old transport bound');
  response = await post('/api/call', escapedEnvelope);
  assert.equal(response.status, 202, await response.text());
  let escapedMessage;
  cursor = null;
  do {
    response = await post('/api/call', { action: 'events', conversation_id: secondAccount, ...(cursor ? { cursor } : {}) });
    const page = await response.json();
    assert.equal(response.status, 202, 'the accepted maximum escaped event is readable through the agent');
    escapedMessage ??= page.events?.find((event) => event.type === 'message' && event.message?.id === escapedEnvelope.id);
    cursor = page.has_more ? page.cursor : null;
  } while (cursor && !escapedMessage);
  assert.equal(escapedMessage?.message.text, escapedText, 'the escaped message round-trips verbatim within the bounded single-event response');
  response = await post('/api/signout');
  assert.equal(response.status, 200, await response.text());
  const state = await (await fetch(`${agentBase}/api/state`, { headers: { 'x-workspace': 'pap-e2e' } })).json();
  assert.equal(state.signedIn, false);
  assert.equal(state.discovery.issuer, undefined, 'private issuer endpoints are not added to the legacy state projection');
  assert.equal(state.steps.find((step) => step.kind === 'token').response.body.refresh_token, '[redacted]');
  for (const step of state.steps.filter((step) => step.kind === 'pap')) {
    assert.equal(step.request.headers.authorization, undefined);
    assert.equal(JSON.stringify(step).includes('refresh_token'), false);
    assert.equal(JSON.stringify(step).includes('client_assertion'), false);
  }
});
