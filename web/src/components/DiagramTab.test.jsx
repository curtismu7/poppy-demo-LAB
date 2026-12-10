import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DiagramTab, { activeEdgeForRealHops } from "./DiagramTab";

const pattern = {
  title: "Poppy flow",
  nodes: [{ id: "agent", x: 0, y: 0 }, { id: "company", x: 400, y: 0 }, { id: "pf", x: 400, y: -200 }],
  steps: [
    { from: "agent", to: "company", label: "step 0", edges: [0] },
    { from: "company", to: "agent", label: "step 1", reply: true, edges: [1] },
    { from: "agent", to: "pf", label: "step 2", edges: [2] },
    { from: "pf", to: "agent", label: "step 3", reply: true, edges: [3] },
    { from: "agent", to: "pf", label: "step 4", edges: [4] },
    { from: "pf", to: "agent", label: "step 5", reply: true, edges: [5] },
    { from: "agent", to: "pf", label: "step 6", edges: [6] },
    { from: "pf", to: "agent", label: "step 7", reply: true, edges: [7] },
    { from: "agent", to: "company", label: "step 8", edges: [8] },
    { from: "company", to: "agent", label: "step 9", reply: true, edges: [9] },
  ],
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async (url) => ({ ok: true, json: async () => url === "/api/state" ? { hops: [] } : pattern })));
});

describe("Diagram in the selected mode", () => {
  it("keeps Mock unchanged and does not fetch invented run evidence", async () => {
    render(<DiagramTab info={{ source: "mock" }} />);
    expect(await screen.findByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    expect(globalThis.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/diagram?name=poppy-flow"]);
    expect(screen.getByRole("button", { name: /simulate/i })).toBeEnabled();
  });

  it("loads actual Real hops without mapping a state read to a request", async () => {
    globalThis.fetch.mockImplementation(async (url) => ({ ok: true, json: async () => url === "/api/state" ? { hops: [{ kind: "prompt" }] } : pattern }));
    render(<DiagramTab info={{ source: "real" }} />);
    expect(await screen.findByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    await screen.findByText(/latest recorded protocol request is highlighted/i);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/state", expect.objectContaining({ method: "GET" })));
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
    expect(screen.queryByText("Loading current run...")).not.toBeInTheDocument();
  });

  it.each([
    ["poppy-discovery", "agent", "api", 1, "step 0"],
    ["par", "agent", "idp", 3, "step 2"],
    ["redirect-sign-in", "browser", "idp", 5, "step 4"],
    ["code-exchange", "agent", "idp", 7, "step 6"],
    ["poppy-session-call", "agent", "api", 9, "step 8"],
  ])("highlights only %s's recorded request arrow, including a refusal", async (kind, from, to, arrow, label) => {
    const hop = { kind, n: 2, from, to, verdict: "deny" };
    globalThis.fetch.mockImplementation(async (url) => ({ ok: true, json: async () => url === "/api/state" ? { hops: [hop, { kind: "agent-reply" }] } : pattern }));
    render(<DiagramTab info={{ source: "real" }} />);
    expect(await screen.findByTestId("pattern-page-now")).toHaveTextContent(`Arrow ${arrow}: ${label}`);
    await waitFor(() => expect(document.querySelectorAll(".dk-label--on")).toHaveLength(1));
  });

  it("maps only known requests whose lanes match the canonical diagram", () => {
    expect(activeEdgeForRealHops([{ kind: "poppy-discovery", from: "agent", to: "api" }], pattern)).toBe(0);
    expect(activeEdgeForRealHops([{ kind: "redirect-sign-in", from: "browser", to: "idp" }, { kind: "code-exchange", from: "agent", to: "idp" }], pattern)).toBe(6);
    expect(activeEdgeForRealHops([{ kind: "poppy-session-call", from: "agent", to: "api", verdict: "ok" }, { kind: "agent-reply" }], pattern)).toBe(8);
    for (const hop of [
      { kind: "prompt", from: "browser", to: "agent" },
      { kind: "agent-reply", from: "agent", to: "browser" },
      { kind: "poppy-session-call", from: "agent", to: "agent" },
      { kind: "poppy-session-call", from: "agent", to: "unknown" },
      { kind: "poppy-session-call" },
      { kind: "poppy-session-call", from: "agent", to: "wrong-lane" },
      { kind: "redirect-sign-in", from: "agent", to: "api" },
    ]) expect(activeEdgeForRealHops([hop], pattern)).toBe(-1);
  });

  it("keeps the diagram and makes a failed Real state load visible", async () => {
    globalThis.fetch.mockImplementation(async (url) => ({ ok: url !== "/api/state", status: url === "/api/state" ? 404 : 200, json: async () => url === "/api/state" ? {} : pattern }));
    render(<DiagramTab info={{ source: "real" }} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the current Real run");
    expect(screen.getByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent("No protocol hops are assumed.");
    expect(screen.queryByText("Loading current run...")).not.toBeInTheDocument();
  });

  it("keeps a failed Reset error when its older pattern request rejects", async () => {
    let rejectPattern;
    const reset = { revision: 0, error: null, blocked() { return Boolean(this.error); } };
    globalThis.fetch.mockImplementation(async (url) => {
      if (url === "/api/state") return { ok: true, json: async () => ({ hops: [] }) };
      const body = new Promise((_, reject) => { rejectPattern = reject; });
      body.catch(() => {});
      return { ok: true, json: async () => body };
    });
    const { rerender } = render(<DiagramTab info={{ source: "real" }} workspaceReset={reset} />);
    await waitFor(() => expect(rejectPattern).toBeTypeOf("function"));
    reset.revision += 1; reset.error = "Workspace Reset failed";
    rerender(<DiagramTab info={{ source: "real" }} workspaceReset={reset} />);
    rejectPattern(new Error("old pattern failure"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Could not load the current Real run (Workspace Reset failed)."));
    expect(screen.queryByText("old pattern failure")).not.toBeInTheDocument();
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
  });

  it("clears pre-Reset evidence immediately and rejects an old read when Reset fails", async () => {
    let release;
    const pending = new Promise(() => {});
    const reset = { revision: 0, error: null, blocked() { return this.pending.length > 0 || Boolean(this.error); }, pending: [] };
    const oldRead = new Promise((resolve) => { release = () => resolve({ ok: true, json: async () => ({ hops: [{ kind: "par", from: "agent", to: "idp" }] }) }); });
    globalThis.fetch.mockImplementation(async (url) => url === "/api/state" ? { ok: true, json: async () => ({ hops: [{ kind: "par", from: "agent", to: "idp" }] }) } : ({ ok: true, json: async () => pattern }));
    const { rerender } = render(<DiagramTab info={{ source: "real" }} workspaceReset={reset} />);
    await waitFor(() => expect(document.querySelectorAll(".dk-label--on")).toHaveLength(1));
    globalThis.fetch.mockImplementation(async (url) => url === "/api/state" ? oldRead : ({ ok: true, json: async () => pattern }));
    rerender(<DiagramTab info={{ source: "real" }} workspaceReset={reset} resetSignal={1} />);
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/state")).toHaveLength(2));
    reset.revision += 1; reset.pending.push(pending);
    rerender(<DiagramTab info={{ source: "real" }} workspaceReset={reset} resetSignal={2} />);
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent(/No protocol hops are assumed/i);
    reset.pending.splice(0); reset.error = "Workspace Reset failed";
    rerender(<DiagramTab info={{ source: "real" }} workspaceReset={reset} resetSignal={2} />);
    await screen.findByRole("alert");
    expect(screen.getByRole("alert")).toHaveTextContent("Workspace Reset failed");
    release();
    await waitFor(() => expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0));
    expect(screen.getByRole("status")).toHaveTextContent(/No protocol hops are assumed/i);
  });

  it("does not let an old Real state response populate a later Mock diagram", async () => {
    let release;
    globalThis.fetch.mockImplementation(async (url) => url === "/api/state" ? new Promise((resolve) => { release = () => resolve({ ok: true, json: async () => ({ hops: [{ kind: "par", from: "agent", to: "idp" }] }) }); }) : ({ ok: true, json: async () => pattern }));
    const { rerender } = render(<DiagramTab info={{ source: "real" }} />);
    await waitFor(() => expect(release).toBeTypeOf("function"));
    rerender(<DiagramTab info={{ source: "mock" }} />);
    release();
    await screen.findByRole("region", { name: "Poppy flow" });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
  });
});

// #96: mode permission epochs compose with the Reset revision barrier.
import { createModePermission } from "../modePermission.js";
describe("shared mode permission", () => {
  const hop = (kind) => ({ kind, from: kind === "poppy-session-call" ? "agent" : "agent", to: kind === "poppy-session-call" ? "api" : "idp" });
  it("cannot paint a held Real read after permission is revoked", async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const modePermission = createModePermission(); modePermission.confirm("real");
    vi.stubGlobal("fetch", vi.fn((url) => url === "/api/state" ? held.then(() => ({ ok: true, json: async () => ({ hops: [hop("poppy-session-call")] }) })) : Promise.resolve({ ok: true, json: async () => pattern })));
    render(<DiagramTab info={{ source: "real", realSelected: true }} modePermission={modePermission} />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/state", expect.objectContaining({ method: "GET" })));
    modePermission.revoke();
    await act(async () => { release(); await held; });
    expect(screen.getByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
  });
  it("cannot revive a held read after a Real → Mock → Real round-trip", async () => {
    let release; let reads = 0;
    const held = new Promise((resolve) => { release = resolve; });
    const modePermission = createModePermission(); modePermission.confirm("real");
    vi.stubGlobal("fetch", vi.fn((url) => url === "/api/state" ? ++reads === 1 ? held.then(() => ({ ok: true, json: async () => ({ hops: [hop("poppy-session-call")] }) })) : Promise.reject(new Error("new state pending")) : Promise.resolve({ ok: true, json: async () => pattern })));
    const { rerender } = render(<DiagramTab info={{ source: "real", realSelected: true }} modePermission={modePermission} />);
    await waitFor(() => expect(reads).toBe(1));
    modePermission.revoke();
    rerender(<DiagramTab info={{ source: "mock", realSelected: false }} modePermission={modePermission} />);
    modePermission.confirm("mock"); modePermission.revoke(); modePermission.confirm("real");
    rerender(<DiagramTab info={{ source: "real", realSelected: true }} modePermission={modePermission} />);
    await act(async () => { release(); await held; });
    expect(screen.getByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
  });
});
