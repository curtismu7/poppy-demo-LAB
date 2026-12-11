// Discovery of a Company (spec 3). The only outbound calls this app makes go to the one origin the visitor typed (and the issuer it
// names): https (http only to loopback), no redirects followed, a size cap that is enforced while reading, and a time cap.
import { readCapped, BodyTooLarge } from './body.js';
import { isLoopbackHost } from './safety.js';

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 8000;
// PAP 1.0 is the only implemented major version. Older supported minor releases are pre-1.0
// only when exact; newer 1.x documents are read using their common 1.0 fields (spec 3.4).
export const SUPPORTED_VERSION = '1.0';
export const SUPPORTED_VERSIONS = Object.freeze(['1.0', '0.1']);
export function compatibleVersion(v) {
  if (typeof v !== 'string' || !/^\d+\.\d+$/.test(v)) return false;
  const [major, minor] = v.split('.').map(Number);
  return major === 1 || major === 0 && minor === 1;
}
const versionValue = (v) => { const [major, minor] = v.split('.').map(Number); return major * 1000 + minor; };

/** The selected version and its supplied document, before any alternate document fetch. */
export function selectVersion(poppy) {
  const candidates = [[poppy.protocol_version, poppy]];
  if (poppy.supported_versions !== undefined) {
    if (poppy.supported_versions === null || typeof poppy.supported_versions !== 'object' || Array.isArray(poppy.supported_versions)) return null;
    for (const [version, url] of Object.entries(poppy.supported_versions)) if (typeof url === 'string') candidates.push([version, url]);
  }
  return candidates.filter(([version]) => compatibleVersion(version)).sort(([a], [b]) => versionValue(b) - versionValue(a))[0] ?? null;
}

export class DiscoverError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function parseOrigin(text) {
  let u;
  try { u = new URL(String(text)); } catch { throw new DiscoverError('bad_origin', 'Enter a full origin such as https://company.example'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new DiscoverError('bad_scheme', 'Only https is allowed (http only to loopback)');
  if (u.username || u.password) throw new DiscoverError('bad_origin', 'Credentials in the URL are not allowed');
  return u.origin;
}

export async function getJson(url, fetchImpl = fetch) {
  // undici always sends Host from the URL, so a Company behind a name-based vhost (the demo BFF is one) sees the wrong
  // host. X-Forwarded-Host names the Company the visitor typed; every Poppy Company that serves by Host honours it.
  const u = new URL(url);
  const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json', 'x-forwarded-host': u.host, 'x-forwarded-proto': u.protocol.replace(':', '') } });
  if (res.status >= 300 && res.status < 400) throw new DiscoverError('redirect', `${url} redirected; redirects are not followed`);
  if (!res.ok) throw new DiscoverError('http', `${url} answered ${res.status}`);
  let text;
  try { text = await readCapped(res, MAX_BYTES); } catch (e) {
    if (e instanceof BodyTooLarge) throw new DiscoverError('too_large', `${url} is larger than ${MAX_BYTES} bytes`);
    throw e;
  }
  let doc;
  try { doc = JSON.parse(text); } catch { throw new DiscoverError('not_json', `${url} is not JSON`); }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new DiscoverError('not_json', `${url} must be a JSON object`);
  return doc;
}

/**
 * The issuer's metadata: RFC 8414 (/.well-known/oauth-authorization-server) first, then OpenID discovery. The issuer inside it must equal
 * the issuer we were given, character for character.
 */
export async function fetchIssuerMetadata(issuer, { fetchImpl = fetch, allowLoopback = false } = {}) {
  let normalized;
  try { normalized = new URL(issuer); } catch { throw new DiscoverError('bad_origin', 'The issuer must be a URL'); }
  if (normalized.protocol !== 'https:' && !(allowLoopback && normalized.protocol === 'http:' && isLoopbackHost(normalized.hostname))) {
    throw new DiscoverError('bad_scheme', allowLoopback ? 'Only https or an intentionally configured http loopback issuer is allowed' : 'Only https is allowed for issuer metadata');
  }
  if (normalized.username || normalized.password) throw new DiscoverError('bad_origin', 'Credentials in the issuer URL are not allowed');
  // Loopback is an origin already normalized by parseOrigin. HTTPS issuer identifiers may include a path (PingOne uses one).
  const tries = [`${issuer}/.well-known/oauth-authorization-server`, `${issuer}/.well-known/openid-configuration`];
  let last = null;
  for (const url of tries) {
    try {
      const meta = await getJson(url, fetchImpl);
      return { url, meta, rfc8414: url.endsWith('oauth-authorization-server') };
    } catch (e) { last = e; if (!(e instanceof DiscoverError) || e.code === 'too_large') throw e; }
  }
  throw last;
}

/** Read poppy.json and the protected-resource document from one origin, and check what the spec requires of them. */
export async function discover(originText, { fetchImpl = fetch } = {}) {
  const origin = parseOrigin(originText);
  // Spec 1.0 section 3.1: organization.domain is the host that served the document, WITH its port when the port is not 443 (the 0.4
  // draft said a bare host). URL.host already leaves out a default port, so it is exactly that.
  const host = new URL(origin).host;
  let poppyUrl = `${origin}/.well-known/poppy.json`;
  const resourceUrl = `${origin}/.well-known/oauth-protected-resource`;
  const document = await getJson(poppyUrl, fetchImpl);
  const resource = await getJson(resourceUrl, fetchImpl);
  let selectionVersionError = null;
  let poppy = document;
  let selectedVersion = null;
  const selection = selectVersion(document);
  if (selection) {
    const [version, documentOrUrl] = selection;
    selectedVersion = version;
    if (typeof documentOrUrl === 'string') {
      let alternateUrl;
      try { alternateUrl = new URL(documentOrUrl); } catch { selectionVersionError = 'invalid URL'; }
      if (alternateUrl && (alternateUrl.protocol !== 'https:' && !(new URL(origin).protocol === 'http:' && alternateUrl.protocol === 'http:' && isLoopbackHost(alternateUrl.hostname)) || alternateUrl.host !== host || alternateUrl.username || alternateUrl.password || alternateUrl.hash)) selectionVersionError = 'not a same-host version-document URL';
      if (!selectionVersionError) {
        try {
          const alternate = await getJson(alternateUrl.href, fetchImpl);
          if (alternate.protocol_version !== version || alternate.supported_versions !== undefined || alternate.organization?.domain !== document.organization?.domain) selectionVersionError = 'alternate document version/domain mismatch';
          else { poppy = alternate; poppyUrl = alternateUrl.href; }
        } catch { selectionVersionError = 'alternate document could not be used'; }
      }
    }
  }
  if (selectedVersion !== null) poppy = { ...poppy, requested_version: selectedVersion };
  const servers = Array.isArray(resource.authorization_servers) ? resource.authorization_servers : [];
  // auth.issuer is optional when the protected-resource document lists exactly one authorization server.
  const issuer = typeof poppy.auth?.issuer === 'string' ? poppy.auth.issuer : (servers.length === 1 ? servers[0] : undefined);
  let issuerSchemeOk = false;
  try {
    const issuerUrl = new URL(issuer);
    issuerSchemeOk = issuerUrl.protocol === 'https:' || (new URL(origin).protocol === 'http:' && issuerUrl.protocol === 'http:' && isLoopbackHost(issuerUrl.hostname));
  } catch { /* the failed issuer check reports a missing or invalid issuer */ }
  const checks = [
    { id: 'version', ok: selectedVersion !== null && selectionVersionError === null, note: selectionVersionError ?? (selectedVersion ? `selected ${selectedVersion} from the Company's advertised documents` : 'no compatible advertised protocol version') },
    { id: 'version_document', ok: selectedVersion !== null && selectionVersionError === null && poppy.auth?.issuer === document.auth?.issuer, note: 'every version document must select the same issuer' },
    { id: 'domain', ok: typeof poppy.organization?.domain === 'string' && /^[a-z0-9.-]+(:\d{1,5})?$/i.test(poppy.organization.domain) && poppy.organization.domain.toLowerCase() === host.toLowerCase(), note: `organization.domain ${poppy.organization?.domain ?? 'missing'} must equal the host ${host} that served the document: the port is included when it is not 443, and there is no scheme or path (spec 1.0 section 3.1)` },
    { id: 'issuer', ok: issuerSchemeOk, note: `issuer ${issuer ?? 'missing'}${typeof poppy.auth?.issuer === 'string' ? '' : ' (taken from the protected-resource document)'}` },
    { id: 'scope_hints', ok: Object.keys(poppy.auth?.scopes ?? {}).every((s) => poppy.auth?.scope_hints?.[s]), note: 'every scope has a scope_hint' },
    { id: 'resource', ok: resource.resource === origin, note: `resource ${resource.resource ?? 'missing'} must be exactly ${origin}` },
    { id: 'authorization_servers', ok: typeof issuer === 'string' && servers.includes(issuer), note: 'the issuer is listed as an authorization server' },
  ];
  return { origin, issuer, poppyUrl, resourceUrl, poppy, resource, selectedVersion, checks, ok: checks.every((c) => c.ok) };
}
