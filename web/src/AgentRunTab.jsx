// The Agent run tab (final UI standard): the shared Console first and the unchanged Agent + Evidence Details
// on the same conversation. One handler, ask(text), takes typed and picked text (criterion 21).
//   Mock: plays the example run (/api/sample hops: invented values, throwaway keys). Nothing leaves the lab.
//   Real, Claude on: the text goes to /api/chat; Claude runs the same steps. Real, guided: a recognised question runs read → push → sign-in.
//   Either way the sign-in is a beat in the chat: one button goes to the issuer's own page; back from it, the call is made once.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ConsoleViews, { nextConsoleStep } from "./agent-run/ConsoleViews.jsx";
import ConsumerViews, { AgentSlot } from "./agent-run/ConsumerViews.jsx";
import useChatResume from "./agent-run/useChatResume.js";
import site from "./site.js";
import AgentColumn from "./agent-run/AgentColumn.jsx";
import AgentRunLayout from "./agent-run/AgentRunLayout.jsx";
import EvidenceColumn from "./components/RecordingEvidenceColumn.jsx";
import Beat from "./agent-run/Beat.jsx";
import { useRevealedHops } from "./agent-run/useRevealedHops.js";
import { nowOf } from "./agent-run/nowLine.js";
import JsonPane from "./components/JsonPane.jsx";
import { getJson, postJson } from "./api";
import { PROMPTS, STORY_PROMPTS, STORY_OVERRIDES, CONSOLE_PROMPTS, QUESTION, intentOf, replyOf, stopOf, withWords, callOf } from "./agentAsk.js";
import { storyKey } from "./story/StoryToggle.jsx";
import { POPPY_CONSOLE_GUIDE } from "./consoleGuide.js";

const CAST = ["browser", "agent", "idp", "api"];
// Topology is not evidence: these known actors have no routes until the run reports them.
export const POPPY_DEFAULT_GRAPH = {
  nodes: [
    { id: "browser", label: "You", sub: "Asks the agent and signs in" },
    { id: "agent", label: "Personal Agent", sub: "Acts for you" },
    { id: "idp", label: "PingFederate", sub: "Authorization server" },
    { id: "api", label: "Company", sub: "Resource API" },
  ],
  edges: [],
};
// "Remembered per lab" (criteria 24-26): the lab-proxy prefix, given here so a dev server at the origin root keeps the same keys.
const LAB_ID = "/poppy-demo/";
const ASK_KEY = "pat.ask"; // the question in flight across the trip to the issuer's page
const runStart = () => window.dispatchEvent(new CustomEvent("pat:run-start"));
const runEnd = (ok) => window.dispatchEvent(new CustomEvent("pat:run-end", { detail: { ok } }));
const storyPlaying = () => { try { return new URLSearchParams(window.location.search).get("story") === "1" || Boolean(sessionStorage.getItem("pat.story.playing")); } catch { return false; } };
const legacyStoryLink = () => new URLSearchParams(window.location.search).get("story") === "1";
const saved = () => { try { return JSON.parse(sessionStorage.getItem(ASK_KEY) || "null"); } catch { return null; } };
const save = (v) => { try { if (v) sessionStorage.setItem(ASK_KEY, JSON.stringify(v)); else sessionStorage.removeItem(ASK_KEY); } catch { /* not kept */ } };
const signinParam = () => { try { return new URLSearchParams(window.location.search).get("signin"); } catch { return null; } };
const dropSigninParam = () => { try { const u = new URL(window.location.href); if (u.searchParams.has("signin")) { u.searchParams.delete("signin"); window.history.replaceState(null, "", u); } } catch { /* no address */ } };
// Console owns only its run view and Details; the outer shell still owns its independent Demo/Story preference.
const ERR = { agent_not_configured: "Sign-in needs PAT_AGENT_BASE_URL (an https URL the issuer can reach for this agent). Reading the Company works without it.", discover_first: "Read the Company first.", sign_in_first: "Sign in first." };
const said = (r) => r.body?.message || ERR[r.body?.error] || r.body?.error || `HTTP ${r.status}`;

export default function AgentRunTab({ info, resetSignal = 0, onEndStory, onStoryDisplay, shellBar = {}, resetMessage = "", workspaceReset: shellWorkspaceReset = null, modeError = "", realSelected = true, modePermission = null }) {
  // The supplied permission is authoritative even before React renders a mode change.
  // Legacy isolated renders without one still require an exact source and selected Real.
  const confirmedReal = realSelected && info?.source === "real";
  const selectedMode = useRef({ source: info?.source, confirmedReal });
  selectedMode.current = { source: info?.source, confirmedReal };
  const permitted = (mode, epoch = null) => modePermission
    ? epoch ? modePermission.permitsEpoch(epoch) : modePermission.permits(mode)
    : mode === "real" ? selectedMode.current.confirmedReal : selectedMode.current.source === "mock";
  const serverMode = (confirmedReal ? permitted("real") : info?.source === "mock" && permitted("mock")) ? info.source : null;
  const mock = serverMode === "mock";
  const ready = serverMode !== null;
  const claude = confirmedReal && Boolean(info?.chatAgent?.live);
  const [turns, setTurns] = useState([]);
  const [busy, setBusy] = useState(false);
  // ?story=1 alone is a legacy Details deep link and never auto-starts Story (especially not Mock).
  // The legacy link resumes only an actual held Real sign-in. It is inert in Mock and has no mode-changing request.
  const resumeHeldStory = () => confirmedReal && permitted("real") && Number.isInteger(saved()?.mark) && Boolean(signinParam()) && legacyStoryLink();
  const explicitStory = () => { try { return !legacyStoryLink() && localStorage.getItem(storyKey(LAB_ID)) === "story"; } catch { return false; } };
  const [storyOn, setStoryOn] = useState(() => Boolean(window.__storyOn) || resumeHeldStory() || explicitStory());
  const [storyPrompt, setStoryPrompt] = useState(null);
  useEffect(() => {
    // Deferred /api/info can reveal a held friend-link Story after the initial state was computed.
    // Latch only that genuine held Real return; a bare ?story=1 still never starts Mock.
    if (resumeHeldStory()) setStoryOn(true);
  }, [ready, serverMode]);
  const [storyLanding, setStoryLanding] = useState(null);
  const [settledRun, setSettledRun] = useState(null);
  const [beat, setBeat] = useState(null); // { url }
  const [signInCancelled, setSignInCancelled] = useState(false);
  const [signInDeclined, setSignInDeclined] = useState(false);
  const [signInCancelState, setSignInCancelState] = useState("idle"); // idle | cancelling | failed
  const [selected, setSelected] = useState(null);
  const [origin, setOrigin] = useState("");
  const [issuer, setIssuer] = useState("");
  const history = useRef([]);
  const generation = useRef(0);
  const turn = turns.at(-1);
  // An unrecognized question is a conversation turn, not a replacement run: preserve the last
  // run's evidence while still allowing an actual later question to replace it immediately.
  const runTurn = turns.findLast((t) => t.status !== "nomatch");
  const hops = runTurn?.steps || [];
  // A turn exists before its hops arrive; the run is keyed only once it has hops, so the reveal plays them from the first.
  const runKey = hops.length ? runTurn.id : "";
  const live = useRevealedHops({ hops, runKey, animate: Boolean(runTurn?.animate) });

  useEffect(() => {
    const changed = (e) => setStoryOn(Boolean(e.detail?.on));
    window.addEventListener("story:view", changed);
    return () => window.removeEventListener("story:view", changed);
  }, []);
  useEffect(() => { onStoryDisplay?.(storyOn); }, [storyOn, onStoryDisplay]);
  const [draft, setDraft] = useState("");
  // The Agent run reveal is driven only by its run controller, never by a Console Story controller.
  // A fast signed-call return can finish before the separately mounted outer Story reaches its prompt.
  // Preserve the one-turn busy edge that lets ConsumerViews adopt that exact run instead of resending it.
  const completed = turn?.steps || null;
  const work = busy || !live.done;
  const currentSettled = settledRun && settledRun.id === turn?.id && settledRun.hops === completed && settledRun.work === work ? settledRun : null;
  const adoptPrompt = (value) => {
    setStoryPrompt({ text: value });
    // A held sign-in may mount its completed run and auto-filled prompt in one render. Adopt that exact settled run;
    // an empty starter (no turn body yet) must not enter the outer Story in-flight edge and loop on initial render.
    const match = storyOn && serverMode && !busy && !beat && turn && !turn.working && (!turn.restored || (Boolean(saved()?.mark) && Boolean(signinParam()))) && live.done && hops.length && turn.text &&
        String(value || "").trim().toLowerCase() === String(turn.you || "").trim().toLowerCase() && !currentSettled;
    // Only the exact prompt belonging to an unchanged, fully revealed run can be adopted; any other edit remains a normal draft.
    if (match) setStoryLanding({ id: turn.id, hops: completed, work });
  };
  useEffect(() => {
    if (!storyLanding || storyLanding.id !== turn?.id || storyLanding.hops !== completed || storyLanding.work !== work) { if (storyLanding) setStoryLanding(null); return; }
    // Let the outer ConsumerViews observe busy=true before this one-shot edge publishes busy=false.
    const timer = setTimeout(() => { setSettledRun({ id: storyLanding.id, hops: completed, work }); setStoryLanding(null); }, 0);
    return () => clearTimeout(timer);
  }, [storyLanding]);
  // Story also waits for the shared workspace-reset barrier below.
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
  const resetGenerated = () => { generation.current += 1; inspectionRead.current += 1; };
  const clear = () => { resetGenerated(); setTurns([]); setBusy(false); setBeat(null); setSignInCancelled(false); setSignInDeclined(false); setSignInCancelState("idle"); setSelected(null); setDraft(""); history.current = []; save(null); };
  // Start over (criterion 25): the same clear, and Story ends when it was running. The sign-in beat has no held call to deny.
  // The server forgets the live agent's conversation too (owner 2026-12-06), so the next message starts fresh; Mock answers the same.
  // A refused reset is tried again before the next live-agent message, and that message waits for it, so the old conversation never goes on.
  const resetChat = () => postJson("/api/chat/reset", {}).then((r) => r.ok, () => false);
  // Desktop emits once from App's run-shell callback and once natively afterwards. This
  // transaction-local guard rejects only that redundant server reset; Start over stays synchronous.
  const shellResetInFlight = useRef(false);
  const resetShellChat = () => {
    if (shellResetInFlight.current) return;
    shellResetInFlight.current = true;
    chatReset.current = resetChat().finally(() => { shellResetInFlight.current = false; });
  };
  const chatReset = useRef(null); // the Start over reset still to confirm: a promise of true (cleared) or false
  const startOver = useCallback(({ story } = {}) => { clear(); if (shellWorkspaceReset) chatReset.current = null; else resetShellChat(); if ((story || storyOn || window.__storyOn) && onEndStory) onEndStory(); }, [onEndStory, storyOn, shellWorkspaceReset]); // eslint-disable-line react-hooks/exhaustive-deps -- resetChat only posts // eslint-disable-line react-hooks/exhaustive-deps -- clear only sets state
  // Story sends story:view once, when it starts; a Story step that switches tabs mounts this tab again, and the agent column hears Story
  // only from that event. So a tab mounted while Story runs says it again (this effect runs after the column's own listener is set).
  useEffect(() => {
    if (window.__storyOn) window.dispatchEvent(new CustomEvent("story:view", { detail: { on: true } }));
  }, []);
  // App's synchronous Start over already clears this run before resetSignal changes. The signal
  // remains only its completion-message trigger for the legacy Step / Diagram destinations.
  // Canonical TopMenu's phone Reset omits the desktop bridge (BLOCKED: top-menu/TopMenu.jsx).
  // App supplies the same synchronous Start over event immediately before each workspace reset.
  const localWorkspaceReset = useRef({ pending: [], draining: null, error: null, revision: 0, blocked() { return this.pending.length > 0 || Boolean(this.error); } });
  const workspaceReset = shellWorkspaceReset || localWorkspaceReset.current;
  const workspaceFailed = Boolean(shellWorkspaceReset?.error);
  const [resetBusy, setResetBusy] = useState(false);
  const [, tickWorkspaceReset] = useState(0);
  useEffect(() => {
    if (!shellWorkspaceReset) return undefined;
    const notify = () => { setResetBusy(shellWorkspaceReset.blocked()); tickWorkspaceReset((n) => n + 1); };
    shellWorkspaceReset.onTick = notify;
    notify();
    return () => { if (shellWorkspaceReset.onTick === notify) shellWorkspaceReset.onTick = null; };
  }, [shellWorkspaceReset]);
  // App's state outlives this conditionally mounted tab. The local fallback is only for isolated renders.
  // Poppy owns this listener even when AgentColumn returns early for an empty conversation.
  // A live approval hold stays exclusively with the canonical handler: it denies first and only
  // clears when allowed. Elsewhere the double idempotent local clear is fine; App alone posts once.
  useEffect(() => {
    if (!shellWorkspaceReset || beat || live.held) return undefined;
    const bridge = () => { clear(); if ((window.__storyOn || storyOn) && onEndStory) onEndStory(); };
    window.addEventListener("lab:top-menu-reset", bridge);
    return () => window.removeEventListener("lab:top-menu-reset", bridge);
  }, [shellWorkspaceReset, beat, live.held, storyOn, onEndStory]);
  useEffect(() => {
    if (shellWorkspaceReset) return undefined;
    const pending = (event) => {
      if (!event.detail?.then) return;
      const state = workspaceReset;
      state.revision += 1;
      state.pending.push(event.detail);
      state.pending[state.pending.length - 1].finally(() => {
        const i = state.pending.indexOf(event.detail);
        if (i >= 0) state.pending.splice(i, 1);
      });
      if (!state.draining) state.draining = (async () => {
        while (state.pending.length) await Promise.allSettled(state.pending.slice());
        setResetBusy(false);
        state.draining = null;
      })();
      setResetBusy(true);
    };
    window.addEventListener("poppy:workspace-reset", pending);
    return () => window.removeEventListener("poppy:workspace-reset", pending);
  }, [shellWorkspaceReset]);
  // A confirmed Not now ends the hold, including its paused reveal. A failed cancellation stays busy and retryable.
  const storyBusy = !signInDeclined && (busy || (hops.length > 0 && !live.done)) || resetBusy || Boolean(storyLanding) || !ready;
  const knownMode = useRef(null);
  useEffect(() => {
    if (!ready) return;
    if (knownMode.current !== null && knownMode.current !== mock) clear();
    knownMode.current = mock;
  }, [ready, mock]);

  // A selected Real tab can show only the run already recorded on the server. This never starts
  // discovery, sign-in or a call, and an old read cannot cross Reset or a mode change.
  const inspectedMode = useRef(null);
  const inspectionRead = useRef(0);
  const [stateError, setStateError] = useState("");
  useEffect(() => {
    const inspection = ++inspectionRead.current;
    setStateError("");
    // The first unknown mode is only loading: useChatResume must be able to restore shown text.
    // Once a mode was known, losing it is a transition and invalidates the run and in-flight work.
    if (!ready) {
      if (inspectedMode.current !== null) { inspectedMode.current = null; clear(); }
      return;
    }
    if (inspectedMode.current !== null && inspectedMode.current !== serverMode) clear();
    inspectedMode.current = serverMode;
    if (serverMode !== "real" || signinParam() || resumeOwned.current) return;
    resumeOwned.current = true; // one idle inspection per selected Real mount; Send owns every later read
    const gen = generation.current;
    const epoch = modePermission?.capture("real");
    const revision = workspaceReset.revision;
    const valid = () => inspection === inspectionRead.current && gen === generation.current && permitted("real", epoch) && inspectedMode.current === serverMode && !workspaceReset.blocked() && workspaceReset.revision === revision;
    (async () => {
      let run;
      try { run = await getJson("/api/state"); }
      catch (error) {
        if (valid()) setStateError(`Could not load the current Real run (${error.message}). No protocol hops are assumed.`);
        return;
      }
      if (!valid()) return;
      if (!Array.isArray(run?.hops)) { setStateError("Could not load the current Real run (the response had no hops). No protocol hops are assumed."); return; }
      const hops = run.hops.filter(Boolean);
      if (!hops.length) return;
      const call = callOf(hops);
      const stop = stopOf(hops);
      const prompt = hops.find((hop) => hop.kind === "prompt")?.request?.body?.text || "The current Real run";
      const text = stop && (!call || call.verdict !== "ok") ? stop : call ? replyOf(call, { question: prompt }) : null;
      const existing = restoreWithoutState()[0];
      if (!resumeOwned.current || gen !== generation.current) return;
      const answer = existing?.status === "refused" && stop ? existing.text : text;
      setTurns([{ ...(existing || {}), id: existing?.id || `real-state-${gen}`, you: existing?.you || prompt, text: answer,
        steps: hops, working: false, restored: false, ucId: existing?.ucId,
        status: stop ? "refused" : existing?.status === "refused" ? "refused" : text ? "done" : "read-only",
        outcome: hops.some((hop) => hop.verdict === "deny") ? "DENY" : call?.verdict === "ok" ? "PERMIT" : undefined, animate: false }]);
      setStateError("");
    })();
  }, [serverMode, resetSignal, workspaceReset.revision, workspaceReset.blocked()]);

  const finish = (id, prompt, hops, { animate = true, mockRun = false, recorded = false } = {}) => {
    const call = callOf(hops);
    const stop = stopOf(hops);
    const text = stop && (!call || call.verdict !== "ok") ? stop : call ? replyOf(call, { mock: mockRun, recorded, question: prompt }) : null;
    update(id, { working: false, status: text && hops.some((h) => h.verdict === "deny" || h.verdict === "error") ? "refused" : "done", text, steps: withWords(hops, prompt, text || ""), outcome: hops.some((h) => h.verdict === "deny") ? "DENY" : call?.verdict === "ok" ? "PERMIT" : undefined, animate });
  };

  // Mock: the example run, revealed hop by hop.
  const playExample = async (id, prompt, { rebuilding = false, gen = generation.current, epoch = modePermission?.capture("mock"), revision = workspaceReset.revision } = {}) => {
    const cancelled = () => gen !== generation.current || !permitted("mock", epoch) || workspaceReset.blocked() || workspaceReset.revision !== revision || !mock;
    if (cancelled()) return false;
    let sample = null;
    try { sample = await getJson("/api/sample"); } catch { /* shown below */ }
    if (cancelled()) return false;
    if (!sample?.hops?.length) { update(id, { working: false, status: "done", text: "I could not load the example run from the lab server, so there is nothing to show." }); return false; }
    finish(id, prompt, sample.hops, { mockRun: true, recorded: sample.source === "recorded", animate: !rebuilding });
    return true;
  };

  // Real: read the Company, then push the sign-in request; the beat takes the person to the issuer's page.
  const runReal = async (id, prompt, gen, epoch) => {
    const revision = workspaceReset.revision;
    const cancelled = () => gen !== generation.current || !permitted("real", epoch) || workspaceReset.blocked() || workspaceReset.revision !== revision;
    if (!origin.trim() || !issuer.trim()) { update(id, { working: false, text: "Which Company? Type its origin and the issuer it names above the chat, then ask again." }); return false; }
    const m = await mark();
    if (gen !== generation.current) return false; // Start over while the mark was read: nothing is posted
    if (cancelled() || m === null) { if (m === null) update(id, { working: false, text: NO_SERVER }); return false; }
    const d = await postJson("/api/discover", { origin: origin.trim(), issuer: issuer.trim() });
    if (cancelled()) return false;
    let s = await stateAfter(m);
    if (cancelled()) return false;
    if (!d.ok) { finish(id, prompt, s?.hops || []); update(id, { text: said(d) }); return false; }
    if (!info?.configured) { finish(id, prompt, s?.hops || []); update(id, { text: ERR.agent_not_configured }); return false; }
    const a = await postJson("/api/authorize", { from: "run", story: storyPlaying() });
    if (cancelled()) return false;
    s = await stateAfter(m);
    if (cancelled()) return false;
    finish(id, prompt, s?.hops || []);
    if (!a.ok) { update(id, { text: said(a) }); return false; }
    update(id, { text: "I read the Company and pushed the sign-in request to its issuer. You sign in on the issuer's own page; I never see your password." });
    save({ id, prompt, mark: m });
    setBeat({ url: a.body.url, runGeneration: a.body.runGeneration });
    return true;
  };

  // Real with Claude: the model picks the steps; the run on the right is whatever they did.
  const runClaude = async (id, prompt, gen, epoch) => {
    const revision = workspaceReset.revision;
    const cancelled = () => gen !== generation.current || !permitted("real", epoch) || workspaceReset.blocked() || workspaceReset.revision !== revision;
    const company = origin.trim() && issuer.trim() ? { origin: origin.trim(), issuer: issuer.trim() } : {};
    if (chatReset.current) {
      const cleared = (await chatReset.current) || (await resetChat());
      if (gen !== generation.current) return false;
      if (!cleared) { chatReset.current = Promise.resolve(false); update(id, { working: false, text: "I could not start a fresh conversation on the server, so I did not send this. Press Reset in the header, then ask again." }); return false; }
      chatReset.current = null;
    }
    const m = await mark();
    if (cancelled()) return false; // Reset while the mark was read: nothing is posted
    if (m === null) { update(id, { working: false, text: NO_SERVER }); return false; }
    const r = await postJson("/api/chat", { text: prompt, ...company });
    if (cancelled()) return false;
    const s = await stateAfter(m);
    if (cancelled()) return false;
    finish(id, prompt, s?.hops || []);
    if (!r.ok) { update(id, { text: said(r) }); return false; }
    update(id, { text: r.body.reply || "(no reply)" });
    if (r.body.signInUrl) { save({ id, prompt, mark: m }); setBeat({ url: r.body.signInUrl, runGeneration: s?.runGeneration }); }
    return true;
  };

  const rebuild = useCallback(async (restored) => {
    if (workspaceReset.blocked()) return false;
    const revision = workspaceReset.revision;
    const gen = generation.current;
    const epoch = modePermission?.capture("mock");
    const cancelled = () => gen !== generation.current || !permitted("mock", epoch) || workspaceReset.blocked() || workspaceReset.revision !== revision || !mock;
    const prompt = restored.you || restored.said;
    const id = restored.id; // the restored turn is replaced in place, never appended or replayed as a new message
    if (cancelled()) return false;
    setTurns((old) => old.map((t) => (t.id === id ? { ...t, working: true, restored: false, steps: [], animate: false } : t)));
    setBusy(true);
    let ok = false;
    try { ok = await playExample(id, prompt, { rebuilding: true, gen, epoch, revision }); }
    finally { if (!cancelled()) { setBusy(false); runEnd(ok); } } // abandoned, not a failed/completed run
    return ok;
  }, [mock, modePermission, workspaceReset]); // deferred restoration starts after info is known; never keep the pre-confirmation mode

  const ucIdOf = (text) => PROMPTS.find((p) => p.text.toLowerCase() === String(text || "").trim().toLowerCase())?.id;
  useChatResume({ labId: LAB_ID, turns, setTurns, mode: mock ? "mock" : "real", modeKnown: ready, rebuild });
  const resumeOwned = useRef(Boolean(signinParam() && saved()));
  const restoreWithoutState = () => {
    const kept = turns.filter((t) => t.status !== "nomatch");
    return kept.length > 0 && (!Object.hasOwn(kept[0], "steps") || kept[0].steps?.length === 0) ? kept : [];
  };

  const ask = async (raw) => {
    const prompt = String(raw || "").trim().slice(0, 500);

    if (!prompt || busy || resetBusy || workspaceFailed || workspaceReset.pending.length || Boolean(storyLanding) || beat || !ready || !permitted(mock ? "mock" : "real")) return;
    // Send owns the conversation immediately. An older idle inspection cannot append its restored run after this question.
    resumeOwned.current = true;
    inspectionRead.current += 1;
    // The new working turn supersedes inspected evidence, not restored conversation text.
    // inspectionRead above prevents the old idle read from painting after this Send.
    const id = (globalThis.crypto?.randomUUID?.() || `t${Date.now()}`);

    // A question owns the conversation from this point: an idle inspection still in flight
    // must not replace it with older server hops after Send has started the actual run.
    history.current.push(prompt);
    // Claude reads any text; the guided agent only runs what it recognises and asks about the rest (sends nothing, draws nothing).
    if (!claude && !intentOf(prompt)) { setTurns((old) => [...old, { id, you: prompt, text: QUESTION, steps: [], status: "nomatch" }]); return true; }
    setSelected(null);
    const gen = generation.current;
    setBusy(true);
    setTurns((old) => [...old, { id, you: prompt, ucId: ucIdOf(prompt), working: true, steps: [] }]);
    setSignInCancelled(false);
    setSignInDeclined(false);
    setSignInCancelState("idle");
    const resetRevision = workspaceReset.revision;
    const epoch = modePermission?.capture(mock ? "mock" : "real");
    runStart();
    // The controlled preset fill stays visible through submission. Do not clear it here: a newer
    // draft typed while the request is in flight is the visitor's next message, never ours to erase.
    let ok = false;
    try { ok = mock ? await playExample(id, prompt, { gen, epoch, revision: resetRevision }) : claude ? await runClaude(id, prompt, gen, epoch) : await runReal(id, prompt, gen, epoch); }
    catch { update(id, { working: false, text: NO_SERVER }); }
    finally { if (gen === generation.current) { setBusy(false); runEnd(ok); } } // abandoned by Reset or a mode switch: cancelled, not failed
  };

  // Back from the issuer's page (?signin=ok|error): restore the question, draw the run, and make the call once.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !ready || mock || !permitted("real")) return;
    const q = signinParam();
    const pending = saved();
    if (!q || !pending) return;
    resumed.current = true;
    dropSigninParam(); save(null);
    (async () => {
      const gen = generation.current;
      const epoch = modePermission?.capture("real");
      const revision = workspaceReset.revision;
      const cancelled = () => gen !== generation.current || !permitted("real", epoch) || workspaceReset.blocked() || workspaceReset.revision !== revision;
      const m = Number.isInteger(pending.mark) ? pending.mark : 0;
      setBusy(true);
      setTurns((old) => [...old.filter((t) => t.id !== pending.id), { id: pending.id, you: pending.prompt, working: true, steps: [] }]);
      runStart();
      let ok = false;
      try {
        const s = await state();
        if (cancelled()) return; // Reset closes this continuation, including during off-tab unmounts.
        const last = s?.steps?.at(-1);
        let called = null;
        if (q === "ok" && last?.kind === "token" && !last.error && s.signedIn) called = await postJson("/api/call", { path: "/poppy/api/v1/me" });
        if (cancelled()) return;
        const after = await stateAfter(m);
        if (cancelled()) return;
        finish(pending.id, pending.prompt, after?.hops || []);
        // The Company did not answer: no call step is logged, so the run ends at the token and the chat says why.
        if (called && !called.ok) update(pending.id, { text: said(called) });
        ok = Boolean(after) && (!called || called.ok);
      } catch { update(pending.id, { working: false, text: NO_SERVER }); }
      // A resume abandoned by Reset or a mode switch was cancelled, not failed: Story hears nothing from it.
      finally { if (gen === generation.current) { setBusy(false); runEnd(ok); } }
    })();
  }, [ready, mock]);

  const goSignIn = useCallback(() => { if (!beat || !permitted("real") || workspaceReset.blocked()) return; const url = beat?.url; setBeat(null); if (url) window.location.assign(url); }, [beat, workspaceReset, modePermission]);
  const cancelSignIn = useCallback(async () => {
    if (signInCancelState === "cancelling" || !permitted("real") || workspaceReset.blocked()) return;
    const gen = generation.current;
    const epoch = modePermission?.capture("real");
    const revision = workspaceReset.revision;
    const cancelled = () => gen !== generation.current || !permitted("real", epoch) || workspaceReset.blocked() || workspaceReset.revision !== revision;
    setSignInCancelState("cancelling");
    setSignInCancelled(true); // a cancellation attempt cannot turn an in-flight capture into a download
    try {
      const result = await postJson("/api/recordings/cancel", { useCase: "poppy-demo", runGeneration: beat?.runGeneration });
      if (cancelled()) return; // Reset or a mode change already owns this conversation.
      if (!result.ok) { setSignInCancelled(false); setSignInCancelState("failed"); return; }
      setBeat(null); setSignInCancelled(true); setSignInDeclined(true); setSignInCancelState("idle"); save(null);
    } catch {
      if (!cancelled()) { setSignInCancelled(false); setSignInCancelState("failed"); }
    }
  }, [signInCancelState, beat, workspaceReset, modePermission]);

  // Preset prompts stay in the Console's left rail. Never duplicate them beneath Chat.
  const status = beat ? "waiting" : busy || live.playing ? "running" : turn?.outcome === "DENY" ? "refused" : turns.length ? "done" : "ready";
  const decision = useMemo(() => {
    if (!live.done || !runTurn?.outcome) return null;
    return runTurn.outcome === "PERMIT" ? { outcome: "PERMIT", text: "The Company answered the signed call." } : { outcome: "DENY", text: stopOf(hops) || "Refused." };
  }, [live.done, runTurn, hops]);
  const blurb = mock
    ? info?.recorded
      ? "Mock replays a recorded run with scrubbed values: it reaches no Company and no issuer. Ask about your trips, bookings, flight status, seats, or profile and watch each request draw on the right."
      : "Mock plays an example run with invented values and throwaway keys: it reaches no Company and no issuer. Ask about your trips, bookings, flight status, seats, or profile and watch each request draw on the right."
    : `Ask about your trips, bookings, flight status, seats, or profile. I read the Company's documents, send you to its issuer to sign in, then call its API with a Poppy-Session I sign for that one call.${claude ? ` I'm running on Claude (${info.chatAgent.model}).` : ""}`;

  const beatNode = beat && (
    <Beat title="Sign in at the issuer" steps={["Company read", "Request pushed", "You sign in", "Token", "Signed call"]} currentStep={2} phase="pending" generation={generation.current}
      actions={<div className="beat__actions"><button type="button" className="primary" data-testid="signin-go" aria-disabled={resetBusy ? "true" : undefined} onClick={goSignIn}>Go to the sign-in page</button><button type="button" data-testid="signin-cancel" aria-disabled={signInCancelState === "cancelling" || resetBusy ? "true" : undefined} onClick={cancelSignIn}>{signInCancelState === "cancelling" ? "Cancelling…" : signInCancelState === "failed" ? "Try Not now again" : "Not now"}</button></div>}>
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
      onStartOver={startOver}
      starter={{ title: "Your personal agent", blurb }}
      // The newest turn shows the live reveal; its answer and verdict wait until the last hop is drawn, so the reply never runs ahead of the run.
      turns={turns.map((t) => (t === runTurn && t.steps?.length ? (live.done ? { ...t, steps: live.shown } : { ...t, steps: live.shown, working: true, text: undefined, outcome: undefined }) : t))}
      scrollKey={`${turns.length}-${turn?.text || ""}-${live.shown.length}`}
      chipOptOut
      panel={<>{company}{modeError && <p className="field-error" role="alert" data-testid="mode-error">{modeError}</p>}{stateError && <p className="field-error" role="alert" data-testid="real-state-error">{stateError}</p>}<p className="sr-only" role="status" aria-live="polite" data-testid="agent-reset-status">{resetMessage}</p></>}
      composer={{ kind: "chat", value: storyOn ? storyPrompt?.text || "" : draft, onChange: storyOn ? adoptPrompt : setDraft,
        onSubmit: () => { const prompt = storyOn ? storyPrompt?.text : draft; setStoryPrompt(null); return ask(prompt); },
        running: busy || resetBusy || Boolean(storyLanding) || Boolean(beat) || !ready,
        step: { disabled: resetBusy || workspaceFailed || !nextConsoleStep({ hops, live }), onStep: live.stepForward, title: "Reveal one entry from the current run; sends nothing" },
        maxLength: 500, placeholder: "Ask about your airline trips…", history: history.current }}
    />
  );
  const evidence = (
    <EvidenceColumn hops={hops} shown={live.shown} flowControls={live} selected={selected} onSelect={setSelected} onCloseDetail={() => setSelected(null)}
      decision={decision} started={hops.length > 0} runKey={runKey} working={busy || live.playing || signInCancelled}
      JsonView={JsonPane} starterCast={CAST} real={!mock} holding={Boolean(beat)} onReplay={live.replay} onSkip={live.playing ? live.skip : undefined} saveTurns={runTurn ? [runTurn] : []}
      hint="Pick a step to see the actual request and response." />
  );
  // The kit owns this layout. The explicit lab-owned element makes the contract discoverable without
  // changing the vendored spread in ConsoleViews: it clones this element with its evidence, view and agent.
  const layout = <AgentRunLayout onStartOver={startOver} />;
  const details = (
    // data-hops: the drawn rows as n:kind:verdict, so Story and the take find a row by what it is, not by its position.
    <section className="agent-tab" aria-label="Agent run" data-testid="agent-run-tab" data-hops={live.shown.map((h) => `${h.n}:${h.kind}:${h.verdict}`).join(" ")}>
      <h1 className="sr-only">Chat with your personal agent and the requests it makes</h1>
      <main className="ca-page" aria-label="Agent run" data-testid="agent-run-main"><AgentSlot view="details" /></main>
    </section>
  );
  if (storyOn) return <ConsumerViews key="outer-story" labId={LAB_ID} site={site} prompts={STORY_PROMPTS[serverMode] || PROMPTS} busy={storyBusy} onAsk={ask}
    shellBar={shellBar} agent={agent} layoutProps={{ layout, evidence, onStartOver: startOver, labId: LAB_ID }} details={details} graph={hops.length ? undefined : POPPY_DEFAULT_GRAPH} poppyFlow
    story={{ mode: serverMode, modeKnown: serverMode !== null, overrides: STORY_OVERRIDES[serverMode], runHops: () => hops, held: Boolean(beat), ...(signInDeclined ? { holdApproved: false } : {}), answerHold: () => {} }} />;
  return <ConsoleViews labId={LAB_ID} intro={POPPY_CONSOLE_GUIDE} prompts={CONSOLE_PROMPTS} usedPrompts={turns.map((t) => t.you ?? t.said)} busy={busy || resetBusy || (hops.length > 0 && !live.done) || !ready} onFill={setDraft} onAsk={ask}
    shellBar={shellBar} agent={agent} graph={hops.length ? undefined : POPPY_DEFAULT_GRAPH} layoutProps={{ layout, evidence, onStartOver: startOver, labId: LAB_ID }} details={details} poppyFlow
    run={{ hops, shown: live.shown, live, selected, onSelect: setSelected, runKey, JsonView: JsonPane, mode: serverMode }} />;
}
