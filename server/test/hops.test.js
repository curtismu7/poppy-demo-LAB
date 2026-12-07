// hopsOf: the run as demo-hop/1 hops for the shared evidence column (spec 2026-12-05-final-ui-conversion, criteria 3 and 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { hopsOf, currentSteps, CATALOG, TITLES } from '../src/hopsOf.js';
import { validateHop } from '../src/vendor/hopDetail.mjs';
import { buildSample } from '../src/sample.js';
import { createApp } from '../src/app.js';
import { createHealth } from '../src/health.js';
import { createSessions } from '../src/sessions.js';
import { DEFAULT_CAST } from '../src/cast.js';

// An invented token, built at run time so no token-shaped string sits in the repo (gitleaks).
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64({ alg: 'RS256' })}.${b64({ sub: 'person' })}.${b64('signature')}`;
const CO = 'https://company.example';
const PF = 'https://pf.example:9031';
// The shapes app.js logs in Real (sessions.log), one per step.
const discover = { kind: 'discover', request: { urls: [`${CO}/.well-known/poppy.json`, `${CO}/.well-known/oauth-protected-resource`] }, response: { checks: [{ id: 'version', ok: true }, { id: 'protected_resources', level: 'warn', ok: false }] } };
const par = (status = 201, body = { request_uri: 'urn:ietf:params:oauth:request_uri:x', expires_in: 60 }) => ({ kind: 'par', request: { method: 'POST', url: `${PF}/as/par.oauth2`, body: `client_assertion=${JWT}&code_verifier=abc` }, response: { status, body } });
const authorize = { kind: 'authorize', request: { url: `${PF}/as/authorization.oauth2?client_id=x&request_uri=y` } };
const token = (status = 200, body = { access_token: JWT, token_type: 'Bearer' }) => ({ kind: 'token', request: { method: 'POST', url: `${PF}/as/token.oauth2`, body: `code=c&code_verifier=secret-verifier&client_assertion=${JWT}` }, response: { status, body } });
const call = (status = 200, body = { user_id: 'u' }) => ({ kind: 'call', request: { method: 'GET', url: `${CO}/poppy/api/v1/me`, headers: { authorization: `Bearer ${JWT}`, 'poppy-session': JWT, traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' } }, response: { status, body } });

const valid = (hops, tokens) => { for (const h of hops) assert.deepEqual(validateHop(h, CATALOG, { tokens }), [], `hop ${h.n} ${h.kind}`); };
const verdicts = (hops) => hops.map((h) => `${h.kind}:${h.verdict}`);

test('a full Real run is 7 hops on browser, agent, idp and api, every one valid with tokens redacted', () => {
  const hops = hopsOf([discover, par(), authorize, token(), call()], { source: 'real', prompt: "Where's my order?", reply: 'On its way.' });
  assert.deepEqual(verdicts(hops), ['prompt:ok', 'poppy-discovery:ok', 'par:ok', 'redirect-sign-in:ok', 'code-exchange:ok', 'poppy-session-call:ok', 'agent-reply:ok']);
  assert.deepEqual(hops.map((h) => h.n), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...new Set(hops.flatMap((h) => [h.from, h.to]))].sort(), ['agent', 'api', 'browser', 'idp']);
  valid(hops, 'redact');
  const text = JSON.stringify(hops);
  assert.ok(!text.includes(JWT), 'no token leaves in Real');
  assert.ok(!text.includes('secret-verifier'), 'the PKCE verifier is write-only');
  assert.equal(hops[0].request.body.text, "Where's my order?");
  assert.equal(hops[6].response.body.text, 'On its way.');
  assert.equal(hops[5].traceparent, '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01');
  assert.ok(hops.every((h) => h.source === 'real' && !h.mock));
});

test('Poppy owns the recording-safe session-call explanation without changing the pinned hop catalog', () => {
  const hop = hopsOf(buildSample().steps, { source: 'mock' }).at(-2);
  assert.equal(hop.spec.mandate, "Each call carries the access token as a Bearer, plus a Poppy-Session header (a JWT the agent's delegated key signs for this one method and URL).");
  assert.notEqual(CATALOG.kinds['poppy-session-call'].spec.mandate, hop.spec.mandate);
});

test('the Mock example is the same 7 hops, labelled mock, with its MOCK tokens kept raw for teaching', () => {
  const hops = hopsOf(buildSample().steps, { source: 'mock' });
  assert.equal(hops.length, 7);
  valid(hops, 'raw');
  assert.ok(hops.every((h) => h.mock === true && h.source === 'mock'));
  assert.match(JSON.stringify(hops[5].request), /Bearer eyJ/);
  assert.match(JSON.stringify(hops[4].request), /code_verifier=\[write-only\]/, 'secrets stay write-only even in Mock');
});

test('every title is plain English (criterion 22): not the kind, no method, no path, no call, no snake_case', () => {
  const hops = hopsOf(buildSample().steps, { source: 'mock' });
  for (const h of hops) {
    assert.notEqual(h.title, h.kind);
    assert.doesNotMatch(h.title, /^(GET|POST|PUT|PATCH|DELETE)\b/);
    assert.doesNotMatch(h.title, /^[a-z]+\/[a-z]/i);
    assert.doesNotMatch(h.title, /\w\(/);
    assert.doesNotMatch(h.title, /[a-z]_[a-z]/);
  }
  assert.deepEqual(hops.map((h) => h.title), Object.values(TITLES));
});

test('a refused token is a deny hop and the run stops there: no reply', () => {
  const hops = hopsOf([discover, par(), authorize, token(400, { error: 'invalid_grant' })], { source: 'real' });
  assert.deepEqual(verdicts(hops), ['prompt:ok', 'poppy-discovery:ok', 'par:ok', 'redirect-sign-in:ok', 'code-exchange:deny']);
  assert.equal(hops.at(-1).fact, 'denied');
  valid(hops, 'redact');
});

test('a token exchange with no reply is a failed hop, never a refusal', () => {
  const hops = hopsOf([discover, par(), authorize, { kind: 'token', error: 'fetch failed' }], { source: 'real' });
  assert.equal(hops.at(-1).verdict, 'error');
  assert.equal(hops.at(-1).fact, 'failed');
  valid(hops, 'redact');
});

test('a 401 from the Company is a deny hop with no reply; a 500 is a failure', () => {
  const denied = hopsOf([discover, par(), authorize, token(), call(401, { error: 'invalid_session' })], { source: 'real' });
  assert.deepEqual(verdicts(denied).slice(-1), ['poppy-session-call:deny']);
  assert.ok(!denied.some((h) => h.kind === 'agent-reply'));
  valid(denied, 'redact');
  const failed = hopsOf([discover, par(), authorize, token(), call(500, 'oops')], { source: 'real' });
  assert.equal(failed.at(-1).verdict, 'error');
});

test('a refused PAR is a deny hop; a sign-in the issuer refused is a deny hop; one it could not process is a failure', () => {
  assert.equal(hopsOf([discover, par(400, { error: 'invalid_client' })]).at(-1).verdict, 'deny');
  assert.equal(hopsOf([discover, par(), { kind: 'authorize', error: 'access_denied', detail: 'no' }]).at(-1).verdict, 'deny');
  assert.equal(hopsOf([discover, par(), { kind: 'authorize', error: 'iss_mismatch' }]).at(-1).verdict, 'deny');
  assert.equal(hopsOf([discover, par(), { kind: 'authorize', error: 'server_error' }]).at(-1).verdict, 'error');
  for (const h of hopsOf([discover, par(), { kind: 'authorize', error: 'access_denied' }])) assert.deepEqual(validateHop(h, CATALOG), []);
});

test('a sign-in sent to the issuer and not yet back waits for the person', () => {
  const hops = hopsOf([discover, par(), authorize]);
  assert.equal(hops.at(-1).verdict, 'obligation');
  assert.equal(hops.at(-1).from, 'browser');
});

test('a Company document check that fails is a failed hop; a warning is not', () => {
  const bad = { ...discover, response: { checks: [{ id: 'version', ok: false }] } };
  assert.equal(hopsOf([bad])[1].verdict, 'error');
  assert.equal(hopsOf([discover])[1].verdict, 'ok');
});

test('only the current run is drawn: steps before the newest Company read belong to an earlier one', () => {
  assert.deepEqual(currentSteps([discover, par(), authorize, token(), call(), discover]).map((s) => s.kind), ['discover']);
  assert.deepEqual(currentSteps([authorize, token()]).map((s) => s.kind), ['authorize', 'token']);
  assert.deepEqual(hopsOf([]), []);
  assert.deepEqual(hopsOf(undefined), []);
});

test('/api/sample carries the Mock hops beside the old steps', async () => {
  const app = createApp({ agent: null, hosted: true, baseUrl: '', health: createHealth({ runChecks: async () => [], intervalMs: 3_600_000 }) });
  const s = await new Promise((res) => { const x = http.createServer(app).listen(0, '127.0.0.1', () => res(x)); });
  try {
    const body = await (await fetch(`http://127.0.0.1:${s.address().port}/api/sample`)).json();
    assert.equal(body.steps.length, 5);
    assert.equal(body.hops.length, 7);
    valid(body.hops, 'raw');
  } finally { s.close(); }
});

test('Mock reaches nothing: what the Agent run tab reads in Mock (/api/sample, /api/state) makes no outbound request', async () => {
  const outbound = [];
  const app = createApp({ agent: null, hosted: true, baseUrl: '', fetchImpl: async (u) => { outbound.push(String(u)); throw new Error('Mock must not reach out'); }, health: createHealth({ runChecks: async () => [], intervalMs: 3_600_000 }) });
  const s = await new Promise((res) => { const x = http.createServer(app).listen(0, '127.0.0.1', () => res(x)); });
  try {
    const base = `http://127.0.0.1:${s.address().port}`;
    for (const path of ['/api/info', '/api/sample', '/api/state']) assert.equal((await fetch(`${base}${path}`, { headers: { 'x-workspace': 'w-mock' } })).status, 200, path);
    const state = await (await fetch(`${base}/api/state`, { headers: { 'x-workspace': 'w-mock' } })).json();
    assert.deepEqual(state.hops, []); // Mock never ran a step in this workspace
    assert.deepEqual(outbound, []);
  } finally { s.close(); }
});

test('a refused sign-in is one sign-in hop, the issuer\'s answer: the earlier "waiting" hop of the same attempt is not drawn', () => {
  for (const error of ['access_denied', 'iss_mismatch', 'server_error']) {
    const hops = hopsOf([discover, par(), authorize, { kind: 'authorize', error }]);
    assert.deepEqual(hops.map((h) => h.kind), ['prompt', 'poppy-discovery', 'par', 'redirect-sign-in'], error);
    assert.notEqual(hops.at(-1).verdict, 'obligation', error);
  }
});

test('/api/state?after=<seq> draws only the steps logged after that mark, so a new question never shows the last run', async () => {
  const sessions = createSessions();
  const app = createApp({ agent: null, hosted: false, baseUrl: '', sessions, health: createHealth({ runChecks: async () => [], intervalMs: 3_600_000 }) });
  const s = await new Promise((res) => { const x = http.createServer(app).listen(0, '127.0.0.1', () => res(x)); });
  const get = async (q = '') => (await fetch(`http://127.0.0.1:${s.address().port}/api/state${q}`, { headers: { 'x-workspace': 'w-after' } })).json();
  try {
    for (const step of [discover, par(), authorize, token(), call()]) sessions.log('w-after', step);
    const before = await get();
    assert.equal(before.seq, 5);
    assert.equal(before.hops.length, 7); // no mark: the whole current run, as the Step by step tab reads it
    assert.deepEqual((await get(`?after=${before.seq}`)).hops, []); // the next question logged nothing (a Company that did not answer)
    sessions.log('w-after', call(401, { error: 'invalid_session' }));
    assert.deepEqual((await get(`?after=${before.seq}`)).hops.map((h) => `${h.kind}:${h.verdict}`), ['prompt:ok', 'poppy-session-call:deny']);
  } finally { s.close(); }
});

test('the Mock example grants the default cast\'s scope, the one the talk track names (no banking scope under the airline)', () => {
  const sample = buildSample();
  const text = JSON.stringify(sample);
  if (DEFAULT_CAST.castScope !== 'accounts:read') assert.doesNotMatch(text, /accounts(:|%3A)read/, 'no other vertical\'s scope in the example');
  assert.ok(sample.steps.find((x) => x.kind === 'par').request.body.includes(`scope=${encodeURIComponent(DEFAULT_CAST.castScope)}`));
  const call = sample.steps.find((x) => x.kind === 'call');
  assert.deepEqual(call.response.body.scopes, [DEFAULT_CAST.castScope]);
  assert.equal(sample.steps.find((x) => x.kind === 'token').response.body.scope, DEFAULT_CAST.castScope);
});

test('a refused sign-in hop keeps the authorization request it answered', () => {
  const hop = hopsOf([discover, par(), authorize, { kind: 'authorize', error: 'access_denied' }]).at(-1);
  assert.match(hop.request.url, /authorization\.oauth2/);
  assert.equal(hop.response.error, 'access_denied');
});

test('a mark from before a reset still finds the steps logged after it: the step numbers never go back', () => {
  const sessions = createSessions();
  for (const step of [discover, par(), authorize]) sessions.log('w-seq', step);
  const mark = sessions.get('w-seq').seq;
  sessions.reset('w-seq');
  sessions.log('w-seq', { kind: 'authorize', error: 'access_denied' });
  const after = sessions.get('w-seq').steps.filter((x) => x.seq > mark);
  assert.equal(after.length, 1);
});

test('the catalog text names each hop\'s own sender and receiver, as their lanes do (hop-detail {from}/{to}, NAMES)', () => {
  for (const source of ['mock', 'real']) {
    const hops = hopsOf([discover, par(), authorize, token(), call()], { source, prompt: "Where's my order?", reply: 'On its way.' });
    assert.match(hops[0].spec.why, /^The browser sends only the customer's words to the agent\./, source);
    for (const h of hops) assert.doesNotMatch(JSON.stringify([h.fact, h.spec]), /\{(from|to|From|To)\}/, `${source} hop ${h.n}`);
  }
});
