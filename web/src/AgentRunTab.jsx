// The Agent run tab (final UI standard): the shared Console first, with the unchanged Agent + Evidence Details and Classic views
// on the same conversation. One handler, ask(text), takes typed and picked text (criterion 21).
//   Mock: plays the example run (/api/sample hops: invented values, throwaway keys). Nothing leaves the lab.
//   Real, Claude on: the text goes to /api/chat; Claude runs the same steps. Real, guided: a recognised question runs read → push → sign-in.
//   Either way the sign-in is a beat in the chat: one button goes to the issuer's own page; back from it, the call is made once.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ConsoleViews from "./agent-run/ConsoleViews.jsx";
import useChatResume from "./agent-run/useChatResume.js";
import site from "./site.js";
import AgentColumn from "./agent-run/AgentColumn.jsx";
import { AgentSlot } from "./agent-run/ConsumerViews.jsx";
import EvidenceColumn from "./components/RecordingEvidenceColumn.jsx";
import Beat from "./agent-run/Beat.jsx";
import { useRevealedHops } from "./agent-run/useRevealedHops.js";
import { nowOf } from "./agent-run/nowLine.js";
import JsonPane from "./components/JsonPane.jsx";
import { getJson, postJson } from "./api";
import { PROMPTS, STORY_PROMPTS, STORY_OVERRIDES, CONSOLE_PROMPTS, QUESTION, intentOf, replyOf, stopOf, withWords, callOf } from "./agentAsk.js";
import { readView } from "./story/StoryToggle.jsx";
import { POPPY_CONSOLE_GUIDE } from "./consoleGuide.js";

const CAST = ["browser", "agent", "idp", "api"];
// "Remembered per lab" (criteria 24-26): the lab-proxy prefix, given here so a dev server at the origin root keeps the same keys.
const LAB_ID = "/poppy-demo/";
const ASK_KEY = "pat.ask"; // the question in flight across the trip to the issuer's page
const runStart = () => window.dispatchEvent(new CustomEvent("pat:run-start"));
const runEnd = (ok) => window.dispatchEvent(new CustomEvent("pat:run-end", { detail: { ok } }));
const storyPlaying = () => { try { return new URLSearchParams(window.location.search).get("story") === "1" || Boolean(sessionStorage.getItem("pat.story.playing")); } catch { return false; } };
const saved = () => { try { return JSON.parse(sessionStorage.getItem(ASK_KEY) || "null"); } catch { return null; } };
const save = (v) => { try { if (v) sessionStorage.setItem(ASK_KEY, JSON.stringify(v)); else sessionStorage.removeItem(ASK_KEY); } catch { /* not kept */ } };
const signinParam = () => { try { return new URLSearchParams(window.location.search).get("signin"); } catch { return null; } };
const dropSigninParam = () => { try { const u = new URL(window.location.href); if (u.searchParams.has("signin")) { u.searchParams.delete("signin"); window.history.replaceState(null, "", u); } } catch { /* no address */ } };
// The kit publishes its outer busy value to Story and uses it to guard the fallback send.
const StoryConsoleViews = ({ story, ...props }) => {
  // Busy is a Story callback, but the kit reads it as a boolean while rendering (and passes that boolean to its host).
  // Evaluate it in a separate render, so Classic receives the current value rather than one frozen for Story's lifetime.
  const [running, setRunning] = useState(Boolean(props.busy));
  const value = typeof story?.busy === "function" ? story.busy() : (story?.busy ?? props.busy);
  // Layout synchronization is required: ConsumerViews observes Story after render, so a passive effect would skip a one-render settling edge.
  useLayoutEffect(() => { setRunning(Boolean(value)); }, [value]);
  return <ConsoleViews {...props} classic={{ ...props.classic, story }} busy={running} />;
};
const ERR = { agent_not_configured: "Sign-in needs PAT_AGENT_BASE_URL (an https URL the issuer can reach for this agent). Reading the Company works without it.", discover_first: "Read the Company first.", sign_in_first: "Sign in first." };
const said = (r) => r.body?.message || ERR[r.body?.error] || r.body?.error || `HTTP ${r.status}`;

export default function AgentRunTab({ info, resetSignal = 0, onEndStory, shellBar = {}, resetMessage = "" }) {
  const mock = info?.source === "mock" || (info && info.source == null && info.hosted === true);
  const serverMode = info?.source === "mock" || info?.source === "real" ? info.source : null;
  const ready = info !== undefined && info !== null;
  const claude = Boolean(info?.chatAgent?.live);
  const [turns, setTurns] = useState([]);
  const [busy, setBusy] = useState(false);
  const [storyOn, setStoryOn] = useState(() => Boolean(window.__storyOn) || readView(LAB_ID) === "story");
  const [storyPrompt, setStoryPrompt] = useState(null);
  const [storyLanding, setStoryLanding] = useState(null);
  const [settledRun, setSettledRun] = useState(null);
  const [beat, setBeat] = useState(null); // { url }
  const [signInCancelled, setSignInCancelled] = useState(false);
  const [signInCancelState, setSignInCancelState] = useState("idle"); // idle | cancelling | failed
  const [selected, setSelected] = useState(null);
  const [origin, setOrigin] = useState("");
  const [issuer, setIssuer] = useState("");
  const history = useRef([]);
  const generation = useRef(0);
  const turn = turns.at(-1);
  const hops = turn?.steps || [];
  // A turn exists before its hops arrive; the run is keyed only once it has hops, so the reveal plays them from the first.
  const runKey = hops.length ? turn.id : "";
  const live = useRevealedHops({ hops, runKey, animate: Boolean(turn?.animate) });

  useEffect(() => {
    const changed = (e) => setStoryOn(Boolean(e.detail?.on));
    window.addEventListener("story:view", changed);
    return () => window.removeEventListener("story:view", changed);
  }, []);
  // A fast returning sign-in can finish before Story's lazy opening fills its matching prompt. Give the unchanged host
  // one ordinary busy edge to adopt that completed run, rather than sending discovery and authorization again.
  const completed = turn?.steps || null;
  const work = busy || !live.done;
  const currentSettled = settledRun && settledRun.id === turn?.id && settledRun.hops === completed && settledRun.work === work ? settledRun : null;
  const adoptPrompt = (value) => {
    setStoryPrompt({ text: value });
    const match = storyOn && serverMode && !busy && !beat && turn && !turn.working && !turn.restored && live.done && hops.length && turn.text &&
        String(value || "").trim().toLowerCase() === String(turn.you || "").trim().toLowerCase() && !currentSettled;
    // Only the exact prompt belonging to an unchanged, fully revealed run can be adopted; any other edit remains a normal draft.
    if (match) {
      setStoryLanding({ id: turn.id, hops: completed, work });
    }
  };
  useEffect(() => {
    if (!storyLanding || storyLanding.id !== turn?.id || storyLanding.hops !== completed || storyLanding.work !== work) { if (storyLanding) setStoryLanding(null); return; }
    // The separate busy wrapper publishes its change in a child effect. Wait one timer turn before ending this one-shot edge,
    // so ConsumerViews' render effect can observe busy=true before the wrapper publishes busy=false on the following render.
    const timer = setTimeout(() => { setSettledRun({ id: storyLanding.id, hops: completed, work }); setStoryLanding(null); }, 0);
    return () => clearTimeout(timer);
  }, [storyLanding]);
  const storyBusy = () => busy || Boolean(storyLanding) || (hops.length > 0 && !live.done) || !ready;

  useEffect(() => { if (info?.defaults?.origin) { setOrigin((v) => v || info.defaults.origin); setIssuer((v) => v || info.defaults.issuer || ""); } }, [info]);
  const update = (id, patch) => setTurns((old) => old.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const state = async () => { try { return await getJson("/api/state"); } catch { return null; } };
  // Each question marks the step log first and draws only what was logged after the mark, so a question that logs nothing
  // (a Company that does not answer, a Claude reply with no tool) never redraws the last run or its verdict.
  // A mark that cannot be read is null: the question stops rather than fall back to 0, which would redraw every earlier step.
  const mark = async () => { const s = await state(); return s ? (s.seq ?? 0) : null; };
  const NO_SERVER = "The lab server did not answer.";
  const stateAfter = async (m) => { try { return await getJson(`/api/state?after=${m}`); } catch { return null; } };

  // Reset clears the chat, the run, what was tried and a sign-in in flight. Switching Mock and Real does the same, so neither mode shows the other's.
  const clear = () => { generation.current += 1; setTurns([]); setBusy(false); setBeat(null); setSignInCancelled(false); setSignInCancelState("idle"); setSelected(null); history.current = []; save(null); };
  // Start over (criterion 25): the same clear, and Story ends when it was running. The sign-in beat has no held call to deny.
  // The server forgets the live agent's conversation too (owner 2026-12-06), so the next message starts fresh; Mock answers the same.
  // A refused reset is tried again before the next live-agent message, and that message waits for it, so the old conversation never goes on.
  const resetChat = () => postJson("/api/chat/reset", {}).then((r) => r.ok, () => false);
  const chatReset = useRef(null); // the Start over reset still to confirm: a promise of true (cleared) or false
  const startOver = useCallback(({ story } = {}) => { clear(); chatReset.current = resetChat(); if (story && onEndStory) onEndStory(); }, [onEndStory]); // eslint-disable-line react-hooks/exhaustive-deps -- resetChat only posts // eslint-disable-line react-hooks/exhaustive-deps -- clear only sets state
  // Story sends story:view once, when it starts; a Story step that switches tabs mounts this tab again, and the agent column hears Story
  // only from that event. So a tab mounted while Story runs says it again (this effect runs after the column's own listener is set).
  useEffect(() => { if (window.__storyOn) window.dispatchEvent(new CustomEvent("story:view", { detail: { on: true } })); }, []);
  const firstReset = useRef(resetSignal);
  useEffect(() => {
    if (firstReset.current === resetSignal) return;
    firstReset.current = resetSignal;
    clear();
  }, [resetSignal]);
  const knownMode = useRef(null);
  useEffect(() => {
    if (!ready) return;
    if (knownMode.current !== null && knownMode.current !== mock) clear();
    knownMode.current = mock;
  }, [ready, mock]);

  const finish = (id, prompt, hops, { animate = true, mockRun = false, recorded = false } = {}) => {
    const call = callOf(hops);
    const stop = stopOf(hops);
    const text = stop && (!call || call.verdict !== "ok") ? stop : call ? replyOf(call, { mock: mockRun, recorded }) : null;
    update(id, { working: false, status: text && hops.some((h) => h.verdict === "deny" || h.verdict === "error") ? "refused" : "done", text, steps: withWords(hops, prompt, text || ""), outcome: hops.some((h) => h.verdict === "deny") ? "DENY" : call?.verdict === "ok" ? "PERMIT" : undefined, animate });
  };

  // Mock: the example run, revealed hop by hop.
  const playExample = async (id, prompt, { rebuilding = false } = {}) => {
    let sample = null;
    try { sample = await getJson("/api/sample"); } catch { /* shown below */ }
    if (!sample?.hops?.length) { update(id, { working: false, status: "done", text: "I could not load the example run from the lab server, so there is nothing to show." }); return false; }
    finish(id, prompt, sample.hops, { mockRun: true, recorded: sample.source === "recorded", animate: !rebuilding });
    return true;
  };

  // Real: read the Company, then push the sign-in request; the beat takes the person to the issuer's page.
  const runReal = async (id, prompt, gen) => {
    if (!origin.trim() || !issuer.trim()) { update(id, { working: false, text: "Which Company? Type its origin and the issuer it names above the chat, then ask again." }); return false; }
    const m = await mark();
    if (gen !== generation.current) return false; // Start over while the mark was read: nothing is posted
    if (m === null) { update(id, { working: false, text: NO_SERVER }); return false; }
    const d = await postJson("/api/discover", { origin: origin.trim(), issuer: issuer.trim() });
    if (gen !== generation.current) return false;
    let s = await stateAfter(m);
    if (!d.ok) { finish(id, prompt, s?.hops || []); update(id, { text: said(d) }); return false; }
    if (!info?.configured) { finish(id, prompt, s?.hops || []); update(id, { text: ERR.agent_not_configured }); return false; }
    const a = await postJson("/api/authorize", { from: "run", story: storyPlaying() });
    if (gen !== generation.current) return false;
    s = await stateAfter(m);
    finish(id, prompt, s?.hops || []);
    if (!a.ok) { update(id, { text: said(a) }); return false; }
    update(id, { text: "I read the Company and pushed the sign-in request to its issuer. You sign in on the issuer's own page; I never see your password." });
    save({ id, prompt, mark: m });
    setBeat({ url: a.body.url, runGeneration: a.body.runGeneration });
    return true;
  };

  // Real with Claude: the model picks the steps; the run on the right is whatever they did.
  const runClaude = async (id, prompt, gen) => {
    const company = origin.trim() && issuer.trim() ? { origin: origin.trim(), issuer: issuer.trim() } : {};
    if (chatReset.current) {
      const cleared = (await chatReset.current) || (await resetChat());
      if (gen !== generation.current) return false;
      if (!cleared) { chatReset.current = Promise.resolve(false); update(id, { working: false, text: "I could not start a fresh conversation on the server, so I did not send this. Press Reset in the header, then ask again." }); return false; }
      chatReset.current = null;
    }
    const m = await mark();
    if (gen !== generation.current) return false; // Start over while the mark was read: nothing is posted
    if (m === null) { update(id, { working: false, text: NO_SERVER }); return false; }
    const r = await postJson("/api/chat", { text: prompt, ...company });
    if (gen !== generation.current) return false;
    const s = await stateAfter(m);
    finish(id, prompt, s?.hops || []);
    if (!r.ok) { update(id, { text: said(r) }); return false; }
    update(id, { text: r.body.reply || "(no reply)" });
    if (r.body.signInUrl) { save({ id, prompt, mark: m }); setBeat({ url: r.body.signInUrl, runGeneration: s?.runGeneration }); }
    return true;
  };

  const rebuild = useCallback(async (restored) => {
    const prompt = restored.you || restored.said;
    const id = restored.id; // the restored turn is replaced in place, never appended or replayed as a new message
    setTurns((old) => old.map((t) => (t.id === id ? { ...t, working: true, restored: false, steps: [], animate: false } : t)));
    setBusy(true);
    let ok = false;
    try { ok = await playExample(id, prompt, { rebuilding: true }); }
    finally { setBusy(false); runEnd(ok); }
    return ok;
  }, []);

  const ucIdOf = (text) => PROMPTS.find((p) => p.text.toLowerCase() === String(text || "").trim().toLowerCase())?.id;
  useChatResume({ labId: LAB_ID, turns, setTurns, mode: mock ? "mock" : "real", modeKnown: ready, rebuild });

  const ask = async (raw) => {
    const prompt = String(raw || "").trim().slice(0, 500);
    if (!prompt || busy || Boolean(storyLanding) || beat || !ready) return;
    const id = (globalThis.crypto?.randomUUID?.() || `t${Date.now()}`);
    history.current.push(prompt);
    setSelected(null);
    // Claude reads any text; the guided agent only runs what it recognises and asks about the rest (sends nothing, draws nothing).
    if (!claude && !intentOf(prompt)) { setTurns((old) => [...old, { id, you: prompt, text: QUESTION, steps: [], status: "nomatch" }]); return; }
    const gen = generation.current;
    setBusy(true);
    setTurns((old) => [...old, { id, you: prompt, ucId: ucIdOf(prompt), working: true, steps: [] }]);
    setSignInCancelled(false);
    setSignInCancelState("idle");
    runStart();
    let ok = false;
    try { ok = mock ? await playExample(id, prompt) : claude ? await runClaude(id, prompt, gen) : await runReal(id, prompt, gen); }
    catch { update(id, { working: false, text: NO_SERVER }); }
    finally { if (gen === generation.current) { setBusy(false); runEnd(ok); } } // abandoned by Reset or a mode switch: cancelled, not failed
  };

  // Back from the issuer's page (?signin=ok|error): restore the question, draw the run, and make the call once.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !ready || mock) return;
    const q = signinParam();
    const pending = saved();
    if (!q || !pending) return;
    resumed.current = true;
    dropSigninParam(); save(null);
    (async () => {
      const gen = generation.current;
      const m = Number.isInteger(pending.mark) ? pending.mark : 0;
      setBusy(true);
      setTurns((old) => [...old.filter((t) => t.id !== pending.id), { id: pending.id, you: pending.prompt, working: true, steps: [] }]);
      runStart();
      let ok = false;
      try {
        const s = await state();
        if (gen !== generation.current) return; // Start over or Reset while the state was read: the signed call never goes out
        const last = s?.steps?.at(-1);
        let called = null;
        if (q === "ok" && last?.kind === "token" && !last.error && s.signedIn) called = await postJson("/api/call", { path: "/poppy/api/v1/me" });
        const after = await stateAfter(m);
        if (gen !== generation.current) return;
        finish(pending.id, pending.prompt, after?.hops || []);
        // The Company did not answer: no call step is logged, so the run ends at the token and the chat says why.
        if (called && !called.ok) update(pending.id, { text: said(called) });
        ok = Boolean(after) && (!called || called.ok);
      } catch { update(pending.id, { working: false, text: NO_SERVER }); }
      // A resume abandoned by Reset or a mode switch was cancelled, not failed: Story hears nothing from it.
      finally { if (gen === generation.current) { setBusy(false); runEnd(ok); } }
    })();
  }, [ready, mock]);

  const goSignIn = useCallback(() => { const url = beat?.url; setBeat(null); if (url) window.location.assign(url); }, [beat]);
  const cancelSignIn = useCallback(async () => {
    if (signInCancelState === "cancelling") return;
    const gen = generation.current;
    setSignInCancelState("cancelling");
    setSignInCancelled(true); // a cancellation attempt cannot turn an in-flight capture into a download
    try {
      const result = await postJson("/api/recordings/cancel", { useCase: "poppy-demo", runGeneration: beat?.runGeneration });
      if (gen !== generation.current) return; // Start over/mode change already owns the reset
      if (!result.ok) { setSignInCancelled(false); setSignInCancelState("failed"); return; }
      setBeat(null); setSignInCancelled(true); setSignInCancelState("idle"); save(null);
    } catch {
      if (gen === generation.current) { setSignInCancelled(false); setSignInCancelState("failed"); }
    }
  }, [signInCancelState, beat]);

  const tried = new Set(history.current);
  const chips = { label: "Try one", items: PROMPTS.map((p) => ({ id: p.id, text: p.text, onPick: () => ask(p.text), pressed: tried.has(p.text) })) };
  const picker = { heading: "All prompts", label: "All prompts", groups: [{ label: "Runs here", items: PROMPTS.map((p) => ({ id: p.id, text: p.text, testId: `prompt-${p.id}`, onPick: () => ask(p.text) })) }] };
  const status = beat ? "waiting" : busy || live.playing ? "running" : turn?.outcome === "DENY" ? "refused" : turns.length ? "done" : "ready";
  const decision = useMemo(() => {
    if (!live.done || !turn?.outcome) return null;
    return turn.outcome === "PERMIT" ? { outcome: "PERMIT", text: "The Company answered the signed call." } : { outcome: "DENY", text: stopOf(hops) || "Refused." };
  }, [live.done, turn, hops]);
  const blurb = mock
    ? info?.recorded
      ? "Mock replays a recorded run with scrubbed values: it reaches no Company and no issuer. Ask about your order and watch each request draw on the right."
      : "Mock plays an example run with invented values and throwaway keys: it reaches no Company and no issuer. Ask about your order and watch each request draw on the right."
    : `Ask about your order. I read the Company's documents, send you to its issuer to sign in, then call its API with a Poppy-Session I sign for that one call.${claude ? ` I'm running on Claude (${info.chatAgent.model}).` : ""}`;

  const beatNode = beat && (
    <Beat title="Sign in at the issuer" steps={["Company read", "Request pushed", "You sign in", "Token", "Signed call"]} currentStep={2} phase="pending" generation={generation.current}
      actions={<div className="beat__actions"><button type="button" className="primary" data-testid="signin-go" onClick={goSignIn}>Go to the sign-in page</button><button type="button" data-testid="signin-cancel" aria-disabled={signInCancelState === "cancelling" ? "true" : undefined} onClick={cancelSignIn}>{signInCancelState === "cancelling" ? "Cancelling…" : signInCancelState === "failed" ? "Try Not now again" : "Not now"}</button></div>}>
      <p>The issuer signs you in on its own page and sends you back here with a one-time code. The agent never sees your password.</p>
      {signInCancelState === "failed" && <p role="alert" data-testid="signin-cancel-error">The server could not cancel this pending sign-in. Nothing was cleared locally; try Not now again or choose Go to the sign-in page.</p>}
    </Beat>
  );

  const company = !mock && ready && !info?.defaults?.origin && (
    <fieldset className="agent-company" data-testid="agent-company" disabled={busy}>
      <legend>Which Company?</legend>
      <label htmlFor="agent-origin">Company origin</label>
      <input id="agent-origin" data-testid="agent-origin" value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="https://company.example" maxLength={300} autoComplete="off" spellCheck={false} />
      <label htmlFor="agent-issuer">Authorization server issuer</label>
      <input id="agent-issuer" data-testid="agent-issuer" value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="https://pf.example:9031" maxLength={300} autoComplete="off" spellCheck={false} />
    </fieldset>
  );

  const agent = (
    <AgentColumn
      agent={{ initials: "PA", name: "Personal agent", actingFor: "you" }}
      status={status}
      now={nowOf(live)}
      beat={beatNode}
      starter={{ title: "Your personal agent", blurb }}
      // The newest turn shows the live reveal; its answer and verdict wait until the last hop is drawn, so the reply never runs ahead of the run.
      turns={turns.map((t) => (t === turn && t.steps?.length ? (live.done ? { ...t, steps: live.shown } : { ...t, steps: live.shown, working: true, text: undefined, outcome: undefined }) : t))}
      scrollKey={`${turns.length}-${turn?.text || ""}-${live.shown.length}`}
      chips={chips}
      picker={picker}
      panel={<>{company}<p className="sr-only" role="status" aria-live="polite" data-testid="agent-reset-status">{resetMessage}</p></>}
      composer={{ kind: "chat", onSubmit: (value) => { const prompt = storyOn ? storyPrompt?.text : value; setStoryPrompt(null); ask(prompt); }, running: busy || Boolean(storyLanding) || Boolean(beat) || !ready,
        ...(storyOn ? { value: storyPrompt?.text || "", onChange: adoptPrompt } : {}), maxLength: 500, placeholder: "Ask your agent…", history: history.current }}
    />
  );
  const evidence = (
    <EvidenceColumn hops={hops} shown={live.shown} selected={selected} onSelect={setSelected} onCloseDetail={() => setSelected(null)}
      decision={decision} started={hops.length > 0} runKey={runKey} working={busy || live.playing || signInCancelled}
      JsonView={JsonPane} starterCast={CAST} real={!mock} holding={Boolean(beat)} onReplay={live.replay} onSkip={live.playing ? live.skip : undefined} saveTurns={turn ? [turn] : []}
      hint="Pick a step to see the actual request and response." />
  );
  const details = (
    // data-hops: the drawn rows as n:kind:verdict, so Story and the take find a row by what it is, not by its position.
    <section className="agent-tab" aria-label="Agent run" data-testid="agent-run-tab" data-hops={live.shown.map((h) => `${h.n}:${h.kind}:${h.verdict}`).join(" ")}>
      <h1 className="sr-only">Chat with your personal agent and the requests it makes</h1>
      <main className="ca-page" aria-label="Agent run" data-testid="agent-run-main"><AgentSlot /></main>
    </section>
  );
  return <StoryConsoleViews labId={LAB_ID} intro={POPPY_CONSOLE_GUIDE} prompts={CONSOLE_PROMPTS} busy={busy || (hops.length > 0 && !live.done) || !ready} onAsk={ask}
    shellBar={shellBar} agent={agent} layoutProps={{ evidence, onStartOver: startOver, labId: LAB_ID }} details={details}
    run={{ hops, shown: live.shown, live, selected, onSelect: setSelected, runKey, JsonView: JsonPane, mode: serverMode, decision }}
    classic={{ site, prompts: STORY_PROMPTS[serverMode] || PROMPTS }}
    story={{ mode: serverMode, modeKnown: serverMode !== null, overrides: STORY_OVERRIDES[serverMode], busy: storyBusy, runHops: () => hops, held: Boolean(beat), answerHold: () => {} }}>
  </StoryConsoleViews>;
}
