// Both mouse buttons held, then drag, scrolls the whole page (criterion 26, owner 2026-12-06): one way to move through a page full of
// panels that scroll on their own, without taking the right-click menu away. Like a hand tool: drag down and the page moves down with the pointer.
//
// Press order: hold the LEFT button, then press the RIGHT one, then drag. Chrome on macOS opens the right-click menu as the right button goes
// down, so the menu is held back only when the left button is already down; a right press on its own still opens the normal menu everywhere.
// While both are held the page owns the pointer: React Flow does not pan or drag a box, no text is selected, and the click that the left
// button's release would make is swallowed (the release itself still reaches React Flow, so its drag or pan ends). In full screen it
// scrolls the full-screen panel, not the page behind it.
const scroller = () => document.querySelector(".fullscreen--fixed") || document.scrollingElement || document.documentElement;
const root = () => document.documentElement;
const BIT = [1, 4, 2, 8, 16]; // MouseEvent.button (0 left, 1 middle, 2 right, 3 back, 4 forward) → its MouseEvent.buttons bit

export function installRightDragScroll(target = document) {
  let drag = null;      // the chord: both buttons are down
  let swallow = false;  // after a chord, eat moves, the menu and the click until every button is up

  const start = (e) => {
    const el = scroller();
    drag = { y: e.clientY, x: e.clientX, top: el.scrollTop, left: el.scrollLeft, el };
    swallow = true;
    window.getSelection?.()?.removeAllRanges();
    root().classList.add("rds-armed", "rds-dragging");
  };
  const stop = () => { drag = null; root().classList.remove("rds-dragging", "rds-armed"); };
  const end = () => { stop(); swallow = false; };

  const down = (e) => {
    if ((e.buttons & 3) === 3) { start(e); e.preventDefault(); e.stopPropagation(); }
    else if (e.buttons === BIT[e.button]) end(); // a fresh single press: any earlier chord is over (button index → its `buttons` bit)
  };
  const move = (e) => {
    if (drag && (e.buttons & 3) !== 3) stop(); // one button let go: the scroll ends
    if (drag) {
      drag.el.scrollTop = drag.top - (e.clientY - drag.y);
      drag.el.scrollLeft = drag.left - (e.clientX - drag.x);
    }
    // stopImmediatePropagation: React Flow's box drag and pane pan listen on window in the capture phase too, after this listener.
    if (swallow) { e.preventDefault(); e.stopImmediatePropagation(); }
    if (swallow && e.buttons === 0) end();
  };
  // The release is never swallowed: React Flow's box drag and pane pan began on the left press (before the chord) and end on their own
  // window mouseup; they saw no move during the chord, so they end where they were and nothing jumps. Only the click after it is eaten.
  const up = (e) => {
    if (drag && (e.buttons & 3) !== 3) stop();
    if (swallow && e.buttons === 0) setTimeout(() => { if (!drag) swallow = false; }, 0);
  };
  const click = (e) => { if (swallow || drag) { e.preventDefault(); e.stopPropagation(); } };
  // The menu: held back only when the left button is already down (the chord), or right after one (Windows opens it on release).
  // Never for Ctrl+click: on macOS that is the one-button way to open the menu, and the left button is down when it fires.
  const menu = (e) => { if (drag || swallow || ((e.buttons & 1) && !e.ctrlKey)) e.preventDefault(); };
  const select = (e) => { if (drag) e.preventDefault(); };

  const opts = { capture: true, passive: false };
  const on = [
    [target, "mousedown", down], [target, "pointerdown", (e) => { if (drag) e.stopPropagation(); }],
    [window, "mousemove", move], [window, "pointermove", move],
    [window, "mouseup", up], [window, "pointerup", up],
    [window, "click", click], [window, "auxclick", click],
    [target, "contextmenu", menu], [target, "selectstart", select],
  ];
  on.forEach(([t, type, fn]) => t.addEventListener(type, fn, opts));
  window.addEventListener("blur", end);
  return () => {
    on.forEach(([t, type, fn]) => t.removeEventListener(type, fn, opts));
    window.removeEventListener("blur", end);
    end();
  };
}
