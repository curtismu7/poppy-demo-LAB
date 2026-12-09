import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RunPanel from "./RunPanel";

const info = { source: "real", configured: true, realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example" } };
const state = { workspace: "w", config: null, discovery: null, signedIn: false, steps: [], hops: [] };
const reset = { pending: [], error: null, revision: 0, blocked() { return this.pending.length > 0 || Boolean(this.error); } };
const props = { info, resetSignal: 0, workspaceReset: reset, stepMode: true };
const tabs = ["discover", "signin", "call"];
beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => state }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("selected Real mode", () => {
  it("waits for confirmed Real info and offers no Real-only inspection in Mock", async () => {
    const { rerender } = render(<RunPanel {...props} info={undefined} />);
    for (const name of tabs) expect(screen.getByTestId(name)).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Load state" })).not.toBeInTheDocument();
    rerender(<RunPanel {...props} info={{ ...info, source: "mock", hosted: true }} />);
    for (const name of tabs) expect(screen.getByTestId(name)).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Load state" })).not.toBeInTheDocument();
    await waitFor(() => expect(globalThis.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/sample"]));
  });

  it("uses actual server state for controls and visible Real evidence", async () => {
    globalThis.fetch.mockImplementation(async () => ({ ok: true, json: async () => ({ workspace: "w", config: { ...info.defaults, scope: "accounts:read" }, discovery: { ok: true, checks: [], poppy: { auth: { scopes: { "accounts:read": "Read" } } } }, signedIn: true, steps: [{ kind: "token" }], hops: [{ kind: "prompt" }, { kind: "poppy-discovery", from: "agent", to: "api" }, { kind: "unknown" }] }) }));
    render(<RunPanel {...props} />);
    await screen.findByRole("button", { name: "Load state" });
    await waitFor(() => expect(screen.getByTestId("signin")).toBeEnabled());
    expect(screen.getByTestId("one-click")).toBeEnabled();
    expect(screen.getByTestId("discover")).toBeEnabled();
    expect(screen.getByTestId("signin")).toBeEnabled();
    expect(screen.getByTestId("call")).toBeEnabled();
    expect(screen.getByTestId("real-hops")).toHaveTextContent("3 recorded protocol hops: prompt, poppy-discovery, unknown");
  });

  it("loads existing state without starting discovery or authorization", async () => {
    render(<RunPanel {...props} />);
    await screen.findByRole("button", { name: "Load state" });
    await waitFor(() => expect(screen.getByTestId("real-hops")).toHaveTextContent("No protocol hops recorded yet"));
    fireEvent.click(screen.getByRole("button", { name: "Load state" }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(globalThis.fetch.mock.calls.map(([url, init]) => [url, init?.method || "GET"])).toEqual([["/api/state", "GET"], ["/api/state", "GET"]]);
  });

  it("makes a state-read failure visible without inventing hops or enabling Mock actions", async () => {
    globalThis.fetch.mockImplementation(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    const { rerender } = render(<RunPanel {...props} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the current Real run");
    for (const name of tabs) expect(screen.getByTestId(name)).toBeDisabled();
    rerender(<RunPanel {...props} info={{ ...info, source: "mock" }} />);
    expect(screen.queryByRole("button", { name: "Load state" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
