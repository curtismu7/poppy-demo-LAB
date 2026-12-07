import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import express from 'express';
import { createApp } from '../src/app.js';
import { createHealth } from '../src/health.js';
import { createSessions } from '../src/sessions.js';
import { generateEs256Key, jwkThumbprint } from '../src/jose.js';
import { mockRuns, USE_CASE } from '../src/mockRuns.mjs';
import recordingConfig from '../../recordings/recordings.config.json' with { type: 'json' };
import { scrubRun } from '../src/recordings/scrub.mjs';
import { loadRecordings } from '../src/recordings/replay.mjs';
import { loadRecordedRuns } from '../src/recordedRuns.mjs';
import pkg from '../../package.json' with { type: 'json' };
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RECORDINGS = path.join(ROOT, 'recordings');
const quiet = () => createHealth({ runChecks: async () => [], intervalMs: 3_600_000 });
const opened = [];
const listen = (app, port = 0) => new Promise((resolve) => { const server = http.createServer(app).listen(port, '127.0.0.1', () => { opened.push(server); resolve(server); }); });
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => resolve(port)); }); });
after(() => { for (const s of opened) s.close(); });

test('a made-up raw run is scrubbed into a fixture whose recorded hops and outcome match Mock', () => {
  const [mock] = mockRuns();
  const raw = { ...mock, source: 'real', hops: mock.hops.map((h) => ({ ...h, source: 'real' })), startedAt: Date.parse('2026-12-07T12:00:00Z'), labVersion: pkg.version };
  const fixture = scrubRun(raw, { ...recordingConfig, mock, now: () => new Date('2026-12-07T12:01:00Z') });
  assert.equal(fixture.format, 'recording/1');
  assert.equal(fixture.outcome, mock.outcome);
  assert.equal(fixture.hops.length, mock.hops.length);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poppy-recordings-'));
  try {
    fs.writeFileSync(path.join(dir, 'poppy-demo.json'), JSON.stringify(fixture));
    fs.writeFileSync(path.join(dir, 'recordings.config.json'), JSON.stringify(recordingConfig));
    const recorded = loadRecordings({ dir, labVersion: pkg.version, now: () => new Date('2026-12-07T12:02:00Z'), env: {} }).find(USE_CASE, {});
    assert.equal(recorded.outcome, mock.outcome);
    assert.equal(recorded.hops.length, mock.hops.length);
    assert.ok(recorded.hops.every((hop) => hop.source === 'recorded' && hop.recordedAt));
    assert.equal(loadRecordings({ dir, labVersion: pkg.version, env: { MOCK_RECORDINGS: 'off' } }).find(USE_CASE, {}), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('/api/sample asks replay before generated data, and Mock/hosted have no capture route', async () => {
  const [mock] = mockRuns();
  const fixture = scrubRun({ ...mock, startedAt: Date.parse('2026-12-07T12:00:00Z'), labVersion: pkg.version }, { ...recordingConfig, mock });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poppy-replay-'));
  fs.writeFileSync(path.join(dir, `${USE_CASE}.json`), JSON.stringify(fixture));
  fs.writeFileSync(path.join(dir, 'recordings.config.json'), JSON.stringify(recordingConfig));
  const app = createApp({ hosted: true, agent: null, baseUrl: '', health: quiet(), recordingsDir: dir, recordingsEnv: { MOCK_RECORDINGS: 'on' } });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const sample = await (await fetch(`${base}/api/sample`)).json();
    assert.equal(sample.outcome, mock.outcome);
    assert.equal(sample.source, 'recorded');
    assert.equal((await (await fetch(`${base}/api/info`)).json()).recorded, true, 'the modal derives from the accepted replay');
    assert.ok(sample.hops.every((hop) => hop.source === 'recorded' && hop.recordedAt));
    assert.deepEqual(sample.steps, mock.steps); // the legacy tester keeps its generated shape
    const capture = await fetch(`${base}/api/recordings/capture`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ useCase: USE_CASE }) });
    assert.equal(capture.status, 404);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an actually in-flight discovery cannot be captured', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const app = createApp({ hosted: false, agent: {}, baseUrl: 'https://agent.example', health: quiet(), fetchImpl: () => pending });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body = {}) => fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'paused-discovery' }, body: JSON.stringify(body) });
  try {
    const discovery = post('/api/discover', { origin: 'https://company.example', issuer: 'https://pf.example' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409);
    release(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
    await discovery;
    assert.notEqual((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409);
  } finally { server.close(); }
});

test('a cancelled sign-in clears its in-flight raw capture and invalidates the old run', async () => {
  const app = createApp({ hosted: false, agent: {}, baseUrl: 'https://agent.example', health: quiet(), recordingsEnv: { MOCK_RECORDINGS: 'off' }, fetchImpl: () => new Response('not found', { status: 404 }) });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body = {}) => fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'cancel-test' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/api/discover', { origin: 'https://company.example', issuer: 'https://pf.example' })).status, 400);
    const generation = (await (await fetch(`${base}/api/state`, { headers: { 'x-workspace': 'cancel-test' } })).json()).runGeneration;
    assert.equal((await post('/api/recordings/cancel', { useCase: USE_CASE, runGeneration: generation })).status, 200);
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 404);
  } finally { server.close(); }
});

test('a delayed cancel cannot clear or invalidate a replacement run', async () => {
  const key = generateEs256Key();
  const agent = { privateKey: key.privateKey, publicJwk: key.publicJwk, kid: jwkThumbprint(key.publicJwk) };
  const fetchImpl = (url) => {
    const u = String(url);
    if (u.endsWith('/.well-known/poppy.json')) return new Response(JSON.stringify({ protocol_version: '1.0', organization: { domain: 'company.example' }, auth: { issuer: 'https://pf.example', scopes: { 'bookings:read': 'Read a made-up order' } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.endsWith('/.well-known/oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://company.example', authorization_servers: ['https://pf.example'] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ issuer: 'https://pf.example', authorization_endpoint: 'https://pf.example/authorize', token_endpoint: 'https://pf.example/token' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const app = createApp({ hosted: false, agent, baseUrl: 'https://agent.example', health: quiet(), recordingsEnv: { MOCK_RECORDINGS: 'off' }, fetchImpl });
  const server = await listen(app);
  const port = server.address().port;
  const post = (route, body = {}) => fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'cancel-race' }, body: JSON.stringify(body) });
  const socket = net.createConnection({ host: '127.0.0.1', port });
  try {
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
    const old = await (await post('/api/discover', { origin: 'https://company.example', issuer: 'https://pf.example' })).json();
    socket.write(`POST /api/recordings/cancel HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nX-Workspace: cancel-race\r\nContent-Length: ${Buffer.byteLength(JSON.stringify({ useCase: USE_CASE, runGeneration: old.runGeneration }))}\r\nConnection: close\r\n\r\n`);
    await new Promise((resolve) => setImmediate(resolve));
    await post('/api/chat/reset');
    assert.equal((await post('/api/discover', { origin: 'https://company.example', issuer: 'https://pf.example' })).status, 200);
    assert.equal((await post('/api/authorize')).status, 200);
    const before = await post('/api/recordings/capture', { useCase: USE_CASE });
    assert.equal(before.status, 409);
    await before.arrayBuffer();
    const body = JSON.stringify({ useCase: USE_CASE, runGeneration: old.runGeneration });
    assert.ok(Number.isSafeInteger(old.runGeneration) && old.runGeneration > 0, 'the cancellation identity came with the offered run');
    const response = new Promise((resolve, reject) => {
      let received = '';
      socket.on('data', (chunk) => { received += chunk.toString(); if (received.includes('\r\n\r\n')) resolve(received.split('\r\n\r\n')[0]); });
      socket.on('error', reject);
    });
    socket.end(body);
    assert.match(await response, /HTTP\/1\.1 409 /);
    assert.equal((await post('/api/authorize')).status, 200, 'a replacement generation remains valid after the old request arrives');
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409, 'the replacement raw capture is still held and in flight, not deleted');
    assert.equal((await post('/api/recordings/cancel', { useCase: USE_CASE })).status, 400, 'an unlabelled request cannot mutate an active run');
  } finally { socket.destroy(); server.close(); }
});

test('capture applies deployment forbidden values at download, without writing or returning the value', async () => {
  const marker = 'authorization_details';
  const companyApp = express();
  companyApp.get('/.well-known/poppy.json', (_req, res) => res.json({ protocol_version: '1.0', organization: { domain: 'company.example' }, auth: { issuer: 'https://pf.example', scopes: { 'accounts:read': 'Read accounts' } } }));
  companyApp.get('/.well-known/oauth-protected-resource', (_req, res) => res.json({ resource: 'https://company.example', authorization_servers: ['https://pf.example'] }));
  const company = await listen(companyApp);
  const key = generateEs256Key();
  const agent = { privateKey: key.privateKey, publicJwk: key.publicJwk, kid: jwkThumbprint(key.publicJwk) };
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).startsWith(`http://127.0.0.1:${company.address().port}`)) return fetch(url);
    if (String(url) === 'https://pf.example/token') return new Response(JSON.stringify({ access_token: 'opaque-stub-token', [marker]: ['read-made-up-record'] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ issuer: 'https://pf.example', authorization_endpoint: 'https://pf.example/authorize', token_endpoint: 'https://pf.example/token' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const app = createApp({ hosted: false, agent, baseUrl: 'https://agent.example', health: quiet(), recordingsEnv: { MOCK_RECORDINGS: 'off', FORBIDDEN_STRINGS: marker }, fetchImpl });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body = {}) => fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'forbidden-test' }, body: JSON.stringify(body) });
  try {
    // An allowed field name can still be forbidden by deployment policy. Generic scrubbing keeps it; the deployment list must refuse it.
    assert.equal((await post('/api/discover', { origin: `http://127.0.0.1:${company.address().port}`, issuer: 'https://pf.example' })).status, 200);
    const auth = await (await post('/api/authorize')).json();
    const state = new URL(auth.url).searchParams.get('state');
    const callback = await fetch(`${base}/cb?state=${encodeURIComponent(state)}&code=stub-code`, { redirect: 'manual' });
    assert.equal(callback.status, 302);
    const control = structuredClone(mockRuns()[0]);
    (control.hops.find((hop) => hop.kind === 'code-exchange').response ??= {}).body = { [marker]: 'advisory' };
    assert.ok(JSON.stringify(scrubRun(control, { ...recordingConfig, mock: control })).includes(marker), 'the fixed-key generic scrubber preserves this field name');
    const capture = await post('/api/recordings/capture', { useCase: USE_CASE });
    assert.equal(capture.status, 422, 'a deployment policy hit refuses the download');
    const problem = await capture.json();
    assert.match(problem.error, /forbidden/);
    assert.ok(!('body' in problem) && !problem.recording, 'no recording body is returned on refusal');
  } finally { server.close(); company.close(); }
});

test('Mock ignores a fixture for other params and reports replay in doctor checks', () => {
  const checks = loadRecordings({ dir: RECORDINGS, labVersion: pkg.version, env: {} }).doctorChecks();
  assert.ok(checks.some((check) => check.id === 'recordings'));
  assert.equal(loadRecordings({ dir: RECORDINGS, labVersion: pkg.version, env: {} }).find(USE_CASE, { other: 'value' }), null);
});

test('a recording cannot replace Poppy’s fixed Mock outcome with a captured refusal', () => {
  const [mock] = mockRuns();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poppy-refusal-replay-'));
  try {
    const denied = scrubRun({ ...mock, outcome: 'DENY', startedAt: Date.parse('2026-12-07T12:00:00Z'), labVersion: pkg.version }, { ...recordingConfig, mock });
    fs.writeFileSync(path.join(dir, `${USE_CASE}.json`), JSON.stringify(denied));
    fs.writeFileSync(path.join(dir, 'recordings.config.json'), JSON.stringify(recordingConfig));
    const app = createApp({ hosted: true, agent: null, baseUrl: '', health: quiet(), recordingsDir: dir, recordingsEnv: {} });
    const selected = loadRecordedRuns({ dir, labVersion: pkg.version, env: {}, mock: mockRuns, useCase: USE_CASE });
    assert.equal(selected.find(USE_CASE, {}), null);
    assert.ok(selected.doctorChecks().some((check) => check.detail.includes('different outcome') && check.detail.includes('Mock uses made-up data')), 'doctor never claims the ignored DENY replays');
    return listen(app).then(async (server) => {
      try {
        const base = `http://127.0.0.1:${server.address().port}`;
        const response = await (await fetch(`${base}/api/sample`)).json();
        assert.equal((await (await fetch(`${base}/api/info`)).json()).recorded, false, 'an ignored refusal cannot enable the recording-aware modal');
        assert.equal(response.outcome, mock.outcome);
        assert.equal(response.source, 'mock');
        assert.ok(response.hops.every((hop) => hop.source === 'mock'));
      } finally { server.close(); }
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a stubbed full Real run downloads a scrubbed recording, writes nothing, and Start over releases it', async () => {
  const agentPort = await freePort();
  const base = `http://127.0.0.1:${agentPort}`;
  const key = generateEs256Key();
  const agent = { privateKey: key.privateKey, publicJwk: key.publicJwk, kid: jwkThumbprint(key.publicJwk) };
  const pfApp = express();
  const pushed = new Map();
  const deferred = () => { let release; const promise = new Promise((resolve) => { release = resolve; }); return { promise, release }; };
  let holdPar = null;
  let holdToken = null;
  let tokenArrived = () => {};
  const meta = () => ({ issuer: `http://127.0.0.1:${pf.address().port}`, authorization_endpoint: `http://127.0.0.1:${pf.address().port}/authorize`, token_endpoint: `http://127.0.0.1:${pf.address().port}/token`, pushed_authorization_request_endpoint: `http://127.0.0.1:${pf.address().port}/par` });
  pfApp.get(['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'], (_req, res) => res.json(meta()));
  pfApp.post('/par', express.urlencoded({ extended: false }), async (req, res) => {
    if (holdPar) await holdPar.promise;
    const uri = `urn:example:${crypto.randomUUID()}`; pushed.set(uri, req.body); res.status(201).json({ request_uri: uri });
  });
  pfApp.get('/authorize', (req, res) => { const body = pushed.get(req.query.request_uri); res.redirect(`${body.redirect_uri}?code=stub-code&state=${encodeURIComponent(body.state)}`); });
  pfApp.post('/token', express.urlencoded({ extended: false }), async (req, res) => {
    tokenArrived();
    if (holdToken) await holdToken.promise;
    const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url'); res.json({ access_token: `${b64({ alg: 'none' })}.${b64({ sub: 'stub-user' })}.stub`, token_type: 'Bearer', scope: 'bookings:read' });
  });
  const pf = await listen(pfApp);
  const companyApp = express();
  let holdCall = false;
  let callArrived;
  let releaseCall = () => {};
  const callWaiting = () => new Promise((resolve) => { callArrived = resolve; });
  let holdDocuments = null;
  companyApp.get('/.well-known/poppy.json', async (_req, res) => {
    if (holdDocuments) await holdDocuments.promise;
    res.json({ protocol_version: '1.0', organization: { domain: `127.0.0.1:${company.address().port}` }, auth: { issuer: `http://127.0.0.1:${pf.address().port}`, scopes: { 'bookings:read': 'Read a made-up order' }, scope_hints: {} } });
  });
  companyApp.get('/.well-known/oauth-protected-resource', (_req, res) => res.json({ resource: `http://127.0.0.1:${company.address().port}`, authorization_servers: [`http://127.0.0.1:${pf.address().port}`] }));
  companyApp.get('/poppy/api/v1/me', (_req, res) => {
    if (holdCall) { callArrived(); releaseCall = () => res.json({ user_id: 'late-stub-user' }); return; }
    res.json({ user_id: 'stub-user' });
  });
  const company = await listen(companyApp);
  const beforeFiles = fs.readdirSync(RECORDINGS).sort();
  let clock = 1_000_000;
  const sessions = createSessions({ max: 1, ttlMs: 1000, now: () => clock });
  const app = createApp({ hosted: false, agent, baseUrl: base, health: quiet(), sessions });
  const server = await listen(app, agentPort);
  const post = (route, body = {}, workspace = 'recording-test') => fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': workspace }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 404, 'nothing held before a run');
    assert.equal((await post('/api/recordings/cancel', { useCase: USE_CASE }, 'cancel-without-session')).status, 200);
    assert.equal(sessions.size(), 0, 'empty capture/cancel requests create no sessions');
    assert.equal(app.locals.recordingLifecycle.captures.size, 0, 'empty capture/cancel requests create no capture metadata');
    assert.equal(app.locals.recordingLifecycle.runGenerations.size, 0, 'empty capture/cancel requests create no run metadata');
    const discovery = { origin: `http://127.0.0.1:${company.address().port}`, issuer: `http://127.0.0.1:${pf.address().port}` };
    await post('/api/discover', discovery, 'inflight-test');
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE }, 'inflight-test')).status, 200, 'the completed discovery has terminal, held-sign-in evidence');
    await post('/api/reset', {}, 'inflight-test');
    assert.equal(sessions.size(), 0, 'a reset workspace leaves no session');
    assert.equal(app.locals.recordingLifecycle.captures.size, 0, 'an evicted/reset workspace does not remain as capture metadata');
    assert.equal(app.locals.recordingLifecycle.runGenerations.size, 0, 'an evicted/reset workspace leaves no run metadata');
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE }, 'inflight-test')).status, 404, 'Reset clears raw held data');
    assert.equal(sessions.size(), 0, 'capture of an expired/reset workspace recreates no session-bound metadata');
    assert.equal((await post('/api/discover', discovery)).status, 200, 'a finished discovery is no longer in flight');
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 200);
    holdPar = deferred();
    const pausedPar = post('/api/authorize');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409, 'PAR is still in flight');
    await post('/api/reset');
    holdPar.release(); holdPar = null;
    assert.equal((await pausedPar).status, 409, 'a late PAR cannot write into a reset workspace');
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 404);
    const refused = await post('/api/discover', { origin: `http://127.0.0.1:${company.address().port}`, issuer: 'http://127.0.0.1:1' });
    assert.equal(refused.status, 400);
    const refusalCapture = await post('/api/recordings/capture', { useCase: USE_CASE });
    assert.equal(refusalCapture.status, 200, 'a terminal refusal is recordable, not permanently in flight');
    assert.notEqual((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409);
    assert.equal((await post('/api/discover', discovery)).status, 200);
    const auth = await (await post('/api/authorize')).json();
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409, 'sign-in is in flight until the token exchange finishes');
    const location = (await fetch(auth.url, { redirect: 'manual' })).headers.get('location');
    holdToken = deferred();
    let notifyToken;
    const tokenWaiting = new Promise((resolve) => { notifyToken = resolve; }); tokenArrived = notifyToken;
    const pausedToken = fetch(location, { redirect: 'manual' });
    await tokenWaiting;
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409, 'token exchange is still in flight');
    await post('/api/reset');
    holdToken.release(); holdToken = null;
    assert.equal((await pausedToken).status, 409, 'a late token cannot recreate the reset sign-in');
    const afterToken = await (await fetch(`${base}/api/state`, { headers: { 'x-workspace': 'recording-test' } })).json();
    assert.equal(afterToken.signedIn, false);
    assert.equal(afterToken.steps.length, 0);
    await post('/api/discover', discovery);
    const nextSignIn = await (await post('/api/authorize')).json();
    await fetch((await fetch(nextSignIn.url, { redirect: 'manual' })).headers.get('location'), { redirect: 'manual' });
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 200, 'sign-in is complete and its partial run is downloadable');
    holdCall = true;
    const pendingCall = callWaiting();
    const inFlightCall = post('/api/call');
    await pendingCall;
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409, 'Company call is still in flight');
    releaseCall();
    assert.equal((await inFlightCall).status, 200);
    const capture = await post('/api/recordings/capture', { useCase: USE_CASE });
    assert.equal(capture.status, 200);
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE }, 'another-workspace')).status, 404, 'workspaces cannot capture one another');
    const state = await (await fetch(`${base}/api/state`, { headers: { 'x-workspace': 'recording-test' } })).json();
    const publicRequest = state.hops.find((hop) => hop.kind === 'poppy-session-call').request;
    assert.ok(state.hops.every((hop) => hop.source === 'real'));
    assert.equal(publicRequest.headers.authorization, 'Bearer [redacted-jwt]');
    assert.equal(publicRequest.headers['poppy-session'], '[redacted-jwt]');
    assert.ok(!JSON.stringify(publicRequest).includes('stub-user'), 'the public Real projection carries no raw token claims');
    assert.match(capture.headers.get('content-disposition'), /attachment; filename="poppy-demo.json"/);
    const recording = JSON.parse(await capture.text());
    assert.equal(recording.format, 'recording/1');
    assert.equal(recording.useCase, USE_CASE);
    assert.ok(recording.hops.length > 1);
    assert.deepEqual(fs.readdirSync(RECORDINGS).sort(), beforeFiles, 'a download never writes into the repo');
    await fetch(`${base}/api/state`, { headers: { 'x-workspace': 'evicted-workspace' } }); // a second real session evicts at max: 1
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE }, 'evicted-workspace')).status, 404);
    const evictedCapture = await post('/api/recordings/capture', { useCase: USE_CASE });
    assert.equal(evictedCapture.status, 404, 'capacity eviction releases the original raw capture');
    await post('/api/discover', discovery, 'expiry-workspace');
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE }, 'expiry-workspace')).status, 200, 'TTL fixture holds a completed run');
    clock += 2000;
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE }, 'expiry-workspace')).status, 404, 'direct capture itself runs TTL eviction without a masking state poll');
    await post('/api/chat/reset');
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 404, 'Start over clears raw held data');
    await post('/api/discover', discovery);
    const nextAuth = await (await post('/api/authorize')).json();
    const nextLocation = (await fetch(nextAuth.url, { redirect: 'manual' })).headers.get('location');
    await fetch(nextLocation, { redirect: 'manual' });
    holdCall = true;
    const arrived = callWaiting();
    const lateCall = post('/api/call');
    await arrived;
    // The workspace was already reset twice above. A replacement still gets a unique identity: no shared Infinity sentinel.
    holdDocuments = deferred();
    const replacement = post('/api/discover', discovery);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 409, 'the replacement discovery remains in flight');
    releaseCall();
    holdDocuments.release(); holdDocuments = null;
    const lateResponse = await lateCall;
    assert.equal((await replacement).status, 200);
    assert.equal(lateResponse.status, 409, 'replacement rejects the abandoned run’s late Company response');
    assert.equal((await post('/api/recordings/capture', { useCase: USE_CASE })).status, 200, 'a late response cannot publish over the replacement held capture');
    const after = await (await fetch(`${base}/api/state`, { headers: { 'x-workspace': 'recording-test' } })).json();
    assert.equal(after.steps.at(-1).kind, 'discover', 'the late response adds no call to the replacement');
    assert.equal(after.config.origin, discovery.origin, 'the replacement completes normally');
  } finally { server.close(); }
});
