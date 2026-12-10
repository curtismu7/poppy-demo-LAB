import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson } from "../api";
import Json, { POPPY_HOT } from "./Json";
import Pager from "./run/Pager";
import CallsPage from "./run/CallsPage";
import TokenPage from "./run/TokenPage";
import AgentTab from "./run/AgentTab";
import RunObs from "./RunObs";

const ERR = { issuer_mismatch: "The issuer you typed is not the one the Company publishes.", hosted_simulation: "This hosted build explains and shows an example run; run the standalone to reach a real Company.", agent_not_configured: "Set PAT_AGENT_BASE_URL (an https URL the authorization server can reach; for a PingOne registered client http://127.0.0.1:5450 also works), then restart.", discover_first: "Read the Company first.", sign_in_first: "Sign in first." };
// A server message that names the real values (the issuer the Company publishes, the host that failed) beats a generic one.
const say = (r) => (["issuer_mismatch", "upstream", "no_sub", "par_failed"].includes(r.body.error) ? r.body.message : ERR[r.body.error]) || r.body.message || r.body.error || `HTTP ${r.status}`;

const PAGES = ["The agent", "The calls", "Token & session"];
// Coming back from the authorization server (?signin=ok|error) lands on the calls page, where the result is.
const startPage = () => (new URLSearchParams(window.location.search).get("signin") ? 2 : 1);

export default function RunPanel({ info, resetSignal, realAvailable = null, realSelected = true, modePermission, workspaceReset = null, stepMode: initialStepMode = false }) {
  const [page, setPage] = useState(startPage);
  const [origin, setOrigin] = useState("");
  const [issuer, setIssuer] = useState("");
  const [scope, setScope] = useState("");
  const [path, setPath] = useState("/poppy/api/v1/me");
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState("");
  const runSequence = useRef(0);
  const [msg, setMsg] = useState("");
  const [sample, setSample] = useState(null);
  const [stateFailure, setStateFailure] = useState("");
  const [mismatch, setMismatch] = useState(null);
  const [useResource, setUseResource] = useState(false);
  const [as, setAs] = useState("pf");
  const [stepMode, setStepMode] = useState(initialStepMode);
  const autoCall = useRef(new URLSearchParams(window.location.search).get("signin") === "ok");
  useEffect(() => { if (info?.hosted) getJson("/api/sample").then(setSample, () => setSample(null)); }, [info]);

  const hosted = info?.hosted === true;
  const real = info?.source === "real" || (info?.source == null && info !== undefined && info?.hosted === false); // legacy isolated renders predate exact sources
  const inspectingReal = real && realSelected; // isolated legacy renders keep their existing Real state surface
  const availability = realAvailable ?? info?.realAvailable === true;
  const latest = useRef({ info, realAvailable: availability, realSelected });
  latest.current = { info, realAvailable: availability, realSelected };
  const resetRead = useRef({ sequence: 0, revision: workspaceReset?.revision ?? 0 });
  const resetPermit = () => {
    const revision = workspaceReset?.revision ?? 0;
    if (resetRead.current.revision !== revision) {
      resetRead.current.revision = revision;
      resetRead.current.sequence += 1;
      autoCall.current = false; // Reset revokes the previous issuer journey immediately, before any effect or read.
    }
    return revision;
  };
  const permitted = (epoch) => modePermission && epoch?.epoch !== undefined ? modePermission.permitsEpoch(epoch) : modePermission ? modePermission.permits("real") : real && availability && realSelected;
  const permittedExecution = (epoch, sequence = runSequence.current, revision = workspaceReset?.revision ?? 0) => resetRead.current.sequence === sequence && resetRead.current.revision === revision && (workspaceReset?.revision ?? 0) === revision && !workspaceReset?.blocked() && permitted(epoch);
  resetPermit();
  const realReady = real && !stateFailure && availability && realSelected && permitted() && !workspaceReset?.blocked();
  const inspectsReal = real && realSelected && availability && !workspaceReset?.blocked();
  const stateError = stateFailure;
  const refresh = useCallback((epoch = modePermission?.capture("real")) => {
    const revision = resetPermit();
    const sequence = ++resetRead.current.sequence;
    if (!permittedExecution(epoch, sequence, revision)) return Promise.resolve();
    const ownsRead = () => permittedExecution(epoch, sequence, revision);
    return getJson("/api/state").then((s) => {
      if (!ownsRead()) return;
      setState(s);
      setStateFailure("");
      const currentInfo = latest.current.info;
      if (s.config) { setOrigin((v) => v || s.config.origin); setIssuer((v) => v || s.config.issuer); setScope((v) => v || s.config.scope); }
      else if (currentInfo?.defaults?.origin) {
        // One-click defaults (owner rule 2026-11-14): the deployment names its own Company and issuer.
        setOrigin((v) => v || currentInfo.defaults.origin); setIssuer((v) => v || currentInfo.defaults.issuer); if (currentInfo.defaults.scope) setScope((v) => v || currentInfo.defaults.scope);
      }
    }, (error) => { if (ownsRead()) { setState(null); setStateFailure(`Could not load the current Real run (${error.message}).`); } });
  }, [modePermission, workspaceReset]);
  const unknownMode = info === undefined || info === null; // until the server says live or hosted, no action is offered
  // A server-confirmed mismatch never executes against the mode the person just tried to leave.
  const off = hosted || unknownMode || info?.source === "mock" || (real && !realReady);
  // Reset removes every action until its server work settles; an unconfirmed mode shows only its unavailable gate.
  const view = info?.source === "real" && !realReady && !stateFailure && !workspaceReset?.blocked() ? "unavailable" : "live";
  useEffect(() => {
    resetRead.current.sequence += 1; // losing execution permission cancels this panel's logical operation, not its HTTP request
    setBusy("");
  }, [off, resetSignal, workspaceReset?.revision, info?.source]);
  useEffect(() => {
    const defaults = info?.defaults;
    if (!defaults) return;
    if (defaults.origin) setOrigin((value) => value || defaults.origin);
    if (defaults.issuer) setIssuer((value) => value || defaults.issuer);
    if (defaults.scope) setScope((value) => value || defaults.scope);
  }, [info?.defaults]);
  useEffect(() => { setState(null); setStateFailure(""); setMsg(""); resetRead.current.sequence += 1; if (inspectsReal) refresh(); }, [refresh, resetSignal, inspectsReal, workspaceReset?.revision, workspaceReset?.blocked(), info?.source]);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("signin");
    if (q === "ok") setMsg("Signed in. The token on the last page is the real one the authorization server issued.");
    else if (q === "error") setMsg("Sign-in failed. The rows below show the authorization server's answer.");
  }, []);

  // The radio pair preselects an issuer the deployment configured; the typed value stays editable.
  const pickAs = (which) => { setAs(which); const v = which === "p1" ? info?.defaults?.p1Issuer : info?.defaults?.issuer; if (v) setIssuer(v); };

  // Each step, also a failed one, asks the run-observability panel to read again (RunObs waits ~5 s in Real for the collector).
  const [obsTick, setObsTick] = useState(0);
  const run = async (name, fn) => {
    const revision = resetPermit();
    const epoch = modePermission?.capture("real");
    const sequence = ++resetRead.current.sequence;
    if (!permittedExecution(epoch, sequence, revision)) return;
    setBusy(name); setMsg("");
    try { await fn(epoch, sequence, revision); }
    finally {
      // A mode loss or a newer run owns cleanup now; this late HTTP reply must not clear that newer work.
      if (permittedExecution(epoch, sequence, revision)) setBusy("");
      if (permittedExecution(epoch, sequence, revision)) { setObsTick((n) => n + 1); await refresh(epoch); }
    }
  };
  const discover = () => run("discover", async (epoch, sequence, revision) => {
    setMismatch(null);
    const r = await postJson("/api/discover", { origin, issuer });
    if (!permittedExecution(epoch, sequence, revision)) return;
    if (!r.ok) { setMismatch(r.body.discovery?.checks ?? null); return setMsg(say(r)); }
    const offered = Object.keys(r.body.poppy?.auth?.scopes ?? {});
    setScope(offered.includes("accounts:read") ? "accounts:read" : offered[0] ?? "");
    setMsg(r.body.ok ? "The Company origin's documents pass every check." : "The Company origin's documents have problems; see the checks.");
  });
  const signIn = () => run("authorize", async (epoch, sequence, revision) => {
    const r = await postJson("/api/authorize", { scope, resource: useResource, from: "steps" });
    if (!permittedExecution(epoch, sequence, revision)) return;
    if (!r.ok) return setMsg(say(r));
    window.location.assign(r.body.url);
  });
  const oneClick = () => run("one-click", async (epoch, sequence, revision) => {
    const r = await postJson("/api/discover", { origin, issuer });
    if (!permittedExecution(epoch, sequence, revision)) return; // a mode round-trip does not restore this captured permission epoch
    if (!r.ok) { setMismatch(r.body.discovery?.checks ?? null); return setMsg(say(r)); }
    const offered = Object.keys(r.body.poppy?.auth?.scopes ?? {});
    const chosen = offered.includes("accounts:read") ? "accounts:read" : offered[0] ?? "";
    if (chosen) setScope(chosen);
    if (!permittedExecution(epoch, sequence, revision)) return; // Reset between discovery and authorization sends nothing new
    const a = await postJson("/api/authorize", { scope: chosen, from: "steps" });
    if (!permittedExecution(epoch, sequence, revision)) return;
    if (!a.ok) return setMsg(r.body.error === "upstream" ? say(a) : (r.body.ok ? "The Company origin's documents pass every check. " : "The Company origin's documents have problems; see the checks. ") + say(a));
    window.location.assign(a.body.url);
  });
  const call = (auto = false) => run("call", async (epoch, sequence, revision) => {
    const r = await postJson("/api/call", { path });
    if (!permittedExecution(epoch, sequence, revision)) return;
    if (!r.ok) return setMsg(say(r));
    if (auto) setMsg("Signed in, then called the Company with the token and a fresh Poppy-Session: see the call row below.");
  });

  const realHops = Array.isArray(state?.hops) ? state.hops : [];

  // Back from a good sign-in, make the call the person came for, once. Only when the newest step is that sign-in's
  // token, so a reload of ?signin=ok after the call does not call again.
  useEffect(() => {
    resetPermit();
    if (!autoCall.current || off || busy || !state?.signedIn) return;
    autoCall.current = false;
    const last = state.steps?.[state.steps.length - 1];
    if (last?.kind === "token" && !last.error) call(true);
  }, [state, off, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const scopes = state?.discovery?.poppy?.auth?.scopes ? Object.keys(state.discovery.poppy.auth.scopes) : [];
  const notices = (
    <>
      {hosted && <p className="panel panel--warn">This hosted build explains the flow and shows an example run. Run the standalone on your machine to reach a real Company and a real authorization server.</p>}
      {hosted && sample && (
        <section className="panel" aria-labelledby="example" data-testid="example-run">
          <h2 id="example">Example run</h2>
          <p className="muted">{sample.note}</p>
          <Json value={sample.steps} label="Example run steps" hot={POPPY_HOT} />
        </section>
      )}
      {info && !info.configured && !hosted && <p className="panel panel--warn" data-testid="not-configured">Sign-in and calls need PAT_AGENT_BASE_URL (an https URL the authorization server can reach for this agent, or http://127.0.0.1:5450 for a PingOne registered client). Reading the Company works without it.</p>}
      <p className="sr-only" role="status" aria-live="polite">{msg}</p>
      {msg && <p className="panel" data-testid="msg">{msg}</p>}
      {workspaceReset?.error && <p className="panel panel--warn" role="alert" data-testid="reset-error">{workspaceReset.error}</p>}
      {info?.source === "mock" && <p className="panel" data-testid="example-steps">Mock: no requests are run while Mock is selected. Ask a question on Agent run to play its example run.</p>}
    </>
  );

  const ctx = { info, state, busy, off, scopes, scope, setScope, origin, setOrigin, issuer, setIssuer, path, setPath, useResource, setUseResource, mismatch, as, pickAs, oneClick, discover, signIn, call, stepMode, setStepMode };
  return (
    <div className="rp" data-testid="rp" data-real-ready={realReady} data-real-pending={info?.source === "real" && realSelected && !realReady}>
      {view === "unavailable" ? <>
        {inspectingReal && <h2 className="rp-title">Step by step · Real</h2>}
        {notices}
        <p className="rp-steps"><button type="button" disabled data-testid="one-click">Start flow</button></p>
      </> : <>
      {page === 1 && (stepMode ? <CallsPage ui={notices} c={ctx} /> : <AgentTab ui={notices} c={ctx} />)}
      {page === 2 && <><CallsPage ui={notices} c={ctx} /><RunObs mode={info?.source} tick={obsTick} reset={resetSignal} /></>}
      {page === 3 && <TokenPage state={state} />}
      </>}
      {inspectingReal && (realReady || stateError) && <section className="rp-page" aria-labelledby="real-state-h" data-mode="real">
        <h2 id="real-state-h" className="rp-title rp-title--sm">Current Real run</h2>
        {stateError && <p className="field-error" role="alert">{stateError}</p>}
        <p className="rp-steps"><button type="button" onClick={() => refresh()} disabled={!realReady}>Load state</button></p>
        <p className="muted" data-testid="real-hops">{realReady ? realHops.length ? `${realHops.length} recorded protocol hops: ${realHops.map((hop) => hop.kind).join(", ")}` : "No protocol hops recorded yet." : workspaceReset?.error || "Activate Real to inspect its actual server state."}</p>
      </section>}
      <Pager page={page} pages={PAGES} plainNext={page !== 3} onPage={(n) => { setPage(n); window.scrollTo?.({ top: 0 }); }} />
    </div>
  );
}
