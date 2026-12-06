// Right-click and hold, then drag, scrolls the whole page (MOCK for owner approval, 2026-12-06): one way to move through a page full of
// panels that scroll on their own. Like a hand tool: drag down and the page moves down with the pointer.
//
// The right-click menu: Chrome on macOS opens it as the button goes DOWN, so the page cannot wait to see whether a drag follows. The menu is
// therefore kept only where it is needed and turned off everywhere else on the page:
//   kept   in text fields (input, textarea, select, contenteditable: paste), on links (open in a new tab), and on selected text (copy)
//   off    everywhere else: there a right-press starts the page drag
// Only the right button is used, so nothing else changes: React Flow pans and drags boxes with the left button, the floating dialogs move
// with the left button, and the wheel is untouched. In full screen it scrolls the full-screen panel, not the page behind it.
const KEEP_MENU = "input, textarea, select, [contenteditable=''], [contenteditable='true'], a[href]";
const MOVE = 4; // px before the drag counts (a still right-press does nothing)

const insideSelection = (target) => {
  const sel = window.getSelection?.();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
  try { return sel.getRangeAt(0).intersectsNode(target); } catch { return false; }
};
const scroller = () => document.querySelector(".fullscreen--fixed") || document.scrollingElement || document.documentElement;

export function installRightDragScroll(root = document) {
  let drag = null;
  const keepMenu = (target) => target instanceof Element && (target.closest(KEEP_MENU) || insideSelection(target));

  const down = (e) => {
    if (e.button !== 2 || e.pointerType !== "mouse" || keepMenu(e.target)) return;
    const el = scroller();
    drag = { y: e.clientY, x: e.clientX, top: el.scrollTop, left: el.scrollLeft, el, moved: false, id: e.pointerId };
    document.documentElement.classList.add("rds-armed"); // the scroll cursor shows at once, before the pointer moves
  };
  const move = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y, dx = e.clientX - drag.x;
    if (!drag.moved && Math.hypot(dx, dy) < MOVE) return;
    if (!drag.moved) { drag.moved = true; document.documentElement.classList.add("rds-dragging"); }
    drag.el.scrollTop = drag.top - dy;
    drag.el.scrollLeft = drag.left - dx;
    e.preventDefault();
  };
  const up = (e) => {
    if (!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
    drag = null;
    document.documentElement.classList.remove("rds-dragging", "rds-armed");
  };
  // The menu: off wherever a right-press can start a drag (see above).
  const menu = (e) => { if (!keepMenu(e.target)) e.preventDefault(); };

  root.addEventListener("pointerdown", down, true);
  window.addEventListener("pointermove", move, { capture: true, passive: false });
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
  window.addEventListener("blur", up);
  root.addEventListener("contextmenu", menu, true);
  return () => {
    root.removeEventListener("pointerdown", down, true);
    window.removeEventListener("pointermove", move, { capture: true });
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", up, true);
    window.removeEventListener("blur", up);
    root.removeEventListener("contextmenu", menu, true);
    document.documentElement.classList.remove("rds-dragging", "rds-armed");
  };
}
