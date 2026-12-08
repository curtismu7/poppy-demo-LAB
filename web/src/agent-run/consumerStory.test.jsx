// Auto Story through ConsumerViews' `story` prop (spec docs/specs/2026-12-07-auto-story.md, A4): the control is top-menu T2, the walk starts on the
// site, moves to details after the first answer, points at the evidence rows, ends back on the site, and Exit returns to the starting view. One run.
// Needs shared/story vendored beside agent-run (web/src/story/).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import AgentColumn from "./AgentColumn";
import ConsumerViews from "./ConsumerViews";
import ConsoleViews from "./ConsoleViews";
import { storyKey } from "../story/StoryToggle.jsx";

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
  const [view, setView] = useState("demo");
  // Match Poppy's outer owner: the shared ConsumerViews controller publishes Demo on Exit or when
  // unloaded before its lazy controller loads. The persisted choice is read by App's useStoryView on
  // a fresh page; this mounted boundary changes only for that event, never another view's snapshot.
  useEffect(() => {
    const changed = (event) => setView(event.detail?.on ? "story" : "demo");
    window.addEventListener("story:view", changed);
    return () => window.removeEventListener("story:view", changed);
  }, []);
  const choose = (next) => {
    setView(next); // an explicit outer choice does not wait for lazy Story imports
    localStorage.setItem(storyKey(LAB), next);
    window.dispatchEvent(new CustomEvent("story:view", { detail: { on: next === "story" } }));
  };
  const ask = (text) => { onRun(text); setBusy(true); setTimeout(() => { setHops(HOPS); setBusy(false); }, 20); };
  const story = { runHops: () => hops, held: false, answerHold: () => {}, mode: "mock", modeKnown: true, overrides: null };
  const agentEl = <AgentColumn agent={agent} turns={[]} composer={{ kind: "chat", onSubmit: ask }} />;
  const shellBar = { brand: { mark: "PA", name: "PingAir" }, theme: { value: "light", onChange() {} }, mode: { value: "mock", onChange() {} }, demoStory: { value: view, onChange: choose } };
  const layoutProps = { labId: LAB, onStartOver() {}, evidence: <aside data-testid="evidence">{hops.map((h) => <button key={h.n} data-hop-index={h.n}>{h.title}</button>)}</aside> };
  const details = (slot) => <main data-testid="details-page">{slot}</main>;
  if (view === "story") return <ConsumerViews labId={LAB} site={site} prompts={prompts} busy={busy} onAsk={ask} agent={agentEl}
    shellBar={shellBar} layoutProps={layoutProps} details={details} story={story} />;
  return <ConsoleViews labId={LAB} prompts={prompts} busy={busy} onAsk={ask} agent={agentEl}
    shellBar={shellBar} layoutProps={layoutProps} details={details}
    run={{ hops, shown: hops, live: { shown: hops, done: true, playing: false }, JsonView: ({ value }) => <pre>{JSON.stringify(value)}</pre>, mode: "mock" }} />;
}

// The other host keeps ConsumerViews mounted, as in a consumer-first lab. Site/Full and the return
// view are ConsumerViews' business; ConsoleStoryLab above covers Poppy's separate Console boundary.
function ConsumerStoryLab({ onRun }) {
  const [hops, setHops] = useState([]);
  const [busy, setBusy] = useState(false);
  const ask = (text) => { onRun(text); setBusy(true); setTimeout(() => { setHops(HOPS); setBusy(false); }, 20); };
  const story = { runHops: () => hops, held: false, answerHold: () => {}, mode: "mock", modeKnown: true, overrides: null };
  const agentEl = <AgentColumn agent={agent} turns={[]} composer={{ kind: "chat", onSubmit: ask }} />;
  return <ConsumerViews labId={LAB} site={site} prompts={prompts} busy={busy} onAsk={ask} agent={agentEl}
    shellBar={{ brand: { mark: "PA", name: "PingAir" }, theme: { value: "light", onChange() {} }, mode: { value: "mock", onChange() {} } }}
    layoutProps={{ labId: LAB, onStartOver() {}, evidence: <aside data-testid="evidence">{hops.map((h) => <button key={h.n} data-hop-index={h.n}>{h.title}</button>)}</aside> }}
    details={(slot) => <main data-testid="details-page">{slot}</main>} story={story} />;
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

test("Exit before navigating returns to the Details view where Story began", async () => {
  render(<ConsoleStoryLab onRun={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  expect(screen.getByTestId("story-toggle-story")).toBeInTheDocument();
  expect(screen.queryByTestId("console-view")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await act(async () => { fireEvent.click(screen.getByTestId("story-exit")); });
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("details-page")).toBeInTheDocument();
  expect(screen.queryByTestId("site")).toBeNull();
});

test("Details Story enters ConsumerViews and reopens the assistant the visitor closed; Exit restores Details", async () => {
  const run = vi.fn();
  render(<ConsoleStoryLab onRun={run} />);
  expect(screen.getByTestId("console-view")).toBeInTheDocument();
  expect(screen.queryByTestId("story-toggle-story")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await next("opening");
  await next("assistant");
  expect(screen.getByTestId("site")).toBeInTheDocument();
  expect(screen.queryByTestId("console-view")).toBeNull();
  fireEvent.click(screen.getByTestId("story-exit"));
  await waitFor(() => expect(screen.getByTestId("details-page")).toBeInTheDocument());
  expect(screen.queryByTestId("console-view")).toBeNull();
  expect(screen.getByTestId("story-toggle-demo")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: "Classic view" })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await next("opening");
  await next("assistant");
  fireEvent.click(screen.getByTestId("site-close"));
  expect(screen.getByTestId("site-panel")).not.toBeVisible();
  await next("ask-1");
  expect(screen.getByTestId("site-panel")).toBeVisible();
  expect(screen.getByTestId("composer-input")).toHaveValue("show my upcoming trips");
  expect(run).not.toHaveBeenCalled();
});

test("ConsumerViews Story keeps one enabled controller through views and Exit preserves the visitor's consumer view without a run", async () => {
  const run = vi.fn();
  render(<ConsumerStoryLab onRun={run} />);
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  expect(screen.getAllByTestId("story-bar")).toHaveLength(1);
  await next("opening");
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  expect(screen.getByTestId("details-page")).toBeInTheDocument();
  expect(screen.getAllByTestId("story-bar")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Consumer view" }));
  expect(screen.getByTestId("site")).toBeInTheDocument();
  expect(screen.getAllByTestId("story-bar")).toHaveLength(1);
  await act(async () => { fireEvent.click(screen.getByTestId("story-exit")); });
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("site")).toBeInTheDocument();
  expect(screen.getByTestId("story-toggle-demo")).toHaveAttribute("aria-pressed", "true");
  expect(run).not.toHaveBeenCalled();
});

test("ConsumerViews Story Exit returns to the consumer layout where that Story began, without a run", async () => {
  for (const destination of ["full", "site"]) {
    cleanup(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", LAB);
    const run = vi.fn();
    render(<ConsumerStoryLab onRun={run} />);
    if (destination === "full") fireEvent.click(screen.getByTestId("site-expand")); // choose the layout where this Story begins
    expect(screen.getByTestId(destination === "full" ? "ca-back-to-site" : "site")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
    await waitFor(() => expect(key()).toBe("simulated"));
    await next("opening");
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    fireEvent.click(screen.getByRole("button", { name: "Consumer view" }));
    expect(screen.getByTestId(destination === "full" ? "ca-back-to-site" : "site")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("story-exit"));
    await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
    expect(screen.getByTestId(destination === "full" ? "ca-back-to-site" : "site")).toBeInTheDocument();
    expect(run).not.toHaveBeenCalled();
  }
});

test("an earlier Story's manual choice never overrides a later Story's exact starting consumer layout", async () => {
  const run = vi.fn();
  render(<ConsumerStoryLab onRun={run} />);
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await waitFor(() => expect(key()).toBe("simulated"));
  await next("opening");
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  fireEvent.click(screen.getByRole("button", { name: "Consumer view" }));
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

test("pre-Story Console choices cannot leak into the outer boundary before its controller has loaded", async () => {
  render(<ConsoleStoryLab onRun={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Show details" }));
  expect(screen.getByTestId("details-page")).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-demo")); });
  await waitFor(() => expect(document.querySelector(".ca-view")?.dataset.caView).toBe("details"));
  expect(screen.getByTestId("details-page")).toBeInTheDocument(); // Console's Details choice survives the boundary
  expect(screen.getByTestId("story-toggle-demo")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByTestId("story-bar")).toBeNull();
  expect(screen.queryByTestId("site")).toBeNull();
});

test("consumer inner navigation while Story loads is a deliberate current view, not a Console destination", async () => {
  render(<ConsumerStoryLab onRun={vi.fn()} />);
  act(() => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  fireEvent.click(screen.getByTestId("site-expand"));
  await waitFor(() => expect(screen.getByTestId("story-exit")).toBeInTheDocument());
  fireEvent.click(screen.getByTestId("story-exit"));
  await waitFor(() => expect(screen.queryByTestId("story-bar")).toBeNull());
  expect(screen.getByTestId("ca-back-to-site")).toBeInTheDocument();
});

test("/api/info failed: story.mode is null and the ShellBar still says mock, so Story does not start (never the bar's mode)", async () => {
  render(<StoryLab onRun={() => {}} storyMode={null} />);
  await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); });
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  expect(screen.queryByTestId("story-bar")).toBeNull();
});
