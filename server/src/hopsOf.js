// The run as demo-hop/1 hops for the shared evidence column (Sequence, Movie reel, Topology). One mapper over the step records both
// modes already make: /api/state steps in Real, buildSample() steps in Mock. Lanes (shared lanes.js): browser (the person and their
// browser), agent, idp (the issuer: PingFederate or PingOne), api (the Company). The old `steps` field stays for the step-by-step tab.
import { readFileSync } from 'node:fs';
import { enrichHop } from './vendor/hopDetail.mjs';
import { REFUSAL_CODES } from './runObs.js';

export const CATALOG = JSON.parse(readFileSync(new URL('./vendor/hop-catalog.json', import.meta.url), 'utf8'));
// Canonical shared/recordings' Poppy fixture clarifies the same protocol sentence without the unfinished "as a Bearer" phrase
// its leak check reads as a credential. Keep the pinned catalog byte-for-byte unchanged; this is Poppy's lab-owned wording layer.
const MANDATE = "Each call carries the access token as a Bearer, plus a Poppy-Session header (a JWT the agent's delegated key signs for this one method and URL).";

// Criterion 22: the title a viewer reads is plain English, set after enrichHop (which takes the catalog's short title).
export const TITLES = {
  prompt: 'You ask the agent',
  discover: "Read the Company's documents",
  par: 'Send the sign-in request ahead',
  authorize: 'You sign in at the issuer',
  token: 'Swap the code for a token',
  call: 'Ask the Company, signed',
  reply: 'The agent answers',
};
// The names the catalog's {from}/{to} text reads (hop-detail fillText): the label each lane shows (shared lanes.js), so the words and the
// column agree. idp is the Mock IdP in Mock and the identity provider (PingFederate or PingOne) in Real; api is the resource server.
export const NAMES = {
  mock: { browser: 'browser', agent: 'agent', idp: 'Mock IdP', api: 'resource server' },
  real: { browser: 'browser', agent: 'agent', idp: 'identity provider', api: 'resource server' },
};
const KIND = { discover: 'poppy-discovery', par: 'par', authorize: 'redirect-sign-in', token: 'code-exchange', call: 'poppy-session-call' };
const ENDS = { discover: ['agent', 'api'], par: ['agent', 'idp'], authorize: ['browser', 'idp'], token: ['agent', 'idp'], call: ['agent', 'api'] };

const ok2xx = (s) => Number.isInteger(s) && s >= 200 && s < 300;
// A reply as a verdict, the way runObs reads it: the issuer refuses with 400/401/403, the Company with 401/403. Anything else that
// is not a usable 2xx is a failure, never a refusal (it says nothing about this person or agent).
const replyVerdict = (status, usable, oauth) => (status === 401 || status === 403 || (oauth && status === 400) ? 'deny' : ok2xx(status) && usable ? 'ok' : 'error');

// The steps of the current run: from the newest Company read on. A sign-in or call before it belongs to an earlier run.
export function currentSteps(steps = []) {
  const at = steps.map((s) => s?.kind).lastIndexOf('discover');
  return at < 0 ? steps.filter(Boolean) : steps.slice(at);
}

function verdictOf(step, later) {
  if (step.error) {
    if (step.kind === 'authorize') return REFUSAL_CODES.includes(step.error) || step.error === 'iss_mismatch' ? 'deny' : 'error';
    return 'error'; // no reply: the exchange or call did not complete
  }
  const st = step.response?.status;
  const body = step.response?.body;
  switch (step.kind) {
    case 'discover': return (step.response?.checks ?? []).every((c) => c.ok || c.level === 'warn') ? 'ok' : 'error';
    case 'par': return replyVerdict(st, typeof body?.request_uri === 'string', true);
    case 'authorize': return later.some((s) => s.kind === 'token') ? 'ok' : 'obligation'; // sent to the issuer; waiting for the person
    case 'token': return replyVerdict(st, typeof body?.access_token === 'string', true);
    case 'call': return replyVerdict(st, body !== null && typeof body === 'object', false);
    default: return 'error';
  }
}

function labelOf(step, verdict) {
  const st = step.response?.status;
  if (step.error) return step.kind === 'authorize' ? `The issuer sent the browser back with ${step.error}: the sign-in did not complete.` : `No reply: ${String(step.error).slice(0, 120)}.`;
  switch (step.kind) {
    case 'discover': {
      const c = step.response?.checks ?? [];
      return `The agent read poppy.json and the protected-resource metadata. ${c.filter((x) => x.ok).length} of ${c.length} checks passed.`;
    }
    case 'par': return verdict === 'ok' ? 'The agent pushed the sign-in request to the issuer, signed with its own key, and got a one-time request_uri.' : `The issuer answered ${st} to the pushed sign-in request.`;
    case 'authorize': return verdict === 'ok' ? "The browser went to the issuer's own page; the person signed in there and came back with a one-time code." : "The browser is on the issuer's own page, waiting for the person to sign in.";
    case 'token': return verdict === 'ok' ? 'The agent swapped the code for an access token with the PKCE verifier and a JWT signed by its key.' : `The issuer answered ${st} to the code exchange.`;
    case 'call': return verdict === 'ok' ? 'The agent called the Company with the token and a Poppy-Session signed for this one call. The Company answered.' : `The Company answered ${st} to the signed call.`;
    default: return step.kind;
  }
}

function requestOf(step) {
  if (step.kind === 'discover') return { method: 'GET', url: step.request?.urls?.[0], urls: step.request?.urls };
  if (step.kind === 'authorize') return step.request?.url ? { method: 'GET', url: step.request.url } : {};
  return step.request ?? {};
}
function responseOf(step) {
  if (step.error) return { error: step.error, ...(step.detail ? { detail: step.detail } : {}) };
  return step.response ?? {};
}

/**
 * steps: the step records of one workspace (Real) or the example (Mock). source: 'mock' | 'real'.
 * prompt / reply: the visitor's words and the agent's answer when the page knows them (it fills them in otherwise).
 * rawTokens is only for the server-side recording capture: the public Real projection always uses the default redaction.
 * Returns the hops of the current run: the prompt, one hop per step, and the reply only when the signed call succeeded
 * (a refused or failed run stops at the refusal, as every lab's reel does).
 */
export function hopsOf(steps, { source = 'real', prompt = '', reply = '', rawTokens = false } = {}) {
  // When the issuer sends the browser back with an error, /cb logs it as a second authorize step (a good sign-in logs a token step instead).
  // One sign-in attempt is one hop: the error step takes the request it answered, and the earlier "sent to the issuer" step is dropped.
  const known = currentSteps(steps).filter((s) => Object.hasOwn(KIND, s.kind));
  const run = known.flatMap((s, i) => {
    if (s.kind === 'authorize' && !s.error && known[i + 1]?.kind === 'authorize' && known[i + 1].error) return [];
    if (s.kind === 'authorize' && s.error && known[i - 1]?.kind === 'authorize' && !known[i - 1].error) return [{ ...s, request: s.request ?? known[i - 1].request }];
    return [s];
  });
  if (!run.length) return [];
  const tokens = source === 'mock' || rawTokens ? 'raw' : 'redact';
  const out = [];
  const push = (raw, title) => {
    const h = enrichHop({ ...raw, n: out.length + 1, source, ...(source === 'mock' ? { mock: true } : {}) }, CATALOG, {}, { tokens, names: source === 'mock' ? NAMES.mock : NAMES.real });
    const spec = raw.kind === 'poppy-session-call' && h.spec ? { ...h.spec, mandate: MANDATE } : h.spec;
    out.push({ ...h, ...(spec ? { spec } : {}), title });
  };
  push({ kind: 'prompt', from: 'browser', to: 'agent', verdict: 'ok', label: 'You asked the agent. Only your words go to it: no token, no password.', request: { body: { text: String(prompt).slice(0, 500) } } }, TITLES.prompt);
  run.forEach((step, i) => {
    const verdict = verdictOf(step, run.slice(i + 1));
    const [from, to] = ENDS[step.kind];
    push({ kind: KIND[step.kind], from, to, verdict, label: labelOf(step, verdict), request: requestOf(step), response: responseOf(step), ...(step.request?.headers?.traceparent ? { traceparent: step.request.headers.traceparent } : {}) }, TITLES[step.kind]);
  });
  const last = out[out.length - 1];
  if (last.kind === 'poppy-session-call' && last.verdict === 'ok') {
    push({ kind: 'agent-reply', from: 'agent', to: 'browser', verdict: 'ok', label: 'The agent answered in the chat with what the Company returned.', response: { body: { text: String(reply).slice(0, 2000) } } }, TITLES.reply);
  }
  return out;
}
