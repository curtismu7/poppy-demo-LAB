// StoryRoot tells the shared agent column when Story starts and ends (story:view), so the column docks and shows each step (criterion 24).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import StoryRoot from "./StoryRoot.jsx";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("StoryRoot and story:view", () => {
  it("sends on: true when Story mounts and on: false when it ends", () => {
    globalThis.fetch = vi.fn(() => new Promise(() => {})); // the wording never arrives: only the announce is under test
    const seen = [];
    const hear = (e) => seen.push(e.detail.on);
    window.addEventListener("story:view", hear);
    try {
      const { unmount } = render(<StoryRoot mode="mock" ready onExit={() => {}} />);
      expect(seen).toEqual([true]);
      expect(window.__storyOn).toBe(true);
      unmount();
      expect(seen).toEqual([true, false]);
      expect(window.__storyOn).toBeUndefined();
    } finally { window.removeEventListener("story:view", hear); }
  });
});
