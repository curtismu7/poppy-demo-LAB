import { useCallback, useEffect, useRef, useState } from "react";
import fs from "node:fs";
import RunPanel from "./components/RunPanel";
import AgentRunTab from "./AgentRunTab.jsx";
import DiagramTab from "./components/DiagramTab";
import { getJson, postJson, resetWorkspace } from "./api";

import { applyFontSize } from "./top-menu/TopMenu.jsx";
import { clearChat } from "./agent-run/chatResume.js";
import ShellBar from "./top-menu/ShellBar.jsx";
import TalkTrackDialog from "./talk-track/TalkTrackDialog.jsx";
import { useStoryView } from "./story/StoryToggle.jsx";
import ModeModal from "./mode-modal/ModeModal.jsx";
import { createModePermission } from "./modePermission.js";

const VERSION = (() => { try { return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version || null; } catch { return null; } })();

export const STORY_PREFIX = "/poppy-demo/";
export const TABS = [
  { id: "run", label: "Agent run" },
  { id: "steps", label: "Step by step" },
  { id: "diagram", label: "Diagram" },
  { id: "why", label: "Why Poppy" },
  { id: "talk", label: "Talk track" },
];
// The Real-or-mock modal's lines (shared/mode-modal). It waits for the exact source from /api/info: loading and failure have no modal.
export const MODE_LINES = {
  mock: "This plays an example run with invented values and throwaway keys. It reaches no Company and no issuer. When Real is available in the menu, switch there to run the steps yourself.",
  mockWithRecordings: "Nothing on this page reaches a real system. Some runs replay a scrubbed recording of a real one.",
  real: "This agent talks to the real Company and the real authorization server (PingFederate, or PingOne) you name. The chat agent also calls Claude when an Anthropic key is set; nothing else is contacted. Only the person (a demo user) and the agent are test data.",
};

// Diagram is the landing page on a fresh load or refresh without an explicit tab hash.
// #chat was the old chat tab: it opens the Agent run tab, which replaced it.
const hashTab = () => { const h = window.location.hash.replace("#", ""); return h === "chat" ? "run" : TABS.some((t) => t.id === h) ? h : "diagram"; };

const THEME_KEY = "poppy.theme";
function initialTheme() {
  try { const t = localStorage.getItem(THEME_KEY); if (t === "light" || t === "dark") return t; } catch { /* storage blocked */ }
  return "auto";
}

export default function App() {
  const [info, setInfo] = useState(undefined); // undefined = loading, null = failed
  const [realSelected, setRealSelected] = useState(false);
  const [desiredMode, setDesiredMode] = useState(null);
  const modeSequence = useRef(0);
  const modeQueue = useRef(Promise.resolve()); // server mutations are ordered even when confirmations finish differently
  const modePermission = useRef(createModePermission()).current;
  const [modeError, setModeError] = useState("");
  const [vertical, setVertical] = useState("airlines"); // the family's airline is the default (server cast.js DEFAULT_VERTICAL)
  const [story, setStory] = useState(null);
  const [tab, setTab] = useState(hashTab());
  const [presenter, setPresenter] = useState(false);
  // One owner for the outer Demo/Story choice and storage key. In Demo the Agent tab mounts ConsoleViews;
  // in Story it mounts ConsumerViews, whose shared controller owns the walk and its Story-chrome controls.
  const [, chooseStoryView] = useStoryView(STORY_PREFIX);
  const [storyOn, setStoryOn] = useState(false);
  // ConsumerViews owns the one shared Story hook and storage key. App mirrors its Demo/Story events only to move to the Agent run tab and
  // suppress the mode notice during a walk; it never creates a second Story engine.
  useEffect(() => {
    const onStory = (e) => {
      const on = e.detail?.on === true;
      setStoryOn(on);
      if (on) select("run");
      else leaveStory(); // App's outer owner wrote Demo; Poppy also drops ?story=1 so a reload cannot restore the friend-link override
    };
    window.addEventListener("story:view", onStory);
    return () => window.removeEventListener("story:view", onStory);
  }, []);
  const leaveStory = useCallback(() => {
    setStoryOn(false);
    try { const u = new URL(window.location.href); if (u.searchParams.has("story")) { u.searchParams.delete("story"); window.history.replaceState(null, "", u); } } catch { /* no address to tidy */ }
  }, []);
  const [talkOpen, setTalkOpen] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);
  const [resetMsg, setResetMsg] = useState("");
  const [theme, setTheme] = useState(initialTheme);
  const [fontStep, setFontStep] = useState(() => { try { const f = localStorage.getItem("poppy.font"); return ["S", "M", "L"].includes(f) ? f : "M"; } catch { return "M"; } });
  useEffect(() => { applyFontSize(fontStep); try { localStorage.setItem("poppy.font", fontStep); } catch { /* storage blocked */ } }, [fontStep]);

  useEffect(() => { if (theme === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme; }, [theme]);

  const pickTheme = (next) => {
    try { if (next === "auto") localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, next); } catch { /* not remembered */ }
    setTheme(next);
  };

  useEffect(() => { getJson("/api/info").then((i) => {
    if (modeSequence.current !== 0) return; // a person's selection supersedes any late initial confirmation
    modePermission.confirm(i?.source); setInfo(i); setRealSelected(i?.source === "real");
  }, () => { if (modeSequence.current === 0) setInfo(null); }); }, []);
  // The shared Story host owns both modes. It waits for an exact mode from /api/info before starting and never changes it;
  // a real sign-in stays the presenter's choice (Play for me waits too).
  useEffect(() => { getJson(`/api/cast?vertical=${encodeURIComponent(vertical)}`).then(setStory, () => setStory(null)); }, [vertical]);
  const TALK = story ? story.talkTrack : [];
  useEffect(() => {
    const on = () => setTab(hashTab());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const select = (id) => { setTab(id); try { window.history.replaceState(null, "", `#${id}`); } catch { /* ignore */ } };

  useEffect(() => {
    const on = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return; // Ctrl/Cmd+P is print, not presenter mode
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === "p" || e.key === "P") setPresenter((v) => !v);
      else if (e.key === "Escape") setPresenter(false);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // This barrier belongs to the shell, not the conditionally mounted Agent run.
  // A reset must clear both the Company's workspace and the agent conversation.
  // Anything less than two confirmed successes stays fail-closed until a later pair succeeds.
  const [, setResetRevision] = useState(0);
  const workspaceReset = useRef({
    pending: [], error: null, current: null, revision: 0,
    blocked() { return this.pending.length > 0 || Boolean(this.error); },
    onTick: null,
  });
  const tickReset = () => { setResetRevision((n) => n + 1); workspaceReset.current.onTick?.(); };
  const resetConversation = () => postJson("/api/chat/reset", {}).then((r) => r.ok, () => false);
  const reset = useCallback(async () => {
    // Agent run is unmountable, so the shell must also revoke its saved issuer continuation.
    try { sessionStorage.removeItem("pat.ask"); } catch { /* storage blocked */ }
    const state = workspaceReset.current;
    state.revision += 1;
    // Revoke callbacks and publish the barrier synchronously. Children rendered by the next
    // effect must not inherit the old issuer journey or a confirmed mode during this Reset.
    // Keep destination and unrelated query state; only this completed sign-in callback is consumed.
    try { const u = new URL(window.location.href); if (u.searchParams.has("signin")) { u.searchParams.delete("signin"); window.history.replaceState(null, "", u); } } catch { /* no address to tidy */ }
    // Canonical TopMenu dispatches the local Start over bridge. App owns only the server Reset pair
    // and these durable browser views, which must also clear while Agent run is unmounted.
    clearChat(STORY_PREFIX);
    chooseStoryView("demo");
    const work = [
      ["Workspace", resetWorkspace().catch(() => false)],
      ["Agent conversation", resetConversation()],
    ];
    const transaction = { remaining: work.length, failures: [] };
    state.current = transaction;
    for (const [label, request] of work) state.pending.push(request);
    for (const [label, request] of work) request.then((ok) => {
      if (!ok) {
        const error = `${label} Reset failed. Press Reset in the header before asking again; this work was not sent.`;
        state.error = error;
        transaction.failures.push(error);
      }
    }).catch(() => {
      const error = `${label} Reset failed. Press Reset in the header before asking again; this work was not sent.`;
      state.error = error;
      transaction.failures.push(error);
    }).finally(() => {
      const i = state.pending.indexOf(request);
      if (i >= 0) state.pending.splice(i, 1);
      if (--transaction.remaining === 0) {
        setResetSignal((n) => n + 1);
        if (state.current === transaction && transaction.failures.length === 0) state.error = null;
        const error = transaction.failures[0] || state.error;
        setResetMsg(error ? `${error} The local view was reset, but the server state was not confirmed clear.` : "Reset: your sign-in, agent conversation and step log are cleared and the diagram is back in place.");
      }
      tickReset();
    });
    tickReset();
    return Promise.all(work).then(([workspace, chat]) => workspace && chat);
  }, []);

  // ShellBar renders semantic nav links. Delegating here keeps the lab's arrow/Home/End navigation on every view
  // without editing the vendored bar or passing it lab-only children.
  const onNavKey = (e) => {
    const item = e.target.closest('[data-testid^="nav-"], [data-testid^="sheet-nav-"]');
    if (!item || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    const i = TABS.findIndex((t) => item.dataset.testid === `nav-${t.id}` || item.dataset.testid === `sheet-nav-${t.id}`);
    if (i < 0) return;
    e.preventDefault();
    const next = e.key === "Home" ? TABS[0] : e.key === "End" ? TABS[TABS.length - 1] : TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    select(next.id);
    // A tab switch replaces the row when it enters/leaves Agent run; focus its replacement on the next frame.
    window.requestAnimationFrame(() => document.querySelector(`[data-testid="nav-${next.id}"]`)?.focus());
  };

  const unavailableInfo = desiredMode ? null : info;
  const shellBar = {
    brand: { mark: "PAT", name: "Poppy demo", logo: { src: "./branding/ping-identity.svg", alt: "Ping Identity", width: 138, height: 24 } },
    nav: { items: TABS, current: tab, onSelect: select },
    mode: { value: desiredMode ? null : info?.source === "real" || info?.source === "mock" ? info.source : null, onChange: (source) => {
      // Revoke both modes synchronously. Queue the POST itself: discarding an older reply cannot undo its server mutation.
      const sequence = ++modeSequence.current;
      modePermission.revoke();
      setDesiredMode(source);
      setRealSelected(info?.source === "real" && source !== "mock"); // request is neutral; restore only the last confirmed Real if denied
      const change = async () => {
        try {
          const res = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source }) }).catch(() => null);
          if (res && res.ok) {
            // Changing either mode is provisional until the latest request confirms its actual source.
            const i = await getJson("/api/info").catch(() => null);
            if (sequence !== modeSequence.current) return;
            if (i?.source === source) {
              modePermission.confirm(source);
              setInfo(i);
              setDesiredMode(null); // the mode is confirmed: Agent and the other destinations can run again
              setRealSelected(source === "real");
              setModeError("");
            } else {
              // A malformed confirmation leaves the last confirmed mode executable, never the requested one.
              modePermission.confirm(info?.source);
              setDesiredMode(null); // information is server-confirmed, not a provisional requested label
              setRealSelected(info?.source === "real");
              setModeError(i ? `Could not switch to ${source === "real" ? "Real" : "Mock"}: the server did not confirm that mode.` : "Could not switch: the current server mode could not be confirmed.");
            }
            getJson(`/api/cast?vertical=${encodeURIComponent(vertical)}`).then(setStory, () => setStory(null));
          } else {
            const body = await res?.json().catch(() => null);
            if (sequence !== modeSequence.current) return;
            modePermission.confirm(info?.source);
            setDesiredMode(null);
            if (source === "mock") setRealSelected(info?.source === "real");
            setModeError(body?.message || body?.error || `Could not switch to ${source === "real" ? "Real" : "Mock"}: the lab server refused the change.`);
          }
        } catch {
          if (sequence !== modeSequence.current) return;
          modePermission.confirm(info?.source);
          setDesiredMode(null);
          if (source === "mock") setRealSelected(info?.source === "real");
          setModeError(`Could not switch to ${source === "real" ? "Real" : "Mock"}: the lab server did not answer.`);
        }
      };
      modeQueue.current = modeQueue.current.then(change);
      return modeQueue.current;
    }, realAvailable: info ? info.realAvailable === true : false, realHint: info?.realReason },
    vertical: { value: vertical, onChange: setVertical, options: story ? story.verticals : ["airlines"] },
    theme: { value: theme, onChange: pickTheme },
    fontSize: { value: fontStep, onChange: setFontStep },
    present: { active: presenter, onToggle: () => setPresenter((v) => !v), label: "Presenter (P)" },
    talkTrack: { active: talkOpen, onToggle: () => setTalkOpen((v) => !v) },
    shelfUrl: "https://local.ping-devops.com:8443/",
    help: { href: "https://github.com/curtismu7/poppy-demo-LAB#readme" },
    version: VERSION,
    onReset: reset,
    demoStory: { value: storyOn ? "story" : "demo", onChange: (next) => { select("run"); chooseStoryView(next); } },
  };
  return (
    <div className={`app${presenter ? " app--presenter" : ""}`} onKeyDown={onNavKey}>
      {storyOn && info?.source === "real" && <span className="sr-only" role="status">Story follows the real run. You choose whether to sign in; Play for me waits for you.</span>}
      {/* The early-return Story host owns its bar on the run tab; every other destination has this one. */}
      {tab !== "run" && <ShellBar {...shellBar} />}
      {tab === "run" ? <AgentRunTab info={unavailableInfo} resetSignal={resetSignal} onStoryDisplay={setStoryOn} onEndStory={leaveStory} shellBar={shellBar} resetMessage={resetMsg} workspaceReset={workspaceReset.current} modeError={modeError} realSelected={realSelected} modePermission={modePermission} /> : (
      <main className="page">
        <p className="sr-only" role="status" aria-live="polite" data-testid="shell-reset-status">{resetMsg}</p>
        {modeError && <p className="field-error" role="alert" data-testid="mode-error">{modeError}</p>}
        <div id={`panel-${tab}`}>
          {presenter && tab !== "talk" && (
            <aside className="presenter-say" data-testid="presenter-say" aria-label="Talk track">
              {TALK.filter((t) => (tab === "steps" ? ["say-first", "discover", "signin", "call"] : tab === "why" ? ["why-poppy", "value-company", "value-developer", "value-person", "value-ping"] : ["say-first", "why"]).includes(t.id)).map((t) => <p key={t.id}><strong>{t.title}.</strong> {t.say}</p>)}
            </aside>
          )}
          <p className="intro">Play the personal agent from the Personal Agent Protocol: discover a Company, sign in with a URL as your client id, and call its API with a signed Poppy-Session.</p>
          {tab === "steps" && <RunPanel info={info} resetSignal={resetSignal} realAvailable={info?.realAvailable === true} realSelected={realSelected} modePermission={modePermission} workspaceReset={workspaceReset.current} />}
          {tab === "diagram" && <DiagramTab resetSignal={resetSignal} modePermission={modePermission} workspaceReset={workspaceReset.current} info={info ? { source: info.source, realSelected } : undefined} />}
          {tab === "why" && (
            <div className="talk" data-testid="why-poppy">
              {TALK.filter((t) => ["why-poppy", "value-company", "value-developer", "value-person", "value-ping"].includes(t.id)).map((t) => <section key={t.id}><h2>{t.title}</h2><p>{t.say}</p></section>)}
            </div>
          )}
          {tab === "talk" && (
            <div className="talk">{TALK.map((t) => <section key={t.id}><h2>{t.title}</h2><p>{t.say}</p></section>)}</div>
          )}
        </div>
      </main>
      )}

      <ModeModal mode={info?.source === "real" || info?.source === "mock" ? info.source : null} lines={info?.source === "mock" && info.recorded ? { ...MODE_LINES, mock: MODE_LINES.mockWithRecordings } : MODE_LINES} suppress={storyOn} storageKey="pat-mode" />
      <TalkTrackDialog isOpen={talkOpen} onClose={() => setTalkOpen(false)} talk={story?.talkTrack ?? []} />
    </div>
  );
}
