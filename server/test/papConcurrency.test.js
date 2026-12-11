import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createApp } from '../src/app.js';
import { createHealth } from '../src/health.js';
import { createSessions } from '../src/sessions.js';
import { generateEs256Key, jwkThumbprint } from '../src/jose.js';
import { createLocalIssuer } from '../../company/issuer/index.js';
import { createCompanyApp } from '../../company/src/app.js';
import { completeLocalSignIn } from './localSignIn.js';

const listen = async (t, handler) => {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    const closing = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    server.closeIdleConnections();
    await closing;
  });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
};
const freePort = () => new Promise((resolve) => {
  const server = http.createServer().listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(() => resolve(port));
  });
});

async function realStack(t, holdRefusal = async () => {}) {
  // All three clocks move together: unlike real timers, this public injected clock can expire the signed token without expiring the sign-in PAR.
  const key = generateEs256Key();
  const agent = {
    privateKey: key.privateKey, publicJwk: key.publicJwk, kid: jwkThumbprint(key.publicJwk),
  };
  const clock = { value: Date.now(), now: () => clock.value };
  const sessions = createSessions();
  const agentPort = await freePort();
  const agentBase = `http://127.0.0.1:${agentPort}`;
  const post = (path, body) => fetch(`${agentBase}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': 'concurrent' }, body: JSON.stringify(body),
  });

  const refusals = [];
  let companyOrigin = '';
  let refreshRequests = 0;
  const app = createApp({
    agent, baseUrl: agentBase, sessions, now: clock.now,
    health: createHealth({ runChecks: async () => [], intervalMs: 3_600_000 }),
    fetchImpl: async (url, options) => {
      if (String(url).endsWith('/token') && new URLSearchParams(options?.body).get('grant_type') === 'refresh_token') {
        refreshRequests++;
      }
      const response = await fetch(url, options);
      if (String(url).startsWith(companyOrigin) && response.status === 401) {
        refusals.push(response);
        await holdRefusal(refusals.length);
      }
      return response;
    },
  });
  const agentServer = http.createServer(app);
  await new Promise((resolve) => agentServer.listen(agentPort, '127.0.0.1', resolve));
  t.after(async () => {
    const closing = new Promise((resolve) => agentServer.close(resolve));
    agentServer.closeAllConnections();
    await closing;
  });
  const as = await listen(t, () => {});
  const issuer = createLocalIssuer({
    origin: as.origin, now: clock.now, agentClientId: `${agentBase}/client.json`, agentRedirectUri: `${agentBase}/cb`,
    supportedScopes: ['accounts:read'], accessLifetimeSeconds: 1, audience: `${as.origin}/poppy`,
  });
  t.after(() => issuer.close());
  as.server.removeAllListeners('request');
  as.server.on('request', issuer.handler);
  const company = await listen(t, () => {});
  companyOrigin = company.origin;
  const companyApp = createCompanyApp({
    config: {
      origin: company.origin, issuer: as.origin, issuerJwksUri: `${as.origin}/jwks`, audience: `${as.origin}/poppy`,
      agentJwksUri: `${agentBase}/jwks.json`, agentClientId: `${agentBase}/client.json`, supported_versions: { '1.0': `${company.origin}/.well-known/poppy.json` },
      enablePapResources: true, enablePapMe: true, allowLocalEs256: true, allowLoopback: true,
      isRevokedToken: (jti) => !issuer.isActiveAccessJti(jti),
    },
    now: clock.now,
  });
  company.server.removeAllListeners('request');
  company.server.on('request', companyApp);
  const signIn = async () => {
    const discovered = await post('/api/discover', { origin: company.origin, issuer: as.origin });
    assert.equal(discovered.status, 200, await discovered.text());
    const started = await post('/api/authorize', { scope: 'accounts:read' });
    const authorization = await started.json();
    assert.equal(started.status, 200, JSON.stringify(authorization));
    await completeLocalSignIn(authorization);
  };
  return { agentBase, as, company, sessions, signIn, post, clock, issuer, refusalCount: () => refusals.length, refreshRequests: () => refreshRequests };
}

test('real issuer and Company: two concurrent expired PAP calls share one refresh and both retry successfully', async (t) => {
  let bothRefusedResolve;
  let releaseRefusals;
  const bothRefused = new Promise((resolve) => { bothRefusedResolve = resolve; });
  const refusalsGate = new Promise((resolve) => { releaseRefusals = resolve; });
  const f = await realStack(t, async (count) => {
    if (count === 2) bothRefusedResolve();
    await refusalsGate;
  });
  t.after(releaseRefusals);
  await f.signIn();
  const before = f.sessions.get('concurrent').sid;
  f.clock.value += 60_000;
  assert.equal(f.issuer.introspect(f.sessions.get('concurrent').grant.accessToken).active, false, 'the real one-second token expired; agent and Company clocks still agree');
  const calls = ['first', 'second'].map((id) => f.post('/api/call', { action: 'conversations', id, text: id }));
  await bothRefused;
  // Both untouched Company responses are released together; the production app then coordinates one real rotation.
  releaseRefusals();
  const responses = await Promise.all(calls);
  assert.deepEqual(responses.map((response) => response.status), [201, 201], 'a reused refresh must not revoke the newly rotated family');
  const bodies = await Promise.all(responses.map(async (response) => ({ status: response.status, body: await response.json() })));
  const replies = bodies.map(({ body }) => body);
  assert.ok(replies.every((body) => typeof body.conversation_id === 'string'), 'both app responses carry their newly created conversation id');
  assert.equal(f.refreshRequests(), 1, 'two HTTP handlers share the workspace session refresh');
  assert.equal(f.sessions.get('concurrent').sid, before);
  assert.equal(f.issuer.introspect(f.sessions.get('concurrent').grant.accessToken).active, true);
  const events = await f.post('/api/call', { action: 'events', conversation_id: replies[0].conversation_id });
  assert.equal(events.status, 202, await events.text());
});

test('real issuer and Company: a delayed stale refusal cannot rotate the consumed grant twice', async (t) => {
  let releaseFirst;
  let releaseSecond;
  let bothRefusedResolve;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
  const bothRefused = new Promise((resolve) => { bothRefusedResolve = resolve; });
  const f = await realStack(t, async (count) => {
    if (count === 2) bothRefusedResolve();
    await (count === 1 ? firstGate : secondGate);
  });
  t.after(() => { releaseFirst(); releaseSecond(); });
  await f.signIn();
  f.clock.value += 60_000;
  const first = f.post('/api/call', { action: 'conversations', id: 'delayed-first', text: 'first' });
  const second = f.post('/api/call', { action: 'conversations', id: 'delayed-second', text: 'second' });
  await bothRefused;
  releaseFirst();
  const winning = await first;
  assert.equal(f.refusalCount(), 2, 'the test really interposed on two stale responses');
  assert.equal(winning.status, 201, await winning.clone().text());
  assert.equal(f.issuer.introspect(f.sessions.get('concurrent').grant.accessToken).active, true, 'winner installed a usable rotated grant');
  releaseSecond();
  const losing = await second;
  assert.equal(losing.status, 401, await losing.clone().text(), 'the loser retains its actual stale-token refusal');
  assert.equal(f.refreshRequests(), 1, 'the consumed old refresh token is never submitted a second time');
  assert.equal(f.issuer.introspect(f.sessions.get('concurrent').grant.accessToken).active, true, 'late caller did not revoke the new grant family');
  const created = await winning.json();
  const events = await f.post('/api/call', { action: 'events', conversation_id: created.conversation_id });
  assert.equal(events.status, 202, await events.text());
});
