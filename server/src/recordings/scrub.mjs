// recordings (shared, vendored byte for byte; pin recordings.sha256): turn a Real run's raw hops into a recording Mock can replay.
// Spec: docs/specs/2026-12-07-recorded-real-runs.md (criterion 30, owner decisions 1-6; "Scrub model: allowlist"). Server only; no dependencies.
//
// Allowlist, fail closed (owner, 2026-12-07): a recording shows the shape of a Real run, not its raw values. Each field is kept only when a fixed
// rule for its key allows it (verdicts, kinds, status codes, claim and scope names, token types, counts, times, tool names, cast values); every
// JWT is re-issued with allow-listed claims, kid "recorded" and an invalid signature; ids get stable placeholders; everything else takes the
// made-up run's value at the same place, or a placeholder. Then findLeaks, the second layer (the old denylist rules), checks the result: if
// anything real-looking is left, scrubRun throws a ScrubError with the reason and returns nothing.
// hop-detail's key sets, copied (recordings.test.mjs checks they still cover hop-detail's WRITE_ONLY and TOKEN_KEYS): this folder has no import.
const WRITE_ONLY_KEYS = new Set(['client_secret', 'password', 'secret', 'api_key', 'x_api_key', 'apikey', 'private_key', 'privatekey', 'code_verifier']);
const TOKEN_KEY_SET = new Set(['access_token', 'id_token', 'refresh_token', 'subject_token', 'actor_token', 'assertion', 'client_assertion', 'authorization', 'proxy_authorization', 'cookie', 'set_cookie', 'dpop', 'token', 'device_code', 'auth_req_id']);
export { WRITE_ONLY_KEYS, TOKEN_KEY_SET };

export const FORMAT = 'recording/1';
export const RECORDED_KID = 'recorded';
export const BAD_SIGNATURE = Buffer.from('recorded-not-valid').toString('base64url');
export const ALLOW_CLAIMS = Object.freeze(['iss', 'aud', 'scope', 'scp', 'act', 'may_act', 'client_id', 'azp', 'sub', 'exp', 'iat', 'nbf', 'auth_time', 'amr', 'acr', 'cnf', 'authorization_details', 'token_type']);
// Also kept: the claims the Tokens view explains and binds (shared/agent-run/tokenChain.js glossary and bindings), with placeholder values.
export const VIEW_CLAIMS = Object.freeze(['jti', 'ath', 'htm', 'htu', 'sid', 'nonce']);
const RECURSE_CLAIMS = new Set(['act', 'may_act']);
const TIME_CLAIMS = new Set(['exp', 'iat', 'nbf', 'auth_time']);
export const DEFAULT_CAST = Object.freeze([{ name: 'Alex Morgan', email: 'alex.morgan@example.com' }]);
export const AUTH_PLACEHOLDER = 'auth.pingone.example';
export const GATEWAY_PLACEHOLDER = 'gateway.example';
// Hosts that are always Real: PingOne and Ping Identity domains. A lab adds its own (gateway, MCP, API hosts) with realHosts.
const REAL_HOST_PATTERNS = [/(^|\.)pingone\.(com|eu|ca|asia|com\.au|sg)$/i, /(^|\.)pingidentity\.(com|cloud|eu)$/i, /(^|\.)ping-eng\.com$/i, /(^|\.)ping-devops\.com$/i, /(^|\.)procyon\.ai$/i];

// Starts only where a run of token characters starts, so a long run (eyJeyJ...) is read once, not once per position.
const JWT_IN_TEXT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const JWT_WHOLE = /^eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const PLACEHOLDER_UUID = /^00000000-0000-4000-8000-\d{12}$/;
const UUID_ONE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const UUID_WHOLE = new RegExp(`^${UUID_ONE.source}$`, 'i');
const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;
// Emails and hosts are found word by word (linear): the text is split on characters outside [A-Za-z0-9.@%+_-], and each word, its edges
// trimmed, is tested with anchored patterns. A word over 253 characters (the longest host name) that holds a . or an @ cannot be judged.
const WORD = /[A-Za-z0-9.@%+_-]+/g;
const MAX_WORD = 253;
const EMAIL_ONE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+$/;
const HOST_ONE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const EDGE = new Set(['.', '_', '%', '+', '-', '@']);
const trimEdges = (w) => { let a = 0; let b = w.length; while (a < b && EDGE.has(w[a])) a += 1; while (b > a && EDGE.has(w[b - 1])) b -= 1; return [a, b]; };
const tooLongWord = (core) => core.length > MAX_WORD && (core.includes('.') || core.includes('@'));
// Host candidates inside a word: the word split on @ _ % +, edges trimmed.
const hostsIn = (core) => core.split(/[@_%+]/).map((p) => { const [a, b] = trimEdges(p); return p.slice(a, b); }).filter((p) => p.includes('.') && HOST_ONE.test(p));
// Size caps: one string over 32 KB is not scanned (a leak in a recording, dropped from a raw run); a raw run over 256 KB is not recorded.
export const MAX_STRING = 32 * 1024;
export const MAX_RUN_BYTES = 256 * 1024;
const omitted = (n) => `[omitted: ${Math.ceil(n / 1024)} KB of text]`;
const looksJson = (t) => (t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'));const B64_BLOB = /[A-Za-z0-9+/_-]{24,}={0,2}/g;
const SAFE_IP = (ip) => ip === '127.0.0.1' || ip === '0.0.0.0' || ip.startsWith('192.0.2.');
// Keys whose string value is a person's name, or a session or device identifier (compared lower case, - and camelCase folded to _).
// Bare `name` is not here: an MCP tool, a header or a product has a name too. It is a person's name only inside an identity context (IDENTITY_KEYS).
const NAME_KEYS = new Set(['given_name', 'family_name', 'preferred_username', 'username', 'user_name', 'display_name', 'full_name', 'nickname', 'first_name', 'last_name',
  'user', 'customer', 'passenger', 'traveller', 'traveler', 'holder', 'account_holder']);
// Objects that describe a person: their `name` is a person's name (token claims count as one too).
const IDENTITY_KEYS = new Set(['user', 'users', 'customer', 'customers', 'profile', 'person', 'people', 'passenger', 'passengers', 'traveller', 'traveler', 'travellers', 'travelers',
  'holder', 'account_holder', 'owner', 'member', 'members', 'contact', 'contacts', 'userinfo', 'user_info', 'identity', 'me', 'employee', 'patient', 'customer_profile']);
// When a bare `name` is a person's name (owner of the rule: round 4 review B2):
//   1. inside a person object (IDENTITY_KEYS) or token claims;
//   2. in an object that also has a person field (PERSON_SIBLINGS: sub, email, user_id, username, given_name, ...);
//   3. in an object with an `id`, or under tool-call arguments (ARG_KEYS), when the value looks like a person's name (2-4 capitalised words).
// Otherwise it is a thing's name (an MCP tool, a header, a fare) and stays. Also person names: *_name under a person prefix (customer_name,
// passenger_name, ...) and the parts of a PingOne name object (name.formatted, name.given, name.family).
const PERSON_PREFIX = new Set([...IDENTITY_KEYS, 'cardholder', 'card_holder', 'guest', 'buyer', 'recipient', 'beneficiary', 'payee', 'payer']);
const PNAME_PARTS = new Set(['formatted', 'given', 'family', 'middle', 'given_name', 'family_name', 'middle_name']);
const PERSON_SIBLINGS = new Set(['sub', 'email', 'email_address', 'user_id', 'userid', 'username', 'preferred_username', 'given_name', 'family_name', 'phone', 'phone_number']);
const ARG_KEYS = new Set(['arguments', 'args', 'input', 'tool_input']);
const LOOKS_PERSON = /^\p{Lu}\p{Ll}+(?:[ '\u2019-]\p{Lu}\p{Ll}+){1,3}$/u;
const personKey = (k, ctx) => NAME_KEYS.has(k) || (k.endsWith('_name') && PERSON_PREFIX.has(k.slice(0, -5))) || (k === 'name' && ctx === true) || (ctx === 'pname' && PNAME_PARTS.has(k));
// The context an object gives its fields: true (its `name` is a person's), 'pname' (it is a name object), or false.
function childCtx(obj, key, ctx) {
  const k = norm(key);
  if (k === 'name') return 'pname';
  if (IDENTITY_KEYS.has(k) || (ctx === true && key === '')) return true;
  if (typeof obj.name === 'string') {
    const ks = Object.keys(obj).map(norm);
    if (ks.some((x) => PERSON_SIBLINGS.has(x))) return true;
    if ((ks.includes('id') || ARG_KEYS.has(k)) && LOOKS_PERSON.test(obj.name.trim())) return true;
  }
  return false;
}
// Keys whose string value is an identifier: every non-placeholder value gets a stable placeholder UUID (one per value, in text too).
const ID_KEYS = new Set(['sub', 'client_id', 'azp', 'user_id', 'userid', 'uid']);
// A Node rawHeaders-style flat array: name, value, name, value.
// Also a flat string array under any headers key (headers: ['x-api-key', '...']).
const RAW_HEADER_KEYS = new Set(['raw_headers', 'raw_trailers', 'headers', 'request_headers', 'response_headers', 'trailers']);
// A pair: HAR { name, value }, Postman { key, value }, either with `val`, or a split credential { type: 'Bearer', value }. The value is judged by
// the name (as if it were the key); the name field itself is a header or field name, never a secret.
const PAIR_TYPES = /^(bearer|basic|dpop|apikey|api_key|token|oauth2|digest)$/i;
const pairOf = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const vf = Object.hasOwn(v, 'value') ? 'value' : Object.hasOwn(v, 'val') ? 'val' : null;
  if (!vf) return null;
  if (typeof v.name === 'string') return { nf: 'name', vf, as: v.name };
  if (typeof v.key === 'string') return { nf: 'key', vf, as: v.key };
  if (typeof v.type === 'string' && PAIR_TYPES.test(v.type)) return { nf: 'type', vf, as: 'bearer_token' };
  return null;
};
// Key names that hold a credential (the run-observability masker's key rule), beyond hop-detail's WRITE_ONLY and TOKEN_KEYS.
// access/agent/subscription keys: the Privilege agent key (X-Agent-Access-Key, accessKey, agentKey) and an APIM gateway key (Ocp-Apim-Subscription-Key).
const SECRET_KEY = /(secret|token|password|passwd|authorization|api[-_]?key|private[-_]?key|access[-_]?key|agent[-_]?key|subscription[-_]?key|credential|cookie|assertion|code_verifier|session[-_]?id|jsessionid|phpsessid)/i;
const NOT_SECRET_KEYS = new Set(['token_endpoint', 'token_endpoint_auth_method', 'authorization_details', 'authorization_endpoint']);
// Shown by key AND value (the Tokens view, the model-gateway labs need them): a *token_type that is a token-type URN or Bearer / DPoP / N_A,
// and a token count (*_tokens, tokens, token_count) that holds only numbers. Anything else under those keys is a secret like any token field.
const TOKEN_TYPE_KEY = /(^|_)token_type$/;
const TOKEN_TYPE_VALUE = /^(?:urn:ietf:params:oauth:token-type:\w+|Bearer|DPoP|N_A)$/i;
const COUNT_KEY = /(^|_)tokens(_|$)|^token_count$/;
const allNumbers = (v, d = 0) => typeof v === 'number' || (d < 4 && v != null && typeof v === 'object' && Object.values(v).every((x) => allNumbers(x, d + 1)));
const shownValue = (k, v) => (TOKEN_TYPE_KEY.test(k) && (v == null || (typeof v === 'string' && TOKEN_TYPE_VALUE.test(v)))) || (COUNT_KEY.test(k) && allNumbers(v));
const PLACEHOLDERS = new Set(['', '[redacted]', '[write-only]', '[redacted-jwt]', '[not kept]']);
const SESSION_KEYS = new Set(['sid', 'session', 'session_id', 'sessionid', 'x_session_id', 'session_token_id', 'device_id', 'device_name', 'deviceid', 'device']);
// Time fields of a hop: epoch ms numbers or ISO strings, stored relative to the run's start.
const TIME_KEYS = new Set(['at', 't', 'ts', 'time', 'timestamp', 'started_at', 'ended_at', 'start', 'end', 'sent_at', 'received_at']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const norm = (k) => String(k).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/-/g, '_');

// Credentials in free text. The same patterns as the run-observability masker (shared/run-observability/runObservability.js MASK_RULES,
// credential rules; recordings.test.mjs R3 feeds each of its samples to both), plus x-goog-api-key and Google API keys. Each rule's replacement
// leaves an already-scrubbed value alone, so findLeaks can ask "would scrubbing change this?" and the answer is the leak.
const CRED_WORDS = '(?:token|expired|invalid|missing|required|authentication|authorization|authenticate|credentials?|scheme|realm|failed|error|denied|refused)';
// Quoted values are bounded (2 KB) so an unterminated quote is not read to the end of the text at every match; an unterminated one falls back to its first word.
const VALUE = '\\[(?:redacted|redacted-jwt|write-only)\\]|"(?:[^"\\\\]|\\\\.){0,2048}"|\'(?:[^\'\\\\]|\\\\.){0,2048}\'|["\']?[^\\s,;&"\'}\\]]+';
const SEP = '(["\')\\]]*\\s*[:=]\\s*)';
// One word list for secret-named keys (secretKey) and secret-named values in text (STRONG).
const SECRET_WORDS = ['client_secret', 'client_assertion', 'secret_key', 'private_key', 'api_key', 'password', 'passwd', 'passphrase', 'passcode', 'pwd', 'secret', 'assertion',
  'code_verifier', 'session_id', 'sessionid', 'jsessionid', 'phpsessid', 'x_amz_security_token', 'x_goog_api_key', 'access_key', 'agent_key', 'subscription_key', 'access_token', 'refresh_token', 'id_token', 'subject_token',
  'actor_token', 'auth_token', 'bearer_token', 'csrf_token', 'mfa_code', 'otp_code', 'otp', 'totp', 'pin'];
const STRONG = `(?:${SECRET_WORDS.map((w) => w.replace(/_/g, '[_-]?')).join('|')}|connect\\.sid)`;
// A key is secret when, with _ and - removed, it holds a long word (passWord -> pass_word -> password), or when one of its _ segments is a short word
// (pwd, otp, pin: whole segments only, so spinner and opinion are not secrets).
const compact = (k) => k.replace(/[_-]/g, '');
const SECRET_LONG = SECRET_WORDS.map(compact).filter((w) => w.length >= 6);
// key and signature (x_amz_signature, ...) are secret as a key segment only, never as a word in text: "key": "x-api-key" in a JSON body is a pair.
const SECRET_SHORT = new Set([...SECRET_WORDS.filter((w) => compact(w).length < 6), 'key', 'signature']);
const WEAK = '(?:token|pass|sid|session)';
const MARK = /^\u0000RT\d+\u0000$/;
const unq = (v) => String(v).replace(/^["']|["']$/g, '').trim();
const safeValue = (v) => { const t = pctDecode(unq(v)); return PLACEHOLDERS.has(t) || MARK.test(t) || /^session-\d+$/.test(t) || /^(?:Bearer|DPoP|Basic)(?:\s+(?:\[redacted(?:-jwt)?\]|\[write-only\]|\u0000RT\d+\u0000))?$/i.test(t); };
const hide = (v) => (/^["']/.test(v) ? `${v[0]}[redacted]${v[0]}` : '[redacted]');
const CRED_RULES = [
  ['a credential header', /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-amz-security-token|x-auth-token|x-csrf-token|x-goog-api-key|x-agent-access-key|x-agent-key|x-access-key|ocp-apim-subscription-key)(["']?\s*[:=]\s*["']?)([^\r\n"']*)/gi, (m, n, sep, v) => (safeValue(v) ? m : `${n}${sep}[redacted]`)],
  ['a bearer token', new RegExp(`\\b(Bearer|DPoP|ApiKey)\\s+(?!${CRED_WORDS}\\b)[A-Za-z0-9._~+/=-]{6,}`, 'gi'), '$1 [redacted]'],
  ['basic credentials', new RegExp(`\\bBasic\\s+(?!${CRED_WORDS}\\b)[A-Za-z0-9+/]{8,}={0,2}(?![A-Za-z0-9+/=])`, 'gi'), 'Basic [write-only]'],
  ['an API key', /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g, '[redacted]'],
  ['an API key', /\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]'],
  ['an API key', /\bxox[abprs]-[A-Za-z0-9-]{8,}/g, '[redacted]'],
  ['an API key', /\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  ['an API key', /\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
  ['an API key', /\bAIza[0-9A-Za-z_-]{30,}/g, '[redacted]'],
  ['a secret-named value', new RegExp(`(["']?)(?<![A-Za-z0-9])(${STRONG})(?![A-Za-z0-9])${SEP}(${VALUE})`, 'gi'), (m, q, n, sep, v) => (safeValue(v) ? m : `${q}${n}${sep}${hide(v)}`)],
  ['a secret-named value', new RegExp(`(["']?)(?<![A-Za-z0-9])(${WEAK})(?![A-Za-z0-9])${SEP}(${VALUE})`, 'gi'), (m, q, n, sep, v) => (safeValue(v) ? m : `${q}${n}${sep}${hide(v)}`)],
  ['a secret query parameter', /([?&;](?:key|sig|signature|x-amz-signature|x-goog-signature|x-amz-credential)=)([^&#\s"']+)/gi, (m, pfx, v) => (safeValue(v) ? m : `${pfx}[redacted]`)],
  ['a secret-named value', /("(?:token|pass|sid|session)"\s*:\s*)("(?:[^"\\]|\\.){0,2048}")/gi, (m, pfx, v) => (safeValue(v) ? m : `${pfx}"[redacted]"`)],
];
const scrubCreds = (s) => CRED_RULES.reduce((out, [, re, r]) => out.replace(re, r), s);
// Percent-encoded runs (login_hint=dana%40corp.example): decoded, scrubbed and re-encoded; scanned decoded too.
// One pass over runs of URL characters (linear: a quantified %XX pattern backtracks quadratically on long text); only runs holding a %XX count.
const PCT_RUN = /[A-Za-z0-9._~!*'()+%-]+/g;
const PCT = /%[0-9A-Fa-f]{2}/;
// Decoded until it stops changing (at most 5 rounds): %252540 is an @ encoded three times.
const pctDecode = (m) => {
  let out = m;
  for (let i = 0; i < 5 && PCT.test(out); i += 1) {
    let next;
    try { next = decodeURIComponent(out); } catch { break; }
    if (next === out) break;
    out = next;
  }
  return out;
};
// Base64 blobs that decode to UTF-8 text (any script, no control characters) are scanned too.
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const blobText = (blob) => { try { const t = UTF8.decode(Buffer.from(blob.replace(/-/g, '+').replace(/_/g, '/'), 'base64')); return /^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f�]{8,}$/u.test(t) ? t : ''; } catch { return ''; } };
const secretKey = (k) => WRITE_ONLY_KEYS.has(k) || TOKEN_KEY_SET.has(k) || (!NOT_SECRET_KEYS.has(k)
  && (SECRET_KEY.test(k) || SECRET_LONG.some((w) => compact(k).includes(w)) || k.split('_').some((seg) => SECRET_SHORT.has(seg))));

/** True when a lab lists at least one Real host of its own. Without one, a recording could keep the lab's gateway or API host. */
export const hasRealHosts = (hosts) => Array.isArray(hosts) && hosts.some((h) => String(h).trim());
export const NO_REAL_HOSTS = 'realHosts is empty: list the hosts this lab calls in Real (its gateway and API hosts) in recordings.config.json';

// A hop time the scrubber rebased to the run's start. In a JSON body it is written as its number; elsewhere settle() writes the number and
// lists its JSON pointer in recording.relTimes, so replay shifts exactly those (never a small offset or epoch seconds it left alone).
class RelTime { constructor(ms) { this.ms = ms; } toJSON() { return this.ms; } }
// A JSON-string body, walked: settle() writes it back as a string and lists its times as <pointer to the string>#<pointer inside it>.
class JsonText { constructor(v) { this.v = v; } toJSON() { return JSON.stringify(this.v); } }
const ptrKey = (k) => String(k).replace(/~/g, '~0').replace(/\//g, '~1');
export { ptrKey };

export class ScrubError extends Error {
  constructor(message) { super(message); this.name = 'ScrubError'; }
}

export const isPlaceholderUuid = (s) => PLACEHOLDER_UUID.test(s);
const b64json = (seg) => { try { const v = JSON.parse(Buffer.from(seg, 'base64url').toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** Decode a JWT's header and payload (no verification), or null. */
export function decodeJwt(token) {
  const [h, p, s] = String(token).split('.');
  const header = b64json(h || '');
  const payload = b64json(p || '');
  return header && payload ? { header, payload, signature: s || '' } : null;
}

/** A token this scrubber issued: kid "recorded" and the invalid signature. */
export function isReissued(token) {
  const d = decodeJwt(token);
  return Boolean(d && d.header.kid === RECORDED_KID && d.signature === BAD_SIGNATURE);
}

export function encodeJwt(header, payload) {
  return `${enc(header)}.${enc(payload)}.${BAD_SIGNATURE}`;
}

const castOf = (opts) => (Array.isArray(opts.cast) && opts.cast.length ? opts.cast : DEFAULT_CAST);
const castEmails = (cast) => new Set(cast.map((c) => String(c.email).toLowerCase()));
const isCastEmail = (email, set) => {
  const e = email.toLowerCase();
  if (set.has(e)) return true;
  const m = /^([^+@]+)\+\d+(@.+)$/.exec(e); // an extra fake for the same persona: emma.hartley+2@pingair.example
  return Boolean(m && set.has(`${m[1]}${m[2]}`));
};
const hostIsReal = (host, realHosts = []) => {
  const h = String(host).toLowerCase();
  if (h === AUTH_PLACEHOLDER || h.endsWith('.example') || h.endsWith('.invalid') || h === 'localhost') return false;
  return REAL_HOST_PATTERNS.some((re) => re.test(h)) || realHosts.some((r) => { const x = String(r).toLowerCase(); return h === x || h.endsWith(`.${x}`); });
};

/** One stable fake per real value, for the whole run. */
function makeFaker(opts) {
  const cast = castOf(opts);
  const maps = { uuid: new Map(), email: new Map(), name: new Map(), host: new Map(), ip: new Map(), session: new Map() };
  const next = (m, make) => (v) => { if (!m.has(v)) m.set(v, make(m.size + 1)); return m.get(v); };
  const persona = (n) => cast[(n - 1) % cast.length];
  const emailFake = (n) => {
    const c = persona(n);
    if (n <= cast.length) return c.email;
    const [local, domain] = String(c.email).split('@');
    return `${local}+${Math.ceil(n / cast.length)}@${domain}`;
  };
  let gateways = 0;
  const f = {
    uuid: next(maps.uuid, (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`),
    email: next(maps.email, emailFake),
    name: next(maps.name, (n) => persona(n).name),
    ip: next(maps.ip, (n) => `192.0.2.${n}`),
    session: next(maps.session, (n) => `session-${n}`),
    host: (h) => {
      const k = h.toLowerCase();
      if (!maps.host.has(k)) maps.host.set(k, REAL_HOST_PATTERNS.some((re) => re.test(k)) ? AUTH_PLACEHOLDER : (gateways += 1) === 1 ? GATEWAY_PLACEHOLDER : `gateway-${gateways}.example`);
      return maps.host.get(k);
    },
    maps,
  };
  return f;
}

// Collect the person names a run holds (name keys and name claims, also inside tokens), so they are replaced in free text too.
// Also collect the non-UUID identifiers under id keys (sub "cmuir", client_id "ai-demo-client") for the same reason.
function collectNames(value, out, key = '', depth = 0, ids = new Set(), ctx = false) {
  if (depth > 40 || value == null) return;
  if (typeof value === 'string') {
    const k = norm(key);
    if (personKey(k, ctx) && value.trim() && !value.includes('@')) out.add(value.trim());
    if (ID_KEYS.has(k) && value.trim().length >= 3 && !UUID_ONE.test(value) && !PLACEHOLDER_UUID.test(value)) ids.add(value.trim());
    for (const t of value.match(JWT_IN_TEXT) || []) { const d = decodeJwt(t); if (d) collectNames(d.payload, out, '', depth + 1, ids, true); }
    const s = value.trim();
    if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) { try { collectNames(JSON.parse(s), out, key, depth + 1, ids, ctx); } catch { /* text */ } }
    return;
  }
  if (Array.isArray(value)) { for (const v of value) { if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string') collectNames(v[1], out, v[0], depth + 1, ids); else collectNames(v, out, v && typeof v === 'object' ? key : '', depth + 1, ids, ctx); } return; }
  if (typeof value === 'object') { const inner = childCtx(value, key, ctx); for (const [k, v] of Object.entries(value)) collectNames(v, out, k, depth + 1, ids, inner); }
}

// Find (or swap) many literal strings in one pass per text, each bounded by characters outside `boundary` (linear in the text, whatever
// the number of strings): candidates are looked up by the word they start with, longest first. findWords(list) -> (text) => true if any is present;
// swapWords([[real, fake]]) -> (text) => text with each swapped.
function indexWords(pairs, word) {
  const first = new RegExp(`^${word.source}`);
  const byFirst = new Map();
  const odd = [];
  for (const p of pairs) { const m = first.exec(p[0]); if (!m) { odd.push(p); continue; } if (!byFirst.has(m[0])) byFirst.set(m[0], []); byFirst.get(m[0]).push(p); }
  for (const l of byFirst.values()) l.sort((a, b) => b[0].length - a[0].length);
  return { byFirst, odd };
}
function swapWords(pairs, word, boundary) {
  const { byFirst, odd } = indexWords(pairs, word);
  const wordG = new RegExp(word.source, 'g');
  return (s) => {
    let out = '';
    let last = 0;
    if (byFirst.size) {
      wordG.lastIndex = 0;
      let m;
      while ((m = wordG.exec(s))) {
        const list = byFirst.get(m[0]);
        if (!list) continue;
        const hit = list.find(([real]) => s.startsWith(real, m.index) && !boundary.test(s[m.index + real.length] || ''));
        if (!hit) continue;
        out += s.slice(last, m.index) + (typeof hit[1] === 'function' ? hit[1](hit[0]) : hit[1]);
        last = m.index + hit[0].length;
        wordG.lastIndex = last;
      }
    }
    out += s.slice(last);
    // A string that does not start with a word character (rare): one bounded pattern each.
    for (const [real, f] of odd) out = out.replace(new RegExp(`(?<!${boundary.source})${escapeRe(real)}(?!${boundary.source})`, 'g'), () => (typeof f === 'function' ? f(real) : f));
    return out;
  };
}
function findWords(list, word, boundary) {
  if (!list.length) return () => false;
  const swap = swapWords(list.map((n) => [n, '\u0000']), word, boundary);
  return (s) => swap(s) !== s;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- The allowlist (owner decision 2026-12-07: a recording shows the SHAPE of a Real run, not its raw values) ----------
// Every field is judged by its key and a fixed rule; what no rule allows takes the made-up (Mock) run's value at the same place, when the lab
// passes one (opts.mock), else a placeholder. The table, with the view that renders each kept field, is in the spec ("Scrub model: allowlist").
export const NOT_KEPT = '[not kept]';
export const REPLY_PLACEHOLDER = 'The agent answered here in the Real run. Its words are not kept in a recording.';
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const VERDICT_SET = new Set(['ok', 'deny', 'held', 'obligation', 'skip', 'error']);
const STAGE_SET = new Set(['pass', 'fail', 'skip']);
const JWT_ALG = /^(?:none|[HRPE]S(?:256|384|512)|EdDSA)$/;
const JWT_TYP = /^(?:JWT|JWS|at\+jwt|dpop\+jwt|id_token\+jwt|oauth-authz-req\+jwt|txn\+jwt|secevent\+jwt|logout\+jwt)$/i;
const digits = (s) => (s.match(/\d/g) || []).length;
// An object key or a kv key: an identifier, at most 4 digits, never a UUID, an email, a token or a long blob.
const keyOk = (k) => typeof k === 'string' && k.length <= 64 && /^[A-Za-z_$@][A-Za-z0-9_.:$@#+-]*$/.test(k) && digits(k) <= 4 && !UUID_ONE.test(k) && !k.includes('eyJ') && !(k.includes('@') && k.includes('.'));
// A header name: letters, digits and hyphens, words joined by hyphens (X-Agent-Access-Key, Content-Type), at most 2 digits.
const headerName = (k) => typeof k === 'string' && k.length <= 64 && /^[A-Za-z]+(?:-[A-Za-z0-9]+)*$/.test(k) && digits(k) <= 2;
// A tool name: snake_case with at least one underscore (book_airline_flight), or one the run or the Mock run names as a tool.
const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const FORM = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}=[^&\s]*(?:&[A-Za-z_][A-Za-z0-9_.-]{0,63}=[^&\s]*)+$/;
// ---------- Fixed lists (round 6: no open shape rule keeps a value; a value is kept when a fixed list or the Mock run vouches for it) ----------
const lower = (xs) => new Set(xs.map((x) => x.toLowerCase()));
const OUTCOMES = new Set(['PERMIT', 'DENY', 'ALLOW', 'INDETERMINATE', 'NOT_APPLICABLE', 'CONSTRAINED', 'HOLD', 'HELD', 'HITL_HOLD', 'STEP_UP', 'OBLIGATION', 'ERROR', 'REFUSED', 'PENDING', 'APPROVED', 'DENIED', 'NOMATCH', 'HANDOFF']);
const STATUS_WORDS = lower(['ok', 'error', 'success', 'failed', 'failure', 'pending', 'pending_approval', 'approved', 'denied', 'held', 'waiting', 'completed', 'complete', 'running', 'active', 'inactive', 'expired', 'revoked', 'cancelled', 'canceled', 'accepted', 'rejected', 'created', 'granted', 'refused', 'blocked', 'allowed', 'timeout', 'unknown', 'done', ...OUTCOMES]);
const OAUTH_ERRORS = new Set(['invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope', 'access_denied', 'unsupported_response_type', 'server_error', 'temporarily_unavailable', 'invalid_token', 'insufficient_scope', 'invalid_dpop_proof', 'use_dpop_nonce', 'authorization_pending', 'slow_down', 'expired_token', 'interaction_required', 'login_required', 'consent_required', 'invalid_target', 'insufficient_user_authentication', 'invalid_authorization_details', 'unauthorized', 'forbidden', 'not_found', 'policy_denied', 'rate_limited', 'too_many_requests', 'step_up_required', 'pending_approval']);
const CONTENT_TYPES = new Set(['text', 'image', 'audio', 'resource', 'resource_link', 'json', 'object', 'string', 'number', 'boolean', 'array', 'tool_use', 'tool_result', 'message']);
const MIMES = new Set(['application/json', 'application/x-www-form-urlencoded', 'text/plain', 'text/html', 'text/event-stream', 'application/jwt', 'application/problem+json', 'application/octet-stream', 'application/xml', 'application/dpop+jwt', '*/*']);
const mimeOk = (v) => { const [base, ...rest] = v.split(';').map((x) => x.trim()); return MIMES.has(base.toLowerCase()) && rest.every((r) => /^charset=utf-8$/i.test(r)); };
const AMR = new Set(['face', 'fpt', 'geo', 'hwk', 'iris', 'kba', 'mca', 'mfa', 'otp', 'pin', 'pop', 'pwd', 'rba', 'retina', 'sc', 'sms', 'swk', 'tel', 'user', 'vbm', 'wia']);
const JSONRPC_METHODS = new Set(['initialize', 'ping', 'tools/list', 'tools/call', 'resources/list', 'resources/read', 'resources/templates/list', 'prompts/list', 'prompts/get', 'completion/complete', 'logging/setLevel', 'sampling/createMessage', 'elicitation/create', 'roots/list', 'notifications/initialized', 'notifications/cancelled', 'notifications/progress', 'message/send', 'message/stream', 'tasks/get']);
const GRANTS = new Set(['authorization_code', 'client_credentials', 'refresh_token', 'password', 'implicit', 'device_code', 'urn:ietf:params:oauth:grant-type:token-exchange', 'urn:ietf:params:oauth:grant-type:jwt-bearer', 'urn:ietf:params:oauth:grant-type:device_code', 'urn:ietf:params:oauth:grant-type:saml2-bearer', 'urn:openid:params:grant-type:ciba']);
const TOKEN_TYPES = new Set(['urn:ietf:params:oauth:token-type:access_token', 'urn:ietf:params:oauth:token-type:refresh_token', 'urn:ietf:params:oauth:token-type:id_token', 'urn:ietf:params:oauth:token-type:jwt', 'urn:ietf:params:oauth:token-type:saml1', 'urn:ietf:params:oauth:token-type:saml2', 'urn:ietf:params:oauth:token-type:id-jag', 'bearer', 'dpop', 'n_a']);
const FIXED_SCOPES = new Set(['openid', 'profile', 'email', 'address', 'phone', 'offline_access']);
// URL path words kept without a Mock run (spec 2a): OAuth, OIDC, MCP, A2A and gateway routes.
export const ROUTE_WORDS = Object.freeze(['as', 'authorize', 'token', 'introspect', 'revoke', 'userinfo', 'jwks', 'jwks.json', 'par', 'ciba', 'bc-authorize', 'device_authorization', 'device',
  '.well-known', 'openid-configuration', 'oauth-authorization-server', 'oauth-protected-resource', 'agent-card.json', 'agent.json', 'mcp', 'sse', 'messages', 'message', 'api', 'v1', 'v2', 'v3',
  'oauth', 'oauth2', 'connect', 'decision', 'decisions', 'evaluate', 'health', 'tools', 'call', 'signin', 'sign-in', 'login', 'logout', 'callback', 'cb', 'consent', 'approve', 'approvals',
  'hitl', 'privilege', 'gateway', 'agents', 'agent', 'a2a', 'environments', 'users', 'applications', 'policies', 'sessions', 'flows', 'chat', 'completions', 'responses', 'models', 'invoke']);
const ROUTE_SET = new Set(ROUTE_WORDS);
// Hop kinds and actors known without a Mock run: the hop catalog's kinds (shared/hop-detail/hop-catalog.json; a test checks this copy covers it)
// and the evidence lanes' actors (shared/evidence/lanes.js ACTORS).
export const CATALOG_KINDS = Object.freeze(['sign-in', 'consent', 'actor-token', 'token-exchange', 'a2a-exchange-1', 'a2a-exchange-2', 'gateway-check', 'authorize-decision', 'tool-dispatched',
  'tool-held', 'tool-refused', 'a2a-mismatch-probe', 'a2a-protocol-bearer', 'a2a-agent-card', 'a2a-protocol-message', 'ciba-authorize', 'ciba-poll', 'hitl-receipt', 'sim-rar-armed',
  'intent-binding-verified', 'exchange-skipped', 'privilege-gateway-leg', 'credential-swap', 'enterprise-managed-mode', 'id-jag-issued', 'id-jag-redeemed', 'verified-trust-issuance',
  'personal-agent-lookup', 'guided', 'live-discovery', 'live-actor-token', 'pingcli-run-request', 'pingcli-spawn', 'pingcli-auth-login', 'pingcli-management-api', 'website', 'prompt',
  'agent-receive', 'tools-list-challenge', 'tools-list', 'llm-plan', 'tools-call-challenge', 'api-call', 'agent-reply', 'step-up', 'vault-key-inject', 'api-key-swap', 'database-query',
  'door-picked', 'discover', 'policy-check', 'tool-call', 'verdict', 'poppy-discovery', 'par', 'redirect-sign-in', 'code-exchange', 'poppy-session-call']);
const KIND_SET = new Set(CATALOG_KINDS);
const ACTOR_SET = new Set(['browser', 'page', 'agent', 'bff', 'idp', 'gateway', 'authorize', 'mcp', 'a2a', 'hitl', 'privilege', 'registry', 'credentials', 'lab', 'pingcli', 'llm', 'api', 'database']);
// Value rules by key: a fixed list each.
const VALUE_RULES = {
  verdict: (v) => VERDICT_SET.has(v),
  result: (v) => STAGE_SET.has(v) || VERDICT_SET.has(v),
  jsonrpc: (v) => v === '2.0',
  grant_type: (v) => GRANTS.has(v),
  decision: (v) => OUTCOMES.has(v.toUpperCase()),
  outcome: (v) => OUTCOMES.has(v.toUpperCase()),
  status: (v) => STATUS_WORDS.has(v.toLowerCase()),
  error: (v) => OAUTH_ERRORS.has(v),
  type: (v) => CONTENT_TYPES.has(v),
  content_type: mimeOk,
  accept: mimeOk,
  amr: (v) => AMR.has(v),
  alg: (v) => JWT_ALG.test(v),
  typ: (v) => JWT_TYP.test(v),
  htm: (v) => HTTP_METHODS.has(v),
  method: (v) => HTTP_METHODS.has(v) || JSONRPC_METHODS.has(v),
  token_type: (v) => TOKEN_TYPES.has(v.toLowerCase()),
};
const tokenTypeOk = (k, v) => (TOKEN_TYPE_KEY.test(k) || k === 'token_type') && TOKEN_TYPES.has(v.toLowerCase());
const TOOL_KEYS = new Set(['tool', 'tool_name', 'name', 'action', 'actions', 'function']);
const SCOPE_KEYS = new Set(['scope', 'scp', 'scopes']);
const URL_KEYS = new Set(['url', 'uri', 'href', 'iss', 'aud', 'audience', 'resource', 'htu', 'location', 'locations', 'redirect_uri', 'endpoint', 'issuer']);
const urlKey = (k) => URL_KEYS.has(k) || /_(?:uri|url|endpoint)$/.test(k);
const ALLOW_ID_KEYS = new Set([...ID_KEYS, 'subject']);
// Numbers: each key has a range; any other number is the Mock value or 0.
const COUNT_LIKE = new Set(['expires_in', 'refresh_expires_in', 'retry_after', 'max_age', 'interval']);
const numberOk = (k, v) => {
  if (!Number.isFinite(v)) return false;
  if (k === 'n' || k === 'answers') return Number.isInteger(v) && v >= 0 && v <= 999;
  if (k === 'status' || k === 'status_code' || k === 'code') return Number.isInteger(v) && v >= 100 && v <= 599;
  if (COUNT_KEY.test(k) || COUNT_LIKE.has(k)) return true;
  if (TIME_KEYS.has(k) || /(?:^|_)(?:ms|duration|latency|elapsed)(?:_|$)/.test(k)) return v >= 0 && v <= 1e8;
  return false;
};
// Keys kept without a Mock run: every key a rule here knows, the structure of HTTP / OAuth / JSON-RPC / MCP bodies, and common headers.
const FIXED_KEYS = new Set([...Object.keys(VALUE_RULES), ...URL_KEYS, ...ALLOW_ID_KEYS, ...TOOL_KEYS, ...SCOPE_KEYS, ...TIME_KEYS, ...SESSION_KEYS, ...COUNT_LIKE, ...ALLOW_CLAIMS,
  ...['jti', 'ath', 'htm', 'htu', 'sid', 'nonce'], ...WRITE_ONLY_KEYS, ...TOKEN_KEY_SET, ...SECRET_WORDS,
  'n', 'answers', 'status_code', 'code', 'request', 'response', 'body', 'headers', 'header', 'params', 'arguments', 'args', 'input', 'result', 'results', 'content', 'text', 'data',
  'error_description', 'message', 'id', 'is_error', 'structured_content', 'usage', 'input_tokens', 'output_tokens', 'total_tokens', 'issued_token_type', 'subject_token_type',
  'actor_token_type', 'requested_token_type', 'value', 'key', 'field', 'items', 'tools', 'description', 'reason', 'reasons', 'decision', 'context', 'constraint',
  'content_type', 'accept', 'authorization', 'traceparent', 'tracestate', 'user_agent', 'x_forwarded_for', 'dpop', 'cookie', 'set_cookie', 'x_api_key', 'x_agent_access_key',
  'ocp_apim_subscription_key', 'www_authenticate', 'cache_control', 'host', 'content_length', 'x_request_id', 'idempotency_key', 'mcp_session_id', 'mcp_protocol_version',
  'accept_encoding', 'content_encoding', 'x_correlation_id', 'proxy_authorization', 'x_amz_security_token', 'x_goog_api_key', 'login_hint', 'state', 'response_type', 'client_assertion_type',
  'code_challenge', 'code_challenge_method', 'request_uri', 'binding_message', 'auth_req_id', 'expires_at', 'cnf', 'jkt', 'act', 'may_act', 'authorization_details', 'user',
  'tokens', 'token_count', 'prompt_tokens', 'completion_tokens', 'cached_tokens', 'reasoning_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens',
  'prompt_tokens_details', 'completion_tokens_details', ...RAW_HEADER_KEYS]);
// The same keys with _ and - removed, so passWord, accessKey and X-Agent-Access-Key match their listed form.
const FIXED_COMPACT = new Set([...FIXED_KEYS].map((k) => k.replace(/[_-]/g, '')));
// A key this file knows by name (as keyAllowed matches it, without a Mock run): check-mock-text prints only these in a path.
export const isFixedKey = (k) => typeof k === 'string' && (FIXED_KEYS.has(norm(k)) || FIXED_COMPACT.has(compact(norm(k))));
// Hop fields kept as they are, by rule; text fields come from the Mock run's hop of the same kind (else the kind's words, or nothing).
const HOP_TEXT = ['label', 'title', 'narrative', 'fact', 'note', 'answered_by'];
const secretPlaceholder = (k) => (TOKEN_KEY_SET.has(k) || /token|cookie|session|assertion|sid/.test(k) ? '[redacted]' : '[write-only]');
const humanKind = (kind) => kind.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

// What the Mock run (the lab's made-up run for the same use case) vouches for: its keys, its values per key (also inside its tokens, JSON-string
// and form bodies), its tools, scope words, hop kinds and actors. A Real value equal to one of these is the Mock's made-up value, not a Real one.
function indexMock(mock) {
  const I = { keys: new Set(), vals: new Map(), tools: new Set(), scopes: new Set(), kinds: new Set(), actors: new Set() };
  if (!mock || typeof mock !== 'object') return I;
  const addVal = (k, v) => { if (!I.vals.has(k)) I.vals.set(k, new Set()); I.vals.get(k).add(v); };
  const walkM = (v, k, depth) => {
    if (depth > 40 || v == null) return;
    if (typeof v === 'number') { addVal(k, v); return; }
    if (typeof v === 'string') {
      const s = v.trim();
      if (!s || s.length > MAX_STRING) return;
      addVal(k, s);
      if (TOOL_KEYS.has(k)) I.tools.add(s);
      if (SCOPE_KEYS.has(k)) for (const w of s.split(/\s+/)) if (w) I.scopes.add(w);
      const bearer = /^(?:bearer|dpop)\s+(\S+)$/i.exec(s);
      const t = bearer ? bearer[1] : s;
      if (JWT_WHOLE.test(t)) { const d = decodeJwt(t); if (d) walkM(d.payload, '', depth + 1); return; }
      if (looksJson(s)) { try { walkM(JSON.parse(s), k, depth + 1); } catch { /* text */ } return; }
      if (FORM.test(s)) {
        for (const pair of s.split('&')) {
          const i = pair.indexOf('=');
          const n = norm(pair.slice(0, i));
          let x = pair.slice(i + 1);
          try { x = decodeURIComponent(x.replace(/\+/g, ' ')); } catch { /* as sent */ }
          I.keys.add(n);
          walkM(x, n, depth + 1);
        }
      }
      if (urlKey(k)) { try { for (const q of new URL(s, 'http://relative.invalid').searchParams.keys()) I.keys.add(norm(q)); } catch { /* not a URL */ } }
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) {
        if (Array.isArray(x) && x.length === 2 && typeof x[0] === 'string') { I.keys.add(norm(x[0])); walkM(x[1], norm(x[0]), depth + 1); } else walkM(x, k, depth + 1);
      }
      return;
    }
    if (typeof v === 'object') {
      const nf = ['name', 'key', 'k', 'header', 'field'].find((f) => typeof v[f] === 'string');
      const vf = ['value', 'val', 'v'].find((f) => Object.hasOwn(v, f));
      if (nf && vf) I.keys.add(norm(v[nf]));
      for (const [kk, x] of Object.entries(v)) { I.keys.add(norm(kk)); walkM(x, nf && vf && kk === vf ? norm(v[nf]) : norm(kk), depth + 1); }
    }
  };
  for (const h of Array.isArray(mock.hops) ? mock.hops : []) {
    if (!h || typeof h !== 'object') continue;
    if (typeof h.kind === 'string') I.kinds.add(h.kind);
    for (const f of ['from', 'to']) if (typeof h[f] === 'string') I.actors.add(h[f]);
    if (typeof h.tool === 'string') I.tools.add(h.tool);
    for (const part of ['request', 'response', 'kv', 'claimDiff']) walkM(h[part], '', 0);
  }
  walkM(mock.params, '', 0);
  if (typeof mock.outcome === 'string') addVal('outcome', mock.outcome);
  return I;
}

function allowlistRecording(raw, opts, fake, startMs, startSec, mock) {
  const M = indexMock(mock);
  // A key stays when it is an identifier that a fixed list or the Mock run knows; any other becomes key-N, field, or is dropped.
  const keyAllowed = (x) => typeof x === 'string' && keyOk(x) && (FIXED_KEYS.has(norm(x)) || FIXED_COMPACT.has(compact(norm(x))) || M.keys.has(norm(x)));
  const mockHas = (k, v) => M.vals.get(k)?.has(v) === true;
  const castStr = new Set(castOf(opts).flatMap((c) => [c.name, c.email]).filter((s) => typeof s === 'string' && s));
  const extraClaims = new Set(opts.extraClaims || []);
  const allowClaims = new Set([...ALLOW_CLAIMS, ...VIEW_CLAIMS, ...extraClaims]);
  let traces = 0;
  const traceFake = new Map();
  const at = (root, path) => { let v = root; for (const p of path) { if (v == null || typeof v !== 'object') return undefined; v = v[p]; } return v; };
  const sameType = (m, v) => m !== undefined && m !== null && typeof m === typeof v && !Array.isArray(m) && typeof m !== 'object';

  // A URL: path segments stay only when a fixed route word, or the Mock's URL under the same key has the same segment at the same place.
  const segsOf = (x) => { try { return new URL(x, 'http://relative.invalid').pathname.split('/'); } catch { return []; } };
  const url = (s, k = 'url', path = [], mh = null) => {
    const cands = [mh ? at(mh, path) : undefined, ...(M.vals.get(k) || [])].filter((x) => typeof x === 'string').map(segsOf);
    let u;
    try { u = new URL(s); } catch { if (!s.startsWith('/')) return null; try { u = new URL(s, 'http://relative.invalid'); } catch { return null; } }
    if (!/^(?:https?|wss?|urn):?$/.test(u.protocol.replace(/:$/, '')) && !/^https?:$|^wss?:$/.test(u.protocol)) return null;
    const host = u.hostname;
    const keepHost = host === 'relative.invalid' || host === 'localhost' || host.endsWith('.example') || host.endsWith('.invalid') || host === AUTH_PLACEHOLDER;
    const h = keepHost ? host : hostIsReal(host, opts.realHosts) ? fake.host(host) : fake.host(host);
    const segs = u.pathname.split('/').map((seg, i) => { const d = (() => { try { return decodeURIComponent(seg); } catch { return seg; } })(); if (seg === '' || ROUTE_SET.has(d) || cands.some((c) => c[i] === seg)) return d; return new RegExp(`^${UUID_ONE.source}$`, 'i').test(d) ? fakeId(d) : ':id'; });
    const upath = segs.join('/');
    const q = [...u.searchParams.keys()].filter((x) => keyAllowed(x)).map((x) => `${x}=[redacted]`);
    const bare = upath === '/' && /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(?:[?#]|$)/i.test(s);
    const origin = host === 'relative.invalid' ? '' : `${u.protocol}//${h}${u.port && /^\d+$/.test(u.port) ? `:${u.port}` : ''}`;
    return `${origin}${bare ? '' : upath}${q.length ? `?${[...new Set(q)].join('&')}` : ''}`;
  };
  const scopes = (v) => v.split(/\s+/).filter((w) => w && (FIXED_SCOPES.has(w) || M.scopes.has(w))).join(' ');
  const traceparent = (v) => {
    if (!traceFake.has(v)) { traces += 1; traceFake.set(v, `00-${String(traces).padStart(32, '0')}-${String(traces).padStart(16, '0')}-01`); }
    return traceFake.get(v);
  };
  const fakeId = (v) => (PLACEHOLDER_UUID.test(v) ? v : fake.uuid(UUID_ONE.test(v) ? v.toLowerCase() : v.trim()));

  // A JWT: header alg / typ, kid "recorded"; payload: allow-listed claim names only, each value by its claim rule.
  const claimValue = (k, v, depth) => {
    if (v == null || typeof v === 'boolean') return v;
    if (RECURSE_CLAIMS.has(k) && typeof v === 'object' && !Array.isArray(v)) return claimsOf(v, depth + 1);
    if (TIME_CLAIMS.has(k)) return typeof v === 'number' ? v - startSec : 0;
    if (k === 'cnf') return v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).filter((x) => ['jkt', 'x5t#S256'].includes(x)).map((x) => [x, 'recorded'])) : {};
    if (k === 'authorization_details') return Array.isArray(v) ? v.filter((d) => d && typeof d === 'object').map((d) => value(d, 'authorization_details', [], depth + 1)) : [];
    if (k === 'jti') return 'jti-recorded';
    if (k === 'ath' || k === 'nonce') return 'recorded';
    if (k === 'sid') return fake.session(String(v));
    // A lab's extraClaims: kept when the value is a flag or a value the Mock run's tokens carry under that claim.
    if (extraClaims.has(k)) { const one = (x) => typeof x === 'boolean' || mockHas(norm(k), x); return one(v) ? v : Array.isArray(v) ? v.filter(one) : NOT_KEPT; }
    return value(v, norm(k), [], depth + 1);
  };
  const claimsOf = (payload, depth = 0) => {
    const out = {};
    if (!payload || typeof payload !== 'object' || depth > 10) return out;
    for (const [k, v] of Object.entries(payload)) if (allowClaims.has(k)) out[k] = claimValue(k, v, depth);
    return out;
  };
  const reissued = new Map();
  const tok = (t) => {
    if (!reissued.has(t)) {
      const d = decodeJwt(t);
      reissued.set(t, d ? encodeJwt({ alg: JWT_ALG.test(d.header.alg) ? d.header.alg : 'none', typ: JWT_TYP.test(String(d.header.typ)) ? d.header.typ : 'JWT', kid: RECORDED_KID }, claimsOf(d.payload)) : null);
    }
    return reissued.get(t);
  };

  // One leaf or subtree. k: the normalised key; path: where it sits in the hop (for the Mock value); mh: the Mock hop (or Mock params).
  function value(v, k, path, depth = 0, mh = null) {
    if (depth > 40) return NOT_KEPT;
    // A Mock value borrowed as the fallback is judged too: a Mock UUID becomes a placeholder UUID, as a Real one would.
    const fallback = (orig) => { const m = mh ? at(mh, path) : undefined; if (!sameType(m, orig)) return typeof orig === 'number' ? 0 : NOT_KEPT; return typeof m === 'string' && UUID_WHOLE.test(m.trim()) ? fakeId(m.trim()) : m; };
    if (v == null || typeof v === 'boolean') return v;
    if (v instanceof RelTime) return v;
    // A secret-named key decides first, whatever the value's type (a key under an object, an array or a number is still a secret).
    if (SESSION_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number')) return String(v).trim() ? fake.session(String(v)) : v;
    if (secretKey(k) && !shownValue(k, v) && !SESSION_KEYS.has(k)) {
      if (typeof v === 'string' && JWT_WHOLE.test(v.trim())) return tok(v.trim()) || '[redacted-jwt]';
      const bearer = typeof v === 'string' && /^(bearer|dpop)\s+(\S+)$/i.exec(v.trim());
      if (bearer && JWT_WHOLE.test(bearer[2])) return `${bearer[1]} ${tok(bearer[2]) || '[redacted-jwt]'}`;
      if (typeof v === 'string' && v === '') return v;
      return secretPlaceholder(k);
    }
    if (typeof v === 'number') {
      if (TIME_KEYS.has(k) && v > 1e11) return new RelTime(v - startMs);
      // Epoch seconds under a time key are kept when they are within a year of the run (a time, not an identifier); replay leaves them as recorded.
      if (TIME_KEYS.has(k) && Math.abs(v - startSec) < 366 * 86400) return v;
      return numberOk(k, v) || mockHas(k, v) ? v : fallback(v);
    }
    if (Array.isArray(v)) {
      // Header lists: [name, value] tuples, or a flat name, value, name, value list under a header-ish key.
      const flat = /header|trailer/.test(k) && v.length >= 2 && v.length % 2 === 0 && v.every((x, i) => typeof x === 'string' && (i % 2 || headerName(x)));
      if (flat) return v.map((x, i) => (i % 2 ? value(x, norm(v[i - 1]), [...path, i], depth + 1, mh) : keyAllowed(x) ? x : 'field'));
      // A [name, value] tuple keeps its name only under a header-ish key, as a known header name; anywhere else the first entry is 'field'.
      const headerish = /header|trailer/.test(k);
      return v.map((x, i) => {
        if (Array.isArray(x) && x.length === 2 && typeof x[0] === 'string') return [headerish && headerName(x[0]) && keyAllowed(x[0]) ? x[0] : 'field', value(x[1], norm(x[0]), [...path, i, 1], depth + 1, mh)];
        return value(x, k, [...path, i], depth + 1, mh);
      });
    }
    if (typeof v === 'object') {
      // A pair: { name | key | k | header | field, value | val | v }: the name stays when it is a header or field name; the value is judged by it.
      const nf = ['name', 'key', 'k', 'header', 'field'].find((f) => typeof v[f] === 'string');
      const vf = ['value', 'val', 'v'].find((f) => Object.hasOwn(v, f));
      const out = {};
      let anon = 0;
      if (nf && vf) {
        for (const [kk, x] of Object.entries(v)) {
          if (kk === nf) out[kk] = keyAllowed(x) ? x : 'field';
          else if (kk === vf) out[kk] = value(x, norm(v[nf]), [...path, kk], depth + 1, mh);
          else out[keyAllowed(kk) ? kk : `field-${(anon += 1)}`] = value(x, norm(kk), [...path, kk], depth + 1, mh);
        }
        return out;
      }
      for (const [kk, x] of Object.entries(v)) out[keyAllowed(kk) ? kk : `field-${(anon += 1)}`] = value(x, norm(kk), [...path, kk], depth + 1, mh);
      return out;
    }
    if (typeof v !== 'string') return NOT_KEPT;
    const s = v.trim();
    if (!s) return v;
    // Tokens: re-issued (the Tokens view decodes them); any other credential is a placeholder.
    if (JWT_WHOLE.test(s)) return tok(s) || '[redacted-jwt]';
    const scheme = /^(Bearer|DPoP|Basic|ApiKey|SSWS|Token)\s+(\S+)$/i.exec(s);
    if (scheme) { const r = /^(bearer|dpop)$/i.test(scheme[1]) && JWT_WHOLE.test(scheme[2]) ? tok(scheme[2]) : null; return r ? `${scheme[1]} ${r}` : `${scheme[1]} ${/^basic$/i.test(scheme[1]) ? '[write-only]' : '[redacted]'}`; }
    if (s.length <= MAX_STRING && looksJson(s)) { try { return new JsonText(value(JSON.parse(s), k, path, depth + 1, null)); } catch { /* not JSON */ } }
    // A form body (grant_type=...&client_id=...): each value judged by its name, the names kept.
    if (FORM.test(s) && s.length <= MAX_STRING) {
      return s.split('&').map((pair) => {
        const i = pair.indexOf('=');
        const name = pair.slice(0, i);
        let raw2 = pair.slice(i + 1);
        try { raw2 = decodeURIComponent(raw2.replace(/\+/g, ' ')); } catch { /* keep as sent */ }
        const out = value(raw2, norm(name), [...path, name], depth + 1, null);
        const str = typeof out === 'string' ? out : String(out);
        return `${keyAllowed(name) ? name : 'field'}=${/^\[[a-z-]+\]$/.test(str) ? str : encodeURIComponent(str)}`;
      }).join('&');
    }
    // Past this point a value is judged whole: a long one never is (cut before any rule).
    if (s.length > 256) return fallback(v);
    if (castStr.has(s)) return v;
    if (k === 'traceparent') return traceparent(s);
    if (ALLOW_ID_KEYS.has(k) || UUID_WHOLE.test(s)) return fakeId(s);
    if (mockHas(k, s)) return v;
    if (VALUE_RULES[k] && VALUE_RULES[k](s)) return v;
    if (tokenTypeOk(k, s)) return v;
    if (TOOL_KEYS.has(k) && M.tools.has(s)) return v;
    if (SCOPE_KEYS.has(k)) { const w = scopes(s); if (w) return w; }
    if (urlKey(k)) { const u = url(s, k, path, mh); if (u) return u; if (k === 'aud' || k === 'audience') return fakeId(s); }
    if (TIME_KEYS.has(k) && ISO.test(s)) return `+${Date.parse(s) - startMs}ms`;
    // A request line (POST /as/token HTTP/1.1 ...): its method and path only.
    const line = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/.exec(s);
    if (line && (k === '' || k === 'request' || k === 'text' || k === 'line')) { const u = url(line[2], 'url', path, mh); return `${line[1]} ${u || '/:id'}`; }
    return fallback(v);
  }

  const mockHops = Array.isArray(mock?.hops) ? mock.hops.filter((h) => h && typeof h === 'object') : [];
  const used = new Set();
  const mockFor = (kind) => { const i = mockHops.findIndex((h, j) => !used.has(j) && h.kind === kind); if (i < 0) return null; used.add(i); return mockHops[i]; };
  const hop = (h, i) => {
    if (!h || typeof h !== 'object') return { n: i + 1, kind: 'step' };
    const kind = typeof h.kind === 'string' && (KIND_SET.has(h.kind) || M.kinds.has(h.kind)) ? h.kind : 'step';
    const mh = mockFor(kind);
    const out = { n: numberOk('n', h.n) ? h.n : i + 1, kind };
    for (const f of ['from', 'to']) { const v = h[f]; out[f] = typeof v === 'string' && (ACTOR_SET.has(v) || M.actors.has(v)) ? v : typeof mh?.[f] === 'string' ? mh[f] : 'unknown'; }
    if (VERDICT_SET.has(h.verdict)) out.verdict = h.verdict;
    if (typeof h.mock === 'boolean') out.mock = h.mock;
    if (h.basis === 'inferred') out.basis = 'inferred';
    if (numberOk('answers', h.answers)) out.answers = h.answers;
    if (typeof h.tool === 'string' && M.tools.has(h.tool)) out.tool = h.tool;
    if (typeof h.traceparent === 'string') out.traceparent = traceparent(h.traceparent);
    for (const [k, v] of Object.entries(h)) if (TIME_KEYS.has(norm(k)) && (typeof v === 'number' || (typeof v === 'string' && ISO.test(v)))) out[k] = value(v, norm(k), [k], 1);
    for (const f of HOP_TEXT) { const key = f === 'answered_by' ? 'answeredBy' : f; if (h[key] !== undefined && typeof mh?.[key] === 'string') out[key] = mh[key]; }
    if (!out.label && !out.title) out.label = humanKind(kind);
    // Topology labels each edge with hop.title: a recording always carries one (the Mock title, else the label).
    if (!out.title) out.title = out.label;
    if (h.spec !== undefined && mh?.spec && typeof mh.spec === 'object') out.spec = mh.spec;
    if (Array.isArray(h.stages)) out.stages = h.stages.filter((st) => st && typeof st === 'object').map((st, j) => {
      const ms = Array.isArray(mh?.stages) ? mh.stages[j] : null;
      const o = { name: typeof ms?.name === 'string' ? ms.name : `Stage ${j + 1}`, result: STAGE_SET.has(st.result) ? st.result : 'skip' };
      if (st.note !== undefined && typeof ms?.note === 'string') o.note = ms.note;
      return o;
    });
    if (h.decision && typeof h.decision === 'object') {
      const d = h.decision;
      out.decision = { outcome: typeof d.outcome === 'string' && (VALUE_RULES.outcome(d.outcome) || mockHas('outcome', d.outcome)) ? d.outcome : NOT_KEPT };
      if (d.by !== undefined) out.decision.by = typeof mh?.decision?.by === 'string' ? mh.decision.by : NOT_KEPT;
      if (Array.isArray(d.reasons)) out.decision.reasons = Array.isArray(mh?.decision?.reasons) ? mh.decision.reasons.filter((r) => typeof r === 'string') : [];
    }
    if (Array.isArray(h.kv)) {
      const mkv = new Map(Array.isArray(mh?.kv) ? mh.kv.filter((r) => Array.isArray(r) && r.length === 2).map(([a, b]) => [a, b]) : []);
      out.kv = h.kv.filter((r) => Array.isArray(r) && r.length === 2).map(([a, b]) => {
        const key = keyAllowed(String(a)) ? String(a) : 'field';
        return [key, value(b, norm(key), ['__kv'], 1, { __kv: mkv.get(key) })];
      });
    }
    if (h.claimDiff && typeof h.claimDiff === 'object') {
      const cd = h.claimDiff;
      out.claimDiff = {};
      for (const side of ['before', 'after']) if (cd[side] && typeof cd[side] === 'object') out.claimDiff[side] = claimsOf(cd[side]);
      if (Array.isArray(cd.changed)) out.claimDiff.changed = cd.changed.filter((c) => typeof c === 'string' && allowClaims.has(c));
    }
    for (const part of ['request', 'response']) if (h[part] !== undefined) out[part] = value(h[part], part === 'request' && typeof h[part] === 'string' ? 'request' : '', [part], 1, mh);
    return out;
  };

  const mockParams = mock?.params && typeof mock.params === 'object' ? mock.params : {};
  const params = {};
  if (raw.params && typeof raw.params === 'object') {
    for (const [k, v] of Object.entries(raw.params)) {
      if (!keyAllowed(k)) continue;
      // A param is kept only when it equals the Mock run's (so the replay match key is the Mock's) or a cast value; else a placeholder.
      params[k] = JSON.stringify(v) === JSON.stringify(mockParams[k]) || (typeof v === 'string' && castStr.has(v)) ? v : typeof v === 'number' ? 0 : NOT_KEPT;
    }
  }
  return {
    hops: (raw.hops || []).map(hop),
    params,
    reply: raw.reply == null ? null : typeof mock?.reply === 'string' && mock.reply.trim() ? mock.reply : REPLY_PLACEHOLDER,
    outcome: typeof raw.outcome === 'string' && (VALUE_RULES.outcome(raw.outcome) || raw.outcome === mock?.outcome) ? raw.outcome : null,
  };
}

/**
 * Scrub a raw Real run into a recording.
 * raw:  { useCase, params, hops, reply, outcome, startedAt (ms), labVersion, inFlight? }
 * opts: { cast: [{ name, email }], realHosts: [host], extraClaims: [claim], forbidden: [string], now: () => Date,
 *         mock: the made-up run for the same use case ({ hops, reply, params }) or (useCase, params) => that run }
 * Returns { format, useCase, params, recordedAt, labVersion, outcome, times, relTimes, hops, reply }; throws ScrubError when it cannot clean the run.
 * The allowlist does the scrubbing (allowlistRun); findLeaks then checks the result, the second layer, and refuses on anything it finds.
 */
export function scrubRun(raw, opts = {}) {
  const recording = allowlistRun(raw, opts);
  // Fail closed on names too: a real name the run held must not survive anywhere (cast names and their parts are not real).
  const names = new Set(opts.names || []);
  collectNames({ hops: raw.hops, reply: raw.reply, params: raw.params }, names, '', 0, new Set());
  const castParts = new Set(castOf(opts).flatMap((c) => (typeof c.name === 'string' ? [c.name.trim(), ...c.name.trim().split(/\s+/)] : [])));
  const survivors = [...names].filter((n) => n.length >= 3 && !castParts.has(n));
  const leaks = findLeaks(recording, { ...opts, names: survivors });
  if (leaks.length) throw new ScrubError(`capture refused: ${leaks.join('; ')}`);
  return recording;
}

/** The allowlist alone (no second-layer check): the recording scrubRun would return. Exported so tests can show what it keeps. */
export function allowlistRun(raw, opts = {}) {
  if (!raw || typeof raw !== 'object') throw new ScrubError('no run to record');
  if (raw.inFlight) throw new ScrubError('the run is still in flight: record it when it has finished');
  if (!raw.useCase) throw new ScrubError('the run has no use case');
  // The use case is the replay key a lab's code sets (UC8, sample-poppy-session): an id, never text a person typed.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(String(raw.useCase))) throw new ScrubError("capture refused: pass the lab's replay id as useCase (the key Mock uses to find this run, such as UC8 or book-flight), not a description: 1 to 48 letters, digits, dots, dashes or underscores, starting with a letter or digit");
  if (!hasRealHosts(opts.realHosts)) throw new ScrubError(`capture refused: ${NO_REAL_HOSTS}`);
  let size = 0;
  try { size = JSON.stringify({ hops: raw.hops, reply: raw.reply, params: raw.params }).length; } catch { throw new ScrubError('capture refused: the run cannot be read as JSON'); }
  if (size > MAX_RUN_BYTES) throw new ScrubError(`capture refused: the run is too large to record (${Math.ceil(size / 1024)} KB, max ${MAX_RUN_BYTES / 1024} KB)`);
  const fake = makeFaker(opts);
  const times = (raw.hops || []).flatMap((h) => Object.entries(h || {}).filter(([k, v]) => TIME_KEYS.has(norm(k)) && (typeof v === 'number' || ISO.test(String(v)))).map(([, v]) => (typeof v === 'number' ? v : Date.parse(v))));
  const startMs = Number.isFinite(raw.startedAt) ? raw.startedAt : times.length ? Math.min(...times) : Date.now();
  const startSec = Math.floor(startMs / 1000);
  let mock = null;
  try { mock = typeof opts.mock === 'function' ? opts.mock(raw.useCase, raw.params) : opts.mock; } catch { mock = null; }
  if (!mock || typeof mock !== 'object') mock = null;
  const kept = allowlistRecording(raw, opts, fake, startMs, startSec, mock);
  const recording = {
    format: FORMAT,
    useCase: String(raw.useCase),
    params: kept.params,
    recordedAt: (opts.now ? opts.now() : new Date()).toISOString().slice(0, 10),
    labVersion: /^\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]{1,32})?$/.test(String(raw.labVersion ?? '')) ? String(raw.labVersion) : '',
    outcome: kept.outcome,
    times: 'relative',
    relTimes: [],
    hops: kept.hops,
    reply: kept.reply,
  };
  const settle = (v, ptr) => {
    if (v instanceof RelTime) { recording.relTimes.push(ptr); return v.ms; }
    if (v instanceof JsonText) return JSON.stringify(settle(v.v, `${ptr}#`));
    if (Array.isArray(v)) return v.map((x, i) => settle(x, `${ptr}/${i}`));
    if (v && typeof v === 'object') { for (const kk of Object.keys(v)) v[kk] = settle(v[kk], `${ptr}/${ptrKey(kk)}`); return v; }
    return v;
  };
  recording.hops = settle(recording.hops, '/hops');
  recording.params = settle(recording.params, '/params');
  recording.reply = settle(recording.reply, '/reply');
  return recording;
}

/**
 * Everything in a recording that the scrubber should have removed. [] when clean. Shared by scrubRun (fail closed), replay and check-recordings.
 * Never echoes a forbidden string or a real value it found: only what kind of thing, and where.
 */
export function findLeaks(recording, opts = {}) {
  const found = new Set();
  const cast = castEmails(castOf(opts));
  // Names: a string under a person key must be a cast name, a part of one, or a cast email; a name in opts.names must not appear at all.
  const castNames = new Set(castOf(opts).flatMap((c) => (typeof c.name === 'string' ? [c.name.trim(), ...c.name.trim().split(/\s+/)] : [])));
  const castName = (v) => castNames.has(v.trim()) || isCastEmail(v.trim(), cast) || PLACEHOLDERS.has(v.trim()) || v.startsWith('[omitted');
  const realNames = findWords((opts.names || []).filter((n) => typeof n === 'string' && n.trim().length >= 3).map((n) => n.trim()), /[A-Za-z]+/, /[A-Za-z]/);
  // A key is named in a message only when it is plainly a field name, never a value that leaked into a key.
  const safeKey = (k) => (/^[A-Za-z_][A-Za-z0-9_-]{0,39}$/.test(k) && !k.includes('eyJ') && !UUID_ONE.test(k) ? k : '[key]');
  const scanText = (s, where, depth = 0, leaks = found) => {
    if (s.length > MAX_STRING) { leaks.add(`${where}: a value too long to scan (${Math.ceil(s.length / 1024)} KB, max ${MAX_STRING / 1024} KB)`); return; }
    for (const t of s.match(JWT_IN_TEXT) || []) if (!isReissued(t)) leaks.add(`${where}: a token that was not re-issued`);
    const bare = s.replace(JWT_IN_TEXT, '');
    if (bare.includes('eyJ')) leaks.add(`${where}: an eyJ string left after scrubbing`);
    for (const u of s.match(UUID) || []) if (!PLACEHOLDER_UUID.test(u)) leaks.add(`${where}: a UUID that is not a placeholder`);
    for (const w of bare.match(WORD) || []) {
      const [a, b] = trimEdges(w);
      const core = w.slice(a, b);
      if (tooLongWord(core)) { leaks.add(`${where}: a word too long to scan`); continue; }
      if (core.includes('@') && EMAIL_ONE.test(core) && !isCastEmail(core, cast)) leaks.add(`${where}: an email outside the cast`);
      for (const h of hostsIn(core)) if (hostIsReal(h, opts.realHosts)) leaks.add(`${where}: a Real host`);
    }
    for (const ip of s.match(IPV4) || []) if (!SAFE_IP(ip)) leaks.add(`${where}: an IP address that is not a placeholder`);
    for (const [kind, re, r] of CRED_RULES) if (bare.replace(re, r) !== bare) leaks.add(`${where}: ${kind} (credential)`);
    if (depth < 2) {
      // Percent-encoded text is scanned decoded as well.
      for (const m of bare.match(PCT_RUN) || []) { const d = pctDecode(m); if (d !== m) scanText(d, where, depth + 1, leaks); }
      // A base64 blob that decodes to text is scanned too: a token or an id inside it would otherwise slip through.
      for (const blob of bare.match(B64_BLOB) || []) {
        const dec = blobText(blob);
        if (!dec) continue;
        const inner = new Set();
        scanText(dec, where, depth + 1, inner);
        if (inner.size || dec.includes('eyJ')) leaks.add(`${where}: an encoded blob holds a token or an identifier`);
      }
    }
    const hits = (opts.forbidden || []).filter((f) => f && s.includes(f)).length;
    if (hits) leaks.add(`${where}: forbidden string (${hits} hit${hits > 1 ? 's' : ''})`);
  };
  // What a secret-named key may hold after scrubbing.
  const scrubbedSecret = (v, k) => v == null || typeof v === 'boolean' || (typeof v === 'string' && (PLACEHOLDERS.has(v) || isReissued(v) || safeValue(v.replace(JWT_IN_TEXT, (t) => (isReissued(t) ? '\u0000RT0\u0000' : t)))
    || (SESSION_KEYS.has(k) && /^session-\d+$/.test(v))));
  const visit = (v, where, depth = 0, k = '', ctx = false) => {
    if (depth > 60) return;
    if (typeof v === 'string' && k && personKey(k, ctx) && !castName(v)) found.add(`${where}: a person name outside the cast`);
    if (typeof v === 'string' && realNames(v)) found.add(`${where}: a person name the scrubber collected survives`);
    if (k && WRITE_ONLY_KEYS.has(k) && !(v == null || v === '' || v === '[write-only]')) found.add(`${where}: a secret under a secret-named key (credential)`);
    // Strings and numbers only, as the scrubber: a session object ({ status }) or a flag (sid: true) is walked like any other value.
    else if (k && SESSION_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number') && v !== '' && !/^session-\d+$/.test(String(v))) found.add(`${where}: a session id that is not a placeholder (credential)`);
    else if (k && !SESSION_KEYS.has(k) && secretKey(k) && !shownValue(k, v) && !scrubbedSecret(v, k)) found.add(`${where}: a secret under a secret-named key (credential)`);
    if (k && ID_KEYS.has(k) && typeof v === 'string' && v.trim() && !PLACEHOLDER_UUID.test(v)) found.add(`${where}: an identifier that is not a placeholder (${k})`);
    if (typeof v === 'string') {
      if (v.length > MAX_STRING && looksJson(v.trim())) { try { visit(JSON.parse(v), where, depth + 1, k); return; } catch { /* not JSON: too long */ } }
      scanText(v, where);
      return;
    }
    if (typeof v === 'number') return;
    if (Array.isArray(v)) {
      const flat = RAW_HEADER_KEYS.has(k) && v.length % 2 === 0 && v.every((x) => typeof x === 'string');
      v.forEach((x, i) => visit(x, `${where}[${i}]`, depth + 1, flat && i % 2 ? norm(v[i - 1]) : x && typeof x === 'object' && !Array.isArray(x) ? k : '', ctx));
      if (!flat) v.forEach((x, i) => { if (Array.isArray(x) && x.length === 2 && typeof x[0] === 'string') visit(x[1], `${where}[${i}][1]`, depth + 1, norm(x[0])); });
      return;
    }
    if (v && typeof v === 'object') {
      const inner = childCtx(v, k, ctx);
      const pair = pairOf(v);
      for (const [kk, x] of Object.entries(v)) {
        scanText(kk, `${where}.${safeKey(kk)} (key)`);
        visit(x, `${where}.${safeKey(kk)}`, depth + 1, pair && kk === pair.nf ? '' : pair && kk === pair.vf ? norm(pair.as) : norm(kk), inner);
      }
    }
  };
  visit(recording, 'recording');
  // Re-issued tokens: the payload must hold allow-listed claims only.
  const allow = new Set([...ALLOW_CLAIMS, ...VIEW_CLAIMS, ...(opts.extraClaims || [])]);
  for (const t of JSON.stringify(recording).match(JWT_IN_TEXT) || []) {
    const d = decodeJwt(t);
    if (!d || !isReissued(t)) continue;
    const bad = (p) => Object.keys(p).some((k) => !allow.has(k) || (RECURSE_CLAIMS.has(k) && p[k] && typeof p[k] === 'object' && bad(p[k])));
    if (bad(d.payload)) found.add('recording: a re-issued token holds a claim outside the allow-list');
    visit(d.payload, 'token payload', 0, '', true);
  }
  return [...found];
}
