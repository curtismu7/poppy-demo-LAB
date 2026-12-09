// ModeModal tests (vitest + Testing Library + jsdom).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import ModeModal, { DEFAULT_LINES, MOCK_LINE_WITH_RECORDINGS } from "./ModeModal";

beforeEach(() => sessionStorage.clear());
afterEach(() => cleanup());

describe("ModeModal", () => {
  test("says MOCK with the default line, and closes on Got it", () => {
    render(<ModeModal mode="mock" />);
    const m = screen.getByTestId("mode-modal");
    expect(m.textContent).toMatch(/MOCK/);
    expect(m.textContent).toContain(DEFAULT_LINES.mock);
    fireEvent.click(screen.getByTestId("mode-modal-ok"));
    expect(screen.queryByTestId("mode-modal")).toBeNull();
  });
  test("says REAL with the lab's own line", () => {
    render(<ModeModal mode="real" lines={{ real: "Runs against your tenant." }} />);
    expect(screen.getByTestId("mode-modal").textContent).toMatch(/REAL.*Runs against your tenant\./);
    expect(screen.getByTestId("mode-modal").dataset.mode).toBe("real");
  });
  test("an unknown mode reads as MOCK (fail toward the cautious label)", () => {
    render(<ModeModal mode={undefined} />);
    expect(screen.getByTestId("mode-modal").dataset.mode).toBe("mock");
  });
  test("once dismissed it stays away for the session, and comes back for the other mode", () => {
    const { rerender } = render(<ModeModal mode="mock" />);
    fireEvent.click(screen.getByTestId("mode-modal-ok"));
    rerender(<ModeModal mode="mock" />);
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    rerender(<ModeModal mode="real" />);
    expect(screen.getByTestId("mode-modal").dataset.mode).toBe("real");
  });
  test("Escape closes it", () => {
    render(<ModeModal mode="mock" />);
    fireEvent.keyDown(screen.getByTestId("mode-modal"), { key: "Escape" });
    expect(screen.queryByTestId("mode-modal")).toBeNull();
  });
  test("suppress keeps it off, and it shows when suppress ends", () => {
    const { rerender } = render(<ModeModal mode="mock" suppress />);
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    rerender(<ModeModal mode="mock" suppress={false} />);
    expect(screen.getByTestId("mode-modal")).toBeTruthy();
  });
  test("blocked sessionStorage does not break it: it shows, and closes for this render", () => {
    const orig = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { get() { throw new Error("blocked"); }, configurable: true });
    try {
      // own storageKey: a blocked-storage dismissal lives in module memory for the page load, so it must not leak into the default key
      render(<ModeModal mode="mock" storageKey="blocked-b" />);
      expect(screen.getByTestId("mode-modal")).toBeTruthy();
      fireEvent.click(screen.getByTestId("mode-modal-ok"));
      expect(screen.queryByTestId("mode-modal")).toBeNull();
    } finally { Object.defineProperty(window, "sessionStorage", orig); }
  });
  test("a different storageKey is a different memory", () => {
    const { unmount } = render(<ModeModal mode="mock" storageKey="a" />);
    fireEvent.click(screen.getByTestId("mode-modal-ok"));
    unmount();
    render(<ModeModal mode="mock" storageKey="b" />);
    expect(screen.getByTestId("mode-modal")).toBeTruthy();
  });
});

describe("ModeModal keyboard, unknown mode and focus", () => {
  test("mode={null} (not known yet) shows nothing; the modal appears when the mode arrives, and no Got it is spent on a wrong label", () => {
    const { rerender } = render(<ModeModal mode={null} />);
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    rerender(<ModeModal mode="real" />);
    expect(screen.getByTestId("mode-modal").dataset.mode).toBe("real");
    expect(sessionStorage.getItem("mode-modal-seen-mock")).toBeNull();
  });
  test("Escape closes it even after focus has left the dialog (a click on the backdrop)", () => {
    render(<ModeModal mode="mock" />);
    document.body.focus();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("mode-modal")).toBeNull();
  });
  test("keys do not reach a page-level handler while it is open, and do again after", () => {
    const seen = [];
    const onKey = (e) => seen.push(e.key);
    window.addEventListener("keydown", onKey);
    try {
      render(<ModeModal mode="mock" />);
      fireEvent.keyDown(document.body, { key: "p" });
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(seen).toEqual([]);
      fireEvent.keyDown(document.body, { key: "p" });
      expect(seen).toEqual(["p"]);
    } finally { window.removeEventListener("keydown", onKey); }
  });
  test("a lab-supplied dialog link joins the Tab cycle, which wraps in both directions", () => {
    render(<ModeModal mode="mock" lines={{ mock: <>Read the <a href="#details" data-testid="mode-modal-details">details</a>.</> }} />);
    const ok = screen.getByTestId("mode-modal-ok");
    const details = screen.getByTestId("mode-modal-details");
    expect(document.activeElement).toBe(ok);
    expect(fireEvent.keyDown(ok, { key: "Tab", shiftKey: true })).toBe(true);
    // jsdom has no layout or default Tab movement, so provide that native browser step.
    details.focus();
    expect(document.activeElement).toBe(details);
    expect(fireEvent.keyDown(details, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(ok);
    expect(fireEvent.keyDown(ok, { key: "Tab", shiftKey: true })).toBe(true);
    details.focus();
    expect(document.activeElement).toBe(details);
    expect(fireEvent.keyDown(details, { key: "Tab" })).toBe(true);
    ok.focus();
    expect(document.activeElement).toBe(ok);
    expect(fireEvent.keyDown(ok, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(details);
    expect(fireEvent.keyDown(details, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(ok);
  });
  test("positive tabindex controls follow the browser's order ahead of ordinary controls", () => {
    render(<ModeModal mode="mock" lines={{ mock: <><a href="#ordinary" tabIndex={0} data-testid="ordinary">ordinary</a> <a href="#priority" tabIndex={1} data-testid="priority">priority</a></> }} />);
    const ordinary = screen.getByTestId("ordinary");
    const priority = screen.getByTestId("priority");
    const ok = screen.getByTestId("mode-modal-ok");
    expect(fireEvent.keyDown(ok, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(priority);
    expect(fireEvent.keyDown(priority, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(ok);
    // Positive tabindex makes the implementation own every step: priority, ordinary, Got it, then repeat.
    priority.focus();
    expect(fireEvent.keyDown(priority, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(ordinary);
    expect(fireEvent.keyDown(ordinary, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(ok);
    expect(fireEvent.keyDown(ok, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(priority);
    ordinary.focus();
    expect(fireEvent.keyDown(ordinary, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(priority);
  });
  test("controls inside a display:none ancestor are not in the Tab cycle", () => {
    render(<ModeModal mode="mock" lines={{ mock: <><span style={{ display: "none" }}><button type="button" data-testid="hidden">hidden</button></span> <a href="#visible" data-testid="visible">visible</a></> }} />);
    const visible = screen.getByTestId("visible");
    const ok = screen.getByTestId("mode-modal-ok");
    expect(fireEvent.keyDown(ok, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(visible);
    expect(fireEvent.keyDown(visible, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(ok);
  });
  test("native-disabled and hidden-input controls are not in the Tab cycle", () => {
    render(<ModeModal mode="mock" lines={{ mock: <><input type="hidden" data-testid="hidden-input" /><input disabled data-testid="native-disabled" /><a href="#visible" data-testid="visible-disabled">visible</a></> }} />);
    const fieldset = document.createElement("fieldset");
    fieldset.disabled = true;
    const inherited = document.createElement("input");
    fieldset.append(inherited);
    document.getElementById("mode-modal-line").prepend(fieldset);
    expect(inherited.matches(":disabled")).toBe(true);
    const visible = screen.getByTestId("visible-disabled");
    const ok = screen.getByTestId("mode-modal-ok");
    expect(fireEvent.keyDown(ok, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(visible);
    expect(fireEvent.keyDown(visible, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(ok);
  });
  test("visibility is checked on the control, and display on the dialog as well as its content", () => {
    render(<ModeModal mode="mock" lines={{ mock: <span style={{ visibility: "hidden" }}><a href="#visible" style={{ visibility: "visible" }} data-testid="visible-override">visible</a></span> }} />);
    const visible = screen.getByTestId("visible-override");
    const ok = screen.getByTestId("mode-modal-ok");
    expect(fireEvent.keyDown(ok, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(visible);
    expect(fireEvent.keyDown(visible, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(ok);
    screen.getByTestId("mode-modal").style.display = "none";
    expect(fireEvent.keyDown(ok, { key: "Tab" })).toBe(true);
  });
  test("Tab from focus outside the dialog stays in it", () => {
    render(<ModeModal mode="mock" />);
    document.body.focus();
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByTestId("mode-modal-ok"));
  });
  test("focus lands on Got it on open, and goes back to where it was on close", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    render(<ModeModal mode="mock" />);
    expect(document.activeElement).toBe(screen.getByTestId("mode-modal-ok"));
    fireEvent.click(screen.getByTestId("mode-modal-ok"));
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
  test("the dialog names the word and describes the line", () => {
    render(<ModeModal mode="mock" lines={{ mock: "Nothing is real." }} />);
    const d = screen.getByTestId("mode-modal");
    expect(document.getElementById(d.getAttribute("aria-labelledby")).textContent).toBe("MOCK");
    expect(document.getElementById(d.getAttribute("aria-describedby")).textContent).toBe("Nothing is real.");
  });
  test("going from an unseen mode to a seen one renders no modal for the seen one", () => {
    sessionStorage.setItem("mode-modal-seen-mock", "1");
    const { rerender } = render(<ModeModal mode="real" />);
    expect(screen.getByTestId("mode-modal").dataset.mode).toBe("real");
    rerender(<ModeModal mode="mock" />);
    expect(screen.queryByTestId("mode-modal")).toBeNull();
  });
  test("blocked sessionStorage: a Got it holds across a mode change in the same page load", () => {
    const orig = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { get() { throw new Error("blocked"); }, configurable: true });
    try {
      const { rerender } = render(<ModeModal mode="mock" storageKey="blocked-a" />);
      fireEvent.click(screen.getByTestId("mode-modal-ok"));
      rerender(<ModeModal mode="real" storageKey="blocked-a" />);
      expect(screen.getByTestId("mode-modal").dataset.mode).toBe("real");
      fireEvent.click(screen.getByTestId("mode-modal-ok"));
      rerender(<ModeModal mode="mock" storageKey="blocked-a" />);
      expect(screen.queryByTestId("mode-modal")).toBeNull();
    } finally { Object.defineProperty(window, "sessionStorage", orig); }
  });
  test("storage that reads fine but refuses writes: Got it still closes the modal", () => {
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
    try {
      const { rerender } = render(<ModeModal mode="mock" storageKey="quota-a" />);
      fireEvent.click(screen.getByTestId("mode-modal-ok"));
      expect(screen.queryByTestId("mode-modal")).toBeNull();
      rerender(<ModeModal mode="real" storageKey="quota-a" />);
      expect(screen.getByTestId("mode-modal").dataset.mode).toBe("real");
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(screen.queryByTestId("mode-modal")).toBeNull();
    } finally { set.mockRestore(); }
  });
  test("a dismissal kept in storage is cleared with it (tests that clear sessionStorage get a fresh modal)", () => {
    const { unmount } = render(<ModeModal mode="mock" storageKey="clear-a" />);
    fireEvent.click(screen.getByTestId("mode-modal-ok"));
    unmount();
    sessionStorage.clear();
    render(<ModeModal mode="mock" storageKey="clear-a" />);
    expect(screen.getByTestId("mode-modal")).toBeTruthy();
  });
  test("the default Mock line is unchanged; only a lab with recordings passes the recording line (criterion 30; review)", () => {
    expect(DEFAULT_LINES.mock).toBe("Everything on this page is simulated. Nothing here is real.");
    expect(MOCK_LINE_WITH_RECORDINGS).toBe("Nothing on this page reaches a real system. Some runs replay a scrubbed recording of a real one.");
    render(<ModeModal mode="mock" storageKey="rec-a" lines={{ mock: MOCK_LINE_WITH_RECORDINGS }} />);
    expect(screen.getByTestId("mode-modal").textContent).toContain(MOCK_LINE_WITH_RECORDINGS);
  });
});
