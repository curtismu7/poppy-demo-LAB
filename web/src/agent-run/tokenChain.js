// The token chain of a run, read from its hops (MOCK for owner approval, 2026-12-06): every JWT the run carried, raw or already decoded, in the
// order it first appeared, with what it is, who made it, who it is for, how long it lives, and how the tokens tie together. Nothing is invented:
// a token is listed only if a hop carried it, and a binding is listed only if both ends are in the run. Decoding is not verification; the
// bindings marked checked are recomputed here in the browser (SHA-256, RFC 7638 key thumbprints), the signatures are not.

const JWT = /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g;

const b64json = (seg) => {
  try {
    const s = seg.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch { return null; }
};
export const decodeJwt = (raw) => {
  const [h, p] = raw.split(".");
  const header = b64json(h), payload = b64json(p);
  return header && payload ? { header, payload } : null;
};

// Where a token was found says what it is, when its own typ does not.
const BY_KEY = {
  client_assertion: "Agent's proof of identity", assertion: "Agent's proof of identity",
  access_token: "Access token", authorization: "Access token", claims: "Access token",
  id_token: "ID token", subject_token: "Subject token (the user's)", actor_token: "Actor token (the agent's)",
  dpop: "DPoP proof", "poppy-session": "Per-call session proof", session: "Per-call session proof",
  poppy_dlg: "Delegation to a call key", delegation: "Delegation to a call key",
};
const BY_TYP = [
  [/client-authentication/i, "Agent's proof of identity"], [/session/i, "Per-call session proof"], [/delegation/i, "Delegation to a call key"],
  [/dpop/i, "DPoP proof"], [/^at\+jwt$/i, "Access token"], [/id_token|id\+jwt/i, "ID token"],
];
const WHAT = {
  "Agent's proof of identity": "The agent signs this with its own key to prove to the issuer that it is the client it claims to be. No secret is shared.",
  "Access token": "Issued by the identity provider after you signed in. It says what the agent may do on your behalf, for whom and until when.",
  "ID token": "Tells the client who signed in. It is not for calling APIs.",
  "Subject token (the user's)": "The token being exchanged: it names the user the agent acts for.",
  "Actor token (the agent's)": "Names the agent that will act. The exchanged token records it in act.",
  "DPoP proof": "A one-request proof that the caller holds the key the access token is bound to.",
  "Per-call session proof": "Signed for exactly one request (method and URL), so a stolen copy cannot be replayed elsewhere.",
  "Delegation to a call key": "The agent's own key hands signing to a short-lived call key (named in cnf), so the agent's main key never signs calls.",
  "Token exchange result": "A token the identity provider issued in exchange, recording the delegation chain in act.",
};
const roleOf = (key, header, payload) => {
  const typ = header?.typ || "";
  for (const [re, r] of BY_TYP) if (re.test(typ)) return r;
  if (key && BY_KEY[key]) return BY_KEY[key];
  if (payload?.act) return "Token exchange result";
  if (payload?.scope || payload?.scp) return "Access token";
  return "Token";
};

// Plain words for each claim (shared glossary; a lab adds its own with `words`).
export const CLAIM_WORDS = {
  iss: "Issuer: who made and signed this token.", sub: "Subject: who the token is about.", aud: "Audience: who should accept it. Anyone else must refuse it.",
  exp: "Expires: no one should accept it after this time.", iat: "Issued at: when it was made.", nbf: "Not before: no one should accept it before this time.",
  jti: "Token id: unique, so a receiver can refuse a replay.", scope: "Scope: what the holder may do.", scp: "Scope: what the holder may do.",
  client_id: "The client (agent) the token was issued to.", azp: "Authorized party: the client the token was issued to.",
  act: "Actor: who is acting for the subject. Nested act claims are the delegation chain, newest first.", may_act: "Who may act for the subject in a later exchange.",
  cnf: "Confirmation: the key the holder must prove it has. A copied token is useless without it.", ath: "Hash of the access token sent with this proof: ties the proof to that one token.",
  htm: "HTTP method this proof is good for.", htu: "URL this proof is good for.", sid: "Session id at the issuer.", nonce: "A value the client chose, to stop a replay of the sign-in.",
  auth_time: "When you actually signed in.", acr: "How strongly you signed in.", amr: "How you signed in (password, MFA, …).",
  alg: "The signing algorithm.", typ: "What kind of token this is.", kid: "Which key signed it, so the receiver can find the public key.",
  jwk: "The public key itself, carried in the token.", poppy_dlg: "The delegation token, carried inside this token's header.",
};

const PLACE = { authorization: "in the Authorization header", "poppy-session": "in the Poppy-Session header", poppy_dlg: "inside the Poppy-Session header (poppy_dlg)", dpop: "in the DPoP header" };
const where = (path) => {
  const side = path[0] === "response" ? "returned" : "sent";
  const key = String([...path].reverse().find((k) => !/^\d+$/.test(k) && !["body", "headers", "header", "payload", "request", "response"].includes(k)) || path.at(-1));
  return { key: key.toLowerCase(), text: `${side} ${PLACE[key.toLowerCase()] || `as ${key}`}` };
};

// Walk a hop for raw JWTs (in strings, and nested in decoded headers) and decoded tokens ({ header, payload } or a claims object).
function found(hop) {
  const out = [];
  const visit = (v, path, depth) => {
    if (depth > 8 || v == null) return;
    if (typeof v === "string") {
      let form = null;
      try { form = v.includes("=") && !v.startsWith("eyJ") ? [...new URLSearchParams(v)] : null; } catch { form = null; }
      for (const raw of v.match(JWT) || []) {
        const d = decodeJwt(raw);
        if (!d) continue;
        const param = form && form.find(([, x]) => x.includes(raw));
        out.push({ raw, ...d, path: param ? [...path, param[0]] : path });
        visit(d.header, [...path, "header"], depth + 1); // a token carried inside a token's header (poppy_dlg)
      }
      return;
    }
    if (typeof v !== "object") return;
    if (v.header?.alg && v.payload && typeof v.payload === "object") { out.push({ raw: null, decoded: true, header: v.header, payload: v.payload, path }); visit(v.header, [...path, "header"], depth + 1); return; }
    if (path.at(-1) === "claims" && v.iss) { out.push({ raw: null, decoded: true, header: null, payload: v, path }); return; }
    for (const [k, x] of Object.entries(v)) visit(x, [...path, k], depth + 1);
  };
  visit(hop.request, ["request"], 0);
  visit(hop.response, ["response"], 0);
  return out;
}

const idOf = (t) => t.payload.jti || JSON.stringify(t.payload);

export function tokensOf(hops) {
  const byId = new Map();
  for (const hop of hops) {
    for (const t of found(hop)) {
      const id = idOf(t);
      const w = where(t.path);
      let tok = byId.get(id);
      if (!tok) { tok = { id, raw: null, header: null, payload: t.payload, role: null, firstHop: hop.n, seen: [] }; byId.set(id, tok); }
      tok.raw = tok.raw || t.raw;
      tok.header = tok.header || t.header;
      tok.role = tok.role && tok.role !== "Token" ? tok.role : roleOf(w.key, t.header, t.payload);
      // A decoded copy (the lab's own decoding of a token the same step sent raw) names the token, but is not another place it went.
      if (!tok.seen.some((s) => s.n === hop.n && (s.text === w.text || (t.decoded && s.raw)))) tok.seen.push({ n: hop.n, text: w.text, raw: !t.decoded, from: hop.from, to: hop.to });
      if (!t.decoded) tok.seen = tok.seen.filter((s) => s.n !== hop.n || s.raw);
    }
  }
  const list = [...byId.values()];
  list.forEach((t, i) => { t.idx = i + 1; t.what = WHAT[t.role] || "A signed token the run carried."; });
  return list;
}

export const lifetime = (p) => {
  if (typeof p.exp !== "number") return null;
  const s = p.exp - (typeof p.iat === "number" ? p.iat : p.exp);
  return s >= 86400 ? `${Math.round(s / 86400)} d` : s >= 3600 ? `${Math.round(s / 3600)} h` : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`;
};
export const lifetimeSeconds = (p) => (typeof p.exp === "number" && typeof p.iat === "number" ? p.exp - p.iat : null);
export const host = (v) => { const s = Array.isArray(v) ? v[0] : v; if (typeof s !== "string") return s == null ? "—" : String(s); try { return new URL(s).host; } catch { return s; } };

// The act chain of a token-exchange result: subject first, then each actor, outermost act is the current actor.
export const actChain = (p) => { const chain = []; let a = p.act; while (a && typeof a === "object" && chain.length < 10) { chain.push(a.sub || a.client_id || "?"); a = a.act; } return chain.length ? [p.sub || "?", ...chain.reverse()] : null; };

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha256 = async (text) => b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const THUMB = { EC: ["crv", "kty", "x", "y"], RSA: ["e", "kty", "n"], OKP: ["crv", "kty", "x"] };
const thumbprint = (jwk) => { const keys = THUMB[jwk?.kty]; return keys ? sha256(JSON.stringify(Object.fromEntries(keys.map((k) => [k, jwk[k]])))) : Promise.resolve(null); };
const name = (t) => `${t.idx}. ${t.role}`;

// How the tokens tie together. Each binding: { from, to, label, detail, state: "checked" | "failed" | "same" | "unchecked" }.
export async function bindingsOf(tokens, hops) {
  const out = [];
  const subtle = typeof crypto !== "undefined" && crypto.subtle;
  for (const t of tokens) {
    const p = t.payload;
    if (p.ath) {
      const raws = tokens.filter((o) => o !== t && o.raw);
      let hit = null;
      if (subtle) for (const o of raws) if ((await sha256(o.raw)) === p.ath) { hit = o; break; }
      const target = hit || tokens.find((o) => o !== t && o.role === "Access token");
      if (target) out.push({ from: t, to: target, label: "carries the hash of", detail: hit ? `ath is the SHA-256 of token ${target.idx}, recomputed here: they match.` : target.raw ? `ath does not match the SHA-256 of token ${target.idx}.` : `The raw access token is redacted in Real mode, so the hash cannot be recomputed here.`, state: hit ? "checked" : target.raw ? "failed" : "unchecked" });
    }
    if (p.cnf?.jwk && subtle) {
      const tp = await thumbprint(p.cnf.jwk);
      const signed = tokens.filter((o) => o !== t && o.header?.kid === tp);
      for (const o of signed) out.push({ from: o, to: t, label: "is signed by the key named in", detail: `Its kid is the RFC 7638 thumbprint of cnf.jwk in token ${t.idx}, recomputed here: they match.`, state: "checked" });
    }
    if (p.cnf?.jkt) {
      const proof = tokens.find((o) => o.header?.jwk && o !== t);
      if (proof && subtle) { const tp = await thumbprint(proof.header.jwk); out.push({ from: proof, to: t, label: "proves the key bound in", detail: tp === p.cnf.jkt ? "Its jwk thumbprint equals cnf.jkt, recomputed here." : "Its jwk thumbprint does not equal cnf.jkt.", state: tp === p.cnf.jkt ? "checked" : "failed" }); }
    }
    const cid = p.client_id || p.azp;
    if (cid) for (const o of tokens) if (o !== t && o.role === "Agent's proof of identity" && o.payload.iss === cid) out.push({ from: t, to: o, label: "was issued to the client proved by", detail: `client_id ${host(cid)} is the issuer of token ${o.idx}.`, state: "same" });
    if (p.htm && p.htu) {
      const call = hops.find((h) => h.n === t.firstHop);
      const url = call?.request?.url, method = call?.request?.method;
      if (url) out.push({ from: t, to: null, label: "is good for one call only", detail: `${p.htm} ${p.htu}${url === p.htu && (!method || method === p.htm) ? ", the exact request step " + call.n + " made." : `; step ${call.n} called ${method || ""} ${url}.`}`, state: url === p.htu ? "checked" : "failed" });
    }
  }
  for (let i = 0; i < tokens.length; i += 1) for (let j = i + 1; j < tokens.length; j += 1) {
    const a = tokens[i], b = tokens[j];
    if (a.header?.kid && a.header.kid === b.header?.kid) out.push({ from: b, to: a, label: "is signed by the same key as", detail: `Both carry kid ${a.header.kid.slice(0, 12)}…: the agent's own key.`, state: "same" });
  }
  return out.map((x) => ({ ...x, fromName: name(x.from), toName: x.to ? name(x.to) : null }));
}
