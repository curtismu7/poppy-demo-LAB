import { useCallback, useEffect, lazy, Suspense, useState } from "react";
import fs from "node:fs";
import RunPanel from "./components/RunPanel";
import AgentRunTab from "./AgentRunTab.jsx";
import DiagramTab from "./components/DiagramTab";
import { getJson, resetWorkspace } from "./api";
import { applyFontSize } from "./top-menu/TopMenu.jsx";
import ShellBar from "./top-menu/ShellBar.jsx";
import TalkTrackDialog from "./talk-track/TalkTrackDialog.jsx";
import { storyKey } from "./story/StoryToggle.jsx";
import ModeModal from "./mode-modal/ModeModal.jsx";

const StoryRoot = lazy(() => import("./StoryRoot.jsx"));

const VERSION = (() => { try { return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version || null; } catch { return null; } })();

export const STORY_PREFIX = "pat";
export const TABS = [
  { id: "run", label: "Agent run" },
  { id: "steps", label: "Step by step" },
  { id: "diagram", label: "Diagram" },
  { id: "why", label: "Why Poppy" },
  { id: "talk", label: "Talk track" },
];
// The Real-or-mock modal's lines (shared/mode-modal). It never claims "not hosted" before it knows: while /api/info is loading, and when it failed, the modal shows nothing (mode={null}).
// A hosted build is Mock (a simulation), a local run is Real; a local run switched to Mock says the same Mock line, so it must not call itself "hosted".
export const MODE_LINES = {
  mock: "This plays an example run with invented values and throwaway keys. It reaches no Company and no issuer; to try it for real, run the standalone and switch to Real.",
  real: "This agent talks to the real Company and the real authorization server (PingFederate, or PingOne) you name. The chat agent also calls Claude when an Anthropic key is set; nothing else is contacted. Only the person (a demo user) and the agent are test data.",
};

// #chat was the old chat tab: it opens the Agent run tab, which replaced it.
const hashTab = () => { const h = window.location.hash.replace("#", ""); return h === "chat" ? "run" : TABS.some((t) => t.id === h) ? h : "run"; };

const THEME_KEY = "poppy.theme";
function initialTheme() {
  try { const t = localStorage.getItem(THEME_KEY); if (t === "light" || t === "dark") return t; } catch { /* storage blocked */ }
  return "auto";
}

export default function App() {
  const [info, setInfo] = useState(undefined); // undefined = loading, null = failed
  const [vertical, setVertical] = useState("airlines"); // the family's airline is the default (server cast.js DEFAULT_VERTICAL)
  const [story, setStory] = useState(null);
  const [tab, setTab] = useState(hashTab());
  const [presenter, setPresenter] = useState(false);
  const [storyOn, setStoryOn] = useState(() => { try { return localStorage.getItem(storyKey(STORY_PREFIX)) === "story" || new URLSearchParams(window.location.search).get("story") === "1"; } catch { return false; } });
  // demoStory is controlled. Both its header control and the in-story Exit persist the choice and clear ?story=1;
  // otherwise a Demo choice made in the header silently re-enters Story on reload.
  const leaveStory = useCallback(() => {
    setStoryOn(false);
    try { localStorage.setItem(storyKey(STORY_PREFIX), "demo"); } catch { /* storage blocked: the choice just does not persist */ }
    try { const u = new URL(window.location.href); if (u.searchParams.has("story")) { u.searchParams.delete("story"); window.history.replaceState(null, "", u); } } catch { /* no address to tidy */ }
  }, []);
  const chooseStory = useCallback((on) => {
    if (!on) { leaveStory(); return; }
    setStoryOn(true);
    try { localStorage.setItem(storyKey(STORY_PREFIX), "story"); } catch { /* storage blocked */ }
  }, [leaveStory]);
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

  useEffect(() => { getJson("/api/info").then(setInfo, () => setInfo(null)); }, []);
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

  const reset = useCallback(async () => {
    const ok = await resetWorkspace().catch(() => false);
    setResetSignal((n) => n + 1);
    setResetMsg(ok ? "Reset: your sign-in and step log are cleared and the diagram is back in place." : "Reset failed on the server; the view was reset.");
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

  const hosted = info ? !!info.hosted : null;
  const shellBar = {
    brand: { mark: "PAT", name: "Poppy demo" },
    nav: { items: TABS, current: tab, onSelect: select },
    mode: { value: info?.source === "real" ? "real" : "mock", onChange: async (source) => {
      const res = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source }) }).catch(() => null);
      if (res && res.ok) { const i = await getJson("/api/info").catch(() => null); setInfo(i); getJson(`/api/cast?vertical=${encodeURIComponent(vertical)}`).then(setStory, () => setStory(null)); }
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
    demoStory: { value: storyOn ? "story" : "demo", onChange: (v) => chooseStory(v === "story") },
  };
  return (
    <div className={`app${presenter ? " app--presenter" : ""}`} onKeyDown={onNavKey}>
      {storyOn && (
        <Suspense fallback={null}>
          <StoryRoot mode={info?.source === "real" ? "real" : "mock"} ready={info !== undefined} onExit={leaveStory} prefix={STORY_PREFIX} />
        </Suspense>
      )}
      {tab !== "run" && <ShellBar {...shellBar} />}
      {tab === "run" ? <AgentRunTab info={info} resetSignal={resetSignal} onEndStory={leaveStory} shellBar={shellBar} resetMessage={resetMsg} /> : (
      <main className="page">
        <p className="sr-only" role="status" aria-live="polite">{resetMsg}</p>
        <div id={`panel-${tab}`}>
          {presenter && tab !== "talk" && (
            <aside className="presenter-say" data-testid="presenter-say" aria-label="Talk track">
              {TALK.filter((t) => (tab === "steps" ? ["say-first", "discover", "signin", "call"] : tab === "why" ? ["why-poppy", "value-company", "value-developer", "value-person", "value-ping"] : ["say-first", "why"]).includes(t.id)).map((t) => <p key={t.id}><strong>{t.title}.</strong> {t.say}</p>)}
            </aside>
          )}
          <p className="intro">Play the personal agent from the Personal Agent Protocol: discover a Company, sign in with a URL as your client id, and call its API with a signed Poppy-Session.</p>
          {tab === "steps" && <RunPanel info={info} resetSignal={resetSignal} />}
          {tab === "diagram" && <DiagramTab resetSignal={resetSignal} />}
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

      <ModeModal mode={info ? (hosted === false ? "real" : "mock") : null} lines={MODE_LINES} suppress={storyOn} storageKey="pat-mode" />
      <TalkTrackDialog isOpen={talkOpen} onClose={() => setTalkOpen(false)} talk={story?.talkTrack ?? []} />
    </div>
  );
}
