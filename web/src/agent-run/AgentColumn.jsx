import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import ToolCallLine from "./ToolCallLine";
import TurnSteps from "./TurnSteps";
import { useAgentFold } from "./AgentRunLayout";
import { readPref, writePref } from "../evidence/lanes";
import { Tag } from "../evidence/Tag";
import PingSpinner from "./PingSpinner";
import CopyButton from "./CopyButton";
import { isParked } from "./smartScroll";
import { norm, tryNext } from "./tryNext";

// The agent column of the standard agent-run page: header, the Now line, starter or chat turns, a footer (chips), and the composer. It is presentational
// and slot-based so a lab keeps everything its own column had: it passes what its engine produced and its own pieces, nothing here decides anything.
//
//   agent      { initials, name, actingFor }        header line "<name> acting for <actingFor>"
//   status     "idle"|"ready"|"running"|"waiting"|"held"|"handoff"|"done"|"refused"   the tag in the header (a word, never colour alone)
//   now        nowOf(live) from ./nowLine.js, or null  the Now line: one sentence of what the run is doing, read from the hops
//   beat       node, usually <Beat>                  docked above Now and the composer; Send/Run wait until this approval closes
//   starter    node, or { title, blurb }            shown until the first turn
//   turns      array, and renderTurn(turn) => <li>  the lab's own turn (its replies, hand-off cards, notes); default: one You / AI exchange
//              default turn fields: { id, you, who, text, outcome, working, workingNode, extra, governance, call, steps }   governance = governanceOf(hops)
//              steps = this turn's own hops, listed inside the reply (TurnSteps.jsx): the working turn takes the live reveal (live.shown, so it grows);
//              a finished turn keeps the hops it was given when it ended, never a later run's
//              call { hop, hops } is the turn's own tool dispatch + same run (never the selected inspector's record)
//   scrollKey  anything that changes when the newest turn changes (smart scroll)
//   chips      { label, items: [{ id, text, onPick, pressed, stops?, outcome? }], tryNext?: false, nextLabel?, stopsLabel? }   "What to type" chips, or use cases
//   picker     { heading, label, groups: [{ label, items: [{ id, text, title?, testId?, onPick }] }] }   "What to type" as a drop-down (owner amendment 2) above
//              the composer, one <optgroup> per group (e.g. "Runs here" / "Opens its own app"). Choosing an option calls its onPick() (it sends, like a chip click),
//              puts the select back on its heading and hands focus to the composer. Locked while the agent works. A prompt already used reads "· tried".
//   foot       node                                  the lab's own footer (replaces chips), e.g. a "no demo pack yet" note
//   composer   { kind: "chat", onSubmit(text), running, maxLength, placeholder }          free text + Send (uncontrolled; Enter or Send)
//              { kind: "chat", value, onChange, onSubmit(), running, placeholder }       controlled
//              { kind: "run", onSubmit(), running, disabled, disabledReason, label }      one Run button (testers and tools with no agent); say WHY it is off in disabledReason
//   composer.inputId  the input's id (default "composer-input"); give each column its own when a page has two
//
// Every agent has these (owner 2026-11-28, "all agents"; each is built in, a lab only feeds it data):
//   1. Up / Down arrow in the input walks the prompts the visitor used before (history = composer.history, else the turns' you / said); Down past the
//      newest restores the half-typed draft. Typing leaves the walk. No modifier keys.
//   2. composer.suggestions { label, items: [{ id, text }] }: a drop-down of the possible prompts for the use case just selected; choosing one fills the
//      input (it does not send), so the visitor can edit it, then Enter.
//   3. The dancing Ping mark while the agent works (a turn with working: true).
//   4. The Now line (now): what the run is doing, in one sentence.
//   5. Smart scroll: new turns follow only while the visitor is at the newest end (the newest turn comes into view whole when it fits); otherwise a
//      "N new / Jump to latest" pill. The scroller is a labelled, keyboard-focusable region, and the turn list is a polite live region, so a reply is spoken.
//   6. Try next: a prompt already used drops out of the chips (it comes back with "Show all"); cases that stop (stops / outcome DENY, HOLD) sit in their
//      own group. chips.tryNext === false turns this off (a tester's use cases are run again on purpose). Chat chips are locked while the agent works, and a
//      pick hands keyboard focus to the composer. The lab must clear composer.history on Reset (that is what "tried" means).
//   7. A copy button on every reply, and a governance line under it when the turn carries one.
//   8. A Send / Run button that says why it is unavailable (aria-disabled + aria-describedby), and stays focusable.
const STATUS = {
  idle: ["info", "Ready"], ready: ["info", "Ready"], running: ["info", "Running"], waiting: ["warn", "Waiting for you"], held: ["warn", "Waiting for approval"],
  handoff: ["info", "Ready to hand off"], done: ["ok", "Done"], refused: ["bad", "Refused"],
};
const OUTCOME = { PERMIT: "ok", DENY: "bad", HOLD: "warn" };

// The prompts used before, oldest first, with repeats in a row dropped.
export const historyOf = (composer, turns) =>
  ((composer && composer.history) || turns.map((t) => t.you ?? t.said)).filter((x) => typeof x === "string" && x.trim()).filter((x, i, a) => x !== a[i - 1]);

function DefaultTurn({ t, newest = false }) {
  return (
    <li className="turn" data-testid="turn">
      <div className="turn__you">
        <span className="avatar" aria-hidden="true">You</span>
        <p className="turn__said">{t.you}</p>
      </div>
      <div className="turn__agent">
        <span className="avatar avatar--agent" aria-hidden="true">AI</span>
        <div className="turn__body">
          <TurnSteps steps={t.steps} />
          {t.working ? (t.workingNode || <PingSpinner size={44} label="Working on it…" />) : (
            <div className="turn__answer" data-testid="turn-answer">
              {t.who && <p className="turn__who kicker">{t.who}</p>}
              <p data-testid="turn-answer-text">{t.text}</p>
              <div className="turn__tools">
                {t.outcome && <Tag state={OUTCOME[t.outcome] || "info"}>{t.outcome}</Tag>}
                {t.text && <CopyButton text={t.text} label="Copy reply" />}
              </div>
              <ToolCallLine call={t.call} newest={newest} />
              {t.governance && <p className="turn__gov" data-testid="turn-governance"><span className="turn__gov-k">Governance</span> {t.governance.text}</p>}
            </div>
          )}
          {t.extra}
        </div>
      </div>
    </li>
  );
}

// The agent is busy when the lab says so or any turn is still working. A turn is marked working in the same event as the send, so a second send in the
// same breath is blocked by the next render and cannot start a second run on top of the first.
const busyOf = (composer, turns) => Boolean((composer && composer.running) || turns.some((t) => t && t.working));

function Composer({ composer, turns, inputRef, beatOpen = false }) {
  const hintId = useId();
  const busy = busyOf(composer, turns) || beatOpen;
  const [own, setOwn] = useState("");
  const [pos, setPos] = useState(null); // null: a fresh draft; a number: the prompt from history being shown
  const draft = useRef("");
  const own_ = useRef(null);
  const input = inputRef || own_;
  const inputId = composer.inputId || "composer-input"; // two agent columns on one page pass different ids
  if (composer.kind === "run") {
    const off = Boolean(busy || composer.disabled);
    const why = beatOpen ? "Respond to the approval request first." : busy ? "A run is in progress." : composer.disabledReason || "Not available right now.";
    return (
      <>
        <button type="button" className="primary agentcol__run" aria-disabled={off ? "true" : undefined} aria-describedby={off ? hintId : undefined}
          onClick={() => { if (!off) composer.onSubmit(); }} data-testid="composer-run">
          {busyOf(composer, turns) ? "Running…" : beatOpen ? "Approval required" : composer.label || "Run"}
        </button>
        <span id={hintId} className="sr-only">{off ? why : ""}</span>
      </>
    );
  }
  const controlled = composer.value !== undefined;
  const text = controlled ? composer.value : own;
  const setText = (v) => (controlled ? composer.onChange(v) : setOwn(v));
  const empty = !String(text).trim();
  const blocked = busy || empty;
  const why = beatOpen ? "Respond to the approval request first." : busy ? "The agent is working. Wait for its answer." : empty ? "Type a message to send." : "";
  const history = historyOf(composer, turns);
  const submit = (e) => {
    e.preventDefault();
    if (blocked) return;
    setPos(null);
    if (controlled) composer.onSubmit(); else { composer.onSubmit(text); setOwn(""); }
  };
  const keys = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent?.isComposing) return;
    if (e.key === "ArrowUp" && history.length) {
      e.preventDefault();
      const next = pos == null ? history.length - 1 : Math.max(0, pos - 1);
      if (pos == null) draft.current = text;
      setPos(next); setText(history[next]);
    } else if (e.key === "ArrowDown" && pos != null) {
      e.preventDefault();
      if (pos >= history.length - 1) { setPos(null); setText(draft.current); } else { setPos(pos + 1); setText(history[pos + 1]); }
    }
  };
  const sug = composer.suggestions;
  return (
    <>
      {sug && sug.items && sug.items.length > 0 && (
        <select className="agentcol__suggest" aria-label={sug.label || "Possible prompts for this use case"} value="" data-testid="prompt-suggestions"
          onChange={(e) => { const hit = sug.items.find((i) => String(i.id) === e.target.value); if (hit) { setPos(null); setText(hit.text); input.current && input.current.focus(); } }}>
          <option value="" disabled>{sug.label || "Possible prompts for this use case"}</option>
          {sug.items.map((i) => <option key={i.id} value={i.id}>{i.text}</option>)}
        </select>
      )}
      <form className="composer" onSubmit={submit}>
        <label className="sr-only" htmlFor={inputId}>Message the agent</label>
        <input id={inputId} ref={input} type="text" value={text} maxLength={composer.maxLength} autoComplete="off" data-testid="composer-input"
          onChange={(e) => { setPos(null); setText(e.target.value); }} onKeyDown={keys} placeholder={composer.placeholder} />
        <button type="submit" className="primary" aria-disabled={blocked ? "true" : undefined} aria-describedby={blocked ? hintId : undefined} data-testid="composer-send">
          {busyOf(composer, turns) ? "Running…" : beatOpen ? "Approval required" : "Send"}
        </button>
        <span id={hintId} className="sr-only">{blocked ? why : ""}</span>
      </form>
    </>
  );
}

const BROWSE_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);
function Picker({ picker, used, busy, focusInput }) {
  const groups = (picker.groups || []).map((g) => ({ ...g, items: (g.items || []).filter((i) => i && i.id != null) })).filter((g) => g.items.length > 0);
  const hintId = useId();
  const lastKey = useRef({ k: "", at: 0 });
  const [pending, setPending] = useState(null); // a prompt reached with the arrow keys on the closed select: nothing is sent until Enter (WCAG 3.2.2: no change of context on input)
  if (!groups.length) return null;
  const seen = new Set(used.map(norm));
  const find = (id) => groups.flatMap((g) => g.items).find((i) => String(i.id) === String(id));
  const send = (hit) => { setPending(null); if (hit && typeof hit.onPick === "function") { hit.onPick(); if (focusInput) focusInput(); } };
  const change = (e) => {
    const el = e.target;
    const hit = find(el.value);
    if (busy || !hit) { el.value = ""; setPending(null); return; }
    const k = lastKey.current;
    if (BROWSE_KEYS.has(k.k) && Date.now() - k.at < 200) { setPending(hit.id); return; } // browsing with the arrow keys: say so, send on Enter
    el.value = "";                     // back on the heading, so the same prompt can be picked again
    send(hit);
  };
  const keys = (e) => {
    lastKey.current = { k: e.key, at: Date.now() };
    if (pending == null) return;
    if (e.key === "Enter") { e.preventDefault(); const hit = find(e.target.value); e.target.value = ""; send(hit); }
    else if (e.key === "Escape") { e.preventDefault(); e.target.value = ""; setPending(null); }
  };
  const chosen = pending != null ? find(pending) : null;
  return (
    <div className="wtt__picker" data-testid="what-to-type">
      {picker.heading && <p className="kicker" data-testid="wtt-heading">{picker.heading}</p>}
      <select className="wtt__select" aria-label={picker.label || picker.heading || "What to type"} aria-describedby={chosen ? hintId : undefined} disabled={busy}
        title={busy ? "The agent is working. Wait for its answer." : undefined} defaultValue="" onChange={change} onKeyDown={keys}
        onBlur={(e) => { if (pending != null) { e.target.value = ""; setPending(null); } }} data-testid="wtt-select">
        <option value="" disabled>{picker.label || "Pick a prompt to run"}</option>
        {groups.map((g, gi) => (
          <optgroup key={g.label || gi} label={g.label || ""}>
            {g.items.map((i) => <option key={i.id} value={i.id} title={i.title} data-testid={i.testId}>{i.text}{seen.has(norm(i.text)) ? " · tried" : ""}</option>)}
          </optgroup>
        ))}
      </select>
      <span id={hintId} className="wtt__hint" role="status" data-testid="wtt-hint">{chosen ? `Press Enter to run "${chosen.text}", Escape to cancel.` : ""}</span>
    </div>
  );
}

function Chips({ chips, used, busy, focusInput }) {
  const [showAll, setShowAll] = useState(false);
  const on = chips.tryNext !== false;
  const g = on ? tryNext({ items: chips.items, used, showAll }) : { fresh: chips.items, stops: [], triedCount: 0, allTried: false };
  useEffect(() => { if (!used.length) setShowAll(false); }, [used.length]); // Reset: nothing tried any more, so nothing to show again
  const label = on && g.triedCount > 0 && !showAll ? chips.nextLabel || "Try next" : chips.label;
  const stopsLabel = chips.stopsLabel || "Try a case that stops";
  const toggles = chips.items.some((c) => typeof c.pressed === "boolean"); // use-case style chips are toggles: say pressed or not pressed
  const pick = (c) => () => {
    if (busy) return;                 // a prompt picked mid-run would orphan the turn that is still working
    c.onPick();
    if (focusInput) focusInput();     // the chip may vanish (Try next): keep the keyboard visitor's place
  };
  const chip = (c) => (
    <li key={c.id}>
      <button type="button" className="wtt__chip" aria-pressed={toggles ? (c.pressed ? "true" : "false") : undefined} aria-disabled={busy ? "true" : undefined} onClick={pick(c)}>{c.text}</button>
    </li>
  );
  return (
    <div className="agentcol__foot">
      <p className="kicker" data-testid="wtt-label">{label}</p>
      {g.allTried && <p className="ev-muted" data-testid="wtt-all-tried">You have tried every prompt here.</p>}
      {g.fresh.length > 0 && <ul className="wtt__list" aria-label={label} data-testid="wtt">{g.fresh.map(chip)}</ul>}
      {g.stops.length > 0 && (
        <>
          <p className="wtt__group" data-testid="wtt-stops-label">{stopsLabel}</p>
          <ul className="wtt__list" aria-label={stopsLabel} data-testid="wtt-stops">{g.stops.map(chip)}</ul>
        </>
      )}
      {g.triedCount > 0 && (
        <button type="button" className="agentcol__tried" aria-pressed={showAll ? "true" : "false"} onClick={() => setShowAll((v) => !v)} data-testid="wtt-show-all">
          {`Show all (${g.triedCount} tried)`}
        </button>
      )}
    </div>
  );
}

export default function AgentColumn({ agent, status = "ready", now, beat, starter, turns = [], renderTurn, scrollKey, chips, picker, foot, composer,
  folded: controlledFold, onFold, onAnswer, answerRequest: answerProp = 0 }) {
  const foldContext = useAgentFold();
  // Inside AgentRunLayout the layout's fold props win over the column's own, as they did when the layout cloned the column.
  if (foldContext.onFold !== undefined) onFold = foldContext.onFold;
  if (onAnswer === undefined) onAnswer = foldContext.onAnswer;
  // Inside AgentRunLayout the Answer request arrives through context, so a lab's own wrapper around this column still gets it.
  const answerRequest = answerProp || foldContext.answerRequest || 0;
  const foldKey = `agent-run.folded:${typeof window === "undefined" ? "page" : window.location.pathname}`;
  // The column starts OPEN (standard §1 criterion 20 and the approved mock). Only the visitor's own fold or unfold is remembered
  // per lab: a hold, Answer or Story opens the column for now and leaves that choice as it was.
  const [ownFold, setOwnFold] = useState(() => readPref(foldKey, (v) => v === "true" || v === "false", "false") === "true");
  const folded = foldContext.folded ?? controlledFold ?? ownFold;
  const focusFold = useRef(false);
  const setFolded = (next, remember = true) => {
    const value = typeof next === "function" ? next(folded) : next;
    if (remember) { focusFold.current = true; writePref(foldKey, String(value)); }
    setOwnFold(value); onFold?.(value);
  };
  const setFoldedRef = useRef(setFolded);
  setFoldedRef.current = setFolded;
  const root = useRef(null);
  const unfoldButton = useRef(null);
  const pending = Boolean(beat || now?.state === "held" || turns.some((turn) => turn?.extra));
  const held = status === "held" || status === "waiting" || pending;
  const pendingFocus = useRef(false);
  useEffect(() => { if (held && folded) { pendingFocus.current = true; setFolded(false, false); } }, [held]);
  useLayoutEffect(() => {
    if (folded) {
      if (root.current?.contains(document.activeElement) || document.activeElement === document.body) unfoldButton.current?.focus({ preventScroll: true });
    } else if (pending && pendingFocus.current) { focusBeat(); pendingFocus.current = false; }
    else if (focusFold.current) root.current?.querySelector(".agentcol__fold")?.focus({ preventScroll: true });
    focusFold.current = false;
  }, [folded, pending]);
  // A person's decision gets focus as a whole CARD, never its Approve button: one Enter must not approve (review of #856).
  // The card is read first; Tab then reaches Approve and Deny.
  // The live card: the docked Beat first, then an approval in the newest turn, then the last one on the page (never an older,
  // already answered card higher up the conversation).
  const focusBeat = () => {
    const box = root.current;
    const cards = box ? [...box.querySelectorAll('.approval:not([hidden]), [data-testid="approval"]:not([hidden])')] : [];
    const target = box?.querySelector(".agentcol__beat .beat:not([hidden])") || box?.querySelector('.turn:last-child :is(.approval, [data-testid="approval"]):not([hidden])') || cards[cards.length - 1] || box?.querySelector(".beat:not([hidden])");
    if (!target) return;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus();
  };
  // Act on an Answer pressed after this column mounted, never on an earlier one (a remounted column must not grab focus).
  const answered = useRef(answerRequest);
  useEffect(() => {
    if (!answerRequest || answerRequest === answered.current) return;
    answered.current = answerRequest;
    setFolded(false, false);
    requestAnimationFrame(focusBeat);
  }, [answerRequest]);
  // Story opens the agent (with or without a full-screen view); it does not move focus.
  useEffect(() => {
    const story = (event) => { if (event.detail?.on) setFoldedRef.current(false, false); };
    window.addEventListener("story:view", story);
    return () => window.removeEventListener("story:view", story);
  }, []);
  const openHeld = () => { if (foldContext.onAnswer) foldContext.onAnswer(); else { setFolded(false, false); onAnswer?.(); requestAnimationFrame(focusBeat); } };
  const [state, label] = STATUS[status] || STATUS.ready;
  const box = useRef(null);
  const follow = useRef(true);       // the visitor is parked at the newest end
  const prevLen = useRef(turns.length);
  const seen = useRef(turns.length);  // how many turns the visitor has had in view
  const [missed, setMissed] = useState(0);
  const [behind, setBehind] = useState(false);
  const [arrivals, setArrivals] = useState(0); // replies that landed while the visitor was away: the announcement text changes with each, so each is spoken
  const newestTop = (b) => { const last = b.querySelector(".turn:last-child"); return last ? last.offsetTop - b.offsetTop : null; };
  // The newest turn comes into view so the part the visitor needs is on screen: an approval card first (it asks for a decision), else the whole turn when
  // it fits, else the approval card (it asks for a decision), else the whole reply (they know what they asked), else it is read from its top. Never scrollIntoView: that would scroll the page too.
  const toNewest = (b) => {
    const last = b.querySelector(".turn:last-child");
    if (!last) { b.scrollTop = b.scrollHeight; return; }
    const room = b.clientHeight;
    const top = last.offsetTop - b.offsetTop;
    const bottomAt = (el) => Math.max(0, el.offsetTop - b.offsetTop + el.offsetHeight + 8 - room);
    const approval = last.querySelector(".approval");
    const reply = last.querySelector(".turn__agent");
    if (last.offsetHeight + 16 <= room) b.scrollTop = Math.max(0, top + last.offsetHeight + 8 - room);   // the whole turn fits: show it whole (its copy row, governance line, See evidence)
    else if (approval && approval.offsetHeight + 16 <= room) b.scrollTop = bottomAt(approval);          // too tall for that: the approval card asks for a decision, so it is whole
    else if (reply && reply.offsetHeight + 16 <= room) b.scrollTop = bottomAt(reply);
    else b.scrollTop = Math.max(0, top - 8);
    keepInWindow(b);
  };
  // The tall column (owner amendment 3) is taller than the window, and its dock is pinned to the window's bottom edge, so the newest turn can sit below the fold
  // or behind the dock even when it is at the end of its own scroller. Bring it above the dock by scrolling the PAGE the little that is needed (never so far that
  // the top of the turn leaves the window). Only where the column is taller than the window; nothing moves when the turn is already in view.
  // MOCK (owner, 2026-12-06): not while a run is still revealing steps; the page stays put so the Evidence views beside the chat stay in view as they fill in.
  const keepInWindow = (b) => {
    if (running.current) return;
    const last = b.querySelector(".turn:last-child");
    if (!last || typeof window === "undefined") return;
    const r = last.getBoundingClientRect();
    if (!(r.height > 0)) return;
    const dock = b.closest(".agentcol")?.querySelector(".agentcol__dock");
    const floor = Math.min(window.innerHeight, dock ? dock.getBoundingClientRect().top : window.innerHeight);
    const over = r.bottom + 8 - floor;
    if (over > 0 && typeof window.scrollBy === "function") window.scrollBy({ top: Math.min(over, Math.max(0, r.top - 60)), behavior: "auto" });
  };
  // What changes in the newest turn without a new turn: its reply arrives, an approval card appears, a governance line is added, a step is revealed.
  const tail = turns[turns.length - 1];
  const running = useRef(false);
  running.current = Boolean(tail?.working);
  const autoKey = tail ? [tail.working ? 1 : 0, typeof tail.text === "string" ? tail.text.length : 0, tail.extra ? 1 : 0, tail.governance ? 1 : 0,
    Array.isArray(tail.steps) ? tail.steps.length : 0].join(":") : "";
  const onScroll = () => {
    const b = box.current;
    if (!b) return;
    const parked = isParked({ scrollTop: b.scrollTop, clientHeight: b.clientHeight, scrollHeight: b.scrollHeight, newestTop: newestTop(b) });
    follow.current = parked;
    if (parked) { seen.current = turns.length; setMissed(0); setBehind(false); setArrivals(0); }
  };
  useEffect(() => { window.addEventListener("resize", onScroll); return () => window.removeEventListener("resize", onScroll); }); // a resize can leave the visitor parked: clear a stale pill
  useEffect(() => {
    const b = box.current;
    if (!b) return;
    const added = turns.length > prevLen.current;
    prevLen.current = turns.length;
    if (!turns.length) { follow.current = true; seen.current = 0; setMissed(0); setBehind(false); return; }
    const last = turns[turns.length - 1];
    const mine = added && (last.you != null || last.said != null); // a turn carries the visitor's own words
    // A turn the visitor just sent is always brought into view. A reply, or a turn the lab added (a note), that lands while they read an earlier turn is not.
    if (follow.current || mine) { follow.current = true; seen.current = turns.length; toNewest(b); setMissed(0); setBehind(false); }
    else { setMissed(Math.max(0, turns.length - seen.current)); setBehind(true); setArrivals((n) => n + 1); }
  }, [turns.length, scrollKey, autoKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const jump = () => {
    const b = box.current;
    if (!b) return;
    follow.current = true; seen.current = turns.length; toNewest(b); setMissed(0); setBehind(false); setArrivals(0);
    const newest = b.querySelector(".turn:last-child");   // focus lands on the newest turn, so the next Tab goes on from there, not back to the oldest reply
    if (newest) { newest.setAttribute("tabindex", "-1"); newest.focus({ preventScroll: true }); } else b.focus({ preventScroll: true });
  };
  // The Now line appears (and the dock changes height) AFTER the reply has been scrolled to, which shrinks the scroller and pushes the newest reply under the dock:
  // follow the scroller's and the dock's size while the visitor is parked at the newest end.
  const turnsLen = useRef(turns.length); turnsLen.current = turns.length;
  useEffect(() => {
    const b = box.current;
    if (!b || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => { if (follow.current && turnsLen.current > 0 && box.current) toNewest(box.current); });
    ro.observe(b);
    const dock = b.closest(".agentcol") && b.closest(".agentcol").querySelector(".agentcol__dock");
    if (dock) ro.observe(dock);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const inputRef = useRef(null);
  const beatDock = useRef(null);
  const hadBeat = useRef(false);
  useEffect(() => {
    const open = Boolean(beat);
    if (open && !hadBeat.current && !beatDock.current?.contains(document.activeElement)) beatDock.current?.querySelector(".beat")?.focus({ preventScroll: true });
    else if (!open && hadBeat.current) inputRef.current?.focus({ preventScroll: true });
    hadBeat.current = open;
  }, [Boolean(beat)]);
  const focusInput = () => { if (inputRef.current) inputRef.current.focus(); };

  const start = starter && !turns.length;
  const used = historyOf(composer, turns);
  return (
    <>
    {folded && <div className="agentcol-fold" data-testid="agent-fold"><button ref={unfoldButton} type="button" aria-expanded="false" aria-label={`Show the agent — ${agent?.name || "agent"}`} onClick={() => held ? openHeld() : setFolded(false)}><span aria-hidden="true">›</span> <span className="agentcol-fold__word">Show the agent</span> <span>{agent?.name || "Agent"}</span><Tag state={state}>{label}</Tag>{held && <span>Answer needed</span>}</button></div>}
    <section className={`agentcol ${folded ? "agentcol--folded" : ""}`} aria-label="Agent" ref={root} hidden={folded} data-testid="agent-column" data-talking={turns.length ? "true" : undefined}>
      <header className="agentcol__head">
        <span className="avatar avatar--agent" aria-hidden="true">{agent.initials || "AI"}</span>
        <p className="agentcol__who"><b>{agent.name || "agent"}</b>{agent.actingFor ? <> acting for {agent.actingFor}</> : null}</p>
        <Tag state={state} testId="agent-status">{label}</Tag>
        <button type="button" className="agentcol__fold" aria-label="Fold the agent" aria-expanded="true" onClick={() => setFolded(true)}>‹</button>
      </header>
      {/* the status region is always mounted, so the first announcement (the text appearing in an existing region) is spoken */}
      <span className="sr-only" role="status" data-testid="now-announce">{now ? now.announce : ""}</span>
      {/* The Now line shares the dock with the approval, prompts and composer, so the chat never ends under them. */}
      <div className="agentcol__body">
        <div className="agentcol__scroll" ref={box} role="region" aria-label="Conversation, scrollable" tabIndex={0} onScroll={onScroll} data-testid="conversation">
          {start ? (
            starter && starter.title ? (
              <div className="starters" data-testid="starters">
                <span className="avatar avatar--agent avatar--big" aria-hidden="true">{agent.initials || "AI"}</span>
                <h2 className="starters__title"><span className="step-num" aria-hidden="true">1</span>{starter.title}</h2>
                <p className="ev-muted">{starter.blurb}</p>
              </div>
            ) : starter
          ) : (
            <ol className="turns" aria-label="Conversation" aria-live="polite" aria-relevant="additions" data-testid="turns">
              {turns.map((t, index) => (renderTurn ? renderTurn(t) : <DefaultTurn key={t.id} t={t} newest={index === turns.length - 1} />))}
            </ol>
          )}
        </div>
      </div>
      {/* the foot (chips or the lab's note), the picker and the composer sit in one dock, pinned to the window's bottom edge on the tall column, so none can cover another */}
      <div className="agentcol__dock">
        {beat && <div className="agentcol__beat" ref={beatDock}>{beat}</div>}
        {now && <p className="agentcol__now now" data-state={now.state} data-testid="now-line"><span className="agentcol__now-k">{now.word}</span> <span>{now.text}</span></p>}
        <span className="sr-only" role="status" data-testid="jump-announce">{missed > 0 || behind ? `New reply${arrivals > 1 ? ` (${arrivals})` : ""}. Jump to latest is available.` : ""}</span>
        {(missed > 0 || behind) && (
          <button type="button" className="agentcol__jump" onClick={jump} data-testid="jump-latest">{missed > 0 ? `${missed} new` : "New reply"} · Jump to latest</button>
        )}
        {foot ? <div className="agentcol__foot">{foot}</div> : chips && chips.items.length > 0 && <Chips chips={chips} used={used} busy={composer && composer.kind !== "run" ? busyOf(composer, turns) || Boolean(beat) : Boolean(beat)} focusInput={composer && composer.kind !== "run" ? focusInput : null} />}
        {picker && <Picker picker={picker} used={used} busy={composer && composer.kind !== "run" ? busyOf(composer, turns) || Boolean(beat) : Boolean(beat)} focusInput={composer && composer.kind !== "run" ? focusInput : null} />}
        {composer && <div className="agentcol__compose"><Composer composer={composer} turns={turns} inputRef={inputRef} beatOpen={Boolean(beat)} /></div>}
      </div>
    </section>
    </>
  );
}

