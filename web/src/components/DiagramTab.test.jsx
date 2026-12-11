import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DiagramTab, { activeEdgeForRealHops } from "./DiagramTab";
import { createModePermission } from "../modePermission.js";

// The exact shape returned by server/src/diagramData.js, with canonical request/reply titles and directions.
const pairs = [["agent", "api"], ["agent", "idp"], ["browser", "idp"], ["agent", "idp"], ["agent", "api"]];
const titles = ["Discover the Company origin", "The Company origin answers", "Push the sign-in request (PAR)", "A one-time request_uri", "The person signs in", "The code comes back", "Exchange the code", "The access token", "Call the API", "The Company verifies"];
const pattern = { title: "Poppy flow", nodes: [["agent", 0, 0], ["api", 640, 0], ["browser", 0, 280], ["idp", 640, 280]].map(([id, x, y]) => ({ id, x, y })), steps: pairs.flatMap(([from, to], i) => [{ from, to, label: titles[i * 2] }, { from: to, to: from, label: titles[i * 2 + 1] }]) };
const request = { "poppy-discovery": ["agent", "api"], par: ["agent", "idp"], "redirect-sign-in": ["browser", "idp"], "code-exchange": ["agent", "idp"], "poppy-session-call": ["agent", "api"] };
const hop = (kind) => ({ kind, from: request[kind][0], to: request[kind][1] });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }); });

describe("Diagram in the selected mode", () => {
  it("links to the official Poppy specification directly below the title", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => pattern })));
    render(<DiagramTab info={{ source: "mock", realSelected: false }} />);
    const link = await screen.findByRole("link", { name: "Personal Agent Protocol 1.0 specification" });
    expect(link).toHaveAttribute("href", "https://personalagentprotocol.org/docs/1.0/spec");
    expect(link.closest(".pat__spec").previousElementSibling).toHaveTextContent("Poppy flow");
    expect(screen.getByRole("heading", { name: "Poppy flow" }).nextElementSibling).toContainElement(link);
  });

  it("keeps Mock unchanged and does not fetch invented run evidence", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => pattern })));
    render(<DiagramTab info={{ source: "mock", realSelected: false }} />);
    expect(await screen.findByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    expect(globalThis.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/diagram?name=poppy-flow"]);
    expect(screen.getByRole("button", { name: /simulate/i })).toBeEnabled();
  });

  it("loads actual Real hops only after selection without mapping a state load to a request", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url) => ({ ok: true, json: async () => url === "/api/state" ? { hops: [{ kind: "prompt" }] } : pattern })));
    render(<DiagramTab info={{ source: "real", realSelected: true }} />);
    expect(await screen.findByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/state", expect.objectContaining({ method: "GET" })));
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
    expect(screen.queryByText("Loading current run...")).not.toBeInTheDocument();
  });

  it.each([
    ["poppy-discovery", 1, "Discover the Company origin"],
    ["par", 3, "Push the sign-in request (PAR)"],
    ["redirect-sign-in", 5, "The person signs in"],
    ["code-exchange", 7, "Exchange the code"],
    ["poppy-session-call", 9, "Call the API"],
  ])("highlights only %s's recorded request arrow, including a refusal", async (kind, arrow, label) => {
    vi.stubGlobal("fetch", vi.fn(async (url) => ({ ok: true, json: async () => url === "/api/state" ? { hops: [{ ...hop(kind), verdict: "deny" }, { kind: "agent-reply" }] } : pattern })));
    render(<DiagramTab info={{ source: "real", realSelected: true }} />);
    expect(await screen.findByTestId("pattern-page-now")).toHaveTextContent(`Arrow ${arrow}: ${label}`);
    await waitFor(() => expect(document.querySelectorAll(".dk-label--on")).toHaveLength(1));
  });

  it("rejects unknown, self, response and wrongly-laned hops instead of guessing a route", () => {
    expect(activeEdgeForRealHops([{ ...hop("par"), from: "browser" }])).toBe(-1);
    expect(activeEdgeForRealHops([{ ...hop("par"), to: "api" }])).toBe(-1);
    expect(activeEdgeForRealHops([{ ...hop("code-exchange"), from: "agent", to: "agent" }])).toBe(-1);
    expect(activeEdgeForRealHops([{ ...hop("poppy-session-call"), from: "api", to: "agent" }])).toBe(-1);
    expect(activeEdgeForRealHops([{ kind: "unknown", from: "agent", to: "api" }, { kind: "agent-reply", from: "agent", to: "browser" }])).toBe(-1);
  });

  it("cannot paint a held Real state read after the shared permission is revoked", async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const modePermission = createModePermission();
    modePermission.confirm("real");
    vi.stubGlobal("fetch", vi.fn((url) => url === "/api/state"
      ? held.then(() => ({ ok: true, json: async () => ({ hops: [hop("poppy-session-call")] }) }))
      : Promise.resolve({ ok: true, json: async () => pattern })));
    render(<DiagramTab info={{ source: "real", realSelected: true }} modePermission={modePermission} />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/state", expect.objectContaining({ method: "GET" })));
    modePermission.revoke();
    await act(async () => { release(); await held; });
    await act(async () => {});
    expect(screen.getByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    expect(screen.queryByTestId("pattern-page-now")).not.toBeInTheDocument();
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
  });

  it("cannot revive a held state read after a Real → Mock → Real round-trip", async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let reads = 0;
    const modePermission = createModePermission();
    modePermission.confirm("real");
    vi.stubGlobal("fetch", vi.fn((url) => url === "/api/state"
      ? ++reads === 1 ? held.then(() => ({ ok: true, json: async () => ({ hops: [hop("poppy-session-call")] }) })) : Promise.reject(new Error("new state pending"))
      : Promise.resolve({ ok: true, json: async () => pattern })));
    const { rerender } = render(<DiagramTab info={{ source: "real", realSelected: true }} modePermission={modePermission} />);
    await waitFor(() => expect(reads).toBe(1));
    modePermission.revoke();
    rerender(<DiagramTab info={{ source: "mock", realSelected: false }} modePermission={modePermission} />);
    modePermission.confirm("mock");
    modePermission.revoke();
    modePermission.confirm("real");
    rerender(<DiagramTab info={{ source: "real", realSelected: true }} modePermission={modePermission} />);
    await act(async () => { release(); await held; });
    expect(screen.getByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    expect(screen.queryByTestId("pattern-page-now")).not.toBeInTheDocument();
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
  });

  it("retains a Real diagram and its true arrow while reporting and retrying a failed state load", async () => {
    let fail = true;
    vi.stubGlobal("fetch", vi.fn(async (url) => ({ ok: url !== "/api/state" || !fail, status: fail && url === "/api/state" ? 404 : 200, json: async () => url === "/api/state" ? { hops: [hop("par")] } : pattern })));
    const { rerender } = render(<DiagramTab info={{ source: "real", realSelected: true }} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the current Real run");
    expect(screen.getByRole("region", { name: "Poppy flow" })).toBeInTheDocument();
    expect(document.querySelectorAll(".dk-label--on")).toHaveLength(0);
    fail = false;
    rerender(<DiagramTab info={{ source: "real", realSelected: true }} resetSignal={1} />);
    expect(await screen.findByTestId("pattern-page-now")).toHaveTextContent("Arrow 3: Push the sign-in request (PAR)");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
