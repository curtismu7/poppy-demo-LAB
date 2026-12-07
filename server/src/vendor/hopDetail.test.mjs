import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { redact, claimDiff, enrichHop, validateHop, factFor, fillSpec } from './hopDetail.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(fs.readFileSync(path.join(here, 'hop-catalog.json'), 'utf8'));
// A fake JWT-shaped string, built at runtime so secret scanners do not flag a literal.
const jwt = ['eyJhbGciOiJFUzI1NiJ9', 'eyJzdWIiOiJhbGV4Lm1vcmdhbiJ9', 'c2lnbmF0dXJlLXNpZ25hdHVyZQ'].join('.');
const raw = (over = {}) => ({ n: 4, kind: 'token-exchange', label: 'Token exchange', from: 'bff', to: 'idp', verdict: 'ok', traceparent: '00-a-b-01',
  request: { method: 'POST', url: 'https://idp.mock.example/as/token', headers: { authorization: `Bearer ${jwt}` }, body: `grant_type=x&subject_token=${jwt}&client_secret=s3cret&scope=balance:read` },
  response: { status: 200, body: { access_token: jwt, scope: 'balance:read' } }, ...over });

test('every catalog entry has a spec with refs or an explicit none', () => {
  for (const [k, e] of Object.entries(catalog.kinds)) {
    assert.ok(e.title && e.fact, `${k} title/fact`);
    const h = enrichHop({ n: 1, kind: k, label: k, from: 'a', to: 'b' }, catalog);
    assert.deepEqual(validateHop(h, catalog), [], k);
  }
});

test('catalog carries no real hosts: only .example/.invalid or spec sites', () => {
  const urls = JSON.stringify(catalog).match(/https?:\/\/[^\s"]+/g) ?? [];
  const ok = /^https:\/\/(www\.rfc-editor\.org|openid\.net|modelcontextprotocol\.io|a2a-protocol\.org|docs\.oasis-open\.org|personalagentprotocol\.org|datatracker\.ietf\.org)\//;
  for (const u of urls) assert.match(u, ok);
  assert.doesNotMatch(JSON.stringify(catalog), /ping-devops|localhost|127\.0\.0\.1/);
});

test('redact: token keys, bearer header, form params, write-only, stray JWTs', () => {
  const r = enrichHop(raw(), catalog);
  assert.equal(r.request.headers.authorization, 'Bearer [redacted-jwt]');
  assert.match(r.request.body, /subject_token=\[redacted\]/);
  assert.match(r.request.body, /client_secret=\[write-only\]/);
  assert.match(r.request.body, /scope=balance:read/);
  assert.equal(r.response.body.access_token, '[redacted]');
  assert.equal(redact(`see ${jwt} here`), 'see [redacted-jwt] here');
  assert.equal(redact({ password: 'x' }).password, '[write-only]');
  assert.ok(!JSON.stringify(r).includes(jwt));
});

test('raw mode (Mock) keeps tokens but still hides secrets', () => {
  const r = enrichHop(raw(), catalog, {}, { tokens: 'raw' });
  assert.ok(r.request.body.includes(jwt));
  assert.equal(r.response.body.access_token, jwt);
  assert.match(r.request.body, /client_secret=\[write-only\]/);
  assert.deepEqual(validateHop(r, catalog, { tokens: 'raw' }), []);
});

test('obligation verdict is valid and gets its own fact', () => {
  const h = enrichHop(raw({ kind: 'authorize-decision', verdict: 'obligation' }), catalog);
  assert.equal(h.fact, 'needs approval');
  assert.deepEqual(validateHop(h, catalog), []);
});

test('review fixes: secrets are write-only in every shape, in both modes', () => {
  for (const mode of ['raw', 'redact']) {
    assert.equal(redact({ authorization: 'Basic Y2xpZW50OnMzY3JldA==' }, '', mode).authorization, 'Basic [write-only]');
    assert.equal(redact('{"client_secret":"s3cret"}', '', mode), '{"client_secret":"[write-only]"}');
    for (const key of ['clientSecret', 'client-secret', 'x-api-key', 'api_key', 'private_key', 'Password']) assert.equal(redact({ [key]: 'v' }, '', mode)[key], '[write-only]', key);
    assert.match(redact('client_secret=abc&scope=x', '', mode), /client_secret=\[write-only\]&scope=x/);
  }
});

test('review fixes: Real mode hides tokens in fragments, header pairs and JSON-string bodies', () => {
  assert.equal(redact('https://app.example/cb#access_token=opaque123&state=s'), 'https://app.example/cb#access_token=[redacted]&state=s');
  assert.deepEqual(redact([['Authorization', 'Bearer opaque']]), [['Authorization', 'Bearer [redacted-jwt]']]);
  assert.equal(redact(JSON.stringify({ access_token: 'opaque' })), '{"access_token":"[redacted]"}');
  assert.equal(redact('https://customer.gateway-lab.integration.example/x'), 'https://customer.gateway-lab.integration.example/x');
});

test('review fixes: deep, cyclic and prototype-shaped input does not throw', () => {
  let deep = {}; const top = deep; for (let i = 0; i < 20000; i++) { deep.a = {}; deep = deep.a; }
  assert.doesNotThrow(() => redact(top));
  const cyc = { a: 1 }; cyc.self = cyc;
  assert.equal(redact(cyc).self, '[cycle]');
  const out = redact(JSON.parse('{"__proto__":{"polluted":1}}'));
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  for (const kind of ['constructor', '__proto__', 'toString']) assert.ok(validateHop({ n: 1, kind, from: 'a', to: 'b', title: 't', narrative: 'n', fact: 'f', spec: { none: true, why: 'w', failure: 'f' } }, catalog).some((p) => /no catalog entry/.test(p)), kind);
  assert.equal(enrichHop({ n: 1, kind: '__proto__', from: 'a', to: 'b' }, catalog).spec, undefined);
});

test('review fixes: validateHop reports bad stages and kv instead of throwing', () => {
  const base = enrichHop(raw(), catalog);
  assert.ok(validateHop({ ...base, stages: { a: 1 } }, catalog).includes('stages must be a list'));
  assert.ok(validateHop({ ...base, stages: [null] }, catalog).some((p) => /stage \?/.test(p)));
  assert.ok(validateHop({ ...base, kv: [['only-one']] }, catalog).some((p) => /kv/.test(p)));
});

test('review fixes: enrichHop keeps kv, and spec refs must be https (mutation guards)', () => {
  assert.deepEqual(enrichHop(raw(), catalog, { kv: [['grant_type', 'token-exchange']] }).kv, [['grant_type', 'token-exchange']]);
  const h = enrichHop(raw(), catalog);
  const bad = { ...h, spec: { ...h.spec, refs: [{ label: 'x', url: 'http://www.rfc-editor.org/rfc/rfc8693' }] } };
  assert.ok(validateHop(bad, catalog).some((p) => /https url/.test(p)));
});

test('redact does not mutate the engine hop', () => {
  const h = raw(); enrichHop(h, catalog);
  assert.ok(h.request.body.includes(jwt));
});

test('claimDiff ignores time claims and lists changes', () => {
  const d = claimDiff({ sub: 'u', aud: 'bff', scope: 'a b c d', iat: 1 }, { sub: 'u', aud: 'gw', scope: 'a', act: { sub: 'agent' }, iat: 2 });
  assert.deepEqual(d.changed.sort(), ['act', 'aud', 'scope']);
});

test('fact follows AI-DEMO2 priority', () => {
  const h = enrichHop(raw(), catalog, { before: { scope: 'a b c d' }, after: { scope: 'a', act: { sub: 'agent' } } });
  assert.equal(h.fact, 'scope narrowed 4 → 1');
  const h2 = enrichHop(raw(), catalog, { before: { scope: 'a' }, after: { scope: 'a', act: { sub: 'agent' } } });
  assert.equal(h2.fact, 'act +agent');
  assert.equal(factFor({ verdict: 'deny' }, catalog.kinds['gateway-check']), 'denied');
  assert.equal(enrichHop(raw({ kind: 'gateway-check' }), catalog).fact, 'filter chain passed');
});

test('validateHop catches unknown kinds, bad stages and leftover JWTs', () => {
  assert.ok(validateHop(enrichHop(raw({ kind: 'nope' }), catalog), catalog).some((p) => /no catalog entry/.test(p)));
  const bad = enrichHop(raw(), catalog, { stages: [{ name: 'Audience', result: 'maybe' }] });
  assert.ok(validateHop(bad, catalog).some((p) => /pass\|fail\|skip/.test(p)));
  const leaked = { ...enrichHop(raw(), catalog), response: { body: jwt } };
  assert.ok(validateHop(leaked, catalog).some((p) => /JWT/.test(p)));
  assert.deepEqual(validateHop(enrichHop(raw(), catalog), catalog), []);
});

test('reel depth: the AI-DEMO2 frame and not-in-path kinds have catalog entries', () => {
  for (const k of ['website', 'prompt', 'agent-receive', 'tools-list-challenge', 'tools-list', 'llm-plan', 'tools-call-challenge', 'api-call', 'agent-reply', 'step-up', 'vault-key-inject', 'api-key-swap', 'database-query']) {
    assert.ok(Object.hasOwn(catalog.kinds, k), k);
  }
});

test('a skip hop (listed, did not run) validates with no request or response and says so in its fact', () => {
  const h = enrichHop({ n: 20, kind: 'vault-key-inject', label: 'Vault key', from: 'gateway', to: 'credentials', verdict: 'skip', note: 'OAuth bearer path: no API key is used', request: { method: 'NONE', url: '' } }, catalog);
  assert.deepEqual(validateHop(h, catalog), []);
  assert.equal(h.fact, 'not in this path', 'a skip hop never claims the catalog fact of a hop that ran');
  const bare = enrichHop({ n: 21, kind: 'database-query', label: 'Database', from: 'api', to: 'database', verdict: 'skip' }, catalog);
  assert.deepEqual(validateHop(bare, catalog), []);
  assert.deepEqual(bare.request, {}); assert.deepEqual(bare.response, {});
});

test('privilege-gateway-client kinds: each has a catalog entry, a teaching spec, and validates when enriched', () => {
  for (const k of ['door-picked', 'discover', 'policy-check', 'tool-call', 'verdict']) {
    assert.ok(Object.hasOwn(catalog.kinds, k), `${k} is in the catalog`);
    assert.ok(catalog.kinds[k].spec, `${k} carries a spec`);
    const h = enrichHop({ n: 1, kind: k, label: k, from: 'browser', to: 'privilege', verdict: 'ok', traceparent: '00-a-b-01' }, catalog);
    assert.deepEqual(validateHop(h, catalog), [], k);
    assert.ok(h.fact, `${k} has a fact`);
  }
});

test('error verdict: a hop that could not complete is valid, says "failed" and never "denied"', async () => {
  const h = enrichHop({ n: 3, kind: 'api-call', label: 'API call', from: 'gateway', to: 'api', verdict: 'error', note: 'upstream 502', traceparent: '00-a-b-01' }, catalog);
  assert.deepEqual(validateHop(h, catalog), []);
  assert.equal(h.fact, 'failed');
  assert.notEqual(h.fact, 'denied', 'a failure is not a policy decision');
  const bad = enrichHop({ n: 4, kind: 'api-call', label: 'API call', from: 'gateway', to: 'api', verdict: 'nope', traceparent: '00-a-b-01' }, catalog);
  assert.ok(validateHop(bad, catalog).some((m) => /not ok\|deny\|held\|obligation\|skip\|error/.test(m)), 'an unknown verdict is still refused and the message lists error');
  // evidence/lanes.js imports without a file extension (bundler resolution), so Node cannot load it here: read the tables as text.
  // The behavioural test of verdictWord/verdictState is in shared/evidence/evidence.test.jsx (vitest).
  const lanes = fs.readFileSync(path.join(here, '..', 'evidence', 'lanes.js'), 'utf8');
  assert.match(lanes, /VERDICT_WORD = \{[^}]*\berror: "failed"/, 'the reel says "failed" for an error hop');
  assert.match(lanes, /VERDICT_STATE = \{[^}]*\berror: "bad"/, 'an error hop shows as a bad state');
  assert.match(lanes, /VERDICT_WORD = \{[^}]*\bdeny: "denied"/, 'deny keeps its own word');
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  assert.match(readme, /ok \| deny \| held \| obligation \| skip \| error/, 'README lists the error verdict');
});

// Catalog text names the hop's own sender and receiver (owner, 2026-12-06): {from}/{to} filled from opts.names.
test('fillSpec fills {from} and {to} with "the <name>" from names', () => {
  const s = fillSpec({ mandate: 'From {from}.', why: 'Sent to {to}.', failure: '{from} then {to}.' }, { from: 'bff', to: 'agent' }, { bff: 'BFF', agent: 'agent' });
  assert.deepEqual(s, { mandate: 'From the BFF.', why: 'Sent to the agent.', failure: 'the BFF then the agent.' });
});

test('fillSpec capitalises {From} and {To} for the start of a sentence', () => {
  const s = fillSpec({ why: '{From} hands it to {to}. {To} answers.' }, { from: 'bff', to: 'idp' }, { bff: 'BFF', idp: 'Mock IdP' });
  assert.equal(s.why, 'The BFF hands it to the Mock IdP. The Mock IdP answers.');
});

test('fillSpec defaults a name to the lane label a viewer sees (lanes.js), else the id with - and _ as spaces', () => {
  const s = fillSpec({ why: '{From} asks {to}.' }, { from: 'mcp-as', to: 'resource_server' });
  assert.equal(s.why, 'The MCP auth server asks the resource server.');
  assert.equal(fillSpec({ why: '{From} hands it to {to}.' }, { from: 'bff', to: 'idp' }).why, 'The BFF hands it to the identity provider.', 'idp reads true in Mock and Real');
  assert.equal(fillSpec({ why: 'to {to}' }, { from: 'a', to: 'constructor' }, {}).why, 'to the constructor', 'an inherited key is not a name');
});

test('every actor lanes.js labels has a default name here, so a lab that wires no names still reads the lane label', () => {
  const lanes = fs.readFileSync(path.join(here, '..', 'evidence', 'lanes.js'), 'utf8');
  const table = lanes.slice(lanes.indexOf('export const ACTORS = {'), lanes.indexOf('\n};', lanes.indexOf('export const ACTORS = {')));
  const ids = [...table.matchAll(/^\s*"?([\w-]+)"?: \{ label: "([^"]+)"/gm)];
  assert.ok(ids.length > 15);
  // idp: the lane says "Mock IdP" in Mock only (lanes.js REAL); catalog text is the same in both modes, so it says "identity provider".
  for (const [, id, label] of ids.filter(([, i]) => i !== 'idp')) {
    const filled = fillSpec({ why: '{to}' }, { to: id }).why.replace(/^the /, '');
    assert.equal(filled.toLowerCase(), label.toLowerCase(), `${id}: default name ${filled} differs from the lane label ${label}`);
  }
});

test('a name can bring its own article, or none (a product name)', () => {
  const h = { from: 'authorize', to: 'idp' };
  assert.equal(fillSpec({ why: '{From} asks {to}.' }, h, { authorize: { label: 'PingOne Authorize', article: '' }, idp: 'the PingOne token endpoint' }).why, 'PingOne Authorize asks the PingOne token endpoint.');
});

test('enrichHop fills placeholders in the narrative and the fact too', () => {
  const cat = { kinds: { k: { title: '{From} to {to}', fact: 'reached {to}', spec: { none: true, why: 'x', failure: 'y' } } } };
  const h = enrichHop({ n: 1, kind: 'k', from: 'browser', to: 'agent' }, cat);
  assert.equal(h.narrative, 'The browser to the agent');
  assert.equal(h.fact, 'reached the agent');
});

test('fillSpec and enrichHop never mutate the catalog; other fields pass through', () => {
  const before = JSON.stringify(catalog);
  const h = enrichHop({ n: 1, kind: 'prompt', from: 'browser', to: 'agent' }, catalog, {}, { names: { agent: 'Poppy agent' } });
  assert.equal(h.spec.why.includes("words to the Poppy agent."), true);
  assert.equal(h.spec.none, true);
  const r = enrichHop({ n: 2, kind: 'agent-receive', from: 'bff', to: 'agent' }, catalog);
  assert.match(r.spec.why, /^The BFF hands the request to the agent, which/);
  assert.equal(JSON.stringify(catalog), before);
  const spec = { why: '{to}', refs: [{ label: 'x', url: 'https://example.invalid/' }] };
  const out = fillSpec(spec, { to: 'api' });
  assert.equal(spec.why, '{to}');
  assert.equal(out.refs, spec.refs);
});

// Criterion 22: catalog text never names an actor the hop's from/to does not have. A kind whose text uses a placeholder has a sender or
// receiver that differs from lab to lab, so every actor it names must come through {from}/{to}: filled with two made-up actors, the text
// may name no known actor at all.
// "browser storage" is a place, not an actor.
const ACTOR_WORDS = /\b(browser(?! storage)|BFF|back end|agent|gateway|IdP|identity provider|authorize|MCP server|MCP tool)\b/i;
const TEXT = (e) => [['title', e.title], ['fact', e.fact], ...['mandate', 'why', 'failure'].map((f) => [`spec.${f}`, e.spec?.[f]])].filter(([, t]) => typeof t === 'string');
test('catalog text uses placeholders, not a fixed actor, for the hop\'s sender and receiver', () => {
  const varying = [];
  for (const [k, e] of Object.entries(catalog.kinds)) {
    for (const [f, t] of TEXT(e)) {
      assert.doesNotMatch(t, /\bBFF\b/, `${k}.${f} names the BFF: use {from}/{to}`);
      for (const m of t.match(/\{[^}]*\}/g) ?? []) assert.ok(['{from}', '{to}', '{From}', '{To}'].includes(m), `${k}.${f}: unknown placeholder ${m}`);
    }
    if (TEXT(e).some(([, t]) => /\{(from|to|From|To)\}/.test(t))) varying.push(k);
  }
  assert.ok(varying.includes('website') && varying.includes('prompt') && varying.includes('agent-receive'), varying.join(', '));
  for (const k of varying) {
    const h = enrichHop({ n: 1, kind: k, from: 'x-from', to: 'x-to' }, catalog, {}, { names: { 'x-from': 'sender', 'x-to': 'receiver' } });
    for (const [f, t] of [['title', h.title], ['narrative', h.narrative]]) assert.doesNotMatch(t, /[{}]/, `${k}.${f} leaves no placeholder after filling`);
    // The title is the kind's short name (agent-receive is "Agent"); the fact and the spec text are the sentences a viewer reads.
    for (const [f, t] of [['fact', h.fact], ...['mandate', 'why', 'failure'].map((x) => [`spec.${x}`, h.spec?.[x] ?? ''])]) {
      assert.doesNotMatch(t, /[{}]/, `${k}.${f} leaves no placeholder after filling`);
      assert.doesNotMatch(t, ACTOR_WORDS, `${k}.${f} names a fixed actor: "${t}"; use {from}/{to}`);
    }
  }
});

// Kit fixes from review (#1084 split): each failed before its fix.
test('redact reads a long run of token characters once: 180 KB of eyJ... in well under a second (no quadratic restart)', () => {
  const run = 'eyJ'.repeat(60000);
  const t = performance.now();
  assert.equal(redact(`note ${run}`, 'note'), `note ${run}`);
  assert.ok(performance.now() - t < 1000, `redact took ${Math.round(performance.now() - t)} ms`);
  assert.equal(redact(`Bearer ${jwt}`, 'note').includes(jwt), false, 'a JWT in text is still redacted');
});

test('WRITE_ONLY and TOKEN_KEYS are exported for shared/recordings, which judges a key before the value type', async () => {
  const m = await import('./hopDetail.mjs');
  assert.ok(m.WRITE_ONLY instanceof Set && m.WRITE_ONLY.has('client_secret'));
  assert.ok(m.TOKEN_KEYS instanceof Set && m.TOKEN_KEYS.has('access_token'));
});

// #1101 round 2, item 1: a JWT glued to a token character (URL-encoded or a prefix) is still redacted, as on main, and still read once.
test('redact hides a JWT after %20, %3D, _ and - prefixes (main redacted these; the start-of-run lookbehind did not)', () => {
  for (const p of ['Bearer%20', '/cb?q=%3Fid_token%3D', 'session_', 'x-']) {
    const out = redact(`see ${p}${jwt} end`, 'note');
    assert.equal(out.includes(jwt), false, `${p}: ${out}`);
    assert.ok(out.includes(`${p}[redacted-jwt]`), `${p} keeps its prefix: ${out}`);
  }
});

test('validateHop still reports a leftover JWT glued to a %20 prefix', () => {
  const hop = { verdict: 'ok', spec: { none: true, why: 'w', failure: 'f' }, request: { note: `Bearer%20${jwt}` }, response: {} };
  assert.ok(validateHop(hop, null).includes('request or response still contains a JWT'));
});

test('redact stays linear on long dotted runs of token characters: 180 KB in well under a second', () => {
  for (const run of ['eyJ'.repeat(60000), `x${'eyJab.'.repeat(30000)}`, `${'a'.repeat(90000)}.${'eyJ'.repeat(30000)}`]) {
    const t = performance.now();
    redact(`note ${run}`, 'note');
    const ms = performance.now() - t;
    assert.ok(ms < 1000, `redact took ${Math.round(ms)} ms on a ${run.length}-char run`);
  }
});
