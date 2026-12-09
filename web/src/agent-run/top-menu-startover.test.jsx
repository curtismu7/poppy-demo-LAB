import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import AgentColumn from "./AgentColumn";
// Owner 2026-12-08: Top Menu Reset is the one Start over control (criterion 25). Separate from
// the pinned behaviour suites because these contracts change with kit changes and are not meant
// to travel byte-for-byte into labs.
afterEach(cleanup);

const mark = (label, initial) => label ?? initial;
const CFG = () => ({
  agent: { initials: "A", name: "A", actingFor: "you" },
  starter: { title: "Hello", blurb: "Ask anything" },
});

describe("Top Menu Reset → Start over (shared bridge)", () => {
  test("wired onStartOver runs once per reset with a bumped generation, and announces Started over", () => {
    const f = vi.fn();
    const { container } = render(<AgentColumn {...CFG()} turns={[{ id: 1, you: "Run the flow", text: "done", steps: [] }]} composer={{ kind: "chat", onSubmit: () => {} }} onStartOver={f} />);
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    expect(f).toHaveBeenCalledOnce();
    expect(f.mock.calls[0][0].generation).toBe(1);
    expect(container.textContent).toContain("Started over");
    cleanup();
  });

  test("no Start over button in the agent column; the bridge is a no-loop for unwired labs", () => {
    const onSubmit = vi.fn();
    const { container } = render(<AgentColumn {...CFG()} turns={[{ id: 1, you: "Run the flow", text: "done", steps: [] }]} composer={{ kind: "chat", onSubmit }} />);
    expect(screen.queryByTestId("start-over")).toBeNull();
    expect(container.textContent).not.toContain("Started over");
  });
});
