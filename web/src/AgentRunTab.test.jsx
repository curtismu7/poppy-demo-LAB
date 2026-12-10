// The Agent run tab (spec docs/specs/2026-12-05-final-ui-conversion.md, criteria 3, 4 and 6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import AgentRunTab from "./AgentRunTab.jsx";
import { createModePermission } from "./modePermission.js";

const storyProps = vi.hoisted(() => vi.fn());
const captureStory = vi.hoisted(() => ({ current: false }));
vi.mock("./agent-run/ConsumerViews.jsx", async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, default: (props) => { storyProps(props); return captureStory.current ? null : React.createElement(original.default, props); } };
});
import React, { useState } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PROMPTS, intentOf, replyOf, stopOf, withWords, QUESTION } from "./agentAsk.js";
import { parseOverrides } from "../../server/src/story/captions.js";
import { labKey } from "./agent-run/agentPlacement.js";
import { storyKey } from "./story/StoryToggle.jsx";
import { loadChat, saveChat } from "./agent-run/chatResume.js";

const revealState = vi.hoisted(() => ({ playing: false, done: true, partial: false, toggle: vi.fn(), stepForward: vi.fn() }));
vi.mock("./agent-run/useRevealedHops.js", async (importOriginal) => {
  const { default: original } = await importOriginal();
  const wrapped = (args) => {
    const live = original(args);
    return { ...live, shown: revealState.partial ? live.shown.slice(0, 1) : live.shown, revealed: revealState.partial ? Math.min(live.revealed, 1) : live.revealed,
      playing: revealState.playing, done: revealState.done,
      toggle: () => { revealState.playing = false; revealState.toggle(); live.toggle(); },
      stepForward: () => { revealState.stepForward(); live.stepForward(); } };
  };
  return { default: wrapped, useRevealedHops: wrapped };
});

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const spec = { mandate: "m", why: "w", failure: "f", refs: [{ label: "RFC", url: "https://www.rfc-editor.org/rfc/rfc6749" }] };
const hop = (n, kind, from, to, title, extra = {}) => ({ n, kind, from, to, title, narrative: title, label: title, fact: "done", verdict: "ok", spec, request: {}, response: {}, ...extra });
// The seven hops the server's hopsOf makes for a full run (server/test/hops.test.js checks the server side).
const RUN = [
  hop(1, "prompt", "browser", "agent", "You ask the agent", { request: { body: { text: "" } } }),
  hop(2, "poppy-discovery", "agent", "api", "Read the Company's documents"),
  hop(3, "par", "agent", "idp", "Send the sign-in request ahead"),
  hop(4, "redirect-sign-in", "browser", "idp", "You sign in at the issuer"),
  hop(5, "code-exchange", "agent", "idp", "Swap the code for a token"),
  hop(6, "poppy-session-call", "agent", "api", "Ask the Company, signed", { request: { method: "GET", url: "https://company.example/poppy/api/v1/me" }, response: { status: 200, body: { user_id: "example-person", session_id: "sid-example", scopes: ["accounts:read"] } } }),
  hop(7, "agent-reply", "agent", "browser", "The agent answers", { response: { body: { text: "" } } }),
];
const MOCK_INFO = { hosted: true, source: "mock", configured: false, chatAgent: { live: false } };
const REAL_INFO = { hosted: false, source: "real", configured: true, realAvailable: true, chatAgent: { live: false }, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } };
const TEST_JWT = [
  btoa(JSON.stringify({ alg: "RS256", typ: "JWT" })).replace(/=+$/, ""),
  btoa(JSON.stringify({ iss: "https://pf.example:9031", aud: "poppy", sub: "example-person" })).replace(/=+$/, ""),
  "stubbed-signature",
].join(".");

let routes;
const called = (url, method = "POST") => globalThis.fetch.mock.calls.filter(([u, o]) => u === url && (o?.method || "GET") === method);
beforeEach(() => {
  revealState.partial = false; revealState.done = true; revealState.playing = false; revealState.toggle.mockClear(); revealState.stepForward.mockClear(); storyProps.mockClear(); captureStory.current = false;
  routes = { "/api/sample": () => json({ steps: [], hops: RUN }), "/api/state": () => json({ steps: [], hops: [] }) };
  globalThis.fetch = vi.fn((url, opts) => { const r = routes[url] || routes[url.split("?")[0]]; return r ? r(url, opts) : json({ error: "nope" }, 404); });
  window.history.replaceState(null, "", "/"); // Legacy describes below opt into Details; this suite's Console describes opt out explicitly.
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); sessionStorage.clear(); localStorage.clear(); });

describe("Auto Story", () => {
  const rects = Element.prototype.getClientRects;
  beforeEach(() => {
    window.history.replaceState(null, "", "/?details=1#run");
    revealState.playing = false; revealState.done = true;
    routes["api/story"] = () => json({ overrides: null });
    localStorage.clear();
    localStorage.setItem(labKey("view", "/poppy-demo/"), "details");
    Element.prototype.getClientRects = function getClientRects() { return this.closest("[hidden]") ? [] : [{ x: 0, y: 0, width: 10, height: 10 }]; };
    window.scrollBy = vi.fn();
  });
  afterEach(() => { localStorage.clear(); Element.prototype.getClientRects = rects; document.querySelectorAll(".story-hl,.story-bub,.story-slide,.story-rail,.story-proof").forEach((e) => e.remove()); });

  const LAB_ID = "/poppy-demo/";
  const outerStoryControl = { demoStory: { value: "demo", onChange: () => act(() => {
    try { localStorage.setItem(storyKey(LAB_ID), "story"); } catch { /* storage may be blocked */ }
    window.dispatchEvent(new CustomEvent("story:view", { detail: { on: true } }));
  }) } };
  function PoppyStory({ completeReveal, beginReveal }) {
    const [stage, setStage] = useState("arriving");
    beginReveal.current = () => { revealState.playing = true; revealState.done = false; setStage("playing"); };
    completeReveal.current = () => { revealState.playing = false; revealState.done = true; setStage("complete"); };
    return <AgentRunTab info={MOCK_INFO} resetMessage={stage} shellBar={outerStoryControl} />;
  }

  const next = async () => { await act(async () => { fireEvent.click(screen.getByTestId("story-next")); await new Promise((r) => setTimeout(r, 85)); }); };
  const startRealStory = async () => {
    render(<AgentRunTab info={REAL_INFO} shellBar={outerStoryControl} />);
    await waitFor(() => expect(screen.getByTestId("story-toggle-story")).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
    await waitFor(() => expect(document.querySelector("[data-step-key='opening']")).not.toBeNull());
    expect(screen.queryByTestId("story-simulated")).toBeNull();
    await next();
    expect(document.querySelector("[data-step-key='assistant']")).not.toBeNull();
    await next();
    expect(document.querySelector("[data-step-key='ask-1']")).not.toBeNull();
  };

  // Drive Poppy's real AgentRunTab + Auto Story together. Only the reveal's timing output is controlled,
  // so the network can finish before the answer target exists, as it does with normal browser motion.
  it("keeps the answer step waiting through first arrival and reveal instead of skipping it", async () => {
    const completeReveal = { current: null };
    const beginReveal = { current: null };
    const next = async () => { await act(async () => { fireEvent.click(screen.getByTestId("story-next")); await new Promise((r) => setTimeout(r, 85)); }); };
    render(<PoppyStory completeReveal={completeReveal} beginReveal={beginReveal} />);
    await waitFor(() => expect(screen.getByTestId("story-toggle-story")).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
    await waitFor(() => expect(document.querySelector("[data-step-key='simulated']")).not.toBeNull());
    await next();
    expect(document.querySelector("[data-step-key='opening']")).not.toBeNull();
    await next();
    expect(document.querySelector("[data-step-key='assistant']")).not.toBeNull();
    await next();
    expect(document.querySelector("[data-step-key='ask-1']")).not.toBeNull();
    revealState.playing = false; revealState.done = false; // a new run's first render, before its reset effect sets playing
    await act(async () => { fireEvent.click(screen.getByTestId("story-next")); await new Promise((r) => setTimeout(r, 0)); });
    await act(async () => { fireEvent.click(screen.getByTestId("composer-send")); await new Promise((r) => setTimeout(r, 0)); });
    expect(called("/api/sample", "GET")).toHaveLength(1);
    await waitFor(() => expect(document.querySelector("[data-step-key='answer-1']")).not.toBeNull());
    expect(document.querySelector(".story-bub")).toBeNull(); // a run waiting through first arrival/reveal has no answer bubble to skip to
    expect(document.querySelector("[data-step-key='answer-1']").textContent).toContain("Waiting for the run");
    expect(screen.queryByTestId("turn-answer-text")).toBeNull();
    expect(screen.queryByTestId("story-warn")).toBeNull();
    act(() => beginReveal.current()); // the reveal now owns the continuing wait
    expect(document.querySelector("[data-step-key='answer-1']").textContent).toContain("Waiting for the run");
    expect(screen.queryByTestId("turn-answer-text")).toBeNull();
    act(() => completeReveal.current());
    await waitFor(() => expect(screen.getByTestId("turn-answer-text").textContent).toContain("Example run"));
    await waitFor(() => expect(screen.getByTestId("story-bar")).toHaveAttribute("data-status", "showing"));
    await waitFor(() => expect(document.querySelector(".story-bub")?.textContent).toContain("Example run"));
    expect(screen.queryByTestId("story-warn")).toBeNull();
    expect(screen.getByTestId("story-bar")).toHaveAttribute("data-status", "showing");
  });

  it.each([
    { label: "without caption overrides", overrides: null },
    { label: "with the shipped Mock success overrides", overrides: parseOverrides(readFileSync(resolve("..", "video", "captions.md"), "utf8")) },
  ])("uses only actual stubbed Real hops and answer, and Play waits at sign-in ($label)", { timeout: 25000 }, async ({ overrides }) => {
    const assign = vi.fn();
    const loc = window.location;
    delete window.location; window.location = { ...loc, assign, search: "", href: loc.href };
    const held = RUN.slice(0, 4).map((h) => (h.n === 4 ? { ...h, verdict: "obligation" } : h));
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in", runGeneration: 41 });
    routes["/api/state"] = () => json({ seq: 4, signedIn: false, steps: [{ kind: "discover" }, { kind: "authorize" }], hops: held });
    if (overrides) routes["api/story"] = () => json({ overrides });
    try {
      await startRealStory();
      // Let Play send the highlighted prompt. It must never approve or dismiss Poppy's actual sign-in beat.
      localStorage.setItem("/poppy-demo/.story.speed", "faster");
      // This jsdom run substitutes a fixed machine-local href, so the tested sign-in URL is the safe .example placeholder.
      window.location.href = "https://poppy.example/";
      await act(async () => { fireEvent.click(screen.getByTestId("story-play")); await new Promise((r) => setTimeout(r, 12500)); });
      expect(called("/api/discover")).toHaveLength(1);
      const go = await screen.findByTestId("signin-go");
      await waitFor(() => expect(screen.getByTestId("story-bar")).toHaveAttribute("data-step-key", "hold-1"), { timeout: 2500 });
      await waitFor(() => expect(screen.getByTestId("story-bar")).toHaveAttribute("data-status", "showing"));
      expect(screen.getByTestId("story-pause")).toHaveTextContent("Pause"); // unresolved presenter hold: Play has not advanced
      expect(document.querySelector(".story-bub").textContent).toContain("Go to the sign-in page");
      expect(called("/api/discover")).toHaveLength(1);
      expect(called("/api/authorize")).toHaveLength(1);
      expect(JSON.parse(called("/api/authorize")[0][1].body)).toMatchObject({ from: "run" });
      expect(called("/api/call")).toHaveLength(0);
      expect(called("/api/mode")).toHaveLength(0);
      expect(assign).not.toHaveBeenCalled();
      expect(go).toBeVisible(); // Play leaves the presenter's control untouched
      expect(called("api/story", "GET")).toHaveLength(0); // shipped Mock captions are neither requested nor a Real result
      await next();
      await waitFor(() => expect(document.querySelector("[data-step-key='answer-1']")).not.toBeNull());
      expect(document.querySelector(".story-bub").textContent).toContain("I read the Company and pushed the sign-in request");
      expect(go).toBeVisible();
      for (const key of ["details-1", "hop-prompt-1", "hop-poppy-discovery-1", "hop-par-1", "hop-redirect-sign-in-1", "verdict-1", "close"]) {
        await next();
        await waitFor(() => expect(document.querySelector(`[data-step-key='${key}']`)).not.toBeNull(), { timeout: 2500 });
        if (key === "hop-prompt-1") expect(screen.getByTestId("evidence-count")).toHaveTextContent("4 of 4 hops");
      }
      expect(screen.queryByText(/The Company answered the signed call/)).toBeNull();
      expect(screen.queryByText(/The chat made discovery, sign-in and the signed call happen/)).toBeNull();
      expect(screen.queryByText(/Discovery, sign-in and a signed call happened in conversation/)).toBeNull();
      expect(document.querySelector("[data-step-key='close']").textContent).not.toContain("One protocol, any agent, every visit identified");
      expect(screen.queryByTestId("story-warn")).toBeNull();
    } finally { window.location = loc; }
  });

  it("adopts a signed-call result and all hops that landed before lazy Story reached its prompt", { timeout: 20000 }, async () => {
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "t1", prompt: "What trips do I have coming up?", mark: 0 }));
    window.history.replaceState(null, "", "/?details=1&signin=ok&story=1#run");
    let n = 0;
    const events = [];
    const listen = (e) => events.push([e.type, e.detail?.ok]);
    window.addEventListener("pat:run-start", listen); window.addEventListener("pat:run-end", listen);
    routes["/api/state"] = () => json(n++ === 0 ? { signedIn: true, steps: [{ kind: "token", response: { status: 200 } }], hops: RUN.slice(0, 5) } : { signedIn: true, steps: [], hops: RUN });
    routes["/api/call"] = () => json({ kind: "call" });
    try {
      render(<AgentRunTab info={REAL_INFO} />);
      await waitFor(() => expect(document.querySelector("[data-step-key='opening']")).not.toBeNull());
      await waitFor(() => expect(screen.getByTestId("turn-answer-text").textContent).toContain("example-person"));
      fireEvent.click(screen.getByTestId("steps-switch"));
      await waitFor(() => expect(document.querySelectorAll(".turn-steps__item")).toHaveLength(7));
      expect(called("/api/call")).toHaveLength(1); // the fast return finished before opening was advanced: no completion gate
      await next();
      await waitFor(() => expect(document.querySelector("[data-step-key='assistant']")).not.toBeNull());
      await next();
      await waitFor(() => expect(document.querySelector("[data-step-key='ask-1']")).not.toBeNull());
      await next();
      await waitFor(() => expect(document.querySelector("[data-step-key='answer-1']")).not.toBeNull());
      expect(screen.getByTestId("composer-input")).toHaveValue("What trips do I have coming up?");
      await waitFor(() => expect(document.querySelector(".story-bub")?.textContent).toContain("the Company answered for user example-person"));
      expect(called("/api/call")).toHaveLength(1);
      expect(called("/api/discover")).toHaveLength(0);
      for (const key of ["details-1", "hop-prompt-1", "hop-poppy-discovery-1", "hop-par-1", "hop-redirect-sign-in-1", "hop-code-exchange-1", "hop-poppy-session-call-1"]) {
        await next();
        await waitFor(() => expect(document.querySelector(`[data-step-key='${key}']`)).not.toBeNull());
      }
      expect(screen.getByTestId("row-6")).toHaveAttribute("data-verdict", "ok");
      expect(screen.getByTestId("evidence-count")).toHaveTextContent("7 of 7 hops");
      expect(called("/api/call")).toHaveLength(1); // moving through the evidence never repeats the signed call
      expect(events).toEqual([["pat:run-start", undefined], ["pat:run-end", true]]);
      expect(called("/api/mode")).toHaveLength(0);
      expect(screen.queryByTestId("story-warn")).toBeNull();
    } finally { window.removeEventListener("pat:run-start", listen); window.removeEventListener("pat:run-end", listen); }
  });

  it("does not start Story before an exact Real mode is known, and clears it on an explicit mode change", async () => {
    window.history.replaceState(null, "", "/?story=1#run");
    const { rerender } = render(<AgentRunTab info={undefined} />);
    expect(screen.queryByTestId("story-bar")).toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); }); // lazy Story imports must not bypass an unknown mode
    expect(screen.queryByTestId("story-bar")).toBeNull();
    expect(called("api/story", "GET")).toHaveLength(0);
    expect(called("/api/discover")).toHaveLength(0);
    expect(called("/api/authorize")).toHaveLength(0);
    rerender(<AgentRunTab info={REAL_INFO} shellBar={outerStoryControl} />);
    await waitFor(() => expect(screen.getByTestId("story-toggle-story")).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
    await waitFor(() => expect(screen.getByTestId("story-bar")).toHaveAttribute("data-step-key", "opening"));
    rerender(<AgentRunTab info={MOCK_INFO} />);
    await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
    expect(called("/api/mode")).toHaveLength(0);
  });
});

describe("Console has no Classic controller", () => {
  beforeEach(() => { vi.stubEnv("VITE_START_VIEW", ""); window.history.replaceState(null, "", "/#run"); localStorage.removeItem(storyKey("/poppy-demo/")); });
  it("keeps sends and Real-only actions fail-closed when initial info has no confirmed source", async () => {
    render(<AgentRunTab info={{}} />);
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("composer-send"));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(called("/api/sample", "GET")).toHaveLength(0);
    expect(called("/api/state", "GET")).toHaveLength(0);
    expect(called("/api/discover")).toHaveLength(0);
    expect(called("/api/chat")).toHaveLength(0);
  });
  it("the legacy Story deep link stays on Details and never starts Mock", async () => {
    window.history.replaceState(null, "", "/?story=1#run");
    render(<AgentRunTab info={MOCK_INFO} />);
    expect(await screen.findByTestId("agent-run-tab")).toBeInTheDocument();
    expect(screen.queryByTestId("console-view")).toBeNull();
    expect(screen.queryByTestId("story-bar")).toBeNull();
    expect(called("/api/sample", "GET")).toHaveLength(0);
  });
  it.each(["/?classic=1#run", "/?full=1#run", "/?site=1#run"])("a legacy destination stays on Console: %s", (query) => {
    window.history.replaceState(null, "", query);
    render(<AgentRunTab info={MOCK_INFO} />);
    expect(screen.getByTestId("console-view")).toBeInTheDocument();
    expect(screen.queryByTestId("site")).toBeNull();
    expect(screen.queryByTestId("story-bar")).toBeNull();
    expect(screen.queryByTestId("story-toggle-story")).toBeNull();
    expect(screen.getByRole("button", { name: "Show details" })).toBeInTheDocument();
  });
});

describe("Mock", () => {
  beforeEach(() => { vi.stubEnv("VITE_START_VIEW", ""); window.history.replaceState(null, "", "/#run"); });
  it("offers prompts only in the left column, never beneath Chat (criterion 21)", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    const left = screen.getByRole("region", { name: "Preset prompts" });
    for (const p of PROMPTS) expect(within(left).getByRole("button", { name: p.text })).toBeInTheDocument();
    expect(screen.queryByText("Try one")).toBeNull();
    expect(screen.queryByTestId("wtt")).toBeNull();
    expect(screen.queryByTestId("what-to-type")).toBeNull();
    expect(screen.queryByTestId("wtt-select")).toBeNull();
    fireEvent.click(within(left).getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    expect(screen.queryByTestId("wtt-show-all")).toBeNull();
    expect(called("/api/sample", "GET")).toHaveLength(1);
    expect(called("/api/discover")).toHaveLength(0);
  });
  it("a second question after the first runs a fresh example, never a stale redraw of the last one", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Show my bookings" }));
    await waitFor(() => expect(screen.getAllByText("Show my bookings", { selector: ".turn__said" }).length).toBeGreaterThan(0));
    expect(called("/api/sample", "GET")).toHaveLength(2);
  });
  it("the left prompt group covers every available request; none is duplicated beneath Chat", () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    const buttons = [...screen.getByRole("region", { name: "Preset prompts" }).querySelectorAll("button")].map((o) => o.textContent);
    for (const p of PROMPTS) expect(buttons).toContain(p.text);
    expect(screen.queryByTestId("wtt-label")).toBeNull();
    expect(screen.queryByTestId("wtt-heading")).toBeNull();
  });
  it("one prompt plays seven actual example hops and preserves its Details verdict", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    expect(screen.queryByTestId("steps-switch")).toBeNull(); // only Details shows per-step conversation controls
    expect(screen.getByTestId("turn-answer-text").textContent).toMatch(/^Example run, invented values: the Company answered for user example-person/);
    expect(called("/api/sample", "GET")).toHaveLength(1);
    expect(called("/api/discover")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    await waitFor(() => expect(screen.getByTestId("evidence-count")).toHaveTextContent("7 of 7 hops"));
    expect(screen.getByTestId("row-6")).toHaveAttribute("data-verdict", "ok");
    expect(screen.queryByTestId("save-recording")).toBeNull(); // recordings are Real-only
    fireEvent.click(screen.getByTestId("row-6"));
    expect(screen.getByTestId("step-detail")).toHaveTextContent("Ask the Company, signed");
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    expect(screen.getByTestId("console-trace-7")).toBeInTheDocument();
    expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("example-person");
  });
  it("the conversation shows the actual example bookings returned by the Company", async () => {
    routes["/api/sample"] = () => json({ steps: [], hops: RUN.map((h) => h.kind === "poppy-session-call" ? { ...h, response: { status: 200, body: {
      ...h.response.body,
      bookings: [{ reference: "EXAMPLE1", flight: "PGA402", route: "San Francisco to New York", departure: "15 January 2027 at 09:15", seat: "14A" }],
    } } } : h) });
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my bookings" }));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("PGA402 · San Francisco to New York"));
    expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("15 January 2027 at 09:15 · seat 14A · booking EXAMPLE1");
  });
  it("a profile question returns profile facts even when the example also carries bookings", async () => {
    routes["/api/sample"] = () => json({ steps: [], hops: RUN.map((h) => h.kind === "poppy-session-call" ? { ...h, response: { status: 200, body: {
      ...h.response.body,
      bookings: [{ reference: "EXAMPLE1", flight: "PGA402", route: "San Francisco to New York", departure: "15 January 2027 at 09:15", seat: "14A" }],
    } } } : h) });
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What does the Company know about me?" }));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("user example-person"));
    expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("session sid-example");
    expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("scopes accounts:read");
    expect(screen.getByTestId("turn-answer-text")).not.toHaveTextContent("PGA402");
  });

  it("a recorded Mock run says scrubbed, never invented, in its reply and starter copy", async () => {
    routes["/api/sample"] = () => json({ steps: [], hops: RUN.map((h) => ({ ...h, source: "recorded", recordedAt: "2026-12-07T12:00:00Z" })), source: "recorded" });
    render(<AgentRunTab info={{ ...MOCK_INFO, recorded: true }} />);
    expect(document.querySelector(".agent-run__intro")?.textContent || document.body.textContent).toMatch(/Mock replays a recorded run with scrubbed values/);
    expect(document.body.textContent).not.toMatch(/Mock plays an example run with invented values/);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text").textContent).toMatch(/^Recorded run, scrubbed values: the Company answered for user example-person/));
    expect(screen.getByTestId("turn-answer-text").textContent).not.toMatch(/invented values/);
  });
  it("the evidence offers the five views, Sequence first, and the Run record stays off (criterion 26)", async () => {
    window.history.replaceState(null, "", "/?details=1#run");
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("evidence-count")).toHaveTextContent("7 of 7 hops"));
    expect([...document.querySelectorAll("[data-testid^=evtab-]")].map((b) => b.dataset.view)).toEqual(["sequence", "reel", "topology", "tokens", "flow"]);
    expect(screen.getByTestId("evtab-sequence")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("toggle-run-record")).toHaveAttribute("aria-pressed", "false");
  });
  it("Start over clears the chat and the evidence, and ends Story when it is running (criterion 25)", async () => {
    window.history.replaceState(null, "", "/?details=1#run");
    const onEndStory = vi.fn();
    render(<AgentRunTab info={MOCK_INFO} onEndStory={onEndStory} />);
    expect(screen.queryByTestId("start-over")).toBeNull(); // the shared Top Menu Reset owns Start over
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("evidence-count")).toHaveTextContent("7 of 7 hops"));
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    await waitFor(() => expect(screen.queryByTestId("turn-answer-text")).toBeNull());
    expect(screen.getByTestId("composer-input")).toHaveValue("");
    expect(screen.getByTestId("agent-run-tab").dataset.hops).toBe(""); // no hop is drawn
    expect(screen.queryByTestId("evidence-count")?.textContent || "").not.toMatch(/7 of 7/);
    expect(onEndStory).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("evidence-count")).toHaveTextContent("7 of 7 hops"));
    act(() => { window.dispatchEvent(new CustomEvent("story:view", { detail: { on: true } })); });
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    await waitFor(() => expect(onEndStory).toHaveBeenCalledTimes(1));
    act(() => { window.dispatchEvent(new CustomEvent("story:view", { detail: { on: false } })); });
  });
  it("the Story host owns the only on-screen bar for both modes of its one run", async () => {
    const labId = "/poppy-demo/";
    const outerStoryControl = { demoStory: {
      value: "demo",
      onChange: (next) => act(() => {
        try { localStorage.setItem(storyKey(labId), next); } catch { /* storage may be blocked */ }
        window.dispatchEvent(new CustomEvent("story:view", { detail: { on: next === "story" } }));
      }),
    } };
    window.history.replaceState(null, "", "/?details=1#run");
    render(<AgentRunTab info={MOCK_INFO} shellBar={outerStoryControl} />);
    await waitFor(() => expect(screen.getByTestId("agent-run-tab")).toBeInTheDocument());
    expect(document.querySelectorAll("header.shell-bar")).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
    await waitFor(() => expect(screen.getByTestId("story-bar")).toBeInTheDocument());
    expect(document.querySelectorAll("header.shell-bar")).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-demo")); });
    await waitFor(() => expect(screen.getByTestId("agent-run-tab")).toBeInTheDocument());
    expect(document.querySelectorAll("header.shell-bar")).toHaveLength(1);
  });
  it("typed text runs the same as the chip", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "what trips do I have coming up" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
  });
  it("fills a preset into the real composer before its one submission, then preserves a newer draft", async () => {
    let release;
    routes["/api/sample"] = () => new Promise((resolve) => { release = () => resolve({ ok: true, status: 200, json: () => Promise.resolve({ steps: [], hops: RUN }) }); });
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await waitFor(() => expect(called("/api/sample", "GET")).toHaveLength(1));
    expect(screen.getByTestId("composer-input")).toHaveValue("What trips do I have coming up?");
    await waitFor(() => expect(screen.getByTestId("console-prompt-trips")).toHaveAttribute("aria-disabled", "true"));
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "newer draft" } });
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    expect(called("/api/sample", "GET")).toHaveLength(1);
    await act(async () => { release(); });
    expect(screen.getByTestId("composer-input")).toHaveValue("newer draft");
  });

  it("keeps a draft typed after an unavailable Mock answer returns", async () => {
    let resolveSample;
    routes["/api/sample"] = () => new Promise((r) => { resolveSample = r; });
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(resolveSample).toBeTypeOf("function"));
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "a newer draft that must survive" } });
    await act(async () => { resolveSample({ ok: false, status: 500, json: async () => ({ error: "down" }) }); });
    await screen.findByText(/could not load the example run/);
    expect(screen.getByTestId("composer-input")).toHaveValue("a newer draft that must survive");
  });

  it("marks the exact left-column preset used by a typed repeat, until Start over", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    expect(screen.getByTestId("console-view")).toBeInTheDocument();
    const preset = screen.getByTestId("console-prompt-trips");
    expect(preset).toHaveAttribute("aria-pressed", "false");
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "  WHAT   TRIPS do I have coming up? " } });
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(preset).toHaveAttribute("aria-pressed", "true");
    expect(preset).toHaveAttribute("aria-label", "What trips do I have coming up? (used)");
    expect(preset).toHaveClass("console-prompt--used");
    expect(screen.getByTestId("console-prompt-bookings")).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    await waitFor(() => expect(preset).toHaveAttribute("aria-pressed", "false"));
    expect(preset).not.toHaveClass("console-prompt--used");
    expect(screen.queryByTestId("wtt")).toBeNull();
  });
  it("text it cannot answer gets the agent's question and draws nothing", async () => {
    window.history.replaceState(null, "", "/?details=1#run");
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "book me a hotel" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(QUESTION));
    expect(screen.getByTestId("evidence-starter")).toBeInTheDocument();
    expect(screen.getByTestId("agent-run-tab")).toHaveAttribute("data-hops", "");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("says so when the example cannot be loaded, and claims no verdict", async () => {
    window.history.replaceState(null, "", "/?details=1#run");
    routes["/api/sample"] = () => json({ error: "down" }, 500);
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(/could not load the example run/));
    expect(screen.getByTestId("evidence-starter")).toBeInTheDocument();
    expect(screen.getByTestId("agent-run-tab")).toHaveAttribute("data-hops", "");
  });
  it("offers nothing until the mode is known", () => {
    render(<AgentRunTab info={undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("Console first (criterion 29)", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_START_VIEW", "");
    window.history.replaceState(null, "", "/#run");
    sessionStorage.removeItem("agentRun.console:/poppy-demo/");
  });

  it("opens with four neutral actors and no routes, then restores that view on Start over", async () => {
    render(<AgentRunTab info={MOCK_INFO} modeError="Could not switch to Real: unavailable" />);
    expect(screen.getByTestId("composer-send")).toBeInTheDocument();
    expect(screen.getByTestId("mode-error")).toHaveTextContent("Could not switch to Real: unavailable");
    expect(screen.getByTestId("console-diagram-canvas")).toHaveStyle({ height: "240px" });
    expect(screen.getByTestId("console-empty-run")).toHaveTextContent("Only the steps the run actually reports");
    expect(screen.getByTestId("topology-canvas")).toBeInTheDocument();
    for (const id of ["browser", "agent", "idp", "api"]) expect(screen.getByTestId(`tp-node-${id}`)).toBeInTheDocument();
    expect(screen.getByTestId("tp-node-agent")).toHaveTextContent("Personal Agent");
    expect(screen.getByTestId("tp-node-idp")).toHaveTextContent("PingFederate");
    expect(screen.getByTestId("tp-node-api")).toHaveTextContent("CompanyResource API");
    expect(document.querySelectorAll(".react-flow__edge")).toHaveLength(0);
    expect(screen.queryByTestId("console-progress-status")).toBeNull();
    expect(document.querySelectorAll('[data-testid^="tp-node-"].dk-on')).toHaveLength(0);
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    await waitFor(() => expect(screen.queryByTestId("console-trace-1")).toBeNull());
    expect(screen.getByTestId("console-empty-run")).toHaveTextContent("Only the steps the run actually reports");
    expect(document.querySelectorAll(".react-flow__edge")).toHaveLength(0);
  });

  it("reveals confirmed Real routes only after the recorded state hops arrive", async () => {
    render(<AgentRunTab info={REAL_INFO} />);
    expect(await screen.findByTestId("console-empty-run")).toBeInTheDocument();
    expect(document.querySelectorAll(".react-flow__edge")).toHaveLength(0);
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in", runGeneration: 41 });
    routes["/api/state"] = () => json({ seq: 4, signedIn: false, steps: [{ kind: "discover" }, { kind: "par" }, { kind: "authorize" }], hops: RUN.slice(0, 4) });
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await screen.findByTestId("signin-go");
    await screen.findByTestId("console-trace-4"); // actor-corridor SVG paths are not React Flow edges
    expect(screen.getByTestId("console-progress-status")).toHaveTextContent("4 steps");
  });

  it("does not replace a question already sent with a delayed idle-state refusal", async () => {
    let releaseInspection;
    const inspection = new Promise((resolve) => { releaseInspection = resolve; });
    const held = { ...RUN[3], verdict: "deny", title: "Old run refused", label: "This earlier refusal is not the new question." };
    let inspect = true;
    routes["/api/state"] = () => inspect ? ((inspect = false), inspection.then(() => json({ seq: 3, hops: [...RUN.slice(0, 3), held] })))
      : json({ seq: 3, signedIn: false, hops: RUN.slice(0, 3) });
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in", runGeneration: 41 });
    render(<AgentRunTab info={REAL_INFO} />);
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await screen.findByTestId("signin-go");
    await act(async () => { releaseInspection(); await inspection; });
    expect(screen.queryByTestId("console-refusal")).toBeNull();
    expect(screen.queryByText(/This earlier refusal is not the new question/)).toBeNull();
    expect(screen.getByTestId("signin-go")).toBeInTheDocument();
    expect(called("/api/call")).toHaveLength(0);
  });

  it("explains Poppy and its actual protocol through the shared Console's collapsed guide", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    expect(screen.getByRole("heading", { name: "Poppy · Your personal agent" })).toBeTruthy();
    expect(screen.getByText(/lets you approve access securely/)).toBeTruthy();
    expect(screen.getByText("You ask")).toBeTruthy();
    expect(screen.getByText("Poppy discovers")).toBeTruthy();
    expect(screen.getByRole("link", { name: "More about Poppy" })).toHaveAttribute("href", "#why");
    const guide = document.querySelector(".console-api-guide");
    expect(guide).not.toHaveAttribute("open");
    expect(within(guide).getByText(/OAuth, PAR and token exchange/)).not.toBeVisible();
    fireEvent.click(within(guide).getByText("Understand the APIs"));
    expect(guide).toHaveAttribute("open");
    const terms = [...guide.querySelectorAll("dt")].map((e) => e.textContent);
    expect(terms).toHaveLength(8);
    for (const term of ["poppy.json", "client.json", "jwks.json", "OAuth, PAR and token exchange", "GET /cb", "Access token", "Poppy-Session", "GET /poppy/api/v1/me"]) {
      expect(terms.some((text) => text.startsWith(term))).toBe(true);
    }
    await waitFor(() => expect(guide.querySelectorAll("dl > div dd .console-api-guide__example")).toHaveLength(8));
    for (const item of guide.querySelectorAll("dl > div")) {
      const example = item.querySelector("dd .console-api-guide__example");
      expect(example).toBeTruthy();
      expect(example.previousElementSibling).toHaveTextContent("Example API call");
      expect(example.textContent).toMatch(/^(GET|POST) /);
    }
    expect(guide.textContent).toContain("GET https://company.example/.well-known/poppy.json");
    expect(guide.textContent).toContain("Poppy-Session: <example-signed-session>");
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await waitFor(() => expect(screen.getByTestId("console-trace-6")).toBeInTheDocument());
    expect(screen.getByTestId("console-trace-6")).toHaveTextContent("Poppy-Session signs this request");
    fireEvent.click(within(screen.getByTestId("console-trace-6")).getByRole("button", { name: /^Expand step 6:/ }));
    fireEvent.click(within(screen.getByTestId("console-trace-6")).getByRole("button", { name: "Response", exact: true }));
    expect(screen.getByTestId("console-trace-6")).toHaveTextContent("example-person"); // teaching never replaces the response evidence
  });

  it("an unknown message makes no request and does not discard the completed run", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    fireEvent.click(within(screen.getByTestId("console-trace-6")).getByRole("button", { name: /^Expand step 6:/ }));
    const requests = globalThis.fetch.mock.calls.length;
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "Please help me with something unrelated to airline travel" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getAllByTestId("turn-answer-text").at(-1)).toHaveTextContent(QUESTION));
    expect(screen.getByTestId("console-trace-7")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pop out step 6", exact: true })).toBeInTheDocument();
    expect(screen.getByTestId("console-trace-6").querySelector("details").open).toBe(true);
    expect(screen.getByTestId("composer-input")).toHaveValue("Please help me with something unrelated to airline travel");
    expect(screen.getByTestId("console-trace-6")).toHaveAttribute("data-verdict", "ok");
    expect(screen.getByTestId("console-progress-status")).toHaveTextContent("Run complete · 7 of 7 steps · Complete");
    expect(screen.queryByRole("progressbar", { name: "Request progress", exact: true })).toBeNull(); // Progress is one sr-only status, not another visible badge row.
    expect(globalThis.fetch.mock.calls).toHaveLength(requests);
  });

  it("uses only Poppy's supplied uncategorized prompt group in Console", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    expect(screen.getByRole("group", { name: "Prompts" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /What trips|Show my bookings|know about me/ }).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Category")).toBeNull();
    expect(screen.queryByText("Other prompts")).toBeNull();
    expect(screen.queryByText("Ask Poppy")).toBeNull();
  });

  it("opens on Console, remembers it, and moves the same agent and Mock run through Details and back with no resend", async () => {
    const longCompanyReply = "A long Company response that must wrap rather than widen the Console. ".repeat(12);
    const longRun = RUN.map((h) => h.n === 6 ? { ...h, response: { ...h.response, body: { ...h.response.body, user_id: longCompanyReply } } } : h);
    routes["/api/sample"] = () => json({ steps: [], hops: longRun });
    render(<AgentRunTab info={MOCK_INFO} />);
    expect(screen.getByTestId("console-view")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-run-tab")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Preset prompts" })).getAllByRole("button", { name: /trips|bookings|Company/ })).toHaveLength(3);
    const agent = screen.getByTestId("agent-column");
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(longCompanyReply.trim()));
    expect(called("/api/sample", "GET")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Active Tokens" })).getByLabelText("0 active tokens")).toBeInTheDocument();
    expect(screen.getByTestId("tokens-empty")).toHaveTextContent(/no (tokens|token)/i);
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    expect(called("/api/sample", "GET")).toHaveLength(1); // Step is never a second send.

    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    await waitFor(() => expect(screen.getByTestId("evidence-count")).toHaveTextContent("7 of 7 hops"));
    expect(screen.getByTestId("agent-column")).toBe(agent);
    expect(JSON.parse(sessionStorage.getItem("agentRun.console:/poppy-demo/"))).toBe("details");
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    expect(screen.getByTestId("agent-column")).toBe(agent);
    expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(longCompanyReply.trim());
    expect(called("/api/sample", "GET")).toHaveLength(1);
  });

  it("blocks Step during every outstanding workspace Reset and after a failed Reset, then releases both controls", async () => {
    revealState.partial = true;
    revealState.done = false;
    const state = { pending: [], error: null, onTick: null, blocked() { return this.pending.length > 0 || Boolean(this.error); } };
    render(<AgentRunTab info={MOCK_INFO} workspaceReset={state} />);
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await screen.findByTestId("console-trace-1");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    await waitFor(() => expect(screen.getByTestId("composer-step")).not.toHaveAttribute("aria-disabled", "true"));
    act(() => { state.pending.push(new Promise(() => {})); state.onTick?.(); });
    fireEvent.click(screen.getByTestId("composer-step"));
    expect(revealState.stepForward).toHaveBeenCalledTimes(0);
    expect(called("/api/sample", "GET")).toHaveLength(1);
    expect(screen.getByTestId("composer-step")).toHaveAttribute("aria-disabled", "true");
    act(() => { state.pending = []; state.onTick?.(); });
    expect(screen.getByTestId("composer-step")).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("composer-step"));
    expect(revealState.stepForward).toHaveBeenCalledOnce();
    act(() => { state.error = "Reset failed"; state.onTick?.(); });
    expect(screen.getByTestId("composer-step")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("composer-step"));
    expect(revealState.stepForward).toHaveBeenCalledOnce();
    act(() => { state.error = null; state.onTick?.(); });
    expect(screen.getByTestId("composer-step")).not.toHaveAttribute("aria-disabled", "true");
    expect(called("/api/sample", "GET")).toHaveLength(1);
  });

  // Shared Reset request races are exercised with PUSHED in the Real suite.
  it("step calls only the existing reveal controller and cannot send another Mock run", async () => {
    revealState.partial = true;
    revealState.done = false;
    revealState.playing = false;
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await waitFor(() => expect(screen.getByTestId("console-trace-1")).toBeInTheDocument());
    // Let the hook's real reveal finish before this test deliberately presents its paused, partial view.
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByTestId("console-trace-2")).toBeNull();
    expect(screen.getByRole("button", { name: "Step" })).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    expect(revealState.stepForward).toHaveBeenCalledTimes(1);
    expect(called("/api/sample", "GET")).toHaveLength(1);
  });

  it("wires Flow and chat Step to one existing controller, with no replay or second run", async () => {
    revealState.partial = true;
    revealState.done = false;
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await screen.findByTestId("console-trace-1");
    await waitFor(() => expect(screen.getByTestId("composer-step")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId("extra-view-switch"));
    fireEvent.click(screen.getByTestId("evtab-flow"));
    expect(screen.getByTestId("flow-count")).toHaveTextContent("Step 1 of 7");
    expect(screen.getByTestId("flow-play")).toHaveTextContent("Play");
    fireEvent.click(screen.getByTestId("flow-play"));
    expect(revealState.toggle).toHaveBeenCalledOnce(); // browser acceptance proves the real Pause -> enabled Step transition
    expect(screen.getByTestId("composer-step")).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("composer-step"));
    expect(revealState.stepForward).toHaveBeenCalledOnce();
    expect(called("/api/sample", "GET")).toHaveLength(1);
  });

  it("uses actual stubbed Real hops and redacted token evidence, and does not label them MOCK", async () => {
    const realRun = RUN.map((h) => h.n === 5 ? { ...h, response: { status: 200, body: { access_token: TEST_JWT, token_type: "Bearer" } } } : h);
    routes["/api/chat"] = () => json({ reply: "Real reply from the stubbed model.", tools: [], signInUrl: null });
    routes["/api/state"] = () => json({ signedIn: true, seq: 7, steps: [], hops: realRun });
    render(<AgentRunTab info={{ ...REAL_INFO, chatAgent: { live: true, model: "stub-model" } }} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    expect(called("/api/chat")).toHaveLength(1);
    const tokens = screen.getByRole("region", { name: "Active Tokens" });
    expect(within(tokens).getByLabelText("1 active tokens")).toBeInTheDocument();
    expect(tokens).not.toHaveTextContent("MOCK");
    fireEvent.click(within(tokens).getByRole("button", { name: /Expand access token/ }));
    expect(tokens).toHaveTextContent("example-person");
    expect(tokens).toHaveTextContent(TEST_JWT);
    fireEvent.click(within(screen.getByTestId("console-trace-6")).getByRole("button", { name: /^Expand step 6:/ }));
    fireEvent.click(within(screen.getByTestId("console-trace-6")).getByRole("button", { name: "Response", exact: true }));
    expect(screen.getByTestId("console-trace-6")).toHaveTextContent("example-person");
    expect(called("/api/sample", "GET")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    await waitFor(() => expect(screen.getByTestId("evidence-count")).toHaveTextContent("7 of 7 hops"));
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    expect(screen.getByTestId("console-trace-7")).toBeInTheDocument();
    expect(called("/api/chat")).toHaveLength(1);
  });

  it("draws a Real refusal and its exact response reason without inventing a later token or trace", async () => {
    const refused = { ...RUN[3], verdict: "deny", label: "The issuer sent access_denied: the sign-in did not complete.", response: { status: 403, body: { error: "access_denied", reason: "The test issuer refused this sign-in." } } };
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ error: "access_denied", message: "The test issuer refused this sign-in." }, 403);
    routes["/api/state"] = () => json({ signedIn: false, seq: 4, steps: [], hops: [...RUN.slice(0, 3), refused] });
    render(<AgentRunTab info={REAL_INFO} />);
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await waitFor(() => expect(screen.getByTestId("console-refusal")).toHaveTextContent("The test issuer refused this sign-in."));
    expect(screen.queryByTestId("console-trace-5")).toBeNull();
    expect(screen.getByTestId("tokens-empty")).toHaveTextContent(/no (tokens|token)/i);
    expect(screen.queryByText(TEST_JWT)).toBeNull();
    fireEvent.click(within(screen.getByTestId("console-trace-4")).getByRole("button", { name: /^Expand step 4:/ }));
    fireEvent.click(within(screen.getByTestId("console-trace-4")).getByRole("button", { name: "Response", exact: true }));
    expect(screen.getByTestId("console-trace-4")).toHaveTextContent("access_denied");
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    await waitFor(() => expect(screen.getByTestId("evidence-count")).toHaveTextContent("4 of 4 hops"));
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    expect(screen.getByTestId("console-refusal")).toHaveTextContent("The test issuer refused this sign-in.");
    expect(screen.getByTestId("console-trace-4")).toBeInTheDocument();
    expect(screen.getByTestId("console-refusal")).toHaveTextContent("The test issuer refused this sign-in.");
    expect(called("/api/call")).toHaveLength(0);
  });
});


describe("Real", () => {
  beforeEach(() => { vi.stubEnv("VITE_START_VIEW", ""); window.history.replaceState(null, "", "/#run"); });
  const PUSHED = { steps: [{ kind: "discover" }, { kind: "par" }, { kind: "authorize" }], hops: RUN.slice(0, 4).map((h) => (h.n === 4 ? { ...h, verdict: "obligation" } : h)) };
  it("reads the Company, pushes the sign-in, and docks a beat whose one button goes to the issuer's page", async () => {
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ url: "https://pf.example:9031/as/authorization.oauth2?client_id=x&request_uri=y", runGeneration: 41 });
    routes["/api/recordings/cancel"] = () => json({ ok: true });
    routes["/api/state"] = () => json(PUSHED);
    const assign = vi.fn();
    const loc = window.location;
    delete window.location; window.location = { ...loc, assign, search: "", href: loc.href };
    try {
      render(<AgentRunTab info={REAL_INFO} />);
      fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
      const go = await screen.findByTestId("signin-go");
      expect(JSON.parse(called("/api/discover")[0][1].body)).toEqual({ origin: "https://company.example", issuer: "https://pf.example:9031" });
      expect(JSON.parse(called("/api/authorize")[0][1].body)).toMatchObject({ from: "run" });

      expect(assign).not.toHaveBeenCalled(); // nothing leaves the page until the person chooses to
      fireEvent.click(screen.getByRole("button", { name: "Show details" }));
      const saveRecording = screen.getByTestId("save-recording");
      expect(saveRecording).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(saveRecording);
      expect(called("/api/recordings/capture")).toHaveLength(0); // discovery alone is not the completed signed-call lesson
      fireEvent.click(screen.getByTestId("signin-cancel"));
      await waitFor(() => expect(called("/api/recordings/cancel")).toHaveLength(1));
      expect(JSON.parse(called("/api/recordings/cancel")[0][1].body)).toEqual({ useCase: "poppy-demo", runGeneration: 41 });
      expect(saveRecording).toHaveAttribute("aria-disabled", "true");
      expect(called("/api/recordings/capture")).toHaveLength(0);
      expect(screen.queryByTestId("signin-go")).toBeNull(); // Not now ends this turn's sign-in offer; it cannot be reopened.
      expect(assign).not.toHaveBeenCalled();
      expect(sessionStorage.getItem("pat.ask")).toBeNull();
    } finally { window.location = loc; }
  });
  it("tells Story that successful Not now is a declined hold, not a continuing approval", async () => {
    captureStory.current = true;
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in", runGeneration: 41 });
    routes["/api/recordings/cancel"] = () => json({ ok: true });
    routes["/api/state"] = () => json(PUSHED);
    const { unmount } = render(<AgentRunTab info={REAL_INFO} />);
    act(() => { window.dispatchEvent(new CustomEvent("story:view", { detail: { on: true } })); });
    await act(async () => { await storyProps.mock.calls.at(-1)[0].onAsk("What trips do I have coming up?"); });
    await waitFor(() => expect(storyProps).toHaveBeenLastCalledWith(expect.objectContaining({ story: expect.objectContaining({ held: true }) })));
    await act(async () => { storyProps.mock.calls.at(-1)[0].agent.props.beat.props.actions.props.children[1].props.onClick(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    await waitFor(() => expect(storyProps).toHaveBeenLastCalledWith(expect.objectContaining({ story: expect.objectContaining({ held: false, holdApproved: false }), busy: false })));
    const story = storyProps.mock.calls.at(-1)[0].story;
    expect(story.holdApproved).toBe(false);
    unmount();
    storyProps.mockClear();
    localStorage.setItem(storyKey("/poppy-demo/"), "story");
    render(<AgentRunTab info={REAL_INFO} />);
    expect(storyProps.mock.calls.at(-1)[0].story).not.toHaveProperty("holdApproved");
  });
  it.each(["pending", "failed"])("blocks the sign-in beat and cancellation while Reset is %s", async (kind) => {
    const state = { pending: [], error: null, revision: 0, onTick: null, blocked() { return this.pending.length > 0 || Boolean(this.error); } };
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in", runGeneration: 41 });
    routes["/api/recordings/cancel"] = () => json({ ok: true });
    routes["/api/state"] = () => json(PUSHED);
    render(<AgentRunTab info={REAL_INFO} workspaceReset={state} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(called("/api/discover"), JSON.stringify(globalThis.fetch.mock.calls.map(([u]) => u))).toHaveLength(1));
    await waitFor(() => expect(called("/api/authorize"), screen.getByTestId("agent-column").textContent).toHaveLength(1));
    const go = await screen.findByTestId("signin-go");
    act(() => { if (kind === "pending") state.pending.push(new Promise(() => {})); else state.error = "Reset failed"; state.onTick?.(); });
    expect(go).toHaveAttribute("aria-disabled", "true");
    await act(async () => { go.click(); screen.getByTestId("signin-cancel").click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(called("/api/authorize")).toHaveLength(1);
    expect(called("/api/recordings/cancel")).toHaveLength(0);
    expect(go).toBeInTheDocument(); // the blocked action must not navigate away or cancel the server recording
  });

  it("keeps a failed cancellation pending and retryable instead of claiming the server forgot it", async () => {
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in", runGeneration: 41 });
    routes["/api/state"] = () => json(PUSHED);
    routes["/api/recordings/cancel"] = vi.fn()
      .mockReturnValueOnce(json({ error: "not_available" }, 500))
      .mockRejectedValueOnce(new Error("temporary network failure"))
      .mockReturnValueOnce(json({ ok: true }));
    render(<AgentRunTab info={REAL_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await screen.findByTestId("signin-go");
    const cancel = screen.getByTestId("signin-cancel");
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.getByTestId("signin-cancel").textContent).toBe("Try Not now again"));
    expect(screen.getByTestId("signin-cancel-error").textContent).toMatch(/could not cancel/i);
    expect(screen.queryByTestId("save-recording")).toBeNull(); // Save run belongs to Details, not Console.
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByTestId("save-recording")).toHaveAttribute("aria-disabled", "true");
    expect(sessionStorage.getItem("pat.ask")).not.toBeNull();
    expect(screen.getByTestId("signin-go")).toBeVisible();
    fireEvent.click(screen.getByTestId("signin-cancel")); // transport failure also remains retryable
    await waitFor(() => expect(screen.getByTestId("signin-cancel").textContent).toBe("Try Not now again"));
    expect(sessionStorage.getItem("pat.ask")).not.toBeNull();
    await act(async () => { fireEvent.click(screen.getByTestId("signin-cancel")); });
    await waitFor(() => expect(screen.queryByTestId("signin-go")).toBeNull());
    expect(routes["/api/recordings/cancel"]).toHaveBeenCalledTimes(3);
    for (const call of routes["/api/recordings/cancel"].mock.calls) expect(JSON.parse(call[1].body)).toEqual({ useCase: "poppy-demo", runGeneration: 41 });
    expect(sessionStorage.getItem("pat.ask")).toBeNull();
    expect(screen.getByTestId("save-recording")).toHaveAttribute("aria-disabled", "true");
  });
  it("says sign-in needs the agent URL when it is not set, and pushes nothing", async () => {
    routes["/api/discover"] = () => json({ ok: true });
    render(<AgentRunTab info={{ ...REAL_INFO, configured: false }} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(/PAT_AGENT_BASE_URL/));
    expect(called("/api/authorize")).toHaveLength(0);
  });
  it("back from a good sign-in: history and the question come back, the call is made once, and the run shows 7 hops", async () => {
    saveChat("/poppy-demo/", [{ you: "Earlier question", text: "Earlier answer.", ucId: "trips", outcome: "PERMIT" }]);
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "t1", prompt: "What trips do I have coming up?" }));
    window.history.replaceState(null, "", "/?signin=ok#run");
    let n = 0;
    routes["/api/state"] = () => json(n++ === 0 ? { signedIn: true, steps: [{ kind: "discover" }, { kind: "par" }, { kind: "authorize" }, { kind: "token", response: { status: 200 } }], hops: RUN.slice(0, 5) } : { signedIn: true, steps: [], hops: RUN });
    routes["/api/call"] = () => json({ kind: "call" });
    render(<AgentRunTab info={REAL_INFO} />);
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    expect(called("/api/call")).toHaveLength(1);
    expect(screen.getAllByTestId("turn")).toHaveLength(2);
    expect(screen.getByText("Earlier answer.")).toBeInTheDocument();
    expect(screen.getAllByTestId("turn-answer-text").map((el) => el.textContent).join(" ")).toMatch(/user example-person, session sid-example/);
    expect(screen.getByText("What trips do I have coming up?", { selector: ".turn__said" })).toBeInTheDocument();
    expect(loadChat("/poppy-demo/").map((turn) => turn.you)).toEqual(["Earlier question", "What trips do I have coming up?"]);
    expect(window.location.search).toBe(""); // a reload does not resume again
    await new Promise((r) => setTimeout(r, 30));
    expect(called("/api/call")).toHaveLength(1);
  });
  it("back from a failed sign-in: no call, and the reply says why it stopped", async () => {
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "t1", prompt: "What trips do I have coming up?" }));
    window.history.replaceState(null, "", "/?signin=error#run");
    const refused = { ...RUN[3], verdict: "deny", label: "The issuer sent the browser back with access_denied: the sign-in did not complete." };
    routes["/api/state"] = () => json({ signedIn: false, steps: [{ kind: "authorize", error: "access_denied" }], hops: [...RUN.slice(0, 3), refused] });
    render(<AgentRunTab info={REAL_INFO} />);
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(/You sign in at the issuer refused/));
    expect(called("/api/call")).toHaveLength(0);
  });
  it("a new question whose Company read fails draws nothing new: never the last run, never its verdict", async () => {
    routes["/api/state"] = (url) => json(url.includes("after=7") ? { seq: 7, steps: [], hops: [] } : { seq: 7, steps: [], hops: RUN });
    routes["/api/discover"] = () => json({ error: "upstream", message: "The Company did not answer." }, 502);
    render(<AgentRunTab info={{ ...REAL_INFO, configured: false }} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByText("The Company did not answer.", { selector: '[data-testid="turn-answer-text"]' })).toBeInTheDocument());
    expect(screen.getByText("No trace entries yet. The run’s own requests and responses appear here.")).toBeInTheDocument();
    const shownTurns = screen.getAllByTestId("turn");
    expect(shownTurns).toHaveLength(2);
    expect(within(shownTurns[0]).getByText("PERMIT")).toBeInTheDocument();
    expect(within(shownTurns[1]).queryByText("PERMIT")).toBeNull();
  });
  it("back from a good sign-in, a call the Company did not answer says so in the chat", async () => {
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "t1", prompt: "What trips do I have coming up?", mark: 0 }));
    window.history.replaceState(null, "", "/?signin=ok#run");
    routes["/api/state"] = () => json({ signedIn: true, seq: 4, steps: [{ kind: "discover" }, { kind: "par" }, { kind: "authorize" }, { kind: "token", response: { status: 200 } }], hops: RUN.slice(0, 5) });
    routes["/api/call"] = () => json({ error: "upstream", message: "The Company did not answer." }, 502);
    render(<AgentRunTab info={REAL_INFO} />);
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("The Company did not answer."));
  });
  it("Start over while the run resumes after sign-in: the signed call never goes out (criterion 25 stops a run in progress)", async () => {
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "t1", prompt: "What trips do I have coming up?", mark: 0 }));
    window.history.replaceState(null, "", "/?signin=ok#run");
    let release;
    const held = new Promise((r) => { release = r; });
    routes["/api/state"] = () => held.then(() => json({ signedIn: true, seq: 4, steps: [{ kind: "token", response: { status: 200 } }], hops: RUN.slice(0, 5) }));
    routes["/api/call"] = () => json({ user_id: "u" });
    render(<AgentRunTab info={REAL_INFO} />);
    await waitFor(() => expect(called("/api/state", "GET").length).toBeGreaterThan(0));
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    await act(async () => { release(); await held; await new Promise((r) => setTimeout(r, 20)); });
    expect(called("/api/call")).toHaveLength(0);
  });
  it("back from a good sign-in, a lab server that drops the call leaves the chat usable", async () => {
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "t1", prompt: "What trips do I have coming up?", mark: 0 }));
    window.history.replaceState(null, "", "/?signin=ok#run");
    routes["/api/state"] = () => json({ signedIn: true, seq: 4, steps: [{ kind: "token", response: { status: 200 } }], hops: RUN.slice(0, 5) });
    routes["/api/call"] = () => Promise.reject(new TypeError("Failed to fetch"));
    const ends = [];
    const onEnd = (e) => ends.push(e.detail.ok);
    window.addEventListener("pat:run-end", onEnd);
    try {
      render(<AgentRunTab info={REAL_INFO} />);
      await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("The lab server did not answer."));
      expect(screen.getByTestId("composer-input")).not.toBeDisabled();
      expect(ends).toEqual([false]);
    } finally { window.removeEventListener("pat:run-end", onEnd); }
  });
  it("restores Send after a typed guided request fails; ready means the mode is confirmed, not merely non-null", async () => {
    routes["/api/discover"] = () => Promise.reject(new TypeError("Failed to fetch"));
    render(<AgentRunTab info={REAL_INFO} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    expect(screen.getByTestId("composer-send")).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("The lab server did not answer."));
    expect(screen.getByTestId("composer-input")).not.toBeDisabled();
    expect(screen.getByTestId("composer-send")).not.toHaveAttribute("aria-disabled", "true");
    expect(called("/api/discover")).toHaveLength(1);
    expect(called("/api/authorize")).toHaveLength(0);
  });
  it("when the step log cannot be marked, the question stops there: nothing is posted and no earlier run is drawn", async () => {
    let reads = 0;
    routes["/api/state"] = () => ++reads === 2 ? Promise.reject(new TypeError("Failed to fetch")) : json({ seq: 7, steps: [], hops: [] });
    routes["/api/discover"] = () => json({ error: "upstream" }, 502);
    render(<AgentRunTab info={REAL_INFO} />);
    await waitFor(() => expect(called("/api/state", "GET")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("The lab server did not answer."));
    expect(called("/api/discover")).toHaveLength(0);
    expect(screen.getByText("No trace entries yet. The run’s own requests and responses appear here.")).toBeInTheDocument();
  });
  it("a resume abandoned by a mode switch tells Story nothing: it was cancelled, not failed", async () => {
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "t1", prompt: "What trips do I have coming up?", mark: 0 }));
    window.history.replaceState(null, "", "/?signin=ok#run");
    routes["/api/state"] = () => json({ signedIn: true, seq: 4, steps: [{ kind: "token", response: { status: 200 } }], hops: RUN.slice(0, 5) });
    let answer;
    routes["/api/call"] = () => new Promise((r) => { answer = r; });
    const ends = [];
    const onEnd = (e) => ends.push(e.detail.ok);
    window.addEventListener("pat:run-end", onEnd);
    try {
      const { rerender } = render(<AgentRunTab info={REAL_INFO} />);
      await waitFor(() => expect(answer).toBeTypeOf("function"));
      rerender(<AgentRunTab info={MOCK_INFO} />);
      answer({ ok: true, status: 200, json: () => Promise.resolve({ kind: "call" }) });
      await new Promise((r) => setTimeout(r, 30));
      expect(ends).toEqual([]);
    } finally { window.removeEventListener("pat:run-end", onEnd); }
  });
  it("with Claude on, the text goes to /api/chat as typed", async () => {
    routes["/api/chat"] = () => json({ reply: "Which Company?", tools: [] });
    render(<AgentRunTab info={{ ...REAL_INFO, chatAgent: { live: true, model: "claude-x" } }} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "book me a hotel" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("Which Company?"));
    expect(JSON.parse(called("/api/chat")[0][1].body)).toMatchObject({ text: "book me a hotel" });
  });
});

  it("selecting Mock while discovery is in flight cannot continue into authorization", async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    routes["/api/state"] = () => json({ seq: 0, signedIn: false, steps: [], hops: [] });
    routes["/api/discover"] = () => held.then(() => json({ ok: true }));
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in" });
    const modePermission = createModePermission();
    modePermission.confirm("real");
    const { rerender } = render(<AgentRunTab realSelected modePermission={modePermission} info={REAL_INFO} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(called("/api/discover")).toHaveLength(1));
    await act(async () => {
      rerender(<AgentRunTab modePermission={modePermission} info={MOCK_INFO} />);
      modePermission.revoke(); // App revokes synchronously before its mode request and React's next render.
      release();
      await held;
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(called("/api/authorize")).toHaveLength(0);
    expect(screen.queryByTestId("signin-go")).toBeNull();
  });

  it("a Real → Mock → Real round-trip cannot revive a held discovery", async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    routes["/api/state"] = () => json({ seq: 0, signedIn: false, steps: [], hops: [] });
    routes["/api/discover"] = () => held.then(() => json({ ok: true }));
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in" });
    const modePermission = createModePermission();
    modePermission.confirm("real");
    const { rerender } = render(<AgentRunTab realSelected modePermission={modePermission} info={REAL_INFO} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(called("/api/discover")).toHaveLength(1));
    modePermission.revoke();
    rerender(<AgentRunTab modePermission={modePermission} info={MOCK_INFO} />);
    modePermission.confirm("mock");
    modePermission.revoke();
    modePermission.confirm("real"); // same label, a new permission epoch
    rerender(<AgentRunTab realSelected modePermission={modePermission} info={REAL_INFO} />);
    await act(async () => { release(); await held; await new Promise((r) => setTimeout(r, 20)); });
    expect(called("/api/authorize")).toHaveLength(0);
    expect(screen.queryByTestId("signin-go")).toBeNull();
  });

describe("mode switch", () => {
  beforeEach(() => { vi.stubEnv("VITE_START_VIEW", ""); window.history.replaceState(null, "", "/#run"); });
  it("switching Mock to Real clears the example run, so Real never shows invented values", async () => {
    const { rerender } = render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    rerender(<AgentRunTab info={REAL_INFO} />);
    await waitFor(() => expect(screen.getByText("No trace entries yet. The run’s own requests and responses appear here.")).toBeInTheDocument());
    expect(screen.queryByTestId("turn-answer-text")).toBeNull();
    expect(screen.getByRole("button", { name: "What trips do I have coming up?" })).not.toHaveAttribute("aria-pressed", "true"); // what was tried belongs to the other mode
  });
});

describe("Conversation retained between Console and Details", () => {
  beforeEach(() => { vi.stubEnv("VITE_START_VIEW", ""); window.history.replaceState(null, "", "/#run"); });
  it("a Mock reload restores shown text and rebuilds the last run once, in place; storage holds no hops or JWT", async () => {
    const { unmount } = render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    const raw = sessionStorage.getItem(labKey("chat", "/poppy-demo/"));
    expect(raw).not.toMatch(/"steps"|"hops"|eyJ/);
    unmount();
    globalThis.fetch.mockClear(); // a new page measures its own network; nothing from the unmounted page counts here
    render(<AgentRunTab info={MOCK_INFO} />);
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    expect(screen.getAllByTestId("turn")).toHaveLength(1);
    expect(called("/api/sample", "GET")).toHaveLength(1); // only the in-place rebuild
  });

  it("keeps the restored conversation while the initial mode is unknown, then rebuilds exactly one confirmed Mock run", async () => {
    const { unmount } = render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    unmount();
    globalThis.fetch.mockClear();
    const { rerender } = render(<AgentRunTab info={undefined} />);
    expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(/Example run, invented values/);
    expect(called("/api/sample", "GET")).toHaveLength(0);
    rerender(<AgentRunTab info={MOCK_INFO} />);
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    expect(screen.getAllByTestId("turn")).toHaveLength(1);
    expect(called("/api/sample", "GET")).toHaveLength(1);
  });

  it("a deferred Mock rebuild abandoned by Reset neither ends itself nor interrupts the replacement run", async () => {
    const { unmount } = render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    unmount();
    globalThis.fetch.mockClear();
    let releaseOld;
    let releaseNew;
    let reads = 0;
    routes["/api/sample"] = () => new Promise((resolve) => { if (++reads === 1) releaseOld = () => resolve(json({ hops: RUN })); else releaseNew = () => resolve(json({ hops: RUN })); });
    const events = [];
    const listen = (event) => events.push([event.type, event.detail?.ok]);
    window.addEventListener("pat:run-start", listen);
    window.addEventListener("pat:run-end", listen);
    try {
      const { rerender } = render(<AgentRunTab info={undefined} />);
      expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(/Example run, invented values/);
      rerender(<AgentRunTab info={MOCK_INFO} />);
      await waitFor(() => expect(called("/api/sample", "GET")).toHaveLength(1));
      act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
      await waitFor(() => expect(screen.queryAllByTestId("turn")).toHaveLength(0));
      fireEvent.click(screen.getByTestId("console-prompt-trips"));
      await waitFor(() => expect(called("/api/sample", "GET")).toHaveLength(2));
      await act(async () => { releaseOld(); await new Promise((r) => setTimeout(r, 20)); });
      expect(events).toEqual([["pat:run-start", undefined]]); // no false run-end from the abandoned rebuild
      expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
      await act(async () => { releaseNew(); });
      await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
      expect(events).toEqual([["pat:run-start", undefined], ["pat:run-end", true]]);
    } finally {
      window.removeEventListener("pat:run-start", listen);
      window.removeEventListener("pat:run-end", listen);
    }
  });

  it("remembers the Details agent width and Sequence Fit under Poppy's own lab id", async () => {
    saveChat("/poppy-demo/", [{ you: "What does the Company know about me?", text: "The shown answer.", ucId: "me", outcome: "PERMIT" }]);
    window.history.replaceState(null, "", "/?details=1#run");
    const { unmount } = render(<AgentRunTab info={MOCK_INFO} />);
    await waitFor(() => expect(screen.getByTestId("agent-split")).toBeVisible());
    expect(screen.getByTestId("agent-split")).not.toHaveAttribute("hidden");
    fireEvent.keyDown(screen.getByTestId("agent-split"), { key: "ArrowLeft" });
    expect(localStorage.getItem(labKey("width", "/poppy-demo/"))).not.toBeNull();
    expect(localStorage.getItem(labKey("width", "/"))).toBeNull();
    await waitFor(() => expect(screen.getByTestId("seq-fit")).toBeVisible());
    fireEvent.click(screen.getByTestId("seq-fit"));
    await waitFor(() => expect(localStorage.getItem("cal.ev.seq.zoom2:/poppy-demo/")).toBe("fit"));
    expect(localStorage.getItem("cal.ev.seq.zoom2:/")).toBeNull();
    unmount();
    render(<AgentRunTab info={MOCK_INFO} />);
    await waitFor(() => expect(screen.getByTestId("seq-fit")).toHaveAttribute("aria-pressed", "true"));
  });

  it("Real restores all completed history without posting or rebuilding, and a reload never restores a working turn", async () => {
    saveChat("/poppy-demo/", [{ you: "What trips do I have coming up?", text: "The Company answered.", ucId: "trips", outcome: "PERMIT" }, { you: "working question", working: true, ucId: "trips" }, { you: "later question", text: "The latest answer.", ucId: "trips", outcome: "PERMIT" }]);
    const page = () => render(<AgentRunTab info={REAL_INFO} />);
    const first = page();
    await waitFor(() => expect(screen.getAllByTestId("turn-answer-text").some((el) => el.textContent === "The latest answer.")).toBe(true));
    expect(screen.getAllByTestId("turn-answer-text").map((el) => el.textContent).filter(Boolean)).toEqual(["The Company answered.", "The latest answer."]);
    expect(screen.getByText("working question", { selector: ".turn__said" })).toBeInTheDocument();
    expect(screen.queryByText("working question", { selector: ".turn--working .turn__said" })).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalledWith("/api/sample");
    expect(loadChat("/poppy-demo/").find((t) => t.you === "working question")).toEqual(expect.not.objectContaining({ working: true, text: expect.anything(), outcome: expect.anything() }));
    first.unmount();
    globalThis.fetch.mockClear();
    page(); // the confirmed mode must leave the same text-only history intact across a second reload, not just its first paint
    expect(screen.getAllByTestId("turn-answer-text").map((el) => el.textContent).filter(Boolean)).toEqual(["The Company answered.", "The latest answer."]);
    expect(called("/api/discover")).toHaveLength(0);
    expect(called("/api/authorize")).toHaveLength(0);
    expect(called("/api/call")).toHaveLength(0);
    expect(called("/api/sample", "GET")).toHaveLength(0);
  });

  it("a new Real question retains completed restored history after the empty idle inspection finishes", async () => {
    saveChat("/poppy-demo/", [{ you: "What trips do I have coming up?", text: "The earlier answer.", ucId: "trips", outcome: "PERMIT" }]);
    routes["/api/discover"] = () => json({ ok: true });
    routes["/api/authorize"] = () => json({ url: "https://pf.example/stub-sign-in", runGeneration: 41 });
    render(<AgentRunTab info={REAL_INFO} />);
    await waitFor(() => expect(called("/api/state", "GET")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("console-prompt-trips"));
    await screen.findByTestId("signin-go");
    expect(screen.getByText("The earlier answer.")).toBeInTheDocument();
    expect(screen.getAllByTestId("turn")).toHaveLength(2);
    expect(screen.getAllByText("What trips do I have coming up?", { selector: ".turn__said" })).toHaveLength(2);
    expect(loadChat("/poppy-demo/").filter((turn) => turn.text === "The earlier answer.")).toHaveLength(1);
  });

  it.each(["site", "full"])("guided Real without server defaults keeps the Company fields reachable in the %s view", async (view) => {
    window.history.replaceState(null, "", `/?${view}=1#run`);
    render(<AgentRunTab info={{ ...REAL_INFO, defaults: undefined }} />);
    expect(screen.getByTestId("agent-company")).toBeVisible();
    fireEvent.change(screen.getByTestId("agent-origin"), { target: { value: "https://company.example" } });
    fireEvent.change(screen.getByTestId("agent-issuer"), { target: { value: "https://pf.example:9031" } });
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(called("/api/discover")).toHaveLength(1));
  });

  it("Start over clears the stored conversation, so a reload starts empty", async () => {
    const { unmount } = render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByRole("button", { name: "What trips do I have coming up?" }));
    await waitFor(() => expect(screen.getByTestId("console-trace-7")).toBeInTheDocument());
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    await waitFor(() => expect(sessionStorage.getItem(labKey("chat", "/poppy-demo/"))).toBeNull());
    unmount();
    globalThis.fetch.mockClear();
    render(<AgentRunTab info={MOCK_INFO} />);
    expect(screen.queryAllByTestId("turn")).toHaveLength(0);
    expect(called("/api/sample", "GET")).toHaveLength(0);
  });
});

describe("agentAsk", () => {
  it("recognises only airline trips, bookings, flight status, seats and profile questions", () => {
    for (const t of ["What trips do I have coming up?", "show my bookings", "What is my flight status?", "Can you check my seat?", "What does the Company know about me?"]) expect(intentOf(t)).toBe("run");
    for (const t of ["book me a hotel", "where is my order?", "is my size in stock?", "", "hello"]) expect(intentOf(t)).toBeNull();
  });
  it("replies only with what the Company returned", () => {
    expect(replyOf(RUN[5])).toMatch(/user example-person, session sid-example, scopes accounts:read/);
    expect(replyOf({ response: { status: 401, body: {} } })).toMatch(/answered 401/);
    expect(stopOf(RUN)).toBeNull();
    expect(stopOf([{ ...RUN[4], verdict: "deny", label: "Refused." }])).toBe("Swap the code for a token refused. Refused.");
  });
  it("fills the visitor's words into the prompt hop and the answer into the reply hop", () => {
    const out = withWords(RUN, "hi", "there");
    expect(out[0].request.body.text).toBe("hi");
    expect(out[6].response.body.text).toBe("there");
    expect(RUN[0].request.body.text).toBe(""); // never mutates the server's hops
  });
});

describe("Start over clears the agent's conversation on the server (owner 2026-12-06)", () => {
  beforeEach(() => { window.history.replaceState(null, "", "/#run"); });
  for (const [name, info] of [["Mock", MOCK_INFO], ["Real", REAL_INFO], ["Real with a live Claude agent", { ...REAL_INFO, chatAgent: { live: true, model: "m" } }]]) {
    it(`${name}: Start over posts /api/chat/reset, so the next message starts a fresh conversation`, async () => {
      routes["/api/chat/reset"] = () => json({ ok: true });
      render(<AgentRunTab info={info} />);
      fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "what trips do I have coming up" } });
      fireEvent.click(screen.getByTestId("composer-send"));
      await waitFor(() => expect(screen.queryByTestId("turn-answer-text") || screen.queryByTestId("console-trace-1")).not.toBeNull());
      act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
      await waitFor(() => expect(called("/api/chat/reset")).toHaveLength(1));
    });
  }
  it("a reset the server refused is tried again before the next live-agent message; if it still fails, nothing is sent and the chat says why", async () => {
    const LIVE = { ...REAL_INFO, chatAgent: { live: true, model: "m" } };
    routes["/api/chat"] = () => json({ reply: "Hello.", tools: [], signInUrl: null, messages: [] });
    let resets = 0;
    routes["/api/chat/reset"] = () => { resets += 1; return resets === 1 ? json({ error: "upstream" }, 502) : json({ ok: true }); };
    render(<AgentRunTab info={LIVE} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "who am I" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(called("/api/chat")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("turn-answer-text") || screen.queryByTestId("console-trace-1")).not.toBeNull());
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    await waitFor(() => expect(resets).toBe(1));
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "who am I now" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(called("/api/chat")).toHaveLength(2));
    expect(resets).toBe(2); // tried again, and it went through, before the message
    const order = globalThis.fetch.mock.calls.map(([u]) => u).filter((u) => u === "/api/chat" || u === "/api/chat/reset");
    expect(order).toEqual(["/api/chat", "/api/chat/reset", "/api/chat/reset", "/api/chat"]);
  });
  it("when the server never clears the conversation, the next live-agent message is not sent", async () => {
    const LIVE = { ...REAL_INFO, chatAgent: { live: true, model: "m" } };
    routes["/api/chat"] = () => json({ reply: "Hello.", tools: [], signInUrl: null, messages: [] });
    routes["/api/chat/reset"] = () => json({ error: "upstream" }, 502);
    render(<AgentRunTab info={LIVE} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "who am I" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(called("/api/chat")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("turn-answer-text") || screen.queryByTestId("console-trace-1")).not.toBeNull());
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "who am I now" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent(/could not start a fresh conversation/i));
    expect(called("/api/chat")).toHaveLength(1);
  });
  // The reviewer’s proposed failed-reset overlap (failed Reset → retry in flight → second Reset)
  // was replayed against 53de9fd and remained fail-closed: the second clear advances generation,
  // drops the older message, and leaves its unresolved reset unresolved. That non-regression test
  // is deliberately not retained; the existing failure/retry cases above cover the observed path.

  it("a typed send already queued in this React batch cannot bypass a pending workspace Reset", async () => {
    render(<AgentRunTab info={MOCK_INFO} />);
    const input = await screen.findByTestId("composer-input");
    fireEvent.change(input, { target: { value: "What trips do I have coming up?" } });
    const pending = new Promise(() => {});
    act(() => {
      window.dispatchEvent(new CustomEvent("poppy:workspace-reset", { detail: pending }));
      fireEvent.submit(screen.getByTestId("composer-send").closest("form"));
    });
    expect(called("/api/sample", "GET")).toHaveLength(0);
    expect(screen.queryAllByTestId("turn")).toHaveLength(0);
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
  });

  it("a live agent's reply still in flight never lands after Start over (guard: the page's generation check)", async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    routes["/api/chat/reset"] = () => json({ ok: true });
    routes["/api/chat"] = () => held.then(() => json({ reply: "Late answer.", tools: [], signInUrl: null, messages: [] }));
    render(<AgentRunTab info={{ ...REAL_INFO, chatAgent: { live: true, model: "m" } }} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "who am I" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(called("/api/chat")).toHaveLength(1));
    act(() => { window.dispatchEvent(new CustomEvent("lab:top-menu-reset")); });
    await act(async () => { release(); await held; await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByText("Late answer.")).toBeNull();
    expect(screen.queryByTestId("turn-answer-text")).toBeNull();
  });
});

describe("Remembered per lab", () => {
  beforeEach(() => { vi.stubEnv("VITE_START_VIEW", "details"); });
  it("keys what the visitor chose by this lab's id, poppy-demo, even when the page is served at the origin root", () => {
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    render(<AgentRunTab info={MOCK_INFO} />);
    fireEvent.click(screen.getByTestId("steps-switch"));
    expect(localStorage.getItem("agent-run.steps:/poppy-demo/")).not.toBeNull();
    expect(localStorage.getItem("agent-run.steps:/")).toBeNull();
    localStorage.clear();
  });
});
