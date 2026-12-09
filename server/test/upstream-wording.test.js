import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import express from 'express';
import { createApp } from '../src/app.js';
import { createSessions } from '../src/sessions.js';
import { generateEs256Key, jwkThumbprint } from '../src/jose.js';
import { createHealth } from '../src/health.js';

const opened = [];
const listen = (app) => new Promise((resolve) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => { opened.push(s); resolve(s); }); });
const originOf = (s) => `http://127.0.0.1:${s.address().port}`;
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
after(() => { for (const s of opened) s.close(); });

const key = generateEs256Key();
const agentKey = { privateKey: key.privateKey, publicJwk: key.publicJwk, kid: jwkThumbprint(key.publicJwk) };
const RAW = 'fetch failed for https://internal.example:9010\n    at oauth (file:///private/app/server/src/oauth.js:10:5)';
const failures = new Map();
const failFetch = (path, message = RAW, once = false) => failures.set(path, { message, once });
const matchingFailure = (url) => failures.get(url.pathname) || failures.get(url.origin + url.pathname);
const failingFetch = async (input, options) => {
  const url = new URL(String(input));
  const fail = matchingFailure(url);
  if (fail) {
    if (fail.once) for (const key of [url.pathname, url.origin + url.pathname]) failures.delete(key);
    throw new Error(fail.message);
  }
  return fetch(input, options);
};

async function fixture(t, { invalidMetadata = false } = {}) {
  const upstream = express();
  const seen = {};
  const issuerMeta = () => ({ issuer: originOf(seen.upstream), authorization_endpoint: `${originOf(seen.upstream)}/as/authorize`, token_endpoint: `${originOf(seen.upstream)}/as/token`, pushed_authorization_request_endpoint: `${originOf(seen.upstream)}/as/par` });
  upstream.get('/.well-known/oauth-authorization-server', (_q, r) => invalidMetadata ? r.status(404).json({ error: 'missing' }) : r.json(issuerMeta()));
  upstream.get('/.well-known/oauth-protected-resource', (_q, r) => r.json({ resource: originOf(seen.upstream), authorization_servers: [originOf(seen.upstream)] }));
  upstream.get('/.well-known/poppy.json', (_q, r) => r.json({ protocol_version: '1.0', organization: { domain: new URL(originOf(seen.upstream)).host }, auth: { issuer: originOf(seen.upstream), scopes: { 'accounts:read': 'Read' }, scope_hints: { 'accounts:read': {} } } }));
  upstream.post('/as/par', express.urlencoded({ extended: false }), (q, r) => { seen.par = q.body; r.status(201).json({ request_uri: 'urn:test:request', expires_in: 60 }); });
  upstream.get('/as/authorize', (q, r) => r.redirect(`${q.query.redirect_uri}?code=CODE1&state=${encodeURIComponent(q.query.state)}`));
  upstream.post('/as/token', (_q, r) => r.json({ access_token: 'opaque.not-real.signature', token_type: 'Bearer', scope: 'accounts:read' }));
  upstream.get('/poppy/api/v1/me', (_q, r) => r.json({ ok: true }));
  seen.upstream = await listen(upstream);
  const store = createSessions();
  const baseUrl = `http://127.0.0.1:${await freePort()}`;
  const replies = [];
  const client = { create: async (params) => { replies.push(params); return replies.length === 1 ? toolUse('read_company') : say('Tool finished.'); } };
  const appServer = await listen(createApp({ agent: agentKey, baseUrl, sessions: store, hosted: false, fetchImpl: failingFetch, chat: { client, model: 'test' }, health: createHealth({ runChecks: async () => [], intervalMs: 3_600_000 }) }));
  const api = async (path, body = {}) => fetch(`${originOf(appServer)}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'wording' }, body: JSON.stringify(body) });
  const get = async (path) => fetch(`${originOf(appServer)}${path}`, { redirect: 'manual', headers: { 'x-workspace': 'wording' } });
  t.after(() => { failures.clear(); });
  return { api, get, store, client, baseUrl, appServer, ...seen };
}

const toolUse = (name) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `tu_${name}`, name, input: {} }] });
const say = (text) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });

test('chat tools preserve the specific upstream operation instead of a generic chat message', async (t) => {
  const cases = [
    ['read_company', '/.well-known/oauth-protected-resource', /Company.*read it \(step 1\)/i],
    ['start_sign_in', '/as/par', /issuer.*pushed sign-in request.*step 2/i],
    ['call_company_api', '/poppy/api/v1/me', /Company.*signed call.*step 3/i],
  ];
  for (const [tool, failedPath, expected] of cases) {
    failures.clear();
    const f = await fixture(t);
    const origin = originOf(f.upstream);
    const replies = [];
    f.client.create = async (params) => {
      replies.push(params);
      return replies.length === 1 ? toolUse(tool) : say('finished');
    };
    assert.equal((await f.api('/discover', { origin, issuer: origin })).status, 200);
    if (tool === 'call_company_api') {
      assert.equal((await f.api('/authorize', { scope: 'accounts:read' })).status, 200);
      const state = f.store.get('wording').pending.state;
      assert.equal((await f.get(`/cb?code=CODE1&state=${encodeURIComponent(state)}`)).status, 302);
    }
    failFetch(failedPath, RAW);
    const response = await f.api('/chat', { text: `Run ${tool}` });
    assert.equal(response.status, 200);
    const result = replies[1].messages.filter((message) => message.role === 'user').at(-1).content[0];
    const toolResult = result.content;
    assert.equal(result.is_error, true);
    assert.match(toolResult, expected);
    assert.match(toolResult, /check that.*retry/i);
    assert.doesNotMatch(toolResult, /internal\.example|fetch failed|at oauth|generic chat message/);
  }
});

test('issuer metadata validation keeps its explanatory message instead of using transport wording', async (t) => {
  const f = await fixture(t, { invalidMetadata: true });
  const origin = originOf(f.upstream);
  const response = await f.api('/discover', { origin, issuer: origin });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'issuer_metadata');
  assert.match(body.message, /^Could not read the issuer's metadata \(.*answered 404\)$/);
  assert.ok(body.discovery);
});

test('transport errors use recovery wording without losing the stopped step or technical cause', async (t) => {
  const f = await fixture(t);
  failFetch('/.well-known/oauth-protected-resource');
  const first = await f.api('/discover', { origin: originOf(f.upstream), issuer: originOf(f.upstream) });
  const d = await first.json();
  assert.equal(first.status, 502);
  assert.equal(d.error, 'upstream');
  assert.match(d.message, /could not reach the Company/i);
  assert.match(d.message, /read it \(step 1\)/i);
  assert.match(d.message, /check that the Company is running.*address.*retry/i);
  assert.doesNotMatch(d.message, /internal\.example|fetch failed|at oauth|9010|private/);
  assert.equal(f.store.get('wording').steps.at(-1).error, 'upstream');
  assert.match(f.store.get('wording').steps.at(-1).cause, /internal\.example:9010/);
  assert.equal(f.store.get('wording').obs.events.at(-1).step, 'read-company');
  assert.equal(f.store.get('wording').obs.events.at(-1).result, 'no-reply');

  failures.clear();
  assert.equal((await f.api('/discover', { origin: originOf(f.upstream), issuer: originOf(f.upstream) })).status, 200);
  failFetch('/as/par');
  const aResponse = await f.api('/authorize', { scope: 'accounts:read' });
  const a = await aResponse.json();
  assert.equal(aResponse.status, 502);
  assert.match(a.message, /could not reach the issuer.*pushed sign-in request.*step 2/i);
  assert.match(a.message, /check.*issuer.*retry/i);
  assert.doesNotMatch(a.message, /internal\.example|fetch failed|private/);
  assert.equal(f.store.get('wording').steps.at(-1).kind, 'par');
  assert.equal(f.store.get('wording').steps.at(-1).error, 'upstream');
  assert.match(f.store.get('wording').steps.at(-1).cause, /internal\.example:9010/);
  assert.equal(f.store.get('wording').obs.events.at(-1).step, 'push-request');

  failures.clear();
  await f.api('/authorize', { scope: 'accounts:read' });
  const state = f.store.get('wording').pending.state;
  const location = new URL(`${f.baseUrl}/cb?code=CODE1&state=${encodeURIComponent(state)}`);
  const cb = await f.get(`${location.pathname}${location.search}`);
  assert.equal(cb.status, 302);
  assert.match(cb.headers.get('location'), /signin=ok/);
  failFetch('/poppy/api/v1/me');
  const cResponse = await f.api('/call', { path: '/poppy/api/v1/me' });
  const c = await cResponse.json();
  assert.equal(cResponse.status, 502);
  assert.match(c.message, /could not reach the Company.*signed call.*step 3/i);
  assert.match(c.message, /check that the Company is running.*address.*retry/i);
  assert.doesNotMatch(c.message, /internal\.example|fetch failed|private/);
  assert.equal(f.store.get('wording').steps.at(-1).kind, 'call');
  assert.equal(f.store.get('wording').steps.at(-1).error, 'upstream');
  assert.match(f.store.get('wording').steps.at(-1).cause, /internal\.example:9010/);
  assert.equal(f.store.get('wording').obs.events.at(-1).step, 'call-company');
  assert.equal(f.store.get('wording').obs.events.at(-1).result, 'no-reply');

  const recordResponse = await fetch(`${originOf(f.appServer)}/api/run-observability`, { headers: { 'x-workspace': 'wording' } });
  const record = await recordResponse.json();
  assert.equal(recordResponse.status, 200);
  assert.ok(record.record.rows.some((event) => event.product === 'Company reply' && event.outcome === 'info' && event.origin === 'response'));
});

test('issuer discovery transport failures are sanitized and the callback keeps its generic sign-in outcome', async (t) => {
  const f = await fixture(t);
  failFetch('/.well-known/oauth-authorization-server');
  const first = await f.api('/discover', { origin: originOf(f.upstream), issuer: originOf(f.upstream) });
  const d = await first.json();
  assert.equal(first.status, 502);
  assert.equal(d.error, 'upstream');
  assert.match(d.message, /could not reach the issuer.*metadata.*step 1/i);
  assert.match(d.message, /check.*issuer.*retry/i);
  assert.doesNotMatch(d.message, /internal\.example|fetch failed|at oauth|9010|private/);
  assert.match(f.store.get('wording').steps.at(-1).cause, /internal\.example:9010/);

  failures.clear();
  assert.equal((await f.api('/discover', { origin: originOf(f.upstream), issuer: originOf(f.upstream) })).status, 200);
  assert.equal((await f.api('/authorize', { scope: 'accounts:read' })).status, 200);
  const state = f.store.get('wording').pending.state;
  failFetch('/as/token');
  const cb = await f.get(`/cb?code=CODE1&state=${encodeURIComponent(state)}`);
  assert.equal(cb.status, 302);
  assert.match(cb.headers.get('location'), /signin=error/);
  assert.doesNotMatch(cb.headers.get('location'), /internal\.example|fetch%20failed|at%20oauth/);
  assert.equal(f.store.get('wording').steps.at(-1).kind, 'token');
  assert.equal(f.store.get('wording').steps.at(-1).error, 'upstream');
  assert.match(f.store.get('wording').steps.at(-1).cause, /internal\.example:9010/);
});
