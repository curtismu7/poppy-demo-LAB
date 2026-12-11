// Reusable PAP resource client. Callers supply a session identity; this module never chooses a person's User ID or an endpoint.
// Access grants stay in the supplied in-memory session. A task is always signed out; conversation POST may carry a valid token.
// The only automatic refresh is one after the resource returns HTTP 401 invalid_token. No transport or response is simulated.
import { readClipped } from './body.js';
import { clientAssertion } from './oauth.js';
import { signDelegation, signSession } from './poppy.js';
import { decodeJws } from './jose.js';

const MAX_METADATA = 256 * 1024;
// A 64,000-code-unit message can have six-byte JSON escapes per unit. The bounded
// allowance includes its typed envelope and request id, not arbitrary payload growth.
const MAX_REQUEST = 400 * 1024;
const ID = /^[A-Za-z0-9_-]{1,256}$/;
const prepared = new WeakMap();
const requestDetails = new WeakMap();
const responseTexts = new WeakMap();
const refreshes = new WeakMap();
const MAX_OAUTH_ERROR = 64 * 1024;
const secondsNow = (now) => Math.floor(now() / 1000);

export class PapClientError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'PapClientError'; this.code = code; this.status = status; }
}
const fail = (code, message, status = 400) => { throw new PapClientError(code, message, status); };
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const string = (v) => typeof v === 'string' && v !== '';

function pathOf(url) {
  try { return decodeURIComponent(url.pathname); } catch { fail('resource_url_not_advertised', 'The resource path is not valid URL encoding'); }
}

function advertisedUrl(value, originText, label) {
  const candidate = object(value) ? value.service_metadata ?? value.endpoint : value;
  if (!string(candidate)) fail('resource_not_advertised', `${label} must advertise a service_metadata or endpoint URL`);
  let url;
  try { url = new URL(candidate); } catch { fail('resource_not_advertised', `${label} service_metadata is not a URL`); }
  const origin = new URL(originText);
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== origin.origin || url.username || url.password || url.hash || pathOf(url) !== url.pathname) {
    fail('resource_url_not_advertised', `${label} is not an unescaped path on the discovered Company origin`);
  }
  return url.href;
}

function endpointsOf(discovery) {
  const poppy = discovery?.poppy;
  const origin = discovery?.origin ?? discovery?.resource?.resource;
  if (!object(poppy) || !string(origin)) fail('discovery_required', 'A discovered Company document is required');
  // The root descriptor may carry `service_metadata` or `endpoint`; a fetched service-metadata document is resolved separately.
  const result = new Map();
  if (discovery.conversations) {
    result.set('conversations', advertisedUrl(discovery.conversations.service_metadata ?? discovery.conversations, origin, 'conversations'));
  } else {
    const protocol = Array.isArray(poppy.agent?.protocols) ? poppy.agent.protocols.find((p) => p?.type === 'poppy') : null;
    if (protocol) result.set('conversations', advertisedUrl(protocol, origin, 'conversations'));
  }
  if (poppy.tasks) result.set('tasks', advertisedUrl(poppy.tasks, origin, 'tasks'));
  if (poppy.services?.feedback) result.set('feedback', advertisedUrl(poppy.services.feedback, origin, 'feedback'));
  return result;
}

/** Resolve descendant routes against the one exact advertised conversation root, never against user input. */
function recognized(url, endpoints) {
  const path = pathOf(url);
  for (const [kind, root] of endpoints) {
    const advertised = new URL(root);
    if (url.origin === advertised.origin && path === advertised.pathname) return { kind, root };
  }
  const conversation = endpoints.get('conversations');
  if (conversation && url.origin === new URL(conversation).origin) {
    const suffix = path.slice(new URL(conversation).pathname.length);
    if (/^\/[A-Za-z0-9_-]{1,256}(?:\/(?:events|messages|handoff|close|handoff\/cancel))?$/.test(suffix)) {
      return { kind: 'conversation', root: conversation };
    }
  }
  fail('resource_url_not_advertised', 'The resource URL is not advertised by this Company');
}

function identityFrom(session) {
  const identity = session?.getIdentity?.();
  if (!object(identity) || !string(identity.sub) || !string(identity.sid) || !object(identity.delegatedKey)
    || !string(identity.clientId) || !string(identity.issuer)) fail('session_identity_required', 'The existing agent session identity is required');
  return identity;
}

function storeGrant(session, grant, expected = undefined) {
  const current = session.grant;
  if (expected !== undefined && current !== expected) return;
  const next = grant ? { ...grant } : null;
  session.grant = next;
  session.setGrant?.(next);
}

function issuerFrom(issuerMeta, session) {
  if (!object(issuerMeta) || !string(issuerMeta.issuer)) fail('issuer_metadata_required', 'Discovered OAuth issuer metadata is required');
  const identity = identityFrom(session);
  if (identity.issuer !== issuerMeta.issuer) fail('issuer_mismatch', 'The resource client session and issuer metadata do not agree');
  return identity;
}

function assertionOptions(identity, endpoint) {
  return {
    clientId: identity.clientId, issuer: identity.issuer,
    aud: identity.assertionAud === 'endpoint' ? endpoint : identity.assertionAud, typ: identity.assertionTyp,
  };
}

function endpointFrom(issuerMeta, name, issuer) {
  let endpoint;
  try { endpoint = new URL(issuerMeta[name]); } catch { fail('issuer_metadata_required', `Issuer metadata does not advertise ${name}`); }
  if (endpoint.origin !== new URL(issuer).origin || endpoint.username || endpoint.password || endpoint.hash) {
    fail('issuer_metadata_invalid', `${name} must use the discovered issuer origin exactly`);
  }
  if (issuerMeta[`${name.replace('_endpoint', '')}_endpoint_auth_methods_supported`]
    && !issuerMeta[`${name.replace('_endpoint', '')}_endpoint_auth_methods_supported`].includes('private_key_jwt')) {
    fail('issuer_metadata_invalid', `${name} does not support private_key_jwt client authentication`);
  }
  return endpoint.href;
}

function resourceFrom(discovery, identity, supplied) {
  if (supplied !== undefined) return supplied;
  if (identity.resource !== undefined) return identity.resource;
  return discovery?.resource?.resource;
}

async function protectedResources(issuerMeta, fetchImpl, beforeRequest) {
  return Promise.all((issuerMeta.protected_resources ?? []).map(async (item) => {
    if (typeof item === 'string') return item;
    if (item?.resource) return item.resource;
    if (typeof item?.resource_metadata !== 'string') return null;
    let url;
    try { url = new URL(item.resource_metadata); } catch { return null; }
    if (url.origin !== new URL(issuerMeta.issuer).origin || url.username || url.password || url.hash) return null;
    beforeRequest?.(url.href);
    const response = await fetchImpl(url.href, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return null;
    try { return JSON.parse(await readClipped(response, MAX_METADATA)).resource ?? null; } catch { return null; }
  }));
}

async function oauthPost({ agent, fetchImpl, beforeRequest, url, identity, fields, now = Date.now }) {
  const assertion = clientAssertion({
    ...assertionOptions(identity, url), kid: agent.kid, signingKey: agent.privateKey, now: secondsNow(now),
  });
  const body = new URLSearchParams({
    ...fields, client_id: identity.clientId,
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion,
  });
  beforeRequest?.(url);
  return fetchImpl(url, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(), redirect: 'manual', signal: AbortSignal.timeout(10_000),
  });
}

function responseText(response) {
  let pending = responseTexts.get(response);
  if (!pending) {
    pending = readClipped(response, MAX_OAUTH_ERROR).catch(() => null);
    responseTexts.set(response, pending);
  }
  return pending;
}

async function errorBody(response) {
  try { return JSON.parse(await responseText(response)); } catch { return null; }
}

async function invalidToken(response) {
  if (response.status !== 401) return false;
  // Inspect a bounded clone: a caller that loses a concurrent refresh still receives its actual
  // original refusal, not an already-consumed stream. Either the bounded JSON body or the
  // standardized authentication challenge can identify an expired/invalid access token.
  const clone = response.clone();
  const text = await readClipped(clone, MAX_OAUTH_ERROR).catch(() => null);
  try {
    if (JSON.parse(text)?.error === 'invalid_token') return true;
  } catch { /* also inspect the standardized authentication challenge below */ }
  return /(?:^|[ ,])error=["']?invalid_token["']?(?:[ ,]|$)/i.test(response.headers.get('www-authenticate') ?? '');
}

async function refreshGrant({ agent, fetchImpl, beforeRequest, session, discovery, issuerMeta, grant, scope, resource, now = Date.now }) {
  const identity = issuerFrom(issuerMeta, session);
  const tokenEndpoint = endpointFrom(issuerMeta, 'token_endpoint', identity.issuer);
  if (!string(grant?.refreshToken)) fail('refresh_unavailable', 'There is no refresh token for this grant', 409);
  if (resource !== undefined && issuerMeta.protected_resources !== undefined) {
    const resources = await protectedResources(issuerMeta, fetchImpl, beforeRequest);
    if (!resources.includes(resource)) fail('resource_not_advertised', 'The requested refresh resource is not advertised as a protected resource identifier');
  }
  const response = await oauthPost({ agent, fetchImpl, beforeRequest, url: tokenEndpoint, identity, fields: {
    grant_type: 'refresh_token', refresh_token: grant.refreshToken,
    // RFC 6749 section 6: omission retains scope; this is the exact initial access scope, not a newly privileged choice.
    ...(string(scope ?? grant.scope) ? { scope: scope ?? grant.scope } : {}),
    ...(resource === undefined ? {} : { resource }),
  }, now });
  if (!response.ok) {
    const error = await errorBody(response);
    if (error?.error === 'invalid_grant' && session.grant === grant) storeGrant(session, null, grant);
    return { error: error?.error, error_description: error?.error_description };
  }
  let body;
  try { body = JSON.parse(await readClipped(response, 64 * 1024)); } catch { body = null; }
  if (!object(body) || !string(body.access_token)) fail('invalid_token_response', 'The issuer did not return an access token', 502);
  const next = {
    accessToken: body.access_token,
    refreshToken: string(body.refresh_token) ? body.refresh_token : grant.refreshToken,
    expiresIn: body.expires_in,
    scope: string(body.scope) ? body.scope : scope ?? grant.scope,
    resource,
  };
  // A stale response is never put back after another resource or revocation advanced this session's grant.
  if (session.grant === grant) storeGrant(session, next, grant);
  return session.grant?.accessToken === next.accessToken ? next : null;
}

/** Return the request description for existing private step/capture logging, never an extra state field. */
export function resourceRequestOf(response) { return response && requestDetails.get(response); }

export function createPapClient({ agent, fetchImpl = (...args) => fetch(...args), beforeRequest, extraHeaders: globalHeaders = {}, refreshRegistry = refreshes, now = Date.now } = {}) {
  if (!agent?.privateKey || !agent.kid) throw new TypeError('The existing agent signing key is required');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');

  async function oneResource({ session, discovery, identity, method, url, body, accessToken }) {
    const endpoint = new URL(url.href);
    // PAP 1.0 section 5.3 excludes both the query and fragment from htu, as for a DPoP proof.
    const htu = endpoint.origin + endpoint.pathname;
    const delegation = signDelegation({ clientId: identity.clientId, kid: agent.kid, signingKey: agent.privateKey, delegatedPublicJwk: identity.delegatedKey.publicJwk, now: secondsNow(now) });
    const sessionJwt = signSession({
      delegation, delegatedKey: identity.delegatedKey, clientId: identity.clientId, issuer: identity.issuer,
      sid: identity.sid, sub: identity.sub, method, url: htu, ...(accessToken ? { accessToken } : {}), now: secondsNow(now),
    });
    const signed = sessionJwt;
    const hasBody = body !== undefined;
    const serialized = hasBody ? JSON.stringify(body) : undefined;
    if (hasBody && (!object(body) || Buffer.byteLength(serialized) > MAX_REQUEST)) fail('bad_body', 'The resource body must be a JSON object no larger than 400 KiB');
    const headers = {
      'poppy-session': signed, 'poppy-version': string(discovery.poppy?.requested_version) ? discovery.poppy.requested_version : discovery.poppy.protocol_version,
      accept: 'application/json', ...globalHeaders, ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
    };
    beforeRequest?.(endpoint.href);
    const response = await fetchImpl(endpoint.href, { method, headers, ...(hasBody ? { body: serialized } : {}), redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    requestDetails.set(response, {
      method, url: endpoint.href, headers,
      session: { header: decodeJws(signed)?.header, payload: decodeJws(signed)?.payload }, delegation: decodeJws(delegation),
    });
    return response;
  }

  async function prepareResource({ session, discovery, issuerMeta, accessToken } = {}) {
    if (prepared.has(discovery)) return prepared.get(discovery);
    const endpoints = endpointsOf(discovery);
    const identity = identityFrom(session);
    if (issuerMeta) issuerFrom(issuerMeta, session);
    if (endpoints.has('tasks')) {
      const root = new URL(endpoints.get('tasks'));
      const response = await oneResource({ session, discovery, identity, method: 'GET', url: root, accessToken: undefined });
      if (!response.ok) fail('tasks_metadata_unavailable', `The tasks service metadata returned HTTP ${response.status}`, 502);
      let body;
      try { body = JSON.parse(await readClipped(response, MAX_METADATA)); } catch { fail('invalid_service_metadata', 'Tasks service metadata must be JSON'); }
      if (!object(body)) fail('invalid_service_metadata', 'Tasks service metadata must be a JSON object');
      if (body.feedback?.endpoint !== undefined) {
        endpoints.set('feedback', advertisedUrl({ service_metadata: body.feedback.endpoint }, discovery.origin, 'feedback'));
      }
      if (object(body.conversations)) {
        endpoints.set('conversations', advertisedUrl(body.conversations, discovery.origin, 'conversations'));
      }
    }
    prepared.set(discovery, endpoints);
    return endpoints;
  }

  async function requestResource(args) {
    const { session, discovery, issuerMeta, method = 'GET', url, body, scope, resource, refreshKey = session } = args ?? {};
    const identity = identityFrom(session);
    if (!['GET', 'POST'].includes(method)) fail('bad_method', 'PAP resource requests use GET or POST');
    let target;
    try { target = new URL(url); } catch { fail('resource_url_not_advertised', 'A discovered, absolute resource URL is required'); }
    const endpoints = prepared.get(discovery) ?? endpointsOf(discovery);
    const route = recognized(target, endpoints);
    // Account routes are intentionally not dealt with here: a disabled refresh must not make an account-bound resource signed out.
    // The Company decides whether the existing conversation is account-bound: a conversation made signed out
    // legitimately accepts later signed-out POSTs. Never substitute an invented account requirement for its owner check.
    if (route.kind === 'tasks') {
      if (method === 'POST') fail('bad_method', 'POST is a conversation/feedback operation, not a tasks request');
      target.search = ''; // tasks has no cursor; never send an unvalidated resource query
    } else if (route.kind === 'feedback' && method !== 'POST') {
      fail('bad_method', 'Feedback uses POST');
    } else if (route.kind === 'conversations' && method === 'GET') {
      fail('bad_method', 'Conversation creation uses POST');
    }
    const explicitToken = Object.hasOwn(args, 'accessToken');
    const grant = explicitToken ? undefined : session.grant ?? session.token;
    let accessToken = explicitToken ? args.accessToken : grant?.accessToken ?? grant?.access_token;
    if (route.kind === 'tasks') accessToken = undefined;
    if (accessToken !== undefined && !string(accessToken)) fail('sign_in_first', 'A real access token is required for this resource', 409);
    let response = await oneResource({ session, discovery, identity, method, url: target, body, accessToken });
    if (!accessToken || !(await invalidToken(response))) return response;
    const currentGrant = explicitToken ? session.grant : grant;
    if (!currentGrant) return response;
    // The 401 may have been delayed while another caller rotated or signout cleared this grant.
    // Its consumed refresh token must not trigger another rotation or a retry under the winning grant.
    // Only an identical pending refresh may still be awaited; it cannot reintroduce a cleared grant.
    if (!explicitToken && session.grant !== currentGrant && !refreshRegistry.get(refreshKey)?.has(currentGrant)) return response;
    // All callers of this session/grant share one rotation. The reused-token protection at the
    // issuer must not mistake ordinary concurrent resource calls for a stolen refresh token.
    if ((typeof refreshKey !== 'object' && typeof refreshKey !== 'function') || refreshKey === null) fail('session_identity_required', 'A session object is required to coordinate refresh');
    let sessionRefreshes = refreshRegistry.get(refreshKey);
    if (!sessionRefreshes) { sessionRefreshes = new Map(); refreshRegistry.set(refreshKey, sessionRefreshes); }
    let pendingRefresh = sessionRefreshes.get(currentGrant);
    if (!pendingRefresh) {
      pendingRefresh = refreshGrant({
        agent, fetchImpl, beforeRequest, session, discovery, issuerMeta, grant: currentGrant,
        scope: scope ?? currentGrant.scope, resource: resource ?? currentGrant.resource, now,
      }).finally(() => sessionRefreshes.delete(currentGrant));
      sessionRefreshes.set(currentGrant, pendingRefresh);
    }
    const next = await pendingRefresh;
    if (next && 'error' in next) return new Response(JSON.stringify({ error: next.error ?? 'upstream_error', ...(next.error_description ? { error_description: next.error_description } : {}) }), { status: 400, headers: { 'content-type': 'application/json' } });
    if (!next) return response;
    // The same delegation key and identity may be used, but routing through oneResource again generates new delegation,
    // Session jti, iat and token hash for the rotated access token. There is no loop after this attempt.
    return oneResource({ session, discovery, identity: identityFrom(session), method, url: target, body, accessToken: next.accessToken });
  }

  async function revoke(args) { return revokeGrant({ agent, fetchImpl, beforeRequest, now, ...args }); }
  return Object.freeze({ requestResource, prepareResource, revokeGrant: revoke });
}

/** Revoke the refresh grant. The local grant is cleared immediately even if revocation is unavailable. */
export async function revokeGrant({ agent, fetchImpl = (...args) => fetch(...args), beforeRequest, session, discovery, issuerMeta, scope, resource, now = Date.now } = {}) {
  const identity = issuerFrom(issuerMeta, session);
  if (!agent?.privateKey || !agent.kid) throw new TypeError('The existing agent signing key is required');
  const endpoint = endpointFrom(issuerMeta, 'revocation_endpoint', identity.issuer);
  const grant = session.grant ?? session.token;
  const refreshToken = grant?.refreshToken ?? grant?.refresh_token;
  if (!string(refreshToken)) { storeGrant(session, null); return new Response(null, { status: 204 }); }
  storeGrant(session, null);
  return oauthPost({ agent, fetchImpl, beforeRequest, url: endpoint, identity, fields: { token: refreshToken, token_type_hint: 'refresh_token' }, now });
}

/** Bound typed inputs used by the app adapter, also exported for its focused tests. */
export const boundedId = (value) => typeof value === 'string' && ID.test(value);
