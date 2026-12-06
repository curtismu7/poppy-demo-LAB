import { useEffect, useMemo, useState } from "react";
import { CLAIM_WORDS, actChain, bindingsOf, host, lifetime, lifetimeSeconds, tokensOf } from "./tokenChain";

// The Tokens view of the evidence column (MOCK for owner approval, 2026-12-06). Every token the run carried, found in the hops themselves (raw JWTs
// and already-decoded ones), so a lab no longer has to list its token kinds:
//   1. the chain: one card per token in the order it first appeared (what it is, who made it, who it is for, how long it lives, where it went);
//   2. how they tie together: each binding the tokens carry (ath, cnf, kid, client_id, htm/htu, act), recomputed here where it can be;
//   3. the selected token: coloured raw form, header and claims through the lab's JsonPane, and every claim in plain words.
// A lab's older claimDiff hops still get their before/after section. Decoding is not verification: signatures are not checked.
export const TOKEN_KINDS = { "sign-in": "User token", "actor-token": "Agent token", "token-exchange": "Delegated token" };
const MARK = { checked: "✓", failed: "✗", same: "=", unchecked: "?" };
const STATE_WORD = { checked: "checked here", failed: "does not match", same: "same value", unchecked: "cannot check" };

function RawToken({ raw }) {
  const [h, p, s] = raw.split(".");
  return (
    <p className="tkc-raw" aria-label="The token as sent: header, claims and signature">
      <span className="tkc-raw__h">{h}</span>.<span className="tkc-raw__p">{p}</span>.<span className="tkc-raw__s">{s}</span>
    </p>
  );
}

const show = (k, v) => {
  if ((k === "exp" || k === "iat" || k === "nbf" || k === "auth_time") && typeof v === "number") return `${v} (${new Date(v * 1000).toLocaleString()})`;
  if (typeof v === "string") return v.length > 90 ? `${v.slice(0, 87)}…` : v;
  const j = JSON.stringify(v);
  return j.length > 90 ? `${j.slice(0, 87)}…` : j;
};

function Glossary({ token }) {
  const rows = [
    ...Object.entries(token.header || {}).map(([k, v]) => ["header", k, v]),
    ...Object.entries(token.payload).map(([k, v]) => ["claims", k, v]),
  ];
  return (
    <table className="tkc-gloss" data-testid="tokens-glossary">
      <caption className="sr-only">Every part of token {token.idx} in plain words</caption>
      <thead><tr><th scope="col">Part</th><th scope="col">Value</th><th scope="col">What it means</th></tr></thead>
      <tbody>
        {rows.map(([where, k, v]) => (
          <tr key={`${where}.${k}`}>
            <th scope="row"><code>{k}</code><span className="ev-muted"> {where}</span></th>
            <td><code className="tkc-gloss__v">{show(k, v)}</code></td>
            <td>{CLAIM_WORDS[k] || <span className="ev-muted">A claim this issuer adds.</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function TokensView({ shown, selected, onSelect, JsonView }) {
  const tokens = useMemo(() => tokensOf(shown), [shown]);
  const [bindings, setBindings] = useState([]);
  const [pick, setPick] = useState(null);
  useEffect(() => { let live = true; bindingsOf(tokens, shown).then((b) => { if (live) setBindings(b); }); return () => { live = false; }; }, [tokens, shown]);
  // A step picked in another view picks the token that step carried.
  useEffect(() => { const t = tokens.find((x) => x.seen.some((s) => s.n === selected)); if (t) setPick(t.id); }, [selected, tokens]);

  const withDiff = shown.filter((h) => h.claimDiff && (h.claimDiff.before || h.claimDiff.after));
  if (!tokens.length && !withDiff.length) return <p className="empty-state" data-testid="tokens-empty">No token has been carried yet. Run a use case and each token appears here as soon as a step carries it.</p>;

  const cur = tokens.find((t) => t.id === pick) || tokens[0];
  const longest = Math.max(1, ...tokens.map((t) => lifetimeSeconds(t.payload) || 0));
  const diffHop = withDiff.find((h) => h.n === selected) || withDiff[withDiff.length - 1];
  const checked = bindings.filter((b) => b.state === "checked").length;

  return (
    <div className="tk tkc" data-testid="tokens-view">
      {tokens.length > 0 && <>
        <p className="tkc-lead">
          <strong>{tokens.length} token{tokens.length === 1 ? "" : "s"}</strong> in this run, in the order they first appeared.
          {" "}Decoded here in your browser{checked ? `; ${checked} of the ties between them were recomputed here and match` : ""}. Signatures are not verified on this page.
        </p>
        <ol className="tkc-chain" aria-label="Tokens in this run, in order">
          {tokens.map((t) => {
            const life = lifetime(t.payload), secs = lifetimeSeconds(t.payload);
            const chain = actChain(t.payload);
            return (
              <li key={t.id}>
                <button type="button" className="tkc-card" aria-pressed={cur?.id === t.id ? "true" : "false"} onClick={() => setPick(t.id)} data-testid={`token-card-${t.idx}`}>
                  <span className="tkc-card__top"><span className="step-num" aria-hidden="true">{t.idx}</span><b>{t.role}</b></span>
                  <span className="tkc-card__who"><span className="ev-muted">by</span> {host(t.payload.iss)} {t.payload.aud != null && <><span className="ev-muted">for</span> {host(t.payload.aud)}</>}</span>
                  <span className="tkc-life">
                    <span className="tkc-life__bar" data-open={secs ? undefined : "true"} style={{ "--w": `${secs ? Math.max(6, Math.round((Math.log(secs + 1) / Math.log(longest + 1)) * 100)) : 100}%` }} aria-hidden="true" />
                    <span className="tkc-life__t">{life ? `lives ${life}` : t.payload.jti ? "no expiry: one use (jti)" : "no expiry claim"}</span>
                  </span>
                  {chain && <span className="tkc-card__act">acting chain: {chain.map(host).join(" → ")}</span>}
                  <span className="tkc-card__seen ev-muted">{t.seen.map((s) => `step ${s.n} ${s.text}`).join(" · ")}</span>
                </button>
              </li>
            );
          })}
        </ol>

        {bindings.length > 0 && (
          <section className="tkc-ties" aria-label="How the tokens tie together">
            <h3 className="tkc-h">How they tie together</h3>
            <ul>
              {bindings.map((b, i) => (
                <li key={i} className="tkc-tie" data-state={b.state}>
                  <span className="tkc-tie__mark" aria-label={STATE_WORD[b.state]} title={STATE_WORD[b.state]}>{MARK[b.state]}</span>
                  <span><button type="button" className="tkc-link" onClick={() => setPick(b.from.id)}>{b.fromName}</button> {b.label}{b.to && <> <button type="button" className="tkc-link" onClick={() => setPick(b.to.id)}>{b.toName}</button></>}<span className="ev-muted tkc-tie__d">{b.detail}</span></span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {cur && (
          <section className="tkc-detail" aria-label={`Token ${cur.idx}: ${cur.role}`} data-testid="tokens-detail">
            <h3 className="tkc-h"><span className="step-num" aria-hidden="true">{cur.idx}</span>{cur.role}</h3>
            <p className="tkc-what">{cur.what}</p>
            <p className="tkc-steps">
              {cur.seen.map((s) => <button key={`${s.n}${s.text}`} type="button" className="tkc-step" aria-pressed={selected === s.n ? "true" : "false"} onClick={() => onSelect(s.n)}>Step {s.n}: {s.text}</button>)}
            </p>
            {cur.raw ? <RawToken raw={cur.raw} /> : <p className="ev-muted">The raw token is redacted in this mode; its decoded header and claims are below.</p>}
            {JsonView && (
              <div className="tk-diff__cols">
                {cur.header && <JsonView value={cur.header} label="Header: how it is signed" testId="tokens-header" />}
                <JsonView value={cur.payload} label="Claims: what it says" testId="tokens-claims" hot={["aud", "scope", "act", "cnf", "ath", "htu"]} />
              </div>
            )}
            <Glossary token={cur} />
          </section>
        )}
      </>}

      {diffHop && (
        <section className="tk-diff" aria-label={`What step ${diffHop.n} changed in the claims`}>
          <h3 className="tk-diff__title"><span className="step-num" aria-hidden="true">{diffHop.n}</span>{diffHop.title}: what changed in the claims</h3>
          <p className="ev-muted" data-testid="tokens-changed">Changed: {(diffHop.claimDiff.changed || []).join(", ") || "nothing"}</p>
          {JsonView && (
            <div className="tk-diff__cols">
              <JsonView value={diffHop.claimDiff.before || {}} label="Before: the token this step received" testId="tokens-before" hot={diffHop.claimDiff.changed || []} />
              <JsonView value={diffHop.claimDiff.after || {}} label="After: the token this step issued" testId="tokens-after" hot={diffHop.claimDiff.changed || []} />
            </div>
          )}
        </section>
      )}
    </div>
  );
}
