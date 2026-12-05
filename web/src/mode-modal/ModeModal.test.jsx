// ModeModal tests (vitest + Testing Library + jsdom).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import ModeModal, { DEFAULT_LINES } from "./ModeModal";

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
  test("Tab keeps focus on Got it", () => {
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
});
