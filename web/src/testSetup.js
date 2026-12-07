import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach } from "vitest";

// The lab's legacy suites start on details; the pinned consumer suites must exercise the kit's site default.
// This is lab configuration only: neither pinned test nor the kit is edited. Each file runs in its own worker.
beforeEach(() => {
  if (/\/agent-run\/consumer(?:Story)?\.test\.jsx$/.test(expect.getState().testPath || "")) import.meta.env.VITE_START_VIEW = "";
});

// React Flow measures the DOM; jsdom has no layout, so give it the few browser APIs it reads.
class RO { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = globalThis.ResizeObserver || RO;
globalThis.DOMMatrixReadOnly = globalThis.DOMMatrixReadOnly || class { constructor() { this.m22 = 1; } };
Object.defineProperties(HTMLElement.prototype, {
  offsetWidth: { configurable: true, get() { return 200; } },
  offsetHeight: { configurable: true, get() { return 80; } },
});

// Some Node versions expose a half-working global localStorage that shadows jsdom's; use a plain in-memory one.
if (typeof globalThis.localStorage?.clear !== "function") {
  const store = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear() },
  });
}

// jsdom has no scrolling; the reel and the step scroll call these.
Element.prototype.scrollTo = Element.prototype.scrollTo || function scrollTo() {};
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function scrollIntoView() {};
window.scrollTo = () => {};

// The Real-or-mock modal is dismissed once per browser session: every test starts with it showing again.
afterEach(() => { try { sessionStorage.clear(); } catch { /* none */ } });
