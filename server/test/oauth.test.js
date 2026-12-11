import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { generateEs256Key, decodeJws } from '../src/jose.js';
import { newPkce, authorizationUrl, clientAssertion, tokenRequest, parRequest, ASSERTION_TYP } from '../src/oauth.js';
import { clientMetadata, jwksDocument } from '../src/agent.js';
import { verifyEs256 } from './helpers.js';

const CLIENT = 'https://agent.example/client.json';
const ISSUER = 'https://pf.example:9031';

test('PKCE challenge is the S256 hash of the verifier, and each one is new', () => {
  const a = newPkce(); const b = newPkce();
  assert.equal(a.challenge, crypto.createHash('sha256').update(a.verifier).digest('base64url'));
  assert.equal(a.method, 'S256');
  assert.notEqual(a.verifier, b.verifier);
  assert.ok(a.verifier.length >= 43);
});

test('authorization URL carries the URL client_id, PKCE and state, and survives hostile values', () => {
  const url = new URL(authorizationUrl({ authorizationEndpoint: `${ISSUER}/as/authorization.oauth2`, clientId: CLIENT, redirectUri: 'https://agent.example/cb', scope: 'accounts:read', state: 'a b&c=d', challenge: 'abc' }));
  assert.equal(url.searchParams.get('client_id'), CLIENT);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('state'), 'a b&c=d');
  assert.equal(url.searchParams.get('response_type'), 'code');
});

test('client assertion: PingFederate needs typ client-authentication+jwt, aud = issuer, iss = sub = client URL', () => {
  const k = generateEs256Key();
  const a = clientAssertion({ clientId: CLIENT, issuer: ISSUER, kid: 'a1', signingKey: k.privateKey, now: 1_800_000_000 });
  const v = verifyEs256(a, k.publicJwk);
  assert.ok(v.ok);
  assert.equal(v.header.typ, ASSERTION_TYP);
  assert.equal(v.payload.iss, CLIENT);
  assert.equal(v.payload.sub, CLIENT);
  assert.equal(v.payload.aud, ISSUER);
  assert.equal(v.payload.exp - v.payload.iat, 60);
});

test('token request is a form post with the assertion and the verifier, and never a client secret', () => {
  const k = generateEs256Key();
  const r = tokenRequest({ tokenEndpoint: `${ISSUER}/as/token.oauth2`, clientId: CLIENT, issuer: ISSUER, kid: 'a1', signingKey: k.privateKey, code: 'C', redirectUri: 'https://agent.example/cb', verifier: 'V' });
  const form = new URLSearchParams(r.body);
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('code_verifier'), 'V');
  assert.equal(form.get('client_assertion_type'), 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
  assert.ok(decodeJws(form.get('client_assertion')));
  assert.equal(form.get('client_secret'), null);
});

test('client metadata advertises refresh, the Company default scope and its own URL with private_key_jwt', () => {
  const m = clientMetadata({ baseUrl: 'https://agent.example', redirectUri: 'https://agent.example/cb' });
  assert.equal(m.client_id, CLIENT);
  assert.deepEqual(m.grant_types, ['authorization_code', 'refresh_token']);
  assert.equal(m.scope, 'accounts:read');
  assert.equal(m.token_endpoint_auth_method, 'private_key_jwt');
  assert.equal(new URL(m.jwks_uri).host, new URL(m.client_id).host);
  const k = generateEs256Key();
  assert.equal(jwksDocument(k.publicJwk, 'a1').keys[0].d, undefined);
});

test('every client assertion has its own jti (PingFederate refuses a replayed one)', () => {
  const k = generateEs256Key();
  const mk = () => decodeJws(clientAssertion({ clientId: CLIENT, issuer: ISSUER, kid: 'a1', signingKey: k.privateKey, now: 1_800_000_000 })).payload.jti;
  assert.notEqual(mk(), mk());
});

test('the explicit resource parameter appears on the token request only when given', () => {
  const k = generateEs256Key();
  const t = (resource) => new URLSearchParams(tokenRequest({ tokenEndpoint: `${ISSUER}/t`, clientId: CLIENT, issuer: ISSUER, kid: 'a1', signingKey: k.privateKey, code: 'C', redirectUri: 'https://agent.example/cb', verifier: 'V', resource }).body);
  assert.equal(t('https://company.example').get('resource'), 'https://company.example');
  assert.equal(t(undefined).has('resource'), false);
});

test('existing consent and opt-in resource behavior is retained on direct and PAR sign-in', () => {
  const k = generateEs256Key();
  const common = { clientId: CLIENT, redirectUri: 'https://agent.example/cb', scope: 'accounts:read', state: 'x', challenge: 'c' };
  const url = (resource) => new URL(authorizationUrl({ authorizationEndpoint: `${ISSUER}/a`, ...common, resource }));
  assert.equal(url(undefined).searchParams.has('resource'), false);
  assert.equal(url(undefined).searchParams.get('prompt'), 'consent', 'externally configured sign-ins retain their original consent behavior');
  assert.equal(url('https://company.example').searchParams.get('resource'), 'https://company.example');
  const par = (resource) => new URLSearchParams(parRequest({ parEndpoint: `${ISSUER}/par`, issuer: ISSUER, kid: 'a1', signingKey: k.privateKey, ...common, resource }).body);
  assert.equal(par(undefined).has('resource'), false);
  assert.equal(par(undefined).get('prompt'), 'consent');
  assert.equal(par('https://company.example').get('resource'), 'https://company.example');
  assert.equal(par().has('authorization_details'), false);
});

test('login_hint appears on the authorization URL and in the PAR body only when given', () => {
  const k = generateEs256Key();
  const u = (loginHint) => new URL(authorizationUrl({ authorizationEndpoint: `${ISSUER}/a`, clientId: CLIENT, redirectUri: 'https://agent.example/cb', scope: 's', state: 'x', challenge: 'c', loginHint }));
  assert.equal(u('demouser').searchParams.get('login_hint'), 'demouser');
  assert.equal(u(undefined).searchParams.has('login_hint'), false);
  const p = (loginHint) => new URLSearchParams(parRequest({ parEndpoint: `${ISSUER}/par`, clientId: CLIENT, issuer: ISSUER, kid: 'a1', signingKey: k.privateKey, redirectUri: 'https://agent.example/cb', scope: 's', state: 'x', challenge: 'c', loginHint }).body);
  assert.equal(p('demouser').get('login_hint'), 'demouser');
  assert.equal(p(undefined).has('login_hint'), false);
});
