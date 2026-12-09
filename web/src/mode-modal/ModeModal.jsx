import React, { useEffect, useRef, useState } from "react";
import "./mode-modal.css";

// Real-or-mock modal (owner, 2026-11-28; STANDALONE-RULES rule 2): replaces the long simulation banner. It says one thing, MOCK or REAL, in a short
// line, when the page opens and again when the mode changes. Dismissed once per mode per browser session. `suppress` keeps it off the screen while
// something else owns it (Story mode: its own first page says the same). `mode={null}` means "not known yet": nothing is shown, so a Real lab never
// flashes MOCK while its /api/info is in flight (undefined still reads as MOCK). Vendored, never imported across repos.
const FOCUSABLE = "a[href], area[href], button, input, select, textarea, summary, [contenteditable], [tabindex]";
const seenKey = (prefix, mode) => `${prefix}-seen-${mode}`;
// When sessionStorage is blocked (private window) the "seen" flag lives in memory for this page load, so a changing key or mode does not re-show it.
// A key lands in memory only when the storage WRITE throws (full quota, some private modes: reads can still work), so a test that clears
// sessionStorage between runs still gets a fresh modal. Memory is consulted whenever storage does not say "seen".
const memory = new Set();
const wasSeen = (prefix, mode) => {
  try { if (sessionStorage.getItem(seenKey(prefix, mode)) === "1") return true; } catch { /* blocked: fall through to memory */ }
  return memory.has(seenKey(prefix, mode));
};
const markSeen = (prefix, mode) => {
  try { sessionStorage.setItem(seenKey(prefix, mode), "1"); } catch { memory.add(seenKey(prefix, mode)); }
};

export const DEFAULT_LINES = {
  mock: "Everything on this page is simulated. Nothing here is real.",
  real: "This page runs against your real tenant.",
};
// Criterion 30 (recorded Real runs): only a lab that ships recordings passes this, as lines={{ mock: MOCK_LINE_WITH_RECORDINGS }}. Owner wording check pending (A3 PR).
export const MOCK_LINE_WITH_RECORDINGS = "Nothing on this page reaches a real system. Some runs replay a scrubbed recording of a real one.";

export default function ModeModal({ mode, lines, suppress = false, storageKey = "mode-modal" }) {
  const m = mode === "real" ? "real" : "mock";
  const [, bump] = useState(0);
  const dialog = useRef(null);
  const button = useRef(null);
  const returnTo = useRef(null);
  // Derived in render, not synced in an effect: a mode change never renders one frame with the old mode's flag.
  const open = mode !== null && !suppress && !wasSeen(storageKey, m);
  const close = () => { markSeen(storageKey, m); bump((n) => n + 1); };
  useEffect(() => {
    if (!open) return undefined;
    returnTo.current = document.activeElement;
    if (button.current) button.current.focus();
    // While the modal is up it owns the keyboard: Escape closes it (wherever focus is, e.g. after a click on the backdrop), Tab cycles through the
    // dialog's interactive content (including a lab's link in the line), and no other key reaches the page behind (presenter-mode hotkeys, tab arrows).
    // Enter/Space and ordinary intermediate Tab movement still work: only propagation stops.
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === "Tab") {
        const items = dialog.current ? [...dialog.current.querySelectorAll(FOCUSABLE)]
          .filter((el) => {
            if (el.tabIndex < 0 || el.matches(":disabled") || el.type === "hidden" || el.closest("[hidden], [inert]") || getComputedStyle(el).visibility === "hidden") return false;
            for (let node = el; node; node = node.parentElement) if (getComputedStyle(node).display === "none") return false;
            return true;
          })
          .sort((a, b) => (a.tabIndex > 0 && b.tabIndex > 0 ? a.tabIndex - b.tabIndex : 0) || (a.tabIndex > 0 ? 0 : 1) - (b.tabIndex > 0 ? 0 : 1)) : [];
        // Positive tabindexes come first in numeric order; all zero-indexed controls stay in DOM order.
        if (items.length) {
          const first = items[0];
          const last = items[items.length - 1];
          const active = document.activeElement;
          const current = items.indexOf(active);
          // A positive tabindex lets native Tab leave before the zero-indexed last control; own the whole cycle in that case.
          if (items.some((el) => el.tabIndex > 0) && current >= 0) {
            e.preventDefault();
            items[(current + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
          } else if (e.shiftKey ? active === first || current < 0 : active === last || current < 0) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
          }
        }
      }
      e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      const back = returnTo.current;
      if (back && typeof back.focus === "function" && document.contains(back)) back.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, storageKey, m]);
  if (!open) return null;
  const line = (lines && lines[m]) || DEFAULT_LINES[m];
  return (
    <div className="mode-modal-backdrop">
      <div ref={dialog} className="mode-modal" role="dialog" aria-modal="true" aria-labelledby="mode-modal-word" aria-describedby="mode-modal-line" data-testid="mode-modal" data-mode={m}>
        <div className="mode-chip" id="mode-modal-word" data-mode={m}>{m === "real" ? "REAL" : "MOCK"}</div>
        <p id="mode-modal-line">{line}</p>
        <button type="button" ref={button} onClick={close} data-testid="mode-modal-ok">Got it</button>
      </div>
    </div>
  );
}
