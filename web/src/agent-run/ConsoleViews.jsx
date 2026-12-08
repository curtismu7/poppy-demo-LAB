import { Children, isValidElement, useCallback, useEffect, useRef, useState } from "react";
import ShellBar from "../top-menu/ShellBar.jsx";
import StepDetailPanel from "../evidence/StepDetailPanel.jsx";
import ConsumerViews, { AgentSlotProvider } from "./ConsumerViews";
import AgentRunLayout from "./AgentRunLayout";
import FullScreen from "./FullScreen";
import ViewSwitch from "./ViewSwitch";
import TopologyView from "./TopologyView";
import useAutoStory from "../story/useAutoStory.js";
import TokensView, { RawToken } from "./TokensView";
import { tokensOf } from "./tokenChain";
import useStartView from "./useStartView";
import Decision from "./Decision";
import "./console.css";

export const consoleViewKey = (labId) => `agentRun.console:${labId}`;
export function startConsoleViewOf(labId, env, search = globalThis.location?.search || "") {
  try {
    const q = new URLSearchParams(search);
    if (q.has("details")) return "details";
    if (q.has("classic") || q.has("full") || q.has("consumer")) return "classic";
  } catch { /* no address bar */ }
  try {
    const stored = sessionStorage.getItem(consoleViewKey(labId));
    const kept = ["console", "details", "classic"].includes(stored) ? stored : JSON.parse(stored || "null");
    if (["console", "details", "classic"].includes(kept)) return kept;
  } catch { /* no storage, or an older plain-text value */ }
  return ["console", "details", "classic"].includes(env) ? env : "console";
}
function useConsoleView(labId) {
  const [view, setView] = useState(() => {
    try { return startConsoleViewOf(labId, import.meta.env?.VITE_START_VIEW); } catch { return startConsoleViewOf(labId); }
  });
  const go = useCallback((next) => {
    if (!["console", "details", "classic"].includes(next)) return;
    setView(next);
    try { sessionStorage.setItem(consoleViewKey(labId), JSON.stringify(next)); } catch { /* this page only */ }
  }, [labId]);
  return [view, go];
}

// A banner quotes the run, never a guessed policy. Different protocol adapters record this at their own hop.
export function refusalOf(hops = []) {
  const hop = hops.find((h) => h?.verdict === "deny");
  if (!hop) return null;
  const body = hop.response?.body && typeof hop.response.body === "object" ? hop.response.body : {};
  const reason = hop.decision?.reasons?.filter(Boolean).join("; ") || body.error_description || body.reason || hop.label || hop.narrative;
  const policy = hop.decision?.by || hop.policy || body.policy;
  const bodyReason = body.error_description || body.reason;
  const detailedReason = [reason, bodyReason && !reason?.includes(bodyReason) ? bodyReason : null].filter(Boolean).join("; ");
  return { hop, policy, reason: [policy, policy && detailedReason !== policy && detailedReason ? ` — ${detailedReason}` : !policy ? detailedReason : ""].filter(Boolean).join("") || hop.title };
}

// Step is an action on the lab's existing reveal controller. No fetch, ask, replay, local hop index or other cursor.
export const nextConsoleStep = ({ hops = [], live = {} } = {}) =>
  !live.done && !live.playing && !live.held && (live.revealed ?? live.shown?.length ?? 0) < (live.total ?? hops.length) && typeof live.stepForward === "function";

function ConsolidatedToken({ token, mode, JsonView, onPop }) {
  return (
    <li className="console-token" data-testid={`console-token-${token.idx}`}>
      <button type="button" className="console-pop" onClick={onPop} aria-label={`Pop out token ${token.idx}`}>↗<span className="sr-only">Pop out token {token.idx}</span></button>
      <details>
        <summary role="button" tabIndex={0} aria-label={`Expand ${token.role.toLowerCase()}`}><span>{token.idx}. {token.role}</span></summary>
        <div className="console-token__evidence">
          {!token.payload && <p>{token.masked ? "Masked by the lab: not decoded on this page" : "Could not be read"}{token.unreadable && <code>{token.raw}</code>}</p>}
          {token.payload && <>
            {token.raw ? <RawToken raw={token.raw} /> : <p>The raw token is redacted in this mode; its decoded header and claims are below.</p>}
            {JsonView && <div className="tk-diff__cols"><JsonView value={token.header} label="Header: how it is signed" testId="console-token-header" /><JsonView value={token.payload} label="Claims: what it says" testId="console-token-claims" /></div>}
          </>}
          {mode === "mock" && <p className="console-mock">MOCK · from this lab’s example run. Decoding is not signature verification.</p>}
        </div>
      </details>
    </li>
  );
}

function TraceEntry({ hop, hops, expanded, onExpand, onPop, JsonView, labId, explanation }) {
  return (
    <li data-verdict={hop.verdict} data-testid={`console-trace-${hop.n}`}>
      <button type="button" className="console-pop" aria-label={`Pop out step ${hop.n}`} title={explanation} onClick={onPop}>↗<span className="sr-only">Pop out step {hop.n}</span></button>
      <details open={expanded}>
        <summary role="button" tabIndex={0} aria-label={`Expand step ${hop.n}`} onClick={(e) => { e.preventDefault(); onExpand(expanded ? null : hop.n); }}><span>{hop.n}. {hop.title}</span>{explanation && <small className="console-trace__why" title={explanation}>{explanation}</small>}</summary>
        {expanded && <StepDetailPanel hops={hops} selected={hop.n} onSelect={(n) => onExpand(n)} onClose={() => onExpand(null)} JsonView={JsonView} labId={labId} />}
      </details>
    </li>
  );
}

function ConsoleIntro({ intro }) {
  if (!intro) return null;
  const { title = "Agent Console", summary, steps = [], apis = [] } = intro;
  return <header className="console-intro">
    <div className="console-intro__head"><h1 className="console-title">{title}</h1>{intro.help && <a className="console-help" href={intro.help.href}>{intro.help.label}</a>}</div>
    {summary && <p className="console-summary">{summary}</p>}
    {!!steps.length && <details className="console-how"><summary>How your agent handles a request</summary><ol className="console-journey" aria-label="How the agent works">{steps.map(({ label, text }, i) => <li key={`${label}:${i}`}><strong>{label}</strong><span>{text}</span></li>)}</ol></details>}
    {!!apis.length && <details className="console-api-guide"><summary>Understand the APIs</summary><dl>{apis.map(({ term, description }) => <div key={term}><dt>{term}</dt><dd>{description}</dd></div>)}</dl></details>}
  </header>;
}

function Console({ prompts, busy, onAsk, agent, labId, run, graph, intro }) {
  const hops = run?.hops || [];
  const shown = run?.shown ?? run?.live?.shown ?? hops;
  const [traceExpanded, setTraceExpanded] = useState(null);
  const [expanded, setExpanded] = useState(null); // { kind, id }
  const shownIds = new Set(shown.filter(Boolean).map((h) => h.n));
  // Only the diagram sees the full run, for its grey future-edge geometry. Evidence can never outrun the reveal.
  const evidenceHops = hops.filter((h) => shownIds.has(h.n));
  const refusal = refusalOf(evidenceHops);
  const selectedHop = expanded?.kind === "trace" ? evidenceHops.find((h) => h.n === expanded.id) : null;
  const selectedToken = expanded?.kind === "token" ? tokensOf(evidenceHops).find((t) => t.idx === expanded.idx) : null;
  const tokenTokens = tokensOf(evidenceHops);
  const selectTokenId = (id) => {
    const token = tokenTokens.find((t) => t.id === id);
    if (!token) return;
    setExpanded({ kind: "token", idx: token.idx });
    select(token.seen[0]?.n);
  };
  const selectTokenStep = (n) => {
    select(n);
    const next = tokenTokens.find((t) => t.seen.some((s) => s.n === n));
    if (next) setExpanded({ kind: "token", idx: next.idx });
  };
  useEffect(() => { setTraceExpanded(null); setExpanded(null); }, [run?.runKey]);
  useEffect(() => {
    if (traceExpanded != null && !shownIds.has(traceExpanded)) setTraceExpanded(null);
    if (expanded?.kind === "trace" && !shownIds.has(expanded.id)) setExpanded(null);
    if (expanded?.kind === "token" && !tokensOf(evidenceHops).some((t) => t.idx === expanded.idx)) setExpanded(null);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps -- reset stale overlays when an in-place reveal changes
  const select = (n) => run?.onSelect?.(n);
  const step = nextConsoleStep({ hops, live: run?.live });
  const categories = [...new Set(prompts.map((p) => p.category).filter(Boolean))];
  const [selectedCategory, setSelectedCategory] = useState(categories[0] || "");
  const category = categories.includes(selectedCategory) ? selectedCategory : categories[0] || "";
  // No invented category: unlabelled prompts stay in their own neutral, always-visible group.
  const promptGroups = [
    ...(prompts.some((p) => !p.category) ? [{ category: "", items: prompts.filter((p) => !p.category) }] : []),
    ...(category ? [{ category, items: prompts.filter((p) => p.category === category) }] : []),
  ];
  const tokenCount = tokensOf(evidenceHops).length;
  const explain = typeof intro?.step === "function" ? intro.step : () => null;
  const popToken = selectedToken && <TokensView shown={evidenceHops} selectedTokenId={selectedToken.id} onSelectToken={selectTokenId} selected={selectedToken.seen[0]?.n} onSelect={selectTokenStep} JsonView={run?.JsonView} />;
  return (
    <main className="console-view" id="main" data-testid="console-view">
      <ConsoleIntro intro={intro} />
      {!intro && <header className="console-titlebar"><div><h1 className="console-title">Your personal agent</h1><p>Ask naturally. The outcome is explained here; every request remains available below.</p></div></header>}
      <section className="console-grid console-card" aria-label="Agent and decision">
        <section className="console-chat" aria-label="Chat">
          <div className="console-chat__head"><h2 className="console-label">Agent</h2><button type="button" className="console-step" aria-disabled={step ? undefined : "true"} title={step ? "Reveal one entry from the current run; sends nothing" : run?.live?.held ? "The current step is held; answer its approval before revealing another entry" : "Available while an existing run is paused with another entry to reveal"} onClick={() => { if (step) run.live.stepForward(); }}>Step</button></div>
          {agent}
        </section>
        <section className="console-decision" aria-label="Decision">
          <h2 className="console-label">Decision</h2>
          <div className="console-decision__body">
            {run?.decision ? <Decision decision={run.decision} /> : <div className="console-decision__empty"><span className="console-decision__symbol" aria-hidden="true">?</span><h3>Every action, explained</h3><p>Ask your agent to begin. Its decision and the reason for it will appear here—never an assumed outcome.</p></div>}
            <p className="console-decision__hint">The full run and evidence stay with this conversation. <strong>Choose Show details</strong> for sequence, reel, topology, tokens and flow.</p>
          </div>
        </section>
      </section>
      <div className="console-support" aria-label="Supporting run information">
        <details className="console-support__panel console-prompts" aria-label="Preset prompts">
          <summary><span>Preset prompts</span><small>Start with a real example</small></summary>
          {categories.length > 1 && <label className="console-category-select"><span className="console-label">Category</span><select aria-label="Category" value={category} onChange={(e) => setSelectedCategory(e.target.value)}>{categories.map((name) => <option value={name} key={name}>{name}</option>)}</select></label>}
          <div className="console-panel-body">{promptGroups.length ? promptGroups.map(({ category: heading, items }) => <div className="console-category" role="group" aria-label={heading || "Prompts"} key={heading || "Prompts"}>{heading && <h3 className="sr-only">{heading}</h3>}{items.map((p) => <button type="button" className="console-prompt" key={p.id} aria-disabled={busy ? "true" : undefined} onClick={() => { if (!busy) onAsk?.(p.text); }} data-testid={`console-prompt-${p.id}`}>{p.text}</button>)}</div>) : <p className="console-empty" data-testid="console-no-prompts">This lab supplies no preset prompts. Type a message in Chat instead.</p>}</div>
        </details>
        <details className="console-support__panel console-trace" aria-label="Trace">
          <summary><span>Agent activity</span><small>{shown.length ? `${shown.length} reported ${shown.length === 1 ? "step" : "steps"}` : "No activity yet"}</small></summary>
          <div className="console-panel-body">{!shown.length ? <p className="console-empty">No trace entries yet. The run’s own requests and responses appear here.</p> : <ol className="console-trace__list">{shown.filter(Boolean).map((h) => <TraceEntry key={h.n} hop={h} hops={evidenceHops} expanded={traceExpanded === h.n} onExpand={(n) => { setTraceExpanded(n); if (n != null) select(n); }} onPop={() => setExpanded({ kind: "trace", id: h.n })} JsonView={run?.JsonView} labId={labId} explanation={explain(h)} />)}</ol>}</div>
        </details>
        <details className="console-support__panel console-tokens" aria-label="Active Tokens">
          <summary><span>Token chain <span className="console-count" aria-label={`${tokenCount} active tokens`}>{tokenCount}</span></span><small>{run?.mode === "mock" ? "MOCK · " : ""}Only tokens actually carried</small></summary>
          <div className="console-panel-body">{!tokenCount ? <p className="console-empty" data-testid="tokens-empty">{!hops.length ? "No token has been carried yet. Nothing is fabricated for an empty run." : run?.live && !run.live.done ? "No token has been revealed yet." : "This run carries no tokens."}</p> : <ol className="console-token__list">{tokensOf(evidenceHops).map((token) => <ConsolidatedToken key={token.id} token={token} mode={run?.mode} JsonView={run?.JsonView} onPop={() => selectTokenId(token.id)} />)}</ol>}</div>
        </details>
        <details className="console-support__panel console-diagram" aria-label="Request flow">
          <summary><span>Request flow</span><small>See who talked to whom</small></summary>
          {refusal && <p className="console-refusal" role="status" data-testid="console-refusal"><strong>Refused at {refusal.hop.to}</strong>: {refusal.reason}</p>}
          {!hops.length ? <p className="console-empty" data-testid="console-empty-run">Ask the agent a question. Only the steps the run actually reports will appear here.</p> : <TopologyView hops={hops} shown={shown} selected={run?.selected} onSelect={select} graph={graph} JsonView={run?.JsonView} runKey={run?.runKey} futureEdges fitRoutes explain={intro?.node} />}
        </details>
      </div>
      {selectedHop && <FullScreen label={`Trace step ${selectedHop.n}: ${selectedHop.title}`} onClose={() => setExpanded(null)}><StepDetailPanel hops={evidenceHops} selected={selectedHop.n} onSelect={(n) => { select(n); setExpanded({ kind: "trace", id: n }); }} onClose={() => setExpanded(null)} JsonView={run?.JsonView} labId={labId} /></FullScreen>}
      {selectedToken && <FullScreen label={`Active token ${selectedToken.idx}: ${selectedToken.role}`} onClose={() => setExpanded(null)}>{popToken}</FullScreen>}
    </main>
  );
}

function ownsLayout(root) {
  return Children.toArray(root).some((child) => isValidElement(child) && (child.type === AgentRunLayout || ownsLayout(child.props?.children)));
}

// One lab element, one ShellBar, one agent host. All views move that same host; no view owns an AgentColumn.
// run: { hops (all reported), shown (revealed), live (the lab's useRevealedHops), selected, onSelect,
//        runKey, JsonView, expectAct, decision, mode: "mock" | "real" }. Everything is derived from the existing run.
// classic: { site, prompts, user, greeting, story } reuses ConsumerViews unchanged, for a lab that already has it.
export default function ConsoleViews({ labId, prompts = [], busy = false, onAsk, shellBar = {}, agent, layoutProps = {}, details, overlays = null, run = {}, graph, intro, classic = null }) {
  if (details && typeof details !== "function" && ownsLayout(details)) throw new Error("ConsoleViews element details must wrap <AgentSlot />, not own an AgentRunLayout");
  const [view, go] = useConsoleView(labId);
  const [rememberedClassic, setClassicView] = useStartView(labId);
  const classicView = rememberedClassic === "full" ? "full" : "site";
  const manualStoryView = useRef(null);
  const classicAsk = (text) => { if (!busy) onAsk?.(text); };
  const story = classic?.story;
  // The retained Classic Story is one persistent controller across all three outer views. Only its consumer/full-page target changes.
  const storyView = (next) => {
    if (next !== "classic") go(next === "site" || next === "full" ? "classic" : next);
    if (next === "site" || next === "full") setClassicView(next);
  };
  const [openClassic, setOpenClassic] = useState(null);
  // React treats a bare function passed to a state setter as an updater. Store the opener as a value instead; calling it here would set
  // Classic's `open` state during this component's layout effect and repeatedly tear down/rebuild the outer Story controller.
  const registerClassicOpen = useCallback((opener) => setOpenClassic(opener ? () => opener : null), []);
  const auto = useAutoStory({ labId, site: classic?.site, prompts: classic?.prompts, enabled: !!story, overrides: story?.overrides,
    api: { view: view === "classic" ? classicView : view === "console" ? "console" : view === "details" ? "details" : "site", returnView: manualStoryView.current, setView: storyView, sendPrompt: classicAsk, answerHold: story?.answerHold,
      runHops: story?.runHops, busy, held: story?.held, mode: story?.mode, modeKnown: story?.modeKnown, open: () => openClassic?.() } });
  const storyRequested = auto.demoStory?.value === "story";
  const [host, setHost] = useState(null);
  // Reset on the request, before lazy Story creation: Exit must never inherit a view chosen before this walk.
  useEffect(() => { if (storyRequested) manualStoryView.current = null; }, [storyRequested]);
  const attach = useCallback((el) => { if (el && host && host.parentNode !== el) el.appendChild(host); }, [host]);
  const slot = <div className="ca-slot" ref={attach} data-testid="ca-agent-slot" />;
  // One stable surface class changes with the view, without changing the agent's React owner.
  const agentSurface = view === "console" ? "console-agent" : "console-agent--standard";
  const placedAgent = <div className={agentSurface}>{agent}</div>;
  const own = shellBar.extra;
  const ownNode = own && typeof own === "object" && "node" in own ? own.node : own;
  const ownSheet = own && typeof own === "object" && "sheet" in own ? own.sheet : null;
  const visit = (next) => {
    // Automatic Story movement calls storyView, not this control. Preserve only the visitor's choice for Story Exit.
    if (storyRequested) manualStoryView.current = next === "classic" ? classicView : next;
    go(next);
  };
  const switches = (sheet = false) => <>
    {view !== "console" && <ViewSwitch sheet={sheet} label="Console view" onSwitch={() => visit("console")} title="Back to the Console, same conversation" />}
    {view !== "details" && <ViewSwitch sheet={sheet} label="Show details" onSwitch={() => visit("details")} title="Today’s agent and evidence page, same conversation" />}
    {classic && view !== "classic" && <ViewSwitch sheet={sheet} label="Classic view" onSwitch={() => visit("classic")} title="The lab’s previous assistant, same conversation" />}
  </>;
  const extra = { node: <>{ownNode}{switches()}</>, sheet: <>{ownSheet}{switches(true)}</> };
  const layout = <AgentRunLayout {...layoutProps} labId={layoutProps.labId ?? labId} evidence={view === "details" ? layoutProps.evidence : null}
    agent={placedAgent} />;
  // One provider/layout tree persists across every view. ConsumerViews changes only the supplied page; AgentColumn keeps its consumer context and draft.
  return <AgentSlotProvider value={host}><ConsumerViews {...classic} onSlotHost={setHost} onClassicOpen={registerClassicOpen} consumerView={view === "classic" ? classicView : "site"} labId={classic?.labId ?? labId} shellBar={{ ...shellBar, extra: null }} agentSlot={slot}
    onShowDetails={() => go("details")} onClassicView={(next) => { if (storyRequested) manualStoryView.current = next; setClassicView(next); }} autoStory={auto} showChrome={false} shellSwitch={extra} busy={busy} onAsk={onAsk} overlays={overlays}
    externalLayout={layout} externalPage={view === "classic" ? null : <>
      {view === "console" ? <Console prompts={prompts} busy={busy} onAsk={onAsk} labId={labId} agent={slot} run={run} graph={graph} intro={intro} />
        : (typeof details === "function" ? details(slot) : details)}
    </>} /></AgentSlotProvider>;
}
