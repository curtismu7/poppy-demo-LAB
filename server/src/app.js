// One Express app. /api = health, info, discover, authorize, call, state, reset. /client.json and /jwks.json are the agent's own
// identity documents (what PingFederate fetches), and /cb receives the sign-in redirect. Loopback Host check and same-origin writes.
// Outbound calls go only to the Company origin and issuer the visitor typed, and the issuer must match what the Company published.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { isLoopbackHost, isProxiedSameOrigin, makeHostCheck, makeSameOriginWrites } from './safety.js';
import { createHealth } from './health.js';
import { hostedFrom, baseUrlFrom, demoDefaultsFrom, loginHintFrom } from './config.js';
import { createSessions } from './sessions.js';
import { workspaceFrom } from './workspaces.js';
import { discover, parseOrigin, fetchIssuerMetadata, DiscoverError, SUPPORTED_VERSION } from './discover.js';
import { readCapped, readClipped, BodyTooLarge } from './body.js';
import { newPkce, authorizationUrl, parAuthorizationUrl, parRequest, tokenRequest } from './oauth.js';
import { clientMetadata, jwksDocument } from './agent.js';
import { signDelegation, signSession } from './poppy.js';
import { createPapClient, resourceRequestOf, PapClientError, boundedId } from './papClient.js';
import { decodeJws } from './jose.js';
import { permitHost } from './netguard.js';
import { newTrace, formatTraceparent } from './trace.js';
import { DIAGRAM_NAMES, buildDiagram } from './diagramData.js';
import { loadCast, verticalFrom, VERTICALS } from './cast.js';
import { buildStory } from './story.js';
import { storyResponse } from './storyRoute.js';
import { buildSample } from './sample.js';
import { currentSteps, hopsOf } from './hopsOf.js';
import { shelfInfo } from './shelfLink.js';
import { chatTurn, MAX_TEXT } from './chatAgent.js';
import { registeredFrom, registeredProblem, clientFor, sameIssuer } from './registered.js';
import { RunObsError } from './runObservability.js';
import { addEvent, buildMockRecord, buildRealRecord, currentRun, decisionLine, lineValue, redirectErrorOutcome, replyOutcome, startRun } from './runObs.js';
import { sampleEvents } from './sample.js';
import { createCapture } from './recordings/capture.mjs';
import { loadRecordedRuns } from './recordedRuns.mjs';
import { mockRuns, USE_CASE } from './mockRuns.mjs';
import recordingConfig from '../../recordings/recordings.config.json' with { type: 'json' };
import pkg from '../../package.json' with { type: 'json' };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = process.env.WEB_DIST || path.resolve(HERE, '../../web/dist');
const CONFIG = process.env.CUSTOMER_CONFIG || path.resolve(HERE, '../../customer.config.json');
const MAX_BODY = 16 * 1024;
// The scope to ask for by default: the Company's own accounts:read when it is advertised, else the first one listed. A Company that
// advertises many scopes (a shared authorization server) must not hand the tester an unrelated scope first.
const defaultScope = (scopes) => (scopes.includes('accounts:read') ? 'accounts:read' : scopes[0] ?? '');
const SCOPE_RE = /^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/;

const safePath = (p) => typeof p === 'string' && /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(p) && !p.includes('//') && !p.split('/').includes('..');

export function createApp({ configFile = CONFIG, agent, health = createHealth({ runtime: hostedFrom() ? 'offline' : 'live' }), hosted = hostedFrom(), baseUrl = baseUrlFrom(), sessions, now = () => Date.now(), fetchImpl = (...a) => globalThis.fetch(...a), proxyHosts = new Set(), chat = null, registered = registeredFrom(), log = (line) => process.stdout.write(`${line}\n`), runObsReaders, recordingsDir = path.resolve(HERE, '../../recordings'), recordingsEnv = process.env } = {}) {
  // Apply Poppy's fixed-outcome lesson to replay, the info modal and doctor alike: a downloadable refusal cannot
  // silently turn Mock's PERMIT example into a DENY, and no other surface may claim that it is replaying.
  const recordings = loadRecordedRuns({ dir: recordingsDir, labVersion: pkg.version, env: recordingsEnv, mock: mockRuns, useCase: USE_CASE });
  const acceptedReplay = () => recordings.find(USE_CASE, {});
  // Shared capture is keyed by use case; Poppy adds the workspace boundary, just as its sessions do. Raw hops only ever
  // enter these in-memory captures. /api/state keeps its existing redacted Real projection and no capture is written to disk.
  const captures = new Map();
  const forbidden = String(recordingsEnv.FORBIDDEN_STRINGS || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const captureFor = (ws) => {
    if (!sessions.current(ws)) return null; // sweep now; a download or empty cancel creates no metadata or expired capture
    if (!captures.has(ws)) captures.set(ws, createCapture({ hosted: () => holder.hosted, mode: () => 'real', scrub: { ...recordingConfig, forbidden, mock: () => mockRuns().find((run) => run.useCase === USE_CASE) } }));
    return captures.get(ws);
  };
  const clearCapture = (ws) => { captures.get(ws)?.clear(); captures.delete(ws); };
  sessions ??= createSessions();
  sessions.onEvict((ws) => { clearCapture(ws); discardRun(ws, USE_CASE, { create: false }); });
  // Rule 19: the mode is a mutable holder so POST /api/mode can switch at runtime. Every gate below reads
  // holder.hosted. A hosted build cannot switch to real: realAvailable is false there (no agent config), so it fails closed.
  const holder = { hosted };
  const app = express();
  app.disable('x-powered-by');
  app.use(makeHostCheck(proxyHosts));
  app.use(makeSameOriginWrites(proxyHosts));
  app.use((_req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
  // Exercised through createApp in the metadata-lifecycle regression; no data or secrets are exposed by an HTTP endpoint.

  const redirectUri = () => `${baseUrl}/cb`;
  // Registered-client mode (PingOne): the assertion names its own aud and typ. CIMD sign-ins pass nothing, so PingFederate output is unchanged.
  const assertionFor = (config, endpoint) => (config.client.kind === 'registered'
    ? { assertionAud: registered.assertionAud === 'endpoint' ? endpoint ?? 'endpoint' : config.issuerClaim, assertionTyp: registered.assertionTyp } : {});
  // The visitor's typed hosts are reachable only for a short window, renewed right before each call (see netguard.js).
  const reach = (...urls) => { for (const u of urls) permitHost(new URL(u).hostname); };
  // Discovery/recording may run with no agent key. Only a signed resource/revocation operation constructs this client.
  let papClient;
  const resourceClient = () => (papClient ??= createPapClient({ agent, fetchImpl, beforeRequest: reach, now }));
  const pendingByState = new Map(); // state -> workspace id, for the redirect that carries no header
  const runGenerations = new Map(); // workspace -> (use case -> unique, monotonically increasing run identity)
  let generationSeq = 0;
  // Exercised through createApp in the metadata-lifecycle regression; no data or secrets are exposed by an HTTP endpoint.
  app.locals.recordingLifecycle = { captures, runGenerations };
  const generationFor = (ws, useCase) => {
    if (!runGenerations.has(ws)) runGenerations.set(ws, new Map());
    const generation = ++generationSeq;
    runGenerations.get(ws).set(useCase, generation);
    return generation;
  };
  const discardRun = (ws, useCase, { create = true } = {}) => {
    if (create) generationFor(ws, useCase);
    else runGenerations.delete(ws); // no session owns an old generation after eviction; its record identity cannot match
    pendingByState.forEach((workspace, state) => { if (workspace === ws) pendingByState.delete(state); });
  };
  // Only this exact session, generation and chat conversation may change its run or publish its evidence. A late
  // reply leaves every newer session and capture untouched; Reset/Start over/mode/expiry/replacement invalidate it.
  const ownsRun = (ws, generation, rec) => !holder.hosted && sessions.get(ws) === rec
    && rec.captureGeneration === generation
    && (rec.chatGen ?? 0) === (rec.captureChatGen ?? 0)
    && runGenerations.get(ws)?.get(USE_CASE) === generation;
  const continueRun = (ws, generation, rec) => {
    if (!ownsRun(ws, generation, rec)) return false;
    captureFor(ws).hold(USE_CASE, { params: {}, inFlight: true });
    return true;
  };
  const beginRun = (ws, rec) => {
    const generation = generationFor(ws, USE_CASE);
    rec.captureGeneration = generation;
    rec.captureChatGen = rec.chatGen ?? 0;
    captureFor(ws).hold(USE_CASE, { params: {}, inFlight: true });
    return generation;
  };
  const staleRun = (res) => res.status(409).json({ error: 'started_over', message: 'This run was reset or replaced; its late reply was not shown or captured.' });
  const finishCapture = (ws, useCase, generation, rec, outcome) => {
    if (!ownsRun(ws, generation, rec)) return false;
    const runSteps = currentSteps(rec.steps);
    // A transport refusal may precede the first document; the shared capture/scrubber still handles this empty,
    // terminal evidence set. The browser only enables Save when there is revealed evidence to accompany it.
    captureFor(ws).hold(useCase, {
      params: {}, hops: hopsOf(runSteps, { source: 'real', rawTokens: true }), reply: '', outcome,
      startedAt: Date.parse(runSteps[0]?.at || '') || Date.now(), labVersion: pkg.version,
    });
    return true;
  };
  // Rule 27: every reply the lab receives is one event for the run-observability panel and one stdout line (who decided, the outcome, no token).
  const observe = (rec, e) => log(decisionLine(addEvent(rec.obs, { source: 'real', ...e })));
  const said = (who, what, status, outcome) => `${who} ${outcome === 'allowed' ? 'accepted' : outcome === 'refused' ? 'turned down' : `answered with HTTP ${status} for`} ${what}${outcome === 'info' ? `; the lab cannot read that as an accept or a turn-down` : ` (HTTP ${status})`}. This is a reply the lab received, not a log line.`;
  // A fetch that threw: the lab has no reply to show. Its row is information, and the stdout line says no-reply.
  const noReply = (rec, runId, { step, layer, actor, product, message }) => observe(rec, { runId, step, layer, actor, outcome: 'info', result: 'no-reply', product, message });
  const ready = () => (agent && baseUrl ? null : 'agent_not_configured');
  const realAvailable = () => Boolean(agent && baseUrl);

  // The agent's identity documents: public, GET only.
  app.get('/client.json', (_req, res) => { if (ready()) return res.status(503).json({ error: ready() }); res.set('Cache-Control', 'no-store'); return res.json(clientMetadata({ baseUrl, redirectUri: redirectUri() })); });
  app.get('/jwks.json', (_req, res) => { if (ready()) return res.status(503).json({ error: ready() }); res.set('Cache-Control', 'no-store'); return res.json(jwksDocument(agent.publicJwk, agent.kid)); });

  // The sign-in redirect. It carries a code and a state; the state finds the workspace that started it.
  app.get('/cb', async (req, res) => {
    const ws = pendingByState.get(String(req.query.state || ''));
    const rec = ws && sessions.get(ws);
    if (!rec?.pending || rec.pending.state !== req.query.state) return res.status(400).type('text').send('Unknown or expired sign-in. Start again from the page.');
    pendingByState.delete(String(req.query.state || ''));
    const { verifier, useResource, returnTo, from, runId, story: pendingStory } = rec.pending;
    const generation = rec.captureGeneration;
    if (!continueRun(ws, generation, rec)) return staleRun(res);
    rec.pending = null;
    // The sign-in redirect may land on the public agent name, which serves nothing else; send the browser back to the loopback page.
    // Back to the tab the sign-in started from (#chat, #run), so the person lands where they were.
    const home = (q) => `${returnTo || ''}/?${q}${pendingStory ? '&story=1' : ''}${from ? `#${from}` : ''}`;
    // RFC 9207: if the redirect carries an iss it must be the issuer this sign-in started with (a mix-up with another server is refused),
    // and if the issuer says it always sends one, its absence is refused too.
    // A repeated or array-valued iss (?iss[]=...) is not a string and is refused, never coerced.
    const iss = req.query.iss === undefined ? undefined : (typeof req.query.iss === 'string' ? req.query.iss : null);
    if ((iss !== undefined && iss !== rec.config.issuerClaim) || (iss === undefined && rec.config.issParamRequired)) {
      if (!ownsRun(ws, generation, rec)) return staleRun(res);
      observe(rec, { runId, step: 'sign-in-redirect', layer: 'person', actor: 'lab', outcome: 'blocked', product: 'Lab check (RFC 9207)', message: iss === undefined ? "The lab's own check blocked the sign-in: the redirect came back without the issuer identifier this issuer always sends (RFC 9207)." : "The lab's own check blocked the sign-in: the redirect carried an issuer identifier that is not the one this sign-in started with (RFC 9207)." });
      sessions.log(ws, { kind: 'authorize', error: 'iss_mismatch', detail: iss === null ? 'redirect carried iss more than once or not as text' : `redirect iss ${iss === undefined ? 'missing' : iss.slice(0, 120)} does not match ${rec.config.issuerClaim}` });
      finishCapture(ws, USE_CASE, generation, rec, 'DENY');
      return res.redirect(home('signin=error'));
    }
    if (req.query.error) {
      if (!ownsRun(ws, generation, rec)) return staleRun(res);
      const code = lineValue(req.query.error, 40);
      const outcome = redirectErrorOutcome(code);
      observe(rec, { runId, step: 'sign-in-redirect', layer: 'person', actor: 'issuer', outcome, product: 'Issuer redirect', message: `The issuer sent the browser back with error ${code}: the sign-in did not complete${outcome === 'refused' ? ', and the issuer decided no' : ', which is not a decision about this person or agent'}. This is a reply the lab received, not a log line.` });
      sessions.log(ws, { kind: 'authorize', error: String(req.query.error).slice(0, 80), detail: String(req.query.error_description || '').slice(0, 200) });
      finishCapture(ws, USE_CASE, generation, rec, outcome === 'refused' ? 'DENY' : 'ERROR');
      return res.redirect(home('signin=error'));
    }
    try {
      const req2 = tokenRequest({ tokenEndpoint: rec.config.tokenEndpoint, clientId: rec.config.client.id, issuer: rec.config.issuerClaim, ...assertionFor(rec.config, rec.config.tokenEndpoint), kid: agent.kid, signingKey: agent.privateKey, code: String(req.query.code || ''), redirectUri: redirectUri(), verifier, resource: useResource ? rec.config.resource : undefined, now: Math.floor(now() / 1000) });
      reach(req2.url);
      const r = await fetchImpl(req2.url, { method: 'POST', headers: req2.headers, body: req2.body, redirect: 'manual', signal: AbortSignal.timeout(10000) });
      const text = await readClipped(r, MAX_BODY);
      if (!ownsRun(ws, generation, rec)) return staleRun(res);
      let body; try { body = JSON.parse(text); } catch { body = null; }
      const loggedToken = body && typeof body === 'object' && body.refresh_token !== undefined ? { ...body, refresh_token: '[redacted]' } : body ?? text;
      sessions.log(ws, { kind: 'token', request: { method: 'POST', url: req2.url, body: req2.body }, response: { status: r.status, body: loggedToken } });
      if (r.ok && body?.access_token) {
        rec.token = { access_token: body.access_token, scope: body.scope ?? rec.config.scope, expires_in: body.expires_in, claims: decodeJws(body.access_token)?.payload ?? null };
        // The reusable client owns its private grant; the older /api/state projection remains exactly token-shaped.
        rec.grant = { accessToken: body.access_token, ...(typeof body.refresh_token === 'string' ? { refreshToken: body.refresh_token } : {}), scope: rec.token.scope, expiresIn: body.expires_in, resource: useResource ? rec.config.resource : undefined };
        rec.sid = `sid-${crypto.randomBytes(16).toString('base64url')}`;
        rec.obs.tokenRun = runId;
      }
      finishCapture(ws, USE_CASE, generation, rec, 'HOLD');
      const outcome = replyOutcome(r.status, { usable: Boolean(body?.access_token), oauth: true });
      observe(rec, { runId, step: 'code-exchange', layer: 'person', actor: 'issuer', outcome, product: 'Issuer reply', message: said('The issuer', 'the sign-in code exchange', r.status, outcome), detail: { status: r.status } });
      if (!r.ok) finishCapture(ws, USE_CASE, generation, rec, outcome === 'refused' ? 'DENY' : 'ERROR');
      return res.redirect(home(r.ok ? 'signin=ok' : 'signin=error'));
    } catch (e) {
      if (!ownsRun(ws, generation, rec)) return staleRun(res);
      observe(rec, { runId, step: 'code-exchange', layer: 'person', actor: 'issuer', outcome: 'info', result: 'no-reply', product: 'Issuer reply', message: 'The code exchange did not complete, so there is no issuer reply to show.' });
      const cause = String(e.message).slice(0, 200);
      sessions.log(ws, { kind: 'token', error: 'upstream', cause, detail: cause });
      finishCapture(ws, USE_CASE, generation, rec, 'ERROR');
      return res.redirect(home('signin=error'));
    }
  });

  const api = express.Router();
  // PAP accepts 64,000 UTF-16 code units. JSON escaping can occupy six bytes per unit;
  // 400 KiB also fits the typed envelope and request id. Every other API route keeps its limit.
  api.use((req, res, next) => express.json({ limit: req.path === '/call' ? '400kb' : '8kb' })(req, res, next));
  // A malformed body is a 400 in JSON, never Express's HTML error page (which carries a stack trace outside production).
  api.use((err, _req, res, next) => { if (err) return res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'body_too_large' : 'bad_json' }); return next(); });
  api.use('/health', health.router);
  // Rule 19: runtime Mock/Real switch. Real requires the agent key and base URL (the Company + PingFederate settings);
  // a hosted build has neither, so realAvailable is false there and the build fails closed as before.
  api.post('/mode', express.json({ limit: '2kb' }), (req, res) => {
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).length !== 1 || !['mock', 'real'].includes(b.source)) {
      return res.status(400).json({ error: 'bad_body', message: 'body must be exactly {"source": "mock" or "real"}' });
    }
    const wantHosted = b.source === 'mock';
    if (!wantHosted && !realAvailable()) {
      return res.status(409).json({ error: 'conflict', message: 'Real mode is not available: give the server the Company and PingFederate settings (agent key and base URL).' });
    }
    holder.hosted = wantHosted;
    captures.clear();
    for (const workspace of runGenerations.keys()) discardRun(workspace, USE_CASE);
    return res.json({ source: b.source });
  });
  api.get('/info', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json({ hosted: holder.hosted, simulated: holder.hosted, agentClientId: baseUrl ? `${baseUrl}/client.json` : null, configured: !ready(),
      source: holder.hosted ? 'mock' : 'real', realAvailable: realAvailable(), recorded: holder.hosted && Boolean(acceptedReplay()),
      registered: { available: Boolean(registered), issuer: registered?.issuer ?? null, clientId: registered?.clientId ?? null, problem: registered ? null : registeredProblem() },
      realReason: realAvailable() ? null : 'Real mode is not available: give the server the Company and PingFederate settings (agent key and base URL).',
      defaults: demoDefaultsFrom(),
      // The chat tab's live agent: on when the server has a model key (never returned) and the build is not hosted.
      chatAgent: chat && !holder.hosted ? { live: true, model: chat.model } : { live: false, reason: holder.hosted ? 'hosted' : 'no_key' } }); });
  // customer.config.json is read on every request so editing it shows up on reload (rule 12).
  api.get('/cast', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ ...buildStory(loadCast(configFile, verticalFrom(req.query.vertical))), verticals: Object.keys(VERTICALS) }); });
  // An example run (invented values, real shape): what the hosted build shows instead of reaching a real Company.
  // The example's own events are logged once, when it is first built (their stamps are the line times).
  let exampleLogged = false;
  const exampleEvents = () => {
    buildSample();
    const events = sampleEvents();
    if (!exampleLogged) { exampleLogged = true; for (const e of events) log(decisionLine(e)); }
    return events;
  };
  api.get('/sample', (_req, res) => {
    exampleEvents();
    res.set('Cache-Control', 'no-store');
    const sample = buildSample();
    // This lab has one fixed PERMIT lesson. The accepted replay predicate is shared with /api/info and doctor.
    const recorded = acceptedReplay();
    const mock = mockRuns().find((run) => run.useCase === USE_CASE);
    // The consumer details page replays the scrubbed hops; the old Step by step tester keeps its made-up steps.
    return res.json({ ...sample, ...(recorded ? { hops: recorded.hops, reply: recorded.reply, recordedAt: recorded.recordedAt } : { hops: hopsOf(sample.steps, { source: 'mock' }) }), outcome: mock.outcome, source: recorded ? 'recorded' : 'mock' });
  });
  api.post('/recordings/cancel', (req, res) => {
    if (holder.hosted) return res.status(404).json({ error: 'not found' });
    const ws = workspaceFrom(req);
    if (!ws) return res.status(400).json({ error: 'bad_workspace' });
    const requestedGeneration = req.body?.runGeneration;
    const rec = sessions.current(ws);
    res.set('Cache-Control', 'no-store');
    if (!rec) { runGenerations.delete(ws); clearCapture(ws); return res.json({ ok: true }); }
    if (!Number.isSafeInteger(requestedGeneration) || requestedGeneration < 1) return res.status(400).json({ error: 'run_generation_required' });
    if (rec.captureGeneration !== requestedGeneration || runGenerations.get(ws)?.get(USE_CASE) !== requestedGeneration) return res.status(409).json({ error: 'stale_run' });
    clearCapture(ws);
    discardRun(ws, USE_CASE);
    return res.json({ ok: true });
  });
  api.post('/recordings/capture', (req, res) => {
    if (holder.hosted) return res.status(404).json({ error: 'not found' });
    const ws = workspaceFrom(req);
    if (!ws) return res.status(400).json({ error: 'bad_workspace' });
    const capture = captureFor(ws);
    if (!capture) return res.status(404).json({ error: 'not_found', message: 'No active workspace has a recording to save.' });
    return capture.route(req, res);
  });
  // Rule 27: what each layer logged for this workspace's current run. Mock: the example's own signings (simulated). Real: the replies the
  // lab received (response) plus the products' logs read from Elasticsearch (logged). Same-origin JSON; a failure is {error, message}.
  api.get('/run-observability', async (req, res) => {
    const ws = workspaceFrom(req);
    if (!ws) return res.status(400).json({ error: 'bad_workspace', message: 'The workspace id is not valid.' });
    res.set('Cache-Control', 'no-store');
    try {
      if (holder.hosted) return res.json({ record: await buildMockRecord({ events: exampleEvents() }) });
      const { obs } = sessions.get(ws);
      const events = currentRun(obs);
      if (!events.length) return res.json({ record: null, message: 'No run yet in this workspace: read a Company (step 1) to start one.' });
      const record = await buildRealRecord({ events, kind: obs.client?.kind ?? null, who: { actor: obs.client?.id, traceId: obs.traceId }, readers: runObsReaders });
      return res.json({ record });
    } catch (e) {
      console.error(`[poppy-demo] run-observability failed: ${String(e?.code || e?.name || 'Error').slice(0, 40)}: ${String(e?.message).replace(/[\r\n]+/g, ' ').slice(0, 200)}`);
      if (e instanceof RunObsError) return res.status(e.status).json({ error: e.code, message: e.message });
      return res.status(500).json({ error: 'internal_error', message: 'The run observability record could not be built.' });
    }
  });
  api.get('/diagram', (req, res) => { res.set('Cache-Control', 'no-store'); const name = DIAGRAM_NAMES.includes(req.query.name) ? req.query.name : DIAGRAM_NAMES[0]; res.json(buildDiagram(name)); });
  // Story mode's wording (video/captions.md), parsed by the vendored shared parser, at the path the family's tools expect (walk.py reads /api/story).
  api.get('/story', (req, res) => { const { status, body } = storyResponse(); res.set('Cache-Control', 'no-store'); res.status(status).json(body); });

  // Discovery needs no agent identity; sign-in and calls do (needsAgent).
  const live = (handler, { needsAgent = true } = {}) => async (req, res) => {
    if (holder.hosted) return res.status(403).json({ error: 'hosted_simulation', message: 'This hosted build explains and shows an example run. Run the standalone to reach a real Company and PingFederate.' });
    if (needsAgent && ready()) return res.status(503).json({ error: ready() });
    const ws = workspaceFrom(req);
    if (!ws) return res.status(400).json({ error: 'bad_workspace' });
    res.set('Cache-Control', 'no-store');
    try { return await handler(ws, req, res); } catch (e) { const f = failure(e, req); return res.status(f.status).json(f.body); }
  };
  // A transport exception is not visitor-facing diagnostic text. Name the route's upstream and
  // stopped step; the handler has already retained the bounded technical cause in its step log.
  const failure = (e, req = null) => {
    if (e instanceof PapClientError) return { status: e.status, body: { error: e.code, message: e.message } };
    if (e instanceof DiscoverError) return { status: 400, body: { error: e.code, message: e.message } };
    const route = `${req?.baseUrl || ''}${req?.path || ''}`.replace(/^\/api\//, '').split('/')[0];
    const company = 'Check that the Company is running and its address is correct, then retry.';
    const message = e.upstream === 'issuer' ? 'I could not reach the issuer to read its metadata (step 1). Check that the issuer is running and its address is correct, then retry.'
      : route === 'discover' || route === 'chat' ? `I could not reach the Company to read it (step 1). ${company}`
        : route === 'call' ? `I could not reach the Company during the signed call (step 3). ${company}`
          : route === 'authorize' ? 'I could not reach the issuer to send the pushed sign-in request (step 2). Check that the issuer is running and its address is correct, then retry.'
          : 'I could not reach an upstream service for this step. Check that it is running and its address is correct, then retry.';
    return { status: 502, body: { error: 'upstream', message } };
  };

  api.get('/state', (req, res) => {
    const ws = workspaceFrom(req);
    if (!ws) return res.status(400).json({ error: 'bad_workspace' });
    res.set('Cache-Control', 'no-store');
    const r = sessions.get(ws);
    // ?after=<seq>: hops of only the steps logged after that mark (the Agent run tab marks each question, so it never redraws the last run).
    // A mark above the newest step is from before a server restart: it cannot be compared, so the whole current run is drawn.
    const asked = /^\d{1,9}$/.test(String(req.query.after ?? '')) ? Number(req.query.after) : null;
    const after = asked !== null && asked <= (r.seq ?? 0) ? asked : null;
    const run = after === null ? r.steps : r.steps.filter((s) => (s.seq ?? 0) > after);
    res.json({ workspace: ws, runGeneration: r.captureGeneration ?? null, config: r.config && { origin: r.config.origin, issuer: r.config.issuer, scope: r.config.scope, parEndpoint: r.config.parEndpoint ?? null }, discovery: r.discovery, signedIn: Boolean(r.token), token: r.token, steps: r.steps, seq: r.seq ?? 0, hops: hopsOf(run, { source: 'real' }) });
  });

  // Step 1: read the Company's documents. The visitor types the Company origin and the issuer; the issuer must equal what the Company publishes.
  const discoverStep = async (ws, req, res) => {
    const { origin: typed, issuer: typedIssuer } = req.body || {};
    const origin = parseOrigin(typed);
    const issuer = parseOrigin(typedIssuer);
    reach(origin);
    // A run starts when the Company is read, before its documents can fail to arrive (a 404 is part of the run, not "no run yet").
    const seen = sessions.get(ws);
    clearCapture(ws); // a new Real run replaces the held one, including while this run is still in flight
    const generation = beginRun(ws, seen);
    const runId = startRun(seen.obs);
    let d;
    try { d = await discover(origin, { fetchImpl }); } catch (e) {
      if (!ownsRun(ws, generation, seen)) return staleRun(res);
      const cause = String(e.message).slice(0, 200);
      sessions.log(ws, { kind: 'discover', error: e instanceof DiscoverError ? e.code : 'upstream', cause, detail: cause });
      finishCapture(ws, USE_CASE, generation, seen, 'ERROR');
      if (e instanceof DiscoverError) observe(seen, { runId, step: 'read-company', layer: 'resource', actor: 'company', outcome: 'info', product: 'Company reply', message: `The Company answered, but its documents could not be used (${e.code}). This is a reply the lab received, not a log line.` });
      else noReply(seen, runId, { step: 'read-company', layer: 'resource', actor: 'company', product: 'Company reply', message: 'The Company did not answer, so there is no reply to show.' });
      throw e;
    }
    if (!ownsRun(ws, generation, seen)) return staleRun(res);
    sessions.log(ws, { kind: 'discover', request: { urls: [d.poppyUrl, d.resourceUrl] }, response: { checks: d.checks } });
    seen.obs.client = clientFor({ registered, baseUrl, issuerClaim: d.issuer });
    const passed = d.checks.filter((c) => c.ok).length;
    observe(seen, { runId, step: 'read-company', layer: 'resource', actor: 'company', outcome: 'info', product: 'Company reply', message: `The Company served both of its documents. The lab's checks on them: ${passed} of ${d.checks.length} passed${passed < d.checks.length ? ' (the page lists which did not)' : ''}. This is a reply the lab received, not a log line.`, detail: { checks: d.checks.length, passed } });
    // The lab's own checks can stop a run here. Each leaves one event and one stdout line, and says it is the lab's own stop.
    const stop = (outcome, step, message) => {
      finishCapture(ws, USE_CASE, generation, seen, outcome === 'blocked' ? 'DENY' : 'ERROR');
      return observe(seen, { runId, step, layer: 'person', actor: 'lab', outcome, result: 'stopped', product: 'Lab check', message: `The lab's own check stopped this run: ${message}` });
    };
    const brief = { ok: false, checks: d.checks, poppy: d.poppy, resource: d.resource };
    if (!d.issuer || new URL(d.issuer).origin !== issuer) {
      stop('blocked', 'issuer-check', 'the issuer you typed is not the issuer the Company publishes.');
      return res.status(400).json({ error: 'issuer_mismatch', message: `The Company publishes issuer ${d.issuer ?? '(none)'}, not the one you typed (${issuer}).`, published: d.issuer ?? null, discovery: brief });
    }
    // The PingOne issuer needs the registered client_id; say so before anything is sent to it.
    if (!registered && sameIssuer(d.issuer, demoDefaultsFrom().p1Issuer)) {
      const problem = registeredProblem();
      stop('info', 'client-check', problem ? 'the registered PingOne client settings are invalid here.' : 'this issuer is the configured PingOne issuer, which needs a registered client id that is not set here.');
      if (problem) return res.status(409).json({ error: 'registered_config_invalid', message: `This issuer is the configured PingOne issuer, but its registered-client settings are invalid: ${problem}.`, discovery: brief });
      return res.status(409).json({ error: 'registered_client_missing', message: 'This issuer is the configured PingOne issuer, and PingOne has no CIMD, so the agent needs a registered client_id. Set PAT_P1_CLIENT_ID (the PingOne application id) and restart.', discovery: brief });
    }
    reach(issuer);
    let im;
    try { im = await fetchIssuerMetadata(d.issuer, { fetchImpl, allowLoopback: new URL(d.origin).protocol === 'http:' }); } catch (e) {
      if (!ownsRun(ws, generation, seen)) return staleRun(res);
      stop('info', 'issuer-metadata', "the issuer's metadata could not be read.");
      if (e instanceof DiscoverError) return res.status(400).json({ error: 'issuer_metadata', message: `Could not read the issuer's metadata (${e.message})`, discovery: brief });
      const cause = String(e.message).slice(0, 200);
      sessions.log(ws, { kind: 'discover', error: 'upstream', cause, detail: cause });
      e.upstream = 'issuer';
      throw e;
    }
    if (!ownsRun(ws, generation, seen)) return staleRun(res);
    const meta = im.meta;
    if (!meta?.authorization_endpoint || !meta?.token_endpoint) {
      stop('info', 'issuer-metadata', "the issuer's metadata lists no authorization and token endpoint.");
      return res.status(400).json({ error: 'issuer_metadata', message: `${im.url} has no authorization_endpoint and token_endpoint`, discovery: brief });
    }
    // RFC 9126: the endpoint where the authorization parameters are pushed. Same-origin rule as the other two endpoints.
    const parEndpoint = typeof meta.pushed_authorization_request_endpoint === 'string' ? meta.pushed_authorization_request_endpoint : null;
    const parRequired = meta.require_pushed_authorization_requests === true;
    for (const e of [meta.authorization_endpoint, meta.token_endpoint, ...(parEndpoint ? [parEndpoint] : [])]) {
      let o = null; try { o = new URL(e).origin; } catch { /* not a URL */ }
      if (o !== issuer) {
        stop('blocked', 'endpoint-check', "the issuer's metadata points at another origin.");
        return res.status(400).json({ error: 'endpoint_origin', message: 'Issuer metadata points at another origin; refused.', discovery: brief });
      }
    }
    // protected_resources (spec 3): the issuer should list this resource. PingFederate has no setting for it, so it is shown as a warning, not hidden.
    const checks = [
      ...d.checks,
      { id: 'par', ok: Boolean(parEndpoint) || !parRequired, note: parEndpoint ? `issuer metadata lists a pushed_authorization_request_endpoint (RFC 9126)${parRequired ? ' and requires it' : ''}: the agent pushes its sign-in request there and opens the authorization endpoint with only a request_uri` : parRequired ? 'issuer metadata says PAR is required but lists no pushed_authorization_request_endpoint' : 'issuer metadata lists no pushed_authorization_request_endpoint: the sign-in request goes through the browser URL' },
      { id: 'issuer_metadata', ok: meta.issuer === d.issuer, note: `${im.rfc8414 ? 'RFC 8414' : 'OpenID discovery'} metadata says issuer ${meta.issuer ?? 'missing'}; it must equal ${d.issuer}` },
      { id: 'protected_resources', level: 'warn', ok: Array.isArray(meta.protected_resources) && meta.protected_resources.includes(d.resource.resource), note: `issuer metadata lists protected_resources ${JSON.stringify(meta.protected_resources ?? null)}; the spec expects ${d.resource.resource} there (PingFederate has no setting for it: UNVERIFIED that clients need it)` },
    ];
    const ok = checks.every((c) => c.level === 'warn' || c.ok);
    const rec = seen;
    rec.config = {
      origin, issuer, issuerClaim: d.issuer, client: clientFor({ registered, baseUrl, issuerClaim: d.issuer }), resource: d.resource.resource, issParamRequired: meta.authorization_response_iss_parameter_supported === true,
      // Consent preserves the existing OAuth request shape; the bundled Company requires that same human choice.
      authorizationEndpoint: meta.authorization_endpoint, tokenEndpoint: meta.token_endpoint, parEndpoint, scope: defaultScope(Object.keys(d.poppy.auth?.scopes ?? {})),
    };
    rec.discovery = { ok, checks, origin: d.origin, poppy: d.poppy, resource: d.resource };
    rec.papRoutes = null;
    rec.issuerMeta = { ...meta };
    rec.token = null;
    rec.grant = null;
    finishCapture(ws, USE_CASE, generation, rec, 'HOLD');
    return res.json({ ok, runGeneration: generation, checks, poppy: d.poppy, resource: d.resource, issuer: { authorization_endpoint: meta.authorization_endpoint, token_endpoint: meta.token_endpoint } });
  };
  api.post('/discover', live(discoverStep, { needsAgent: false }));

  // Step 2: build the authorization URL (PKCE, state). The browser follows it; the redirect comes back to /cb.
  const authorizeStep = async (ws, req, res) => {
    const rec = sessions.get(ws);
    if (!rec.config) return res.status(409).json({ error: 'discover_first' });
    const scope = String(req.body?.scope || rec.config.scope).trim();
    if (!SCOPE_RE.test(scope) || scope.length > 200) return res.status(400).json({ error: 'bad_scope' });
    const generation = rec.captureGeneration;
    if (!continueRun(ws, generation, rec)) return staleRun(res);
    const pkce = newPkce();
    const state = crypto.randomBytes(16).toString('base64url');
    // RFC 8707 resource: opt-in. PingFederate answers 400 to a resource URI it has not registered, so it is off unless the visitor turns it on.
    const useResource = req.body?.resource === true;
    // The page this came from, so the sign-in can return the browser to it: a loopback Host directly, or the lab-proxy
    // origin when the request arrived through the family proxy (Host is the proxy's name there, X-Forwarded-Host/-Proto
    // say where the browser actually is; they are believed only for proxy hosts, never loopback — see safety.js).
    const host = String(req.get('host') || '');
    const bareHost = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    let returnTo = isLoopbackHost(bareHost) ? `${req.protocol}://${host}` : null;
    if (!returnTo && isProxiedSameOrigin(req.headers, proxyHosts)) {
      const xfHost = String(req.headers['x-forwarded-host'] || '');
      const xfProto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const proxyPath = String(req.headers['x-forwarded-prefix'] || '').replace(/\/+$/, '');
      const bHost = xfHost.split(',')[0].trim();
      if (bHost) returnTo = `${xfProto}://${bHost}${proxyPath}`;
    }
    // The page tab that started the sign-in: a short lowercase name only, used as the return fragment and nothing else.
    const from = typeof req.body?.from === 'string' && /^[a-z]{1,16}$/.test(req.body.from) ? req.body.from : null;
    // A sign-in joins the open run; once the last run has ended (its first Company call), a new sign-in begins a new run.
    const runId = rec.obs.open ?? startRun(rec.obs, rec.obs.client);
    const storyReturn = req.body?.story === true;
    rec.pending = { state, verifier: pkce.verifier, useResource, returnTo, from, runId, story: storyReturn };
    rec.config.scope = scope;
    pendingByState.set(state, ws);
    if (pendingByState.size > 1000) pendingByState.delete(pendingByState.keys().next().value);
    const clientId = rec.config.client.id;
    const resource = useResource ? rec.config.resource : undefined;
    const loginHint = loginHintFrom() || undefined;
    let url;
    let pushed = false;
    if (rec.config.parEndpoint) {
      // RFC 9126 (spec 4.2: SHOULD whenever the issuer lists the endpoint): push the parameters with the client assertion, then
      // open the authorization endpoint with only client_id and the request_uri. A refusal is shown, never quietly downgraded.
      const par = parRequest({ parEndpoint: rec.config.parEndpoint, clientId, issuer: rec.config.issuerClaim, ...assertionFor(rec.config, rec.config.parEndpoint), kid: agent.kid, signingKey: agent.privateKey, redirectUri: redirectUri(), scope, state, challenge: pkce.challenge, resource, loginHint, now: Math.floor(now() / 1000) });
      reach(par.url);
      let r; let text;
      try {
        r = await fetchImpl(par.url, { method: 'POST', headers: par.headers, body: par.body, redirect: 'manual', signal: AbortSignal.timeout(10000) });
        text = await readClipped(r, MAX_BODY);
        if (!ownsRun(ws, generation, rec)) return staleRun(res);
      } catch (e) {
        if (!ownsRun(ws, generation, rec)) return staleRun(res);
        const cause = String(e.message).slice(0, 200);
        sessions.log(ws, { kind: 'par', error: 'upstream', cause, detail: cause });
        finishCapture(ws, USE_CASE, generation, rec, 'ERROR');
        noReply(rec, runId, { step: 'push-request', layer: 'agent', actor: 'issuer', product: 'Issuer PAR reply', message: "The pushed sign-in request did not complete, so there is no issuer reply to show." });
        throw e;
      }
      let body; try { body = JSON.parse(text); } catch { body = text; }
      sessions.log(ws, { kind: 'par', request: { method: 'POST', url: par.url, body: par.body }, response: { status: r.status, body } });
      const outcome = replyOutcome(r.status, { usable: typeof body?.request_uri === 'string', oauth: true });
      observe(rec, { runId, step: 'push-request', layer: 'agent', actor: 'issuer', outcome, product: 'Issuer PAR reply', message: said('The issuer', "the agent's pushed sign-in request", r.status, outcome), detail: { status: r.status } });
      if (!r.ok || typeof body?.request_uri !== 'string') {
        rec.pending = null; pendingByState.delete(state);
        finishCapture(ws, USE_CASE, generation, rec, outcome === 'refused' ? 'DENY' : 'ERROR');
        return res.status(502).json({ error: 'par_failed', message: `The issuer refused the pushed authorization request (HTTP ${r.status}${typeof body?.error === 'string' ? `, ${body.error.slice(0, 80)}` : ''}).` });
      }
      url = parAuthorizationUrl({ authorizationEndpoint: rec.config.authorizationEndpoint, clientId, requestUri: body.request_uri });
      pushed = true;
    } else {
      url = authorizationUrl({ authorizationEndpoint: rec.config.authorizationEndpoint, clientId, redirectUri: redirectUri(), scope, state, challenge: pkce.challenge, resource, loginHint, now: Math.floor(now() / 1000) });
    }
    sessions.log(ws, { kind: 'authorize', request: { url } });
    // Authorization is not complete until /cb has exchanged the code; capture stays in flight across that browser trip.
    return res.json({ url, runGeneration: generation, clientId, clientKind: rec.config.client.kind, par: pushed });
  };
  api.post('/authorize', live(authorizeStep));

  // Step 3: call the Company with the token and a fresh Poppy-Session. The request and the response are returned raw.
  const callStep = async (ws, req, res) => {
    const rec = sessions.get(ws);
    if (!rec.token) return res.status(409).json({ error: 'sign_in_first' });
    const p = req.body?.path ?? '/poppy/api/v1/me';
    if (!safePath(p)) return res.status(400).json({ error: 'bad_path' });
    // The Session's sub is the agent's own random per-Company User ID (spec 1.0 section 5.1), never the access token's sub: that is the
    // issuer's name for the person (here the login name) and a User ID must not contain or derive from personal information.
    const sub = sessions.userId(ws, rec.config.issuerClaim);
    const url = `${rec.config.origin}${p}`;
    const clientId = rec.config.client.id;
    const delegation = signDelegation({ clientId, kid: agent.kid, signingKey: agent.privateKey, delegatedPublicJwk: rec.delegated.publicJwk, now: Math.floor(now() / 1000) });
    const session = signSession({ delegation, delegatedKey: rec.delegated, clientId, issuer: rec.config.issuerClaim, sid: rec.sid, sub, method: 'GET', url, accessToken: rec.token.access_token, now: Math.floor(now() / 1000) });
    const trace = newTrace(req.headers.traceparent);
    const tp = formatTraceparent(trace.traceId, trace.span());
    const callUrl = new URL(url);
    const headers = { authorization: `Bearer ${rec.token.access_token}`, 'poppy-session': session, 'poppy-version': SUPPORTED_VERSION, traceparent: tp, accept: 'application/json', 'x-forwarded-host': callUrl.host, 'x-forwarded-proto': callUrl.protocol.replace(':', '') };
    reach(url);
    // The first Company call of a run is its last event; later calls (and a call whose token came from another run) join no record.
    const runId = rec.obs.tokenRun !== null && rec.obs.tokenRun === rec.obs.open ? rec.obs.open : null;
    const generation = rec.captureGeneration;
    if (!continueRun(ws, generation, rec)) return staleRun(res);
    let r; let text;
    try {
      r = await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(10000) });
      text = await readClipped(r, MAX_BODY);
    } catch (e) {
      if (ownsRun(ws, generation, rec)) {
        const cause = String(e.message).slice(0, 200);
        sessions.log(ws, { kind: 'call', error: 'upstream', cause, detail: cause });
        finishCapture(ws, USE_CASE, generation, rec, 'ERROR');
      }
      if (!ownsRun(ws, generation, rec)) return staleRun(res);
      noReply(rec, runId, { step: 'call-company', layer: 'resource', actor: 'company', product: 'Company reply', message: 'The signed call did not complete, so there is no Company reply to show.' });
      throw e;
    }
    let body; try { body = JSON.parse(text); } catch { body = text; }
    const step = { kind: 'call', request: { method: 'GET', url, headers, session: { header: decodeJws(session)?.header, payload: decodeJws(session)?.payload }, delegation: decodeJws(delegation) }, response: { status: r.status, body } };
    const outcome = replyOutcome(r.status, { usable: body !== null && typeof body === 'object' });
    if (!ownsRun(ws, generation, rec)) return staleRun(res);
    sessions.log(ws, step);
    // Raw tokens exist only in the in-memory capture below and this private request; observe() sees verdicts, not the raw hop.
    observe(rec, { runId, step: 'call-company', layer: 'resource', actor: 'company', outcome, product: 'Company reply', message: said('The Company', 'the signed call', r.status, outcome), detail: { status: r.status } });
    if (!finishCapture(ws, USE_CASE, generation, rec, outcome === 'refused' ? 'DENY' : outcome === 'allowed' ? 'PERMIT' : 'ERROR')) {
      return res.status(409).json({ error: 'started_over', message: 'This run was reset or replaced; its late Company reply was not shown or captured.' });
    }
    if (runId) { rec.obs.traceId = trace.traceId; rec.obs.open = null; rec.obs.tokenRun = null; }
    return res.json({ ...step, traceId: trace.traceId });
  };
  api.post('/call', live((ws, req, res) => req.body?.action ? papStep(ws, req, res) : callStep(ws, req, res)));

  // PAP 1.0 routes are intentionally a typed API even while the existing page uses /api/call. Callers never submit an outbound URL.
  // Real grant access is possible only when that workspace completed authorization, not merely because it was discovered.
  const papIdentity = (ws) => {
    const rec = sessions.get(ws);
    if (!rec.issuerMeta || !rec.discovery || !rec.config) return null;
    return {
      rec, discovery: rec.discovery, issuerMeta: rec.issuerMeta,
      // The reusable client resolves 'endpoint' separately for its refresh and revocation URLs.
      identity: { sub: sessions.userId(ws, rec.config.issuerClaim), sid: rec.sid, delegatedKey: rec.delegated, clientId: rec.config.client.id, issuer: rec.config.issuerClaim, scope: rec.config.scope, resource: rec.config.resource, ...assertionFor(rec.config) },
    };
  };
  const papInput = (action, body) => {
    if (!['conversations', 'events', 'handoff', 'cancel', 'close', 'messages', 'tasks', 'feedback'].includes(action)) throw new PapClientError('bad_pap_action', 'Unknown PAP resource action');
    if (!['tasks', 'conversations', 'feedback'].includes(action) && !boundedId(body?.conversation_id)) throw new PapClientError('bad_conversation_id', 'conversation_id must be 1 to 256 URL-safe characters');
    if (body.cursor !== undefined && !boundedId(body.cursor)) throw new PapClientError('bad_cursor', 'cursor must be an event id of 1 to 256 URL-safe characters');
    if (body.wait !== undefined && (!Number.isInteger(body.wait) || body.wait < 0 || body.wait > 60)) throw new PapClientError('bad_wait', 'wait must be an integer between 0 and 60');
    if (['conversations', 'messages', 'handoff', 'cancel', 'close'].includes(action) && body.id !== undefined && !boundedId(body.id)) throw new PapClientError('bad_request_id', 'id must be 1 to 256 URL-safe characters');
    if (action === 'messages' && (typeof body?.text !== 'string' || !body.text.trim() || body.text.length > 64_000)) throw new PapClientError('bad_message_text', 'message text must contain 1 to 64000 characters');
    if (action === 'conversations' && body.parent_conversation_id === undefined && (typeof body?.text !== 'string' || !body.text.trim() || body.text.length > 64_000)) throw new PapClientError('bad_message_text', 'message text must contain 1 to 64000 characters');
    if (body.parent_conversation_id !== undefined && !boundedId(body.parent_conversation_id)) throw new PapClientError('bad_parent_conversation_id', 'Invalid parent conversation id');
    if (body.user_requested_event_id !== undefined && !boundedId(body.user_requested_event_id)) throw new PapClientError('bad_invitation_id', 'Invalid invitation event id');
    if (action !== 'conversations' && (body.parent_conversation_id !== undefined || body.user_requested_event_id !== undefined)) throw new PapClientError('bad_pap_action', 'This action accepts only its own typed input');
    if (action !== 'conversations' && action !== 'messages' && body.text !== undefined) throw new PapClientError('bad_pap_action', 'This action accepts only its own typed input');
    if (action === 'feedback' && (typeof body?.task !== 'string' || !body.task.trim() || body.task.length > 200 || typeof body?.description !== 'string' || !body.description.trim() || body.description.length > 2000)) throw new PapClientError('bad_feedback', 'feedback requires task <=200 characters and description <=2000 characters');
  };
  // Refresh is per workspace and per stale grant, not per HTTP handler: two concurrent PAP calls share one OAuth rotation.
  const papRefreshes = new WeakMap(); // Keyed by a workspace record, shared by every PAP client in this app.
  const papSession = (rec, identity) => ({
    get grant() { return rec.grant; },
    set grant(next) { rec.grant = next; },
    getIdentity: () => identity,
    setGrant(next) {
      rec.grant = next;
      rec.token = next ? { access_token: next.accessToken, scope: next.scope, expires_in: next.expiresIn ?? null, claims: decodeJws(next.accessToken)?.payload ?? null } : null;
    },
  });
  const safeResourceStep = (request, response, responseBody) => {
    const headers = { 'poppy-version': request.headers['poppy-version'] };
    const clean = (v) => {
      if (Array.isArray(v)) return v.map(clean);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([key, value]) => ['authorization', 'access_token', 'refresh_token', 'client_assertion'].includes(key.toLowerCase()) ? [key, '[redacted]'] : [key, clean(value)]));
      return v;
    };
    return { method: request.method, url: request.url, headers, session: request.session, delegation: request.delegation, response: { status: response.status, body: clean(responseBody) } };
  };
  const signoutStep = async (ws, req, res) => {
    const input = papIdentity(ws);
    if (!input) return res.json({ ok: true, signedIn: false });
    const { rec, issuerMeta } = input;
    const session = papSession(rec, input.identity);
    const grant = session.grant;
    try {
      if (issuerMeta.revocation_endpoint && grant?.refreshToken) {
        const response = await resourceClient().revokeGrant({ session, discovery: rec.discovery, issuerMeta });
        return res.json({ ok: true, signedIn: false, revoked: response.ok, upstreamStatus: response.status });
      }
      session.setGrant(null);
      return res.json({ ok: true, signedIn: false, revoked: false });
    } catch (e) {
      // Local logout is never undone by a failed revocation round trip or a slow concurrent refresh.
      session.setGrant(null);
      e.upstream = 'issuer';
      throw e;
    }
  };
  api.post('/signout', live(signoutStep));

  const routeFor = async (ws, rec, name) => {
    if (rec.papRoutes?.has(name)) return rec.papRoutes.get(name);
    const routes = await resourceClient().prepareResource({ session: { grant: rec.grant, getIdentity: () => papIdentity(ws).identity }, discovery: rec.discovery, issuerMeta: rec.issuerMeta });
    rec.papRoutes = routes;
    return routes.get(name);
  };
  const papStep = async (ws, req, res) => {
    if (req.body?.action === 'signout') return signoutStep(ws, req, res);
    const input = papIdentity(ws);
    if (!input) return res.status(409).json({ error: 'discover_first', message: 'Discover this Company and its issuer first: no PAP identity has been established.' });
    const { rec, discovery, issuerMeta, identity } = input;
    const action = req.body?.action;
    const body = req.body ?? {};
    papInput(action, body);
    const routeName = ['events', 'messages', 'handoff', 'cancel', 'close'].includes(action) ? 'conversations' : action;
    const rootText = await routeFor(ws, rec, routeName);
    if (!rootText) throw new PapClientError('resource_not_advertised', `This Company does not advertise ${action}`);
    const root = `${rootText.replace(/\/$/, '')}`;
    const url = ['tasks', 'conversations', 'feedback'].includes(action) ? root
      : `${root}/${body.conversation_id}${action === 'events' ? '/events' : action === 'messages' ? '/messages' : action === 'handoff' ? '/handoff' : action === 'cancel' ? '/handoff/cancel' : action === 'close' ? '/close' : ''}`;
    const target = new URL(url);
    if (action === 'events') { if (body.cursor !== undefined) target.searchParams.set('cursor', body.cursor); if (body.wait !== undefined) target.searchParams.set('wait', String(body.wait)); }
    const id = ['conversations', 'messages', 'handoff', 'cancel', 'close'].includes(action) ? body.id ?? crypto.randomUUID() : undefined;
    const method = ['tasks', 'events'].includes(action) ? 'GET' : 'POST';
    const resourceBody = action === 'tasks' || action === 'events' ? undefined
      : action === 'feedback' ? { task: body.task, description: body.description }
        : ['handoff', 'cancel', 'close'].includes(action) ? { id }
          : action === 'conversations' && body.parent_conversation_id !== undefined ? { id, parent_conversation_id: body.parent_conversation_id, user_requested_event_id: body.user_requested_event_id }
            : { id, message: { author: { type: 'agent' }, text: body.text } };
    const trace = newTrace(req.headers.traceparent);
    const tp = formatTraceparent(trace.traceId, trace.span());
    const beforeRequest = (requestUrl) => reach(requestUrl);
    const client = createPapClient({ agent, fetchImpl, beforeRequest, extraHeaders: { traceparent: tp }, refreshRegistry: papRefreshes, now });
    const session = papSession(rec, identity);
    let response;
    try { response = await client.requestResource({ session, refreshKey: rec, discovery, issuerMeta, method, url: target.href, body: resourceBody }); }
    catch (e) { sessions.log(ws, { kind: 'pap', error: 'upstream', cause: String(e.message).slice(0, 200) }); throw e; }
    const request = resourceRequestOf(response) ?? { method, url: target.href, headers: { 'poppy-version': discovery.poppy.requested_version }, session: null, delegation: null };
    // Never relabel a refusal or clipping sentinel as a successful Company object.
    // One maximum 64,000-code-unit event can contain six-byte JSON escapes per unit.
    // Its bounded page allows 400 KiB request content plus 1 KiB of event/page metadata;
    // ordinary pages still paginate, and auxiliary message content receives the same margin.
    const responseBodyLimit = action === 'events' ? 401 * 1024 : 128 * 1024;
    let responseBody;
    if (!response.ok) {
      try { responseBody = JSON.parse(await readCapped(response, 64 * 1024)); }
      catch { responseBody = { error: 'upstream_error' }; }
    } else {
      let text;
      try { text = await readCapped(response, responseBodyLimit); }
      catch (e) {
        if (!(e instanceof BodyTooLarge)) throw e;
        responseBody = { error: 'response_too_large', message: 'The Company response exceeds the permitted size limit.' };
      }
      if (!responseBody) {
        try { responseBody = text ? JSON.parse(text) : null; } catch { responseBody = text; }
      }
    }
    const step = { kind: 'pap', action, request: safeResourceStep(request, response, responseBody), response: { status: response.status, body: responseBody }, traceparent: tp };
    sessions.log(ws, step);
    observe(rec, { runId: rec.obs.open ?? null, step: 'pap-resource', layer: 'resource', actor: 'company', outcome: replyOutcome(response.status, { usable: response.ok && !responseBody?.error }), product: 'Company reply', message: `The Company answered PAP action ${action} with HTTP ${response.status}. This is a reply the lab received, not a log line.`, detail: { status: response.status } });
    res.status(responseBody?.error === 'response_too_large' ? 502 : response.status);
    if (responseBody === null) return res.end();
    return res.json(responseBody);
  };
  // The chat tab's live agent. Each tool runs one of the three steps above through the same handler, with the same checks and log,
  // so a chat run and a Run it run leave the same trail. The Company and issuer are the workspace's, else the deployment defaults.
  const runStep = async (handler, ws, req, body, { needsAgent = true, route } = {}) => {
    if (needsAgent && ready()) return { status: 503, body: { error: ready() } };
    const out = { status: 200, body: null };
    const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; }, set() { return this; } };
    try { await handler(ws, Object.create(req, { body: { value: body, enumerable: true } }), res); } catch (e) { Object.assign(out, failure(e, { path: `/api/${route}` })); }
    return out;
  };
  const chatTool = (ws, req) => async (name, input) => {
    const rec = sessions.get(ws);
    if (name === 'read_company') {
      // The workspace's Company once discovered, else the pair typed above the chat, else the deployment defaults.
      const typed = { origin: req.body?.origin, issuer: req.body?.issuer };
      const { origin, issuer } = rec.config ?? (typed.origin && typed.issuer ? typed : demoDefaultsFrom());
      if (!origin || !issuer) return { status: 409, body: { error: 'no_company', message: 'No Company is set: type the Company origin and the PingFederate issuer above the chat, or set PAT_DEMO_COMPANY_ORIGIN and PAT_DEMO_PF_ISSUER.' } };
      return runStep(discoverStep, ws, req, { origin, issuer }, { needsAgent: false, route: 'discover' });
    }
    if (name === 'start_sign_in') return runStep(authorizeStep, ws, req, { from: 'chat' }, { route: 'authorize' });
    if (name === 'call_company_api') return runStep(callStep, ws, req, { path: typeof input.path === 'string' ? input.path : '/poppy/api/v1/me' }, { route: 'call' });
    return { status: 400, body: { error: 'unknown_tool' } };
  };
  const chatView = (rec) => rec.chatLog ?? [];
  api.get('/chat', (req, res) => {
    const ws = workspaceFrom(req);
    if (!ws) return res.status(400).json({ error: 'bad_workspace' });
    res.set('Cache-Control', 'no-store');
    return res.json({ messages: chatView(sessions.get(ws)) });
  });
  api.post('/chat', live(async (ws, req, res) => {
    if (!chat) return res.status(503).json({ error: 'chat_not_configured', message: 'Set ANTHROPIC_API_KEY in .env and restart to talk to a live agent. The guided chat works without it.' });
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) return res.status(400).json({ error: 'bad_text', message: `Send {"text": "..."} of 1 to ${MAX_TEXT} characters.` });
    // Optional: the Company origin and issuer typed above the chat (checked again by the discover step).
    for (const k of ['origin', 'issuer']) {
      const v = req.body?.[k];
      if (v !== undefined && (typeof v !== 'string' || v.length > 300)) return res.status(400).json({ error: 'bad_company', message: `${k} must be a URL of at most 300 characters.` });
    }
    const rec = sessions.get(ws);
    if (rec.chatBusy) return res.status(409).json({ error: 'busy', message: 'The agent is still answering the last message.' });
    rec.chatBusy = true;
    rec.chat ??= []; rec.chatLog ??= [];
    // This turn belongs to the conversation as it is now; Start over (POST /chat/reset) starts a new one, and a reply to the old one is dropped.
    const gen = rec.chatGen ?? 0;
    const history = rec.chat;
    const before = history.length;
    const startedOver = () => sessions.get(ws) !== rec || (rec.chatGen ?? 0) !== gen;
    try {
      const out = await chatTurn({ client: chat.client, model: chat.model, history, text: text.trim(), runTool: chatTool(ws, req), stopped: startedOver });
      if (startedOver()) return res.status(409).json({ error: 'started_over', message: 'The conversation was started over; this reply was dropped.' });
      rec.chatLog = [...rec.chatLog, { who: 'person', text: text.trim() }, { who: 'agent', text: out.reply, tools: out.tools }].slice(-40);
      return res.json({ reply: out.reply, tools: out.tools, signInUrl: out.signInUrl, messages: rec.chatLog });
    } catch (e) {
      if (startedOver()) return res.status(409).json({ error: 'started_over', message: 'The conversation was started over; this reply was dropped.' });
      history.length = Math.min(history.length, before); // a failed turn leaves no half-finished tool exchange behind
      const status = typeof e?.status === 'number' ? e.status : 0;
      return res.status(502).json({ error: 'model_error', message: status === 401 ? 'The model key was refused (401). Check ANTHROPIC_API_KEY.' : status === 429 ? 'The model is rate limited (429). Try again in a moment.' : `The model call failed${status ? ` (HTTP ${status})` : ''}.` });
    } finally { if (!startedOver()) rec.chatBusy = false; }
  }, { needsAgent: false }));

  // Start over (criterion 25, owner 2026-12-06): forget the live agent's conversation for this workspace, so the next message starts fresh.
  // The sign-in, the Company and the step log stay (Reset clears those). A turn still in flight is dropped (see started_over above).
  // Mock (the hosted build) and a server with no model key answer the same: there is nothing to clear, and nothing fails.
  api.post('/chat/reset', (req, res) => {
    const ws = workspaceFrom(req);
    if (!ws) return res.status(400).json({ error: 'bad_workspace' });
    res.set('Cache-Control', 'no-store');
    const rec = sessions.get(ws);
    rec.chatGen = (rec.chatGen ?? 0) + 1;
    rec.chat = []; rec.chatLog = []; rec.chatBusy = false;
    clearCapture(ws);
    discardRun(ws, USE_CASE);
    return res.json({ ok: true });
  });

  api.post('/reset', (req, res) => {
    const ws = workspaceFrom(req);
    if (!ws) return res.status(400).json({ error: 'bad_workspace' });
    const previous = sessions.get(ws);
    previous.chatGen = (previous.chatGen ?? 0) + 1;
    sessions.reset(ws);
    clearCapture(ws);
    discardRun(ws, USE_CASE, { create: false });
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, workspace: ws });
  });
  // The header "Shelf" button. Before the /api 404 below, and not tied to a web build.
  app.get('/api/shelf', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json(shelfInfo()); }); // the header "Shelf" button
  app.use('/api', api);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

  if (fs.existsSync(WEB_DIST)) {
    app.use(express.static(WEB_DIST, { index: false, maxAge: 0 }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(WEB_DIST, 'index.html')));
  }
  return app;
}

export function startHttpServer({ app, port, host }) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => resolve({ server, url: `http://${host}:${server.address().port}/` }));
    server.on('error', reject);
  });
}
