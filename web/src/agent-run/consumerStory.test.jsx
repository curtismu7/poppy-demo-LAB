// Auto Story through ConsumerViews' `story` prop (spec docs/specs/2026-12-07-auto-story.md, A4): the control is top-menu T2, the walk starts on the
// site, moves to details after the first answer, points at the evidence rows, ends back on the site, and Exit returns to the starting view. One run.
// Needs shared/story vendored beside agent-run (web/src/story/).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import AgentColumn from "./AgentColumn";
import ConsumerViews from "./ConsumerViews";
import ConsoleViews from "./ConsoleViews";

const LAB = "/story-lab/";
const prompts = [{ id: "a", text: "show my upcoming trips", outcome: "allowed" }];
const site = { story: { header: "PingAir: an assistant that books trips", lead: "Ask once and see which systems decide." }, hero: { title: "PingAir", blurb: "Fly." }, cards: [] };
const HOPS = [
  { n: 1, kind: "token-exchange", from: "bff", to: "idp", verdict: "ok", title: "Exchange", fact: "scope narrowed" },
  { n: 2, kind: "gateway-check", from: "bff", to: "gateway", verdict: "ok", title: "Gateway", decision: { outcome: "PERMIT", by: "gateway policy" } },
];
const agent = { name: "PingAir assistant", initials: "PA" };

function ConsoleStoryLab({ onRun }) {
  const [hops, setHops] = useState([]);
  const [busy, setBusy] = useState(false);
  const ask = (text) => { onRun(text); setBusy(true); setTimeout(() => { setHops(HOPS); setBusy(false); }, 20); };
  const story = { runHops: () => hops, held: false, answerHold: () => {}, mode: "mock", modeKnown: true, overrides: null };
  const agentEl = <AgentColumn agent={agent} turns={[]} composer={{ kind: "chat", onSubmit: ask }} />;
  return <ConsoleViews labId={LAB} prompts={prompts} busy={busy} onAsk={ask} agent={agentEl}
    shellBar={{ brand: { mark: "PA", name: "PingAir" }, theme: { value: "light", onChange() {} }, mode: { value: "mock", onChange() {} } }}
    layoutProps={{ labId: LAB, onStartOver() {}, evidence: <aside data-testid="evidence">{hops.map((h) => <button key={h.n} data-hop-index={h.n}>{h.title}</button>)}</aside> }}
    details={(slot) => <main data-testid="details-page">{slot}</main>}
    run={{ hops, shown: hops, live: { shown: hops, done: true, playing: false }, JsonView: ({ value }) => <pre>{JSON.stringify(value)}</pre>, mode: "mock" }}
    classic={{ site, prompts, story }} />;
}

function StoryLab({ onRun, story = true, storyMode = "mock" }) {
  const [turns, setTurns] = useState([]);
  const [busy, setBusy] = useState(false);
  const [hops, setHops] = useState([]);
  const ask = (text) => {
    onRun(text); setBusy(true);
    setTimeout(() => { setTurns((x) => [...x, { id: x.length + 1, you: text, text: `Your next trip is to Denver. It leaves at nine.`, outcome: "PERMIT", steps: HOPS }]); setHops(HOPS); setBusy(false); }, 20);
  };
  const agentEl = <AgentColumn agent={agent} turns={turns} composer={{ kind: "chat", onSubmit: ask }} />;
  const evidence = <aside data-testid="evidence">{hops.map((h) => <button type="button" key={h.n} data-hop-index={h.n}>{h.title}</button>)}</aside>;
  return (
    <ConsumerViews labId={LAB} site={site} user="alex" prompts={prompts} busy={busy} onAsk={ask} agent={agentEl}
      shellBar={{ brand: { mark: "PA", name: "PingAir" }, theme: { value: "light", onChange() {} }, mode: { value: "mock", onChange() {} } }}
      layoutProps={{ labId: LAB, onStartOver: () => setTurns([]), evidence }}
      details={(slot) => <main data-testid="details-page"><h1>Details</h1>{slot}</main>}
      story={story ? { runHops: () => hops, held: false, answerHold: () => {}, mode: storyMode, modeKnown: true, overrides: null } : null} />
  );
}

const rects = Element.prototype.getClientRects;
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", LAB);
  vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  // jsdom lays nothing out: an element counts as on screen unless it sits under [hidden]
  Element.prototype.getClientRects = function getClientRects() { return this.closest("[hidden]") ? [] : [{ x: 0, y: 0, width: 10, height: 10 }]; };
});
afterEach(() => {
  Element.prototype.getClientRects = rects;
  cleanup(); vi.restoreAllMocks();
  document.getElementById("story-style")?.remove();
  document.querySelectorAll(".story-hl,.story-bub,.story-slide,.story-rail,.story-proof").forEach((e) => e.remove());
});

// the key of the step on screen; a step the engine is still waiting on (its run) does not count as shown
const key = () => { const bar = screen.getByTestId("story-bar"); return bar.getAttribute("data-status") === "showing" ? bar.getAttribute("data-step-key") : `waiting:${bar.getAttribute("data-step-key")}`; };
const next = async (want) => { await act(async () => { fireEvent.click(screen.getByTestId("story-next")); }); await waitFor(() => expect(key()).toBe(want), { timeout: 3000 }); };

test("without the story prop there is no Story control", () => {
  render(<StoryLab onRun={() => {}} story={false} />);
  expect(screen.queryByTestId("story-toggle")).toBeNull();
});

test("Story from T2: consumer view first, details for the hops, back on the site, one run, and Exit restores the starting view", async () => {
  const run = vi.fn();
  render(<StoryLab onRun={run} />);
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  expect(document.querySelector(".story-slide .header")).toHaveTextContent("PingAir: an assistant that books trips");
  await next("opening");
  await next("assistant");
  expect(screen.getByTestId("site")).toBeInTheDocument();
  await next("ask-1");
  expect(screen.getByTestId("composer-input")).toHaveValue("show my upcoming trips");
  await act(async () => { fireEvent.click(screen.getByTestId("story-next")); });
  await act(async () => { fireEvent.click(screen.getByTestId("composer-send")); });   // the viewer presses Send
  await waitFor(() => expect(key()).toBe("answer-1"), { timeout: 3000 });
  expect(run).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("story-warn")).toBeNull();   // {answer} was read from the page (a missing value would warn)
  await next("details-1");
  await next("hop-token-exchange-1");
  expect(screen.getByTestId("details-page")).toBeInTheDocument();
  await next("hop-gateway-check-1");
  await next("verdict-1");
  await next("close");
  expect(screen.getByTestId("site")).toBeInTheDocument();
  // move to details by hand, then Exit: back to where the visitor started, and nothing ran again
  await act(async () => { fireEvent.click(screen.getByTestId("extra-view-switch")); });
  expect(screen.getByTestId("details-page")).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByTestId("story-exit")); });
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("site")).toBeInTheDocument();
  expect(screen.getByTestId("story-toggle-demo")).toHaveAttribute("aria-pressed", "true");
  expect(run).toHaveBeenCalledTimes(1);
});

test("a corner panel the visitor closed is opened again for the question, nothing is sent", async () => {
  const run = vi.fn();
  render(<StoryLab onRun={run} />);
  await act(async () => { fireEvent.click(screen.getByTestId("site-close")); });
  expect(screen.getByTestId("site-panel")).not.toBeVisible();
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await next("opening");
  await next("assistant");
  await next("ask-1");
  expect(screen.getByTestId("site-panel")).toBeVisible();
  expect(screen.getByTestId("composer-input")).toHaveValue("show my upcoming trips");
  expect(run).not.toHaveBeenCalled();
});

test("Exit before navigating returns to Console, not Classic", async () => {
  render(<ConsoleStoryLab onRun={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await act(async () => { fireEvent.click(screen.getByTestId("story-exit")); });
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("console-view")).toBeInTheDocument();
  expect(screen.queryByTestId("site")).toBeNull();
});

test("Console Story enters Classic for its first prompt and reopens the assistant the visitor closed", async () => {
  const run = vi.fn();
  render(<ConsoleStoryLab onRun={run} />);
  expect(screen.getByTestId("console-view")).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await next("opening");
  await next("assistant");
  expect(screen.getByTestId("site")).toBeInTheDocument();
  expect(screen.queryByTestId("console-view")).toBeNull();
  fireEvent.click(screen.getByTestId("story-exit"));
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("story-toggle-demo")).toHaveAttribute("aria-pressed", "true");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Classic view" })); });
  fireEvent.click(screen.getByTestId("site-close"));
  expect(screen.getByTestId("site-panel")).not.toBeVisible();
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await next("opening");
  await next("assistant");
  await next("ask-1");
  expect(screen.getByTestId("site-panel")).toBeVisible();
  expect(screen.getByTestId("composer-input")).toHaveValue("show my upcoming trips");
  expect(run).not.toHaveBeenCalled();
});

test("Console Story keeps one enabled controller through views and Exit preserves the visitor's Classic view without a run", async () => {
  const run = vi.fn();
  render(<ConsoleStoryLab onRun={run} />);
  expect(screen.getByTestId("console-view")).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  expect(screen.getAllByTestId("story-bar")).toHaveLength(1);
  await next("opening");
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  expect(screen.getByTestId("details-page")).toBeInTheDocument();
  expect(screen.getAllByTestId("story-bar")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
  expect(screen.getByTestId("site")).toBeInTheDocument();
  expect(screen.getAllByTestId("story-bar")).toHaveLength(1);
  await act(async () => { fireEvent.click(screen.getByTestId("story-exit")); });
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("site")).toBeInTheDocument();
  expect(screen.getByTestId("story-toggle-demo")).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Console view" }));
  expect(screen.getByTestId("console-view")).toBeInTheDocument();
  expect(run).not.toHaveBeenCalled();
});

test("Console Story Exit preserves a Classic inner view the visitor changed after entering it, both ways, with no run", async () => {
  for (const destination of ["full", "site"]) {
    cleanup(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", LAB);
    const run = vi.fn();
    render(<ConsoleStoryLab onRun={run} />);
    fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
    fireEvent.click(screen.getByTestId("site-expand")); // choose a non-default starting layout before this Story
    await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
    await waitFor(() => expect(key()).toBe("simulated"));
    await next("opening");
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
    if (destination === "site") fireEvent.click(screen.getByTestId("ca-back-to-site"));
    expect(screen.getByTestId(destination === "full" ? "ca-back-to-site" : "site")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("story-exit"));
    await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
    expect(screen.getByTestId(destination === "full" ? "ca-back-to-site" : "site")).toBeInTheDocument();
    expect(run).not.toHaveBeenCalled();
  }
});

test("an earlier Story's manual choice never overrides a later Story's exact starting Classic layout", async () => {
  const run = vi.fn();
  render(<ConsoleStoryLab onRun={run} />);
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await next("opening");
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
  fireEvent.click(screen.getByTestId("story-exit"));
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  fireEvent.click(screen.getByTestId("site-expand"));
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  fireEvent.click(screen.getByTestId("story-exit"));
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("ca-back-to-site")).toBeInTheDocument();
  expect(run).not.toHaveBeenCalled();
});

test("pre-Story choices cannot leak into Exit before its controller has loaded", async () => {
  render(<ConsoleStoryLab onRun={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
  fireEvent.click(screen.getByTestId("site-expand"));
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  // The explicit Demo control is also the engine's Exit subscription. Do it before lazy imports publish the Story bar.
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-demo")); });
  expect(screen.getByTestId("details-page")).toBeInTheDocument();
  expect(screen.queryByTestId("story-bar")).toBeNull();
});

test("Classic inner navigation while Story loads never becomes an unpreferred Exit view", async () => {
  render(<ConsoleStoryLab onRun={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
  // No await: mouseup, the next request and Site/Full all happen before the lazy controller can publish `auto.story`.
  act(() => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  fireEvent.click(screen.getByTestId("site-expand"));
  await waitFor(() => expect(screen.getByTestId("story-exit")).toBeInTheDocument());
  fireEvent.click(screen.getByTestId("story-exit"));
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("ca-back-to-site")).toBeInTheDocument(); // deliberate post-request choice wins
});

test("/api/info failed: story.mode is null and the ShellBar still says mock, so Story does not start (never the bar's mode)", async () => {
  render(<StoryLab onRun={() => {}} storyMode={null} />);
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  expect(screen.queryByTestId("story-bar")).toBeNull();
});
