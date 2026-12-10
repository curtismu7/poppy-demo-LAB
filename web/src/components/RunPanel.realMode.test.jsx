import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RunPanel from "./RunPanel";

const props = { info: { source: "real", defaults: { origin: "https://company.example", issuer: "https://pf.example" } }, realAvailable: true };
beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ workspace: "w", config: null, discovery: null, steps: [], hops: [] }) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/#steps"); });

describe("selected Real mode", () => {
  it("enables state inspection only when the server supports Real and activation succeeded", async () => {
    const { rerender } = render(<RunPanel {...props} />);
    expect(screen.getByRole("button", { name: "Load state" })).toBeDisabled();
    rerender(<RunPanel info={{ source: "real" }} realSelected realAvailable />);
    expect(screen.getByRole("button", { name: "Load state" })).toBeEnabled();
  });
  it("allows the selected data-driven server controls on an initially empty state", () => {
    render(<RunPanel {...props} realSelected />);
    expect(screen.getByTestId("rp")).toHaveAttribute("data-real-ready", "true");
    expect(screen.getByRole("button", { name: "Load state" })).toBeEnabled();
  });
  it("disables every execution path when the server stays Real but selection is no longer confirmed", async () => {
    render(<RunPanel {...props} realSelected={false} />);
    expect(screen.getByRole("button", { name: "Start flow" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Load state" })).toBeDisabled();
    expect(screen.queryByTestId("discover")).not.toBeInTheDocument();
    expect(screen.queryByTestId("signin")).not.toBeInTheDocument();
    expect(screen.queryByTestId("call")).not.toBeInTheDocument();
    expect(screen.getByTestId("real-hops")).toHaveTextContent("Activate Real to inspect its actual server state.");
    fireEvent.click(screen.getByRole("button", { name: "Start flow" }));
    fireEvent.click(screen.getByRole("button", { name: "Load state" }));
    await waitFor(() => expect(globalThis.fetch).not.toHaveBeenCalled());
    expect(globalThis.fetch).not.toHaveBeenCalledWith("/api/state", expect.anything());
    expect(globalThis.fetch).not.toHaveBeenCalledWith("/api/discover", expect.anything());
  });

  it("does not auto-call or refresh after an unconfirmed Real → Mock switch", async () => {
    window.history.replaceState(null, "", "/?signin=ok#steps");
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ workspace: "w", config: null, discovery: null, signedIn: true, steps: [{ kind: "token" }], hops: [] }) })));
    render(<RunPanel {...props} realSelected={false} />);
    expect(screen.getByTestId("rp")).toHaveAttribute("data-real-ready", "false");
    await waitFor(() => expect(globalThis.fetch).not.toHaveBeenCalled());
  });

  it("loads the existing state without starting discovery or authorization", async () => {
    render(<RunPanel info={{ source: "real" }} realSelected realAvailable />);
    await waitFor(() => expect(screen.getByTestId("real-hops")).toHaveTextContent("No protocol hops recorded yet"));
    fireEvent.click(screen.getByRole("button", { name: "Load state" }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    expect(globalThis.fetch.mock.calls.map(([url, init]) => [url, init?.method || "GET"])).toEqual([["/api/state", "GET"], ["/api/state", "GET"]]);
  });
});
