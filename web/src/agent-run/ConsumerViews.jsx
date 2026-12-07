import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ShellBar from "../top-menu/ShellBar.jsx";
import AgentRunLayout from "./AgentRunLayout";
import ConsumerStarter from "./ConsumerStarter";
import SiteHome, { promptSet } from "./SiteHome";
import useStartView from "./useStartView";
import ViewSwitch from "./ViewSwitch";
import { ConsumerViewContext, SKIN } from "./consumerView";
import "./consumer.css";

// How the three views fit together (criterion 29; one change, one file): the lab's site with the agent in a corner panel, the same agent on a full
// page, and the details page (today's Agent + Evidence page). A lab renders ONE of these and nothing else for its views:
//
//   <ConsumerViews labId site user prompts busy onAsk shellBar agent layoutProps details overlays greeting? />
//     labId        the lab's id (view memory, chat store, steps choice)
//     site         the lab's web/src/site.js object (SiteHome.jsx); its `nav: [{ label, prompt }]` becomes the ShellBar nav on the consumer views
//     user         the signed-in persona (the greeting's first name)
//     prompts      [{ id, text, handoff? }] the lab's What to type prompts; a site button whose prompt is not here is hidden
//     busy         the agent is working (site buttons and suggestions wait)
//     onAsk(text)  the lab's send: the same function its composer calls
//     shellBar     the lab's ShellBar props (brand, nav for the details page, mode, theme, ...); the view switch is added here as its one extra
//     agent        the lab's ONE <AgentColumn> element, built once
//     layoutProps  the lab's AgentRunLayout props (labId, onStartOver, denyHeld, heldAt, onAnswer, evidence); evidence shows on the details page only
//     details      (slot) => the lab's details page, with `slot` where the agent + evidence layout goes (an element is also accepted when it renders
//                  <AgentSlot /> itself)
//     overlays     sign-in, phone, mode notice: rendered in every view
//
// The agent is mounted ONCE, at a fixed place in this tree, and portalled into whichever view is on screen (the AgentColumn trick), so switching views
// never re-mounts it: the conversation, a draft, the steps choice and the run all stay. The words of the switch live here.
const SlotAttach = createContext(null);
export function AgentSlot() {
  const put = useContext(SlotAttach);
  const attach = useCallback((el) => { if (el && put) put(el); }, [put]);
  return <div className="ca-slot" ref={attach} data-testid="ca-agent-slot" />;
}

export default function ConsumerViews({ labId, site = {}, user, prompts = [], busy = false, onAsk, shellBar = {}, agent, layoutProps = {}, details, overlays = null, greeting }) {
  const [view, setView] = useStartView(labId);
  const back = useRef(view === "full" ? "full" : "site"); // the consumer look the visitor left for the details page
  const [open, setOpen] = useState(true);
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.className = "ca-agent-host";
    el.style.display = "contents";
    return el;
  });
  const put = useCallback((el) => { if (host && host.parentNode !== el) el.appendChild(host); }, [host]);
  const consumer = view !== "details";
  const known = promptSet(prompts);
  const ask = (text) => { if (busy || !onAsk) return; if (view === "site") setOpen(true); onAsk(text); };
  // The memoised starter keeps one stable function that always calls the newest ask (and so the lab's newest onAsk, e.g. after Mock -> Real).
  const askRef = useRef(ask);
  askRef.current = ask;
  const askLatest = useCallback((text) => askRef.current(text), []);
  const go = (next) => { if (next === "details" && view !== "details") back.current = view; setView(next); };
  const starter = <ConsumerStarter user={user} prompts={prompts} busy={busy} onPick={askLatest} greeting={greeting} />;
  const ctx = useMemo(() => ({ view, consumer, skin: SKIN[view], starter }), [view, consumer, user, prompts, busy, greeting]); // eslint-disable-line react-hooks/exhaustive-deps

  const siteNav = (Array.isArray(site.nav) ? site.nav : []).filter((n) => n && known.has(n.prompt)).slice(0, 2);
  const nav = consumer
    ? (siteNav.length ? { items: siteNav.map((n, i) => ({ id: `site-${i}`, label: n.label })), current: null, onSelect: (id) => { const n = siteNav[Number(id.slice(5))]; if (n) ask(n.prompt); } } : undefined)
    : shellBar.nav;
  const title = consumer ? "Today's agent and evidence page, same conversation" : "Back to the consumer assistant, same conversation";
  const toggle = () => go(consumer ? "details" : back.current);
  const extra = {
    node: <ViewSwitch details={!consumer} onSwitch={toggle} title={title} />,
    sheet: <ViewSwitch details={!consumer} onSwitch={toggle} sheet />,
  };
  const slot = <AgentSlot />;

  let page;
  if (view === "site") {
    page = (
      <SiteHome site={site} user={user} prompts={prompts} busy={busy} onAsk={ask} onExpand={() => go("full")} open={open} onOpen={(v) => setOpen(v !== false)}>
        <div className="ca" data-view="panel">{slot}</div>
      </SiteHome>
    );
  } else if (view === "full") {
    page = (
      <main className="ca-page" id="main">
        <div className="ca-page__bar"><button type="button" className="site-pill" onClick={() => go("site")} data-testid="ca-back-to-site">Back to site</button></div>
        <div className="ca" data-view="clean">{slot}</div>
      </main>
    );
  } else {
    page = <div className="ca" data-view="details" style={{ display: "contents" }}>{typeof details === "function" ? details(slot) : details}</div>;
  }
  const evidence = view === "details" ? layoutProps.evidence : null;
  return (
    <ConsumerViewContext.Provider value={ctx}>
      <SlotAttach.Provider value={put}>
      <ShellBar {...shellBar} nav={nav} extra={extra} />
      <div className="ca-view" data-ca-view={view} key={view}>{page}</div>
      {host && createPortal(<AgentRunLayout {...layoutProps} labId={layoutProps.labId ?? labId} agent={agent} evidence={evidence} />, host)}
      {overlays}
      </SlotAttach.Provider>
    </ConsumerViewContext.Provider>
  );
}
