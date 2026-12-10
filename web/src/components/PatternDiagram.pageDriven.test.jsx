// The chat page hands PatternDiagram an activeEdge instead of running the walkthrough; the arrow it lights must be the one whose label the kit marks.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PatternDiagram from "./PatternDiagram";
import { activeEdgeForRealHops } from "./DiagramTab";

afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 120)); }); cleanup(); vi.restoreAllMocks(); });

const pattern = {
  title: "Demo flow", intro: "An agent asks, a gate checks.",
  nodes: [{ id: "agent", label: "Agent", kind: "actor", x: 0, y: 0 }, { id: "gate", label: "Gate", kind: "gateway", x: 300, y: 0 }],
  steps: [{ from: "agent", to: "gate", label: "asks", say: "The agent asks." }, { from: "gate", to: "agent", label: "answers", say: "The gate answers." }],
};
const lit = () => [...document.querySelectorAll(".dk-label--on")].map((l) => l.textContent);

describe("a page-driven diagram (activeEdge)", () => {
  it("marks the label of the arrow the page reached, and only that one", () => {
    render(<PatternDiagram pattern={pattern} activeEdge={1} />);
    expect(lit()).toEqual(["2. answers"]);
  });
  it("marks nothing before the page's first step (activeEdge -1)", () => {
    render(<PatternDiagram pattern={pattern} activeEdge={-1} />);
    expect(lit()).toEqual([]);
  });
  it("maps only returned Real protocol requests to their canonical Diagram arrows", () => {
    const lanes = [["agent", "company"], ["company", "agent"], ["agent", "pf"], ["pf", "agent"], ["agent", "pf"], ["pf", "agent"], ["agent", "pf"], ["pf", "agent"], ["agent", "company"], ["company", "agent"]];
    const pattern = {
      nodes: [{ id: "agent" }, { id: "company" }, { id: "pf" }],
      steps: lanes.map(([from, to], index) => ({ from, to, edges: [index], reply: index % 2 === 1 })),
    };
    const discovered = { kind: "poppy-discovery", from: "agent", to: "api", n: 2 };
    expect(activeEdgeForRealHops([discovered], pattern)).toBe(0);
    expect(activeEdgeForRealHops([{ kind: "prompt" }, { kind: "par", from: "agent", to: "idp", n: 2 }], pattern)).toBe(2);
    expect(activeEdgeForRealHops([{ kind: "redirect-sign-in", from: "browser", to: "idp" }, { kind: "code-exchange", from: "agent", to: "idp" }], pattern)).toBe(6);
    expect(activeEdgeForRealHops([{ kind: "code-exchange", from: "agent", to: "idp" }, { kind: "poppy-session-call", from: "agent", to: "api" }], pattern)).toBe(8);
    expect(activeEdgeForRealHops([discovered], { ...pattern, steps: [{ from: "agent", to: "wrong-lane", edges: [0] }] })).toBe(-1);
    // A protocol response is not a response invented from a request hop.
    expect(activeEdgeForRealHops([{ kind: "poppy-session-call", from: "agent", to: "api", verdict: "ok" }, { kind: "agent-reply" }], pattern)).toBe(8);
    expect(activeEdgeForRealHops([{ kind: "prompt" }, { kind: "agent-reply" }])).toBe(-1);
  });
  it("hands the canvas to the walkthrough when Simulate is pressed", () => {
    render(<PatternDiagram pattern={pattern} activeEdge={1} />);
    fireEvent.click(screen.getByRole("button", { name: /simulate/i }));
    expect(lit()).toEqual(["1. asks"]);
  });
});
