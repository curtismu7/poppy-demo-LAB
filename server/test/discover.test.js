import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discover, fetchIssuerMetadata, parseOrigin, DiscoverError, SUPPORTED_VERSIONS } from '../src/discover.js';

const ORIGIN = 'https://company.example';
const POPPY = { protocol_version: '1.0', organization: { domain: 'company.example' }, auth: { issuer: 'https://pf.example:9031', scopes: { 'accounts:read': 'x' }, scope_hints: { 'accounts:read': { changes: 'none', personal_data: true } } } };
const RESOURCE = { resource: ORIGIN, authorization_servers: ['https://pf.example:9031'] };

const fake = (map) => async (url) => {
  const hit = map[url];
  if (!hit) return new Response('', { status: 404 });
  return typeof hit === 'function' ? hit() : new Response(JSON.stringify(hit), { status: 200 });
};

test('the local protocol versions are advertised newest-first, with both 1.0 and 0.1 available', () => {
  assert.deepEqual(SUPPORTED_VERSIONS, ['1.0', '0.1']);
});

test('a good Company passes every check', async () => {
  const r = await discover(ORIGIN, { fetchImpl: fake({ [`${ORIGIN}/.well-known/poppy.json`]: POPPY, [`${ORIGIN}/.well-known/oauth-protected-resource`]: RESOURCE }) });
  assert.equal(r.ok, true);
  assert.equal(r.checks.length, 7);
  assert.equal(r.selectedVersion, '1.0');
});

test('a resource that is not exactly the origin fails the resource check, and a missing scope_hint fails its check', async () => {
  const bad = { ...POPPY, auth: { ...POPPY.auth, scope_hints: {} } };
  const r = await discover(ORIGIN, { fetchImpl: fake({ [`${ORIGIN}/.well-known/poppy.json`]: bad, [`${ORIGIN}/.well-known/oauth-protected-resource`]: { ...RESOURCE, resource: `${ORIGIN}/api` } }) });
  assert.equal(r.ok, false);
  assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => c.id).sort(), ['resource', 'scope_hints']);
});

test('origins: https only, loopback http allowed, credentials and junk refused', () => {
  assert.equal(parseOrigin('https://company.example/anything?x=1'), ORIGIN);
  assert.equal(parseOrigin('http://localhost:3001'), 'http://localhost:3001');
  for (const bad of ['http://company.example', 'ftp://x.example', 'https://u:p@company.example', 'not a url', '', 'javascript:alert(1)']) {
    assert.throws(() => parseOrigin(bad), DiscoverError, bad);
  }
});

test('redirects are not followed, 404 and non-JSON are reported', async () => {
  await assert.rejects(discover(ORIGIN, { fetchImpl: fake({ [`${ORIGIN}/.well-known/poppy.json`]: () => new Response('', { status: 302, headers: { location: 'https://evil.example' } }) }) }), { code: 'redirect' });
  await assert.rejects(discover(ORIGIN, { fetchImpl: fake({}) }), { code: 'http' });
  await assert.rejects(discover(ORIGIN, { fetchImpl: fake({ [`${ORIGIN}/.well-known/poppy.json`]: () => new Response('<html>', { status: 200 }) }) }), { code: 'not_json' });
});

test('an oversized document is refused', async () => {
  await assert.rejects(discover(ORIGIN, { fetchImpl: fake({ [`${ORIGIN}/.well-known/poppy.json`]: () => new Response('x'.repeat(300 * 1024), { status: 200 }) }) }), { code: 'too_large' });
});

test('only the typed origin is ever fetched', async () => {
  const seen = [];
  await discover(ORIGIN, { fetchImpl: async (u) => { seen.push(u); return new Response(JSON.stringify(u.endsWith('poppy.json') ? POPPY : RESOURCE), { status: 200 }); } });
  assert.deepEqual(seen, [`${ORIGIN}/.well-known/poppy.json`, `${ORIGIN}/.well-known/oauth-protected-resource`]);
});

test('version discovery uses the current document when no alternate map is advertised', async () => {
  const r = await discover(ORIGIN, { fetchImpl: fake({ [`${ORIGIN}/.well-known/poppy.json`]: POPPY, [`${ORIGIN}/.well-known/oauth-protected-resource`]: RESOURCE }) });
  assert.equal(r.selectedVersion, '1.0');
  assert.equal(r.poppy.requested_version, '1.0');
});

test('version discovery fetches the newest same-host alternate document and checks its identity', async () => {
  const alternate = { ...POPPY, protocol_version: '1.1', newest_document: true };
  const documents = { [`${ORIGIN}/.well-known/poppy.json`]: { ...POPPY, supported_versions: { '1.1': `${ORIGIN}/poppy/1.1.json`, '0.1': `${ORIGIN}/poppy/0.1.json` } }, [`${ORIGIN}/.well-known/oauth-protected-resource`]: RESOURCE, [`${ORIGIN}/poppy/1.1.json`]: alternate };
  const r = await discover(ORIGIN, { fetchImpl: fake(documents) });
  assert.equal(r.selectedVersion, '1.1');
  assert.equal(r.poppy.newest_document, true);
  assert.equal(r.poppy.requested_version, '1.1');
  assert.equal(r.poppyUrl, `${ORIGIN}/poppy/1.1.json`);
  for (const supported_versions of [{ '1.1': 'https://other.example/poppy/1.1.json' }, { '1.1': `${ORIGIN}/poppy/wrong.json` }, { '1.1': 'http://company.example/poppy/unsafe.json' }]) {
    const docs = { ...documents, [`${ORIGIN}/.well-known/poppy.json`]: { ...POPPY, supported_versions }, [`${ORIGIN}/poppy/wrong.json`]: { ...alternate, protocol_version: '1.0' } };
    const result = await discover(ORIGIN, { fetchImpl: fake(docs) });
    assert.equal(result.ok, false);
    assert.equal(result.checks.find((c) => c.id === 'version').ok, false);
  }
});

test('incompatible or old array-shaped version offers cannot silently fall back to 1.0', async () => {
  for (const document of [{ ...POPPY, protocol_version: '0.0' }, { ...POPPY, protocol_version: '0.1', supported_versions: ['0.1'] }, { ...POPPY, protocol_version: '2.0' }]) {
    const r = await discover(ORIGIN, { fetchImpl: fake({ [`${ORIGIN}/.well-known/poppy.json`]: document, [`${ORIGIN}/.well-known/oauth-protected-resource`]: RESOURCE }) });
    assert.equal(r.selectedVersion, null);
    assert.equal(r.checks.find((c) => c.id === 'version').ok, false);
  }
});

test('HTTPS issuer metadata retrieval preserves its validated scheme (no loopback downgrade)', async () => {
  let fetched = false;
  const metadata = { 'https://127.0.0.1:8080/.well-known/oauth-authorization-server': { issuer: 'https://127.0.0.1:8080' } };
  const result = await fetchIssuerMetadata('https://127.0.0.1:8080', { allowLoopback: true, fetchImpl: fake(metadata) });
  fetched = result.meta.issuer === 'https://127.0.0.1:8080';
  assert.equal(fetched, true);
});

test('issuer metadata permits only an explicit http loopback opt-in and never permits remote http', async () => {
  const issuer = 'http://127.0.0.1:8080';
  const metadata = { [`${issuer}/.well-known/oauth-authorization-server`]: { issuer } };
  let fetched = false;
  const guardFetch = async (...args) => { fetched = true; return fake(metadata)(...args); };
  await assert.rejects(fetchIssuerMetadata(issuer, { fetchImpl: guardFetch }), { code: 'bad_scheme' });
  assert.equal(fetched, false);
  const result = await fetchIssuerMetadata(issuer, { allowLoopback: true, fetchImpl: guardFetch });
  assert.equal(result.meta.issuer, issuer);
  assert.equal(fetched, true);
  for (const remote of ['http://issuer.example', 'ftp://127.0.0.1', 'http://issuer.example@127.0.0.1']) {
    await assert.rejects(fetchIssuerMetadata(remote, { allowLoopback: true, fetchImpl: guardFetch }), DiscoverError, remote);
  }
});
