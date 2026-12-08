// Console first (criterion 29, docs/specs/2026-12-07-console-first-standard.md), written before ConsoleViews.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import ConsoleViews, { nextConsoleStep, startConsoleViewOf } from "./ConsoleViews";
import ConsumerViews, { AgentSlot } from "./ConsumerViews";
import AgentColumn from "./AgentColumn";
import AgentRunLayout from "./AgentRunLayout";import { startViewOf } from "./useStartView";
import { fitConsoleRoutes, topologyForConsole, ConsoleRouteFit } from "./TopologyView";
import { tokensOf } from "./tokenChain";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const rf = vi.hoisted(() => ({ fitView: vi.fn(() => Promise.resolve(true)), setViewport: vi.fn(() => Promise.resolve(true)), getViewport: () => ({ x: 0, y: 0, zoom: 1 }), getNodes: () => [], remeasure: vi.fn() }));
const media = vi.hoisted(() => ({ compact: false, reduced: true }));

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal();
  const React = await import("react");
  const provider = ({ children }) => <div>{children}</div>;
  return {
    Background: () => null, BackgroundVariant: { Dots: "dots" }, Controls: () => null, getViewportForBounds: actual.getViewportForBounds,
    Handle: () => null, MarkerType: { ArrowClosed: "arrow" }, Panel: ({ children }) => <div>{children}</div>, Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
    ReactFlow: ({ nodes = [], edges = [], nodeTypes, children }) => <div data-testid="console-topology-mock"><div><svg>{children}</svg></div><span data-testid="console-nodes">{nodes.map((n) => `${n.id}:${n.position.x},${n.position.y}:${n.data?.state || "seen"}:${n.data?.refused ? "refused" : ""}`).join(",")}</span><span data-testid="console-edges">{edges.map((e) => e.id).join(",")}</span>{nodes.map((n) => { const Node = nodeTypes[n.type]; return <div key={n.id}><Node data={n.data} /></div>; })}</div>,
    ReactFlowProvider: provider, useNodesInitialized: () => true, useNodesState: (initial) => [initial, vi.fn(), vi.fn()], useReactFlow: () => rf, useUpdateNodeInternals: () => rf.remeasure,
  };
});
vi.mock("../diagram-kit/DiagramKit.jsx", () => ({
  ArrowNoLabel: () => null, EdgeLabels: () => null, FitOpen: ({ fitView }) => <button type="button" data-testid="passport-close-fit" onClick={() => fitView({ padding: 0.12, maxZoom: 1 })}>Close passport fit</button>,
  Passport: ({ p }) => <pre data-testid="node-passport">{JSON.stringify(p)}</pre>, PassportActions: { Provider: ({ children }) => children },
}));
vi.mock("../diagram-kit/diagramKit.js", async (importOriginal) => ({ ...await importOriginal(), DETOUR_SAG: 44, sidePoint: () => ({ x: 0, y: 0 }) }));
vi.mock("./FlowView", () => ({ useContainerFit: () => ({ current: null }) }));
vi.mock("./FlowControls", () => ({ useMediaQuery: (query) => query.includes("max-width") ? media.compact : media.reduced }));

const b64 = (value) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const TOKEN = [b64({ alg: "HS256", typ: "JWT" }), b64({ iss: "https://mock.example", aud: "orders", sub: "casey" }), "made-up-signature"].join(".");
const hops = [
  { n: 1, kind: "prompt", from: "browser", to: "agent", verdict: "ok", title: "Ask the agent", mock: true, request: { body: { text: "Where is my order?" } }, response: { body: { text: "Read the Company." } } },
  { n: 2, kind: "sign-in", from: "agent", to: "idp", verdict: "deny", title: "Sign-in refused", mock: true, label: "The test policy requires a different identity.", decision: { by: "Order access policy", reasons: ["The supplied sign-in request is outside the allowed audience."] }, request: { body: { access_token: TOKEN } }, response: { status: 403, body: { error: "access_denied", reason: "Order access policy: audience not allowed" } } },
];
const prompts = [
  { id: "order", text: "Where is my order?", category: "Your order" },
  { id: "unknown", text: "A very unusual request with enough words to wrap on a small screen without leaving the panel", category: "Your order" },
  { id: "refused", text: "Try the refusal", category: "Stopping cases", outcome: "DENY" },
];
const classicPrompts = prompts.map(({ id, text }) => ({ id, text }));
const classicSite = { nav: [], hero: { title: "Classic", blurb: "The preserved site." }, cards: [] };
const Json = ({ value, label }) => <pre aria-label={label}>{JSON.stringify(value)}</pre>;
function Agent({ turns, surface = "" }) {
  // The real AgentColumn is tested elsewhere. This stable sentinel proves ConsoleViews never moves it between React trees.
  return <section className={surface} data-testid="one-agent"><input aria-label="Persistent draft" defaultValue="" /><ol>{turns.map((t) => <li key={t.id}>{t.you}: {t.text}</li>)}</ol></section>;
}
const turns = [{ id: "one", you: "Where is my order?", text: "A long answer. ".repeat(30) }];
function fixture(overrides = {}) {
  const onAsk = vi.fn();
  const stepForward = vi.fn();
  const onSelect = vi.fn();
  const props = {
    labId: "/console-test/", prompts, busy: false, onAsk,
    agent: <Agent turns={turns} />, shellBar: { brand: { mark: "CT", name: "Console test" } },
    layoutProps: { onStartOver: vi.fn(), evidence: <aside data-testid="details-evidence">Evidence</aside> }, details: (slot) => <main data-testid="unchanged-details">Unchanged details{slot}</main>,
    classic: { site: classicSite, prompts: classicPrompts },
    run: { ...fixtureRun(), onSelect },
    ...overrides,
  };
  return { ...props, onAsk, stepForward, onSelect, result: render(<ConsoleViews {...props} />) };
}
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); media.compact = false; media.reduced = true;
  rf.fitView.mockClear(); rf.setViewport.mockClear(); rf.remeasure.mockClear(); rf.getNodes = () => [];
  window.history.replaceState(null, "", "/console-test/");
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("29.1-29.3: one persistent agent, Console default, one shell", () => {
  test("Console opens first, query overrides it, and the last view is remembered per lab", () => {
    expect(startConsoleViewOf("/console-test/", undefined, "")).toBe("console");
    expect(startConsoleViewOf("/console-test/", undefined, "?details=1")).toBe("details");
    expect(startConsoleViewOf("/console-test/", undefined, "?classic=1")).toBe("classic");
    sessionStorage.setItem("agentRun.console:/console-test/", "details");
    expect(startConsoleViewOf("/other-lab/", undefined, "")).toBe("console");
    expect(startConsoleViewOf("/console-test/", undefined, "")).toBe("details");
    // The Classic hook keeps its original default and compatibility checks.
    expect(startViewOf("/console-test/", "site")).toBe("site");
  });

  test("Show details, back and Classic preserve the exact agent node and its draft without sending", () => {
    const f = fixture();
    const draft = screen.getByLabelText("Persistent draft");
    fireEvent.change(draft, { target: { value: "keep this unfinished draft" } });
    expect(document.querySelector('[data-testid="shell-bar"')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByTestId("unchanged-details")).toBeTruthy();
    expect(screen.getByLabelText("Persistent draft")).toBe(draft);
    expect(draft.value).toBe("keep this unfinished draft");
    fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
    expect(screen.getByText("The preserved site.")).toBeTruthy();
    expect(screen.getByLabelText("Persistent draft")).toBe(draft);
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    expect(draft.value).toBe("keep this unfinished draft");
    expect(f.onAsk).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem("agentRun.console:/console-test/"))).toBe("console");
  });

  test("the unchanged Details page's AgentSlot receives the persistent agent AND its run layout", () => {
    fixture({ details: <main data-testid="slot-details"><AgentSlot /></main>, layoutProps: { evidence: <aside data-testid="details-evidence">Evidence</aside> } });
    const agent = screen.getByTestId("one-agent");
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    const page = screen.getByTestId("slot-details");
    expect(within(page).getByTestId("one-agent")).toBe(agent);
    expect(within(page).getByTestId("agent-run")).toContainElement(agent);
    expect(within(page).getByTestId("details-evidence")).toBeTruthy();
    expect(within(page).getByTestId("agent-split").getAttribute("aria-label")).toBe("Agent column width");
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    expect(screen.getByTestId("one-agent")).toBe(agent);
  });

  test("legacy element Details wrapper receives one full persistent placement layout", () => {
    const legacy = <main data-testid="legacy-details"><AgentSlot /></main>;
    fixture({ details: legacy });
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getAllByTestId("agent-run")).toHaveLength(1);
    expect(screen.getAllByTestId("agent-split")).toHaveLength(1);
    expect(screen.getByTestId("details-evidence")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    expect(screen.getAllByTestId("agent-run")).toHaveLength(1);
    expect(screen.queryByTestId("details-evidence")).toBeNull();
  });

  test.each([
    ["at the root", <AgentRunLayout agent={<AgentSlot />} />],
    ["inside a wrapper", <main><AgentRunLayout agent={<AgentSlot />} /></main>],
  ])("an element that already owns a whole layout %s is refused instead of nesting placement controllers", (_where, invalid) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => fixture({ details: invalid })).toThrow(/must wrap <AgentSlot/);
  });

  test("a saved Details width cannot constrain Console Chat at desktop widths", () => {
    // The sized Details selector has three classes, an attribute and two :not()s. Console must outrank it,
    // including its flex basis; width alone would leave the saved basis constraining the grid item.
    const consoleCss = readFileSync(join(process.cwd(), "src/agent-run/console.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
    const sized = ".console-view .work[data-agent-sized] .agentcol:not(.agentcol--floating):not(.agentcol--window)";
    expect(consoleCss).toContain(`${sized} { flex: 1 1 auto; width: 100%; max-width: 100%;`);
  });

  test("Classic's existing query and per-lab full/site memory survive the outer Console view state", () => {
    window.history.replaceState(null, "", "/console-test/?full=1");
    const f = fixture();
    expect(screen.getByTestId("ca-back-to-site")).toBeTruthy();
    // A query selects the initial view without replacing the visitor's remembered choice.
    fireEvent.click(screen.getByRole("button", { name: "Back to site" }));
    expect(sessionStorage.getItem("agent-run.view:/console-test/")).toBe("site");
    expect(f.onAsk).not.toHaveBeenCalled();
  });

  test("a real AgentColumn keeps Classic's consumer starter, skin and suppressed Now line", () => {
    fixture({ agent: <AgentColumn agent={{ name: "Test agent" }} now={{ state: "running", word: "Now", text: "Reading the run", announce: "Reading" }} starter={{ title: "Standard starter", blurb: "Not the Classic greeting" }} /> });
    expect(screen.getByTestId("now-line")).toBeTruthy();
    expect(screen.getByText("Standard starter")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
    expect(screen.getByTestId("ca-starter")).toBeTruthy();
    expect(screen.queryByText("Standard starter")).toBeNull();
    expect(screen.queryByTestId("now-line")).toBeNull();
    expect(document.querySelector('.ca[data-view="panel"] [data-testid="agent-column"]')).toBeTruthy();
  });

  test("Console keeps Start over and the recovery controls of a real persistent AgentColumn", () => {
    fixture({ agent: <AgentColumn agent={{ name: "Recovery agent" }} composer={{ kind: "chat", onSubmit: vi.fn() }} /> });
    expect(screen.getByTestId("start-over")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Fold the agent" }));
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    const restore = screen.getByRole("button", { name: /Show the agent — Recovery agent/ });
    expect(restore).toBeVisible();
    fireEvent.click(restore);
    expect(screen.getByTestId("agent-column")).toBeVisible();
  });

  test("Details keeps its agent wrapper transparent, and a floated agent retains a Console Put back control", () => {
    vi.stubGlobal("matchMedia", (query) => ({ matches: query === "(min-width: 900px)", media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    fixture({ agent: <AgentColumn agent={{ name: "Placed agent" }} composer={{ kind: "chat", onSubmit: vi.fn() }} /> });
    const css = readFileSync(join(process.cwd(), "src/agent-run/console.css"), "utf8");
    expect(css).toContain(".console-agent, .console-agent--standard { display: contents; }");
    fireEvent.click(screen.getByTestId("agent-float"));
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByTestId("agent-column").closest(".console-agent--standard")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    const restore = screen.getByTestId("agent-away").querySelector("button");
    expect(restore).toBeVisible();
    fireEvent.click(restore);
    expect(screen.queryByTestId("agent-away")).toBeNull();
    expect(screen.getByTestId("agent-column")).toBeVisible();
  });

  test("Classic keeps its site/full-page navigation without losing the agent across views", () => {
    fixture();
    fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand the assistant to the full page" }));
    expect(screen.getByTestId("ca-back-to-site")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to site" }));
    expect(screen.getByText("The preserved site.")).toBeTruthy();
    const agent = screen.getByTestId("one-agent");
    fireEvent.click(screen.getByRole("button", { name: "Console view" }));
    fireEvent.click(screen.getByRole("button", { name: "Classic view" }));
    expect(screen.getByText("The preserved site.")).toBeTruthy();
    expect(screen.getByTestId("one-agent")).toBe(agent);
  });
});

describe("Agent + Decision default and optional lab teaching", () => {
  test("Agent and Decision lead, supporting panels start closed, and a decision never runs ahead of the lab", () => {
    const f = fixture();
    expect(screen.getByRole("region", { name: "Agent and decision" })).toBeTruthy();
    expect(document.querySelectorAll(".console-grid > section")).toHaveLength(2);
    expect(document.querySelectorAll(".console-support > details:not([open])")).toHaveLength(4);
    expect(screen.queryByTestId("verdict-banner")).toBeNull();
    f.result.rerender(<ConsoleViews {...f} run={{ ...f.run, decision: { outcome: "PERMIT", text: "The Company answered the signed call." } }} />);
    expect(screen.getByTestId("verdict-banner")).toHaveTextContent("ALLOWED");
  });
  test.each([
    ["DENY", "REFUSED", "deny"], ["HOLD", "WAITING FOR APPROVAL", "wait"], ["UNKNOWN", "UNKNOWN", "none"],
  ])("the shared Decision renders %s without changing its outcome", (outcome, word, status) => {
    fixture({ run: fixtureRun({ decision: { outcome, text: "The actual run supplied this reason." } }) });
    expect(screen.getByTestId("verdict-banner")).toHaveAttribute("data-verdict", status);
    expect(screen.getByTestId("verdict-banner")).toHaveTextContent(word);
    expect(screen.getByTestId("verdict-banner")).toHaveTextContent("The actual run supplied this reason.");
  });
  test("the Decision keeps the shared banner's two-column icon, outcome and explanation layout", () => {
    fixture({ run: fixtureRun({ decision: { outcome: "DENY", text: "The issuer refused the sign-in." } }) });
    const css = readFileSync(join(process.cwd(), "src/agent-run/console.css"), "utf8");
    // Console may size and pad the same banner, but must not dismantle its grid areas: that hid the verdict word in Chromium.
    expect(css).not.toContain(".console-decision .verdict__mark");
    expect(css).not.toMatch(/\.console-decision \.verdict \{[^}]*grid-template-columns/);
    expect(screen.getByTestId("verdict-banner").children[1]).toHaveClass("verdict__word");
    expect(screen.getByTestId("verdict-banner").children[1]).toHaveTextContent("REFUSED");
  });
  test("System follows the OS while explicit Light and Dark always win", () => {
    const css = readFileSync(join(process.cwd(), "src/agent-run/console.css"), "utf8");
    const tokens = (block) => Object.fromEntries([...block.matchAll(/(--console-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
    const explicitDark = css.match(/:root\[data-theme="dark"\] \.console-view \{([^}]+)\}/);
    const systemDark = css.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\) \.console-view \{([^}]+)\}/);
    expect(systemDark, "System dark needs the Console tokens, not only the shared page tokens").toBeTruthy();
    expect(tokens(systemDark[1])).toEqual(tokens(explicitDark[1]));
    expect(systemDark[0]).toContain("color-scheme: dark");
    // data-theme="light" is excluded above; OS light gets the default .console-view tokens.
    expect(systemDark[0]).toContain(':root:not([data-theme="light"])');
  });
  test("lab teaching is optional, collapsed, and does not replace actual trace evidence", () => {
    fixture({ intro: {
      title: "Poppy · Your personal agent", summary: "Your agent makes a signed request for you.",
      steps: [{ label: "You ask", text: "Tell Poppy what you need." }, { label: "Poppy calls", text: "The Company receives a signed request." }],
      apis: [{ term: "poppy.json", description: "The Company’s public connection instructions." }, { term: "Poppy-Session", description: "Poppy’s signature on this request." }],
      help: { href: "#why", label: "More about Poppy" },
      node: (id) => id === "agent" ? "Poppy acts for you without your password." : undefined,
      step: (hop) => hop.kind === "sign-in" ? "Approve access on the identity provider’s own page." : undefined,
    } });
    expect(screen.getByRole("heading", { name: "Poppy · Your personal agent" })).toBeTruthy();
    expect(document.querySelector(".console-how")).not.toHaveAttribute("open");
    expect(document.querySelector(".console-api-guide")).not.toHaveAttribute("open");
    expect(document.querySelector(".console-how summary")).toHaveTextContent("How your agent handles a request");
    document.querySelector(".console-how").open = true;
    expect(screen.getByText("Poppy calls")).toBeVisible();
    expect(screen.getByRole("button", { name: "Agent: show details" }).title).toBe("Poppy acts for you without your password.");
    const trace = document.querySelector(".console-support .console-trace");
    trace.open = true;
    expect(screen.getByTestId("console-trace-2")).toHaveTextContent("Approve access on the identity provider’s own page.");
    fireEvent.click(within(screen.getByTestId("console-trace-2")).getByRole("button", { name: "Expand step 2" }));
    expect(screen.getByTestId("console-trace-2")).toHaveTextContent("access_denied");
  });
  test("teaching is optional and collapsed prompt controls still reach the lab", () => {
    const f = fixture();
    expect(screen.getByRole("heading", { name: "Your personal agent" })).toBeTruthy();
    expect(document.querySelector(".console-api-guide")).toBeNull();
    const panel = screen.getByRole("group", { name: "Preset prompts" });
    fireEvent.click(panel.querySelector(":scope > summary"));
    fireEvent.click(screen.getByTestId("console-prompt-order"));
    expect(f.onAsk).toHaveBeenCalledOnce();
  });
});

describe("29.4-29.7: run-backed diagram, prompts, trace, tokens and Step", () => {
  test("a narrow collapsed Console diagram uses two readable actor columns", () => {
    media.compact = true;
    const fourActors = hops.map((hop, n) => ({ ...hop, n: n + 1, kind: "prompt", verdict: "ok" })).concat([
      { n: 3, from: "idp", to: "browser", verdict: "ok", title: "Return" },
      { n: 4, from: "browser", to: "api", verdict: "ok", title: "Call" },
    ]);
    fixture({ run: { hops: fourActors, shown: fourActors, live: { shown: fourActors, done: true, playing: false }, JsonView: Json, mode: "mock" } });
    const diagram = document.querySelector(".console-support .console-diagram");
    expect(diagram.open).toBe(false);
    expect(diagram.querySelector(".tp-canvas")).not.toBeVisible();
    diagram.open = true;
    expect(document.querySelector(".tp-canvas").dataset.compact).toBe("true");
    expect(screen.getByTestId("console-nodes").textContent).toBe("browser:0,0:seen:,agent:240,0:seen:,idp:240,150:seen:,api:0,150:seen:");
  });

  test("future diagram edges are grey and not lit; the refuser and its exact policy reason are named", () => {
    const g = topologyForConsole(hops, [hops[0]]);
    expect(g.edges.map((e) => e.id)).toEqual(["h1", "h2"]);
    expect(g.edges[0].revealed).toBe(true);
    expect(g.edges[1].revealed).toBe(false);
    const f = fixture();
    document.querySelectorAll(".console-support > details").forEach((panel) => { panel.open = true; });
    expect(screen.getByTestId("console-refusal").textContent).toContain("Order access policy");
    expect(screen.getByTestId("console-refusal").textContent).toContain("audience not allowed");
    expect(screen.getByTestId("console-nodes").textContent).toMatch(/idp:\d+,\d+:deny:refused/);
    expect(f.onAsk).not.toHaveBeenCalled();
  });

  test.each([
    ["a bare node", <button type="button" key="extra">Only one lab extra</button>],
    ["node and sheet", { node: <button type="button">Only one lab extra</button>, sheet: <button type="button">Only one sheet extra</button> }],
  ])("Console composes a lab's %s header extra once in the bar and phone sheet", async (_label, extra) => {
    fixture({ shellBar: { brand: { mark: "CT", name: "Console test" }, extra } });
    const barExtra = screen.getByRole("button", { name: "Only one lab extra" });
    expect(barExtra.parentElement.querySelectorAll('[data-testid="extra-view-switch"]').length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("button", { name: "Only one lab extra" })).toHaveLength(1);
    fireEvent.click(screen.getByTestId("menu-button"));
    const sheet = screen.getByTestId("menu-sheet");
    // ConsumerViews deliberately gives a bare node no mobile-sheet copy; { node, sheet } supplies both.
    expect(within(sheet).getAllByRole("button", { name: _label === "a bare node" ? "Show details" : "Only one sheet extra" })).toHaveLength(1);
    expect(within(sheet).getAllByRole("button", { name: "Show details" })).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="shell-bar"]')).toHaveLength(1);
  });

  test("a new React Flow fit callback does not undo a visitor's positions after a completed route fit", async () => {
    const firstFit = vi.fn(() => Promise.resolve(true));
    const nextFit = vi.fn(() => Promise.resolve(true));
    const props = { graphKey: "pair|1,2|1|0,0 240,0", remeasure: vi.fn(), nodeIds: "browser\0agent" };
    const f = render(<ConsoleRouteFit {...props} fit={firstFit} />);
    await waitFor(() => expect(firstFit).toHaveBeenCalledOnce());
    // Let the transaction commit before React Flow replaces its object after an ordinary node-store update.
    await new Promise(requestAnimationFrame);
    f.rerender(<ConsoleRouteFit {...props} fit={nextFit} remeasure={vi.fn()} />);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    expect(nextFit).not.toHaveBeenCalled();
  });

  test("a later future hop on the same actor pair invalidates an already completed route fit", async () => {
    const fit = vi.fn(() => Promise.resolve(true));
    const remeasure = vi.fn();
    const f = render(<ConsoleRouteFit graphKey="pair|1,2|1|0,0 240,0" fit={fit} remeasure={remeasure} nodeIds={"browser\0agent"} />);
    await waitFor(() => expect(fit).toHaveBeenCalledOnce());
    f.rerender(<ConsoleRouteFit graphKey="pair|1,2|1|0,0 240,0" fit={fit} remeasure={remeasure} nodeIds={"browser\0agent"} />);
    await new Promise(requestAnimationFrame);
    expect(fit).toHaveBeenCalledOnce();
    // The cast, revealed hop and node geometry are unchanged; the ordered future route has gained hop 3.
    f.rerender(<ConsoleRouteFit graphKey="pair|1,2,3|1|0,0 240,0" fit={fit} remeasure={remeasure} nodeIds={"browser\0agent"} />);
    await waitFor(() => expect(fit).toHaveBeenCalledTimes(2));
    expect(remeasure).toHaveBeenCalledWith(["browser", "agent"]);
  });

  test("Console's Fit view control uses the painted route bounds, not just node boxes", async () => {
    const spyWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1510);
    const spyHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(250);
    // The static mock has no measurement store, so the geometry reads complete immediately.
    fixture();
    const route = document.createElementNS("http://www.w3.org/2000/svg", "path");
    route.setAttribute("class", "react-flow__edge-path");
    route.getBBox = vi.fn(() => ({ x: 220, y: -35, width: 4040, height: 225 }));
    const second = route.cloneNode();
    second.getBBox = route.getBBox;
    screen.getByTestId("topology-canvas").append(route, second);
    rf.getNodes = () => [0, 1, 2, 3].map((x) => ({ position: { x: x * 240, y: 103 }, measured: { width: 150, height: 44 } }));
    fireEvent.click(screen.getByRole("button", { name: "Fit View" }));
    await waitFor(() => expect(rf.setViewport).toHaveBeenCalled());
    const viewport = rf.setViewport.mock.calls[0][0];
    expect(route.getBBox).toHaveBeenCalled();
    // At the ordinary 1:1 fit, padding alone puts this route's top -26px outside the canvas.
    expect(-35 - 13).toBeLessThan(0);
    expect(viewport.zoom).toBeLessThan(1);
    for (const [x, y] of [[220, -35], [4260, -35], [220, 190], [4260, 190]]) {
      expect(x * viewport.zoom + viewport.x).toBeGreaterThanOrEqual(-0.01);
      expect(x * viewport.zoom + viewport.x).toBeLessThanOrEqual(1510.01);
      expect(y * viewport.zoom + viewport.y).toBeGreaterThanOrEqual(-0.01);
      expect(y * viewport.zoom + viewport.y).toBeLessThanOrEqual(250.01);
    }
  });

  test("automatic fitting waits for a stale short route to be replaced by the full detour", async () => {
    const root = document.createElement("div");
    Object.defineProperties(root, { clientWidth: { value: 1510 }, clientHeight: { value: 250 } });
    root.getBoundingClientRect = () => ({ left: 0, top: 0 });
    document.body.append(root);
    const route = document.createElementNS("http://www.w3.org/2000/svg", "path");
    route.setAttribute("class", "react-flow__edge-path");
    route.getBBox = vi.fn(() => ({ x: 220, y: 103, width: 240, height: 44 }));
    root.append(route);
    rf.getNodes = () => [0, 1].map((x) => ({ position: { x: x * 240, y: 103 }, measured: { width: 150, height: 44 } }));
    const pending = fitConsoleRoutes(rf, root, { expectedPaths: 1 });
    // A first sample is not enough to fit; only replace geometry once it has been observed.
    for (let i = 0; i < 3 && route.getBBox.mock.calls.length === 0; i += 1) await new Promise(requestAnimationFrame);
    expect(route.getBBox).toHaveBeenCalled();
    expect(rf.setViewport).not.toHaveBeenCalled();
    route.getBBox = vi.fn(() => ({ x: 220, y: -135, width: 440, height: 326 }));
    await waitFor(() => expect(rf.setViewport).toHaveBeenCalled());
    expect(await pending).toBe(true);
    const viewport = rf.setViewport.mock.calls[0][0];
    expect(-135 * viewport.zoom + viewport.y).toBeGreaterThanOrEqual(0);
    // Standalone geometry has no owning canvas transaction; that owner alone exposes data-fit.
    expect(root.dataset.fit).toBeUndefined();
  });

  test("Console's injected close fit uses complete route bounds and exposes no repeated automatic fit", async () => {
    fixture();
    const root = screen.getByTestId("topology-canvas");
    Object.defineProperties(root, { clientWidth: { configurable: true, value: 1510 }, clientHeight: { configurable: true, value: 250 } });
    root.getBoundingClientRect = () => ({ left: 0, top: 0 });
    const route = document.createElementNS("http://www.w3.org/2000/svg", "path");
    route.setAttribute("class", "react-flow__edge-path");
    route.getBBox = vi.fn(() => ({ x: 220, y: -135, width: 940, height: 326 }));
    const second = route.cloneNode();
    second.getBBox = route.getBBox;
    root.append(route, second);
    rf.getNodes = () => [0, 1, 2, 3].map((x) => ({ position: { x: x * 240, y: 103 }, measured: { width: 150, height: 44 } }));
    fireEvent.click(screen.getByTestId("passport-close-fit"));
    await waitFor(() => expect(rf.setViewport).toHaveBeenCalled());
    const viewport = rf.setViewport.mock.calls[0][0];
    expect(-135 * viewport.zoom + viewport.y).toBeGreaterThanOrEqual(0);
    expect(root.dataset.fit).toBe("true");
  });

  test("Console fits a painted detour route above the node boxes instead of clipping it", async () => {
    const root = document.createElement("div");
    Object.defineProperties(root, { clientWidth: { value: 1510 }, clientHeight: { value: 250 } });
    root.getBoundingClientRect = () => ({ left: 0, top: 0 });
    const route = document.createElementNS("http://www.w3.org/2000/svg", "path");
    route.setAttribute("class", "react-flow__edge-path");
    route.getBBox = vi.fn(() => ({ x: 220, y: -35, width: 4040, height: 225 }));
    root.append(route);
    const setViewport = vi.fn(() => Promise.resolve(true));
    const fitted = await fitConsoleRoutes({ getViewport: () => ({ x: 0, y: 0, zoom: 1 }), setViewport,
      getNodes: () => [0, 1, 2, 3].map((x) => ({ position: { x: x * 240, y: 103 }, measured: { width: 150, height: 44 } })),
    }, root, { expectedPaths: 1 });
    expect(fitted).toBe(true);
    await waitFor(() => expect(setViewport).toHaveBeenCalledOnce());
    const viewport = setViewport.mock.calls[0][0];
    // Old node-only fitting leaves this arc at y=-48; the painted route must be wholly visible.
    expect(route.getBBox).toHaveBeenCalled();
    expect(-35 - 13).toBeLessThan(0);
    expect(viewport.zoom).toBeLessThan(0.35);
    for (const [x, y] of [[220, -35], [4260, -35], [220, 190], [4260, 190]]) {
      expect(x * viewport.zoom + viewport.x).toBeGreaterThanOrEqual(-0.01);
      expect(x * viewport.zoom + viewport.x).toBeLessThanOrEqual(1510.01);
      expect(y * viewport.zoom + viewport.y).toBeGreaterThanOrEqual(-0.01);
      expect(y * viewport.zoom + viewport.y).toBeLessThanOrEqual(250.01);
    }
  });

  test("mixed prompt categories keep uncategorized lab prompts visible without inventing a category", () => {
    const f = fixture({ prompts: [prompts[0], prompts[2], { id: "custom", text: "Try a custom request" }] });
    const panel = screen.getByRole("group", { name: "Preset prompts" });
    fireEvent.click(panel.querySelector(":scope > summary"));
    const groups = within(panel).getAllByRole("group");
    expect(within(groups[0]).getByRole("button", { name: "Try a custom request" })).toBeTruthy();
    expect(within(panel).getByRole("group", { name: "Prompts" })).toBe(groups[0]);
    expect(within(panel).queryByRole("option", { name: "Other prompts" })).toBeNull();
    fireEvent.change(within(panel).getByLabelText("Category"), { target: { value: "Stopping cases" } });
    expect(within(panel).getByRole("button", { name: prompts[2].text })).toBeTruthy();
    fireEvent.click(within(groups[0]).getByRole("button", { name: "Try a custom request" }));
    expect(f.onAsk).toHaveBeenCalledWith("Try a custom request");
  });

  test("future tokens, Trace navigation and node passport evidence stay sealed until revealed", () => {
    const f = fixture({ run: fixtureRun({ shown: [hops[0]], live: { shown: [hops[0]], done: false, playing: false, held: true, stepForward: vi.fn() } }) });
    expect(screen.queryByTestId("console-trace-2")).toBeNull();
    expect(screen.queryByRole("button", { name: /Expand access token/ })).toBeNull();
    expect(within(screen.getByRole("group", { name: "Active Tokens" })).getByLabelText("0 active tokens")).toBeTruthy();
    expect(screen.getByTestId("tokens-empty").textContent).toBe("No token has been revealed yet.");
    fireEvent.click(within(screen.getByTestId("console-trace-1")).getByRole("button", { name: /Expand step 1/ }));
    expect(screen.getByRole("button", { name: "Next step" })).toBeDisabled();
    expect(screen.queryByText(/audience not allowed/)).toBeNull();
    const idp = screen.getByTestId("tp-node-idp");
    fireEvent.click(within(idp).getByRole("button"));
    expect(idp.textContent).not.toContain("audience not allowed");
    expect(idp.textContent).not.toContain(TOKEN);
    expect(screen.getByTestId("node-passport").textContent).not.toContain("audience not allowed");
    expect(screen.getByTestId("node-passport").textContent).not.toContain(TOKEN);
    const step = screen.getByRole("button", { name: "Step" });
    expect(step).toHaveAttribute("aria-disabled", "true");
    expect(step.title).toMatch(/held|approval/i);
    fireEvent.click(step);
    expect(f.run.live.stepForward).not.toHaveBeenCalled();
  });

  test("only a fully revealed token-free run says that it carries no tokens", () => {
    const f = fixture({ run: fixtureRun({ hops: [hops[0]], shown: [], live: { shown: [], done: false, playing: false, held: false, stepForward: vi.fn() } }) });
    expect(screen.getByTestId("tokens-empty").textContent).toBe("No token has been revealed yet.");
    f.result.rerender(<ConsoleViews {...f} run={{ ...f.run, shown: [hops[0]], live: { shown: [hops[0]], done: true, playing: false, stepForward: vi.fn() } }} />);
    expect(screen.getByTestId("tokens-empty").textContent).toBe("This run carries no tokens.");
  });

  test("collapsed trace and token rows keep their pop-out buttons outside the hidden disclosure", () => {
    fixture();
    document.querySelectorAll(".console-support > details").forEach((panel) => { panel.open = true; });
    const trace = within(screen.getByTestId("console-trace-2")).getByRole("button", { name: "Pop out step 2" });
    const token = within(screen.getByTestId("console-token-1")).getByRole("button", { name: "Pop out token 1" });
    for (const [row, button] of [["console-trace-2", trace], ["console-token-1", token]]) {
      expect(screen.getByTestId(row).querySelector("details")?.open).toBe(false);
      expect(button.closest("details")).toBe(document.querySelector(`.console-support > details${row === "console-trace-2" ? ".console-trace" : ".console-tokens"}`));
      expect(button.previousElementSibling).toBeNull();
      expect(button.nextElementSibling?.tagName).toBe("DETAILS");
    }
  });

  test("a run reset closes Console detail pop-outs instead of showing stale run evidence", () => {
    const f = fixture();
    document.querySelectorAll(".console-support > details").forEach((panel) => { panel.open = true; });
    fireEvent.click(within(screen.getByTestId("console-trace-2")).getByRole("button", { name: "Pop out step 2" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    f.result.rerender(<ConsoleViews {...f} run={{ ...f.run, runKey: "run-two", shown: [hops[0]] }} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("solely uncategorized prompts need no redundant selector or synthetic label", () => {
    const f = fixture({ prompts: [{ id: "one", text: "Use the lab's own prompt" }] });
    const panel = screen.getByRole("group", { name: "Preset prompts" });
    fireEvent.click(panel.querySelector(":scope > summary"));
    expect(within(panel).queryByLabelText("Category")).toBeNull();
    expect(within(panel).getByRole("group", { name: "Prompts" })).toBeTruthy();
    expect(within(panel).queryByText("Other prompts")).toBeNull();
    expect(within(panel).queryByRole("option", { name: "Other prompts" })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Use the lab's own prompt" }));
    expect(f.onAsk).toHaveBeenCalledWith("Use the lab's own prompt");
  });

  test("uncategorized prompts never merge with a supplied Other prompts category", () => {
    fixture({ prompts: [prompts[0], { ...prompts[2], category: "Other prompts" }, { id: "uncategorized", text: "An uncategorized prompt" }] });
    const panel = screen.getByRole("group", { name: "Preset prompts" });
    fireEvent.click(panel.querySelector(":scope > summary"));
    expect(within(panel).getByRole("group", { name: "Prompts" })).toBeTruthy();
    expect(within(panel).getAllByRole("option").map((el) => el.textContent)).toEqual(["Your order", "Other prompts"]);
    expect(within(panel).getByRole("button", { name: "An uncategorized prompt" })).toBeTruthy();
    expect(within(panel).getAllByRole("button")).toHaveLength(2);
  });

  test("only lab-supplied prompt categories appear, and choosing one calls the real onAsk", () => {
    const f = fixture();
    document.querySelectorAll(".console-support > details").forEach((panel) => { panel.open = true; });
    const panel = screen.getByRole("group", { name: "Preset prompts" });
    expect(within(panel).getByLabelText("Category")).toHaveValue("Your order");
    expect(within(panel).getAllByRole("button")).toHaveLength(2);
    fireEvent.change(within(panel).getByLabelText("Category"), { target: { value: "Stopping cases" } });
    expect(within(panel).getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText("Try next")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: prompts[2].text }));
    expect(f.onAsk).toHaveBeenCalledWith(prompts[2].text);
    // Busy is a lock supplied by the lab, not a second submit/cursor engine.
    f.result.rerender(<ConsoleViews {...f} busy />);
    fireEvent.click(within(panel).getByRole("button", { name: prompts[2].text }));
    expect(f.onAsk).toHaveBeenCalledTimes(1);
  });

  test("each real trace row expands inline and pops out its redacted request and denial response", () => {
    const f = fixture();
    document.querySelectorAll(".console-support > details").forEach((panel) => { panel.open = true; });
    const row = screen.getByTestId("console-trace-2");
    expect(within(row).queryByText(/access_denied/)).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Pop out step 2" }));
    expect(within(screen.getByRole("dialog", { name: "Trace step 2: Sign-in refused" })).getByText(/access_denied/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Exit full screen" }));
    fireEvent.click(within(row).getByRole("button", { name: /Expand step 2/ }));
    expect(within(row).getByText(/access_denied/)).toBeTruthy();
    expect(f.onSelect).toHaveBeenCalledWith(2);
    fireEvent.click(within(row).getByRole("button", { name: "Pop out step 2" }));
    const dialog = screen.getByRole("dialog", { name: "Trace step 2: Sign-in refused" });
    expect(dialog).toBeTruthy();
    expect(within(dialog).getByText(/access_denied/)).toBeTruthy();
    expect(within(dialog).getByText(/audience not allowed/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Exit full screen" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("inline Trace Prev/Next moves both the open hop and the shared selection", () => {
    const f = fixture();
    document.querySelectorAll(".console-support > details").forEach((panel) => { panel.open = true; });
    fireEvent.click(within(screen.getByTestId("console-trace-1")).getByRole("button", { name: /Expand step 1/ }));
    const detail = within(screen.getByTestId("console-trace-1")).getByTestId("step-detail");
    fireEvent.click(within(detail).getByRole("button", { name: "Next step" }));
    expect(screen.getByTestId("console-trace-2").querySelector("details")?.open).toBe(true);
    expect(screen.getByTestId("console-trace-1").querySelector("details")?.open).toBe(false);
    expect(f.run.onSelect).toHaveBeenLastCalledWith(2);
    expect(within(screen.getByTestId("console-trace-2")).getByText(/access_denied/)).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("console-trace-2")).getByRole("button", { name: "Previous step" }));
    expect(screen.getByTestId("console-trace-1").querySelector("details")?.open).toBe(true);
    expect(screen.getByTestId("console-trace-2").querySelector("details")?.open).toBe(false);
    expect(f.run.onSelect).toHaveBeenLastCalledWith(1);
  });

  test("the shown token is decoded to its actual header, claims and raw form, and can pop out", () => {
    expect(tokensOf(hops)[0].payload.sub).toBe("casey");
    fixture();
    const panel = screen.getByRole("group", { name: "Active Tokens" });
    panel.open = true;
    expect(within(panel).getAllByText(/MOCK/).length).toBeGreaterThan(0);
    fireEvent.click(within(panel).getByRole("button", { name: /Pop out token 1/ }));
    expect(within(screen.getByRole("dialog", { name: /Active token 1/ })).getByText("casey")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Exit full screen" }));
    fireEvent.click(within(panel).getByRole("button", { name: /Expand access token/ }));
    expect(within(panel).getByLabelText(/Header: how it is signed/).textContent).toContain("HS256");
    expect(within(panel).getByLabelText(/Claims: what it says/).textContent).toContain("casey");
    expect(within(panel).getByLabelText(/The token as sent/).textContent).toContain(TOKEN);
    fireEvent.click(within(panel).getByRole("button", { name: /Pop out token 1/ }));
    expect(screen.getByRole("dialog", { name: /Active token 1/ })).toBeTruthy();
  });

  test("a token pop-out follows the selected step instead of retaining its original token", async () => {
    const second = [b64({ alg: "HS256", typ: "JWT" }), b64({ iss: "https://second.example", aud: "delegated-orders", sub: "delegated-casey" }), "second-signature"].join(".");
    const withSecond = [...hops, { ...hops[1], n: 3, kind: "token-exchange", from: "agent", to: "orders", title: "Call orders", request: { body: { grant_type: "client_credentials" } }, response: { body: { access_token: second } } }];
    const f = fixture({ run: fixtureRun({ hops: withSecond, shown: withSecond, selected: 3 }) });
    fireEvent.click(screen.getByRole("button", { name: "Pop out token 1" }));
    let dialog = screen.getByRole("dialog", { name: "Active token 1: Access token" });
    expect(within(dialog).getByTestId("tokens-detail")).toHaveTextContent("casey");
    await waitFor(() => expect(within(dialog).getByTestId("tokens-detail")).not.toHaveTextContent('"sub":"delegated-casey"'));
    fireEvent.click(within(dialog).getByTestId("token-card-2"));
    expect(f.run.onSelect).toHaveBeenCalledWith(3);
    dialog = screen.getByRole("dialog", { name: `Active token 2: ${tokensOf(withSecond)[1].role}` });
    await waitFor(() => expect(within(dialog).getByTestId("tokens-detail")).toHaveTextContent('"sub":"delegated-casey"'));
    fireEvent.click(within(dialog).getByRole("button", { name: "Step 3: returned as access_token" }));
    expect(within(dialog).getByTestId("tokens-detail")).toHaveTextContent("delegated-casey");
    expect(within(dialog).getByRole("cell", { name: "Subject: who the token is about." })).toBeInTheDocument();
    expect(within(dialog).queryByRole("cell", { name: /^casey$/ })).toBeNull();
  });

  test("clicking a masked token pop-out keeps every revealed mask and opens that exact token", () => {
    const second = [b64({ alg: "HS256", typ: "JWT", kid: "second" }), b64({ iss: "https://second.example", aud: "orders", sub: "second-casey" }), "second-signature"].join(".");
    const third = [b64({ alg: "HS256", typ: "JWT", kid: "third" }), b64({ iss: "https://third.example", aud: "orders", sub: "third-casey" }), "third-signature"].join(".");
    const withMasked = [...hops,
      { ...hops[1], n: 3, title: "Mask a secret", request: { body: { access_token: `${second.slice(0, -3)}…`, client_secret: "not-for-the-page" } } },
      { ...hops[1], n: 4, title: "A later raw copy stays masked", request: { body: { access_token: second } } },
      { ...hops[1], n: 5, title: "Use another token", request: { body: { access_token: third } } },
    ];
    fixture({ run: fixtureRun({ hops: withMasked, shown: withMasked, selected: 1 }) });
    fireEvent.click(screen.getByRole("button", { name: "Pop out token 2" }));
    const dialog = screen.getByRole("dialog", { name: "Active token 2: Access token" });
    expect(within(dialog).getByTestId("token-card-2")).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByTestId("tokens-detail")).toHaveTextContent("The lab masks this token, so this page does not decode it.");
    expect(within(dialog).getByTestId("tokens-detail")).not.toHaveTextContent("casey");
    expect(dialog).not.toHaveTextContent("second-casey");
    expect(dialog).not.toHaveTextContent(TOKEN);
    expect(dialog).not.toHaveTextContent(second);
    expect(dialog).not.toHaveTextContent("not-for-the-page");
    fireEvent.click(within(dialog).getByTestId("token-card-3"));
    expect(screen.getByRole("dialog", { name: "Active token 3: Access token" })).toBeTruthy();
    expect(within(screen.getByTestId("tokens-detail")).getAllByText("third-casey", { exact: false }).length).toBeGreaterThan(0);
  });

  test("Step advances the supplied reveal exactly once and never calls the send handler", () => {
    expect(nextConsoleStep({ hops, live: { done: false, playing: false, paused: true, index: 0, shown: [hops[0]], stepForward: () => {} } })).toBe(true);
    expect(nextConsoleStep({ hops: [...hops, { ...hops[0], n: 3, verdict: "skip" }, { ...hops[1], n: 4, verdict: "ok" }], live: { done: false, playing: false, shown: [...hops, { n: 3, verdict: "skip" }], stepForward: () => {} } })).toBe(true);
    // A paused adapter may hide some of the hook's entries, but its revealed cursor must describe that same partial view.
    expect(nextConsoleStep({ hops: [...hops, { ...hops[0], n: 3 }], live: { done: false, playing: false, revealed: 1, shown: [hops[0]], stepForward: () => {} } })).toBe(true);
    expect(nextConsoleStep({ hops, live: { done: false, playing: false, revealed: 2, shown: [hops[0]], stepForward: () => {} } })).toBe(false);
    expect(nextConsoleStep({ hops, live: { done: true, playing: false, shown: hops, stepForward: () => {} } })).toBe(false);
    expect(nextConsoleStep({ hops, live: { done: false, playing: false, held: true, shown: [hops[0]], stepForward: () => {} } })).toBe(false);
    const f = fixture({ run: { ...fixtureRun(), live: { shown: [hops[0]], done: false, playing: false, paused: true, index: 0, stepForward: vi.fn() } } });
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    expect(f.run.live.stepForward).toHaveBeenCalledTimes(1);
    expect(f.onAsk).not.toHaveBeenCalled();
  });
});

describe("empty, error and narrow-view contracts", () => {
  test("an empty run supplies no invented trace, token, diagram or Step action", () => {
    fixture({ run: fixtureRun({ hops: [], shown: [] }), prompts: [] });
    document.querySelectorAll(".console-support > details").forEach((panel) => { panel.open = true; });
    expect(screen.getByTestId("console-empty-run")).toBeTruthy();
    expect(screen.getByTestId("tokens-empty").textContent).toMatch(/No token/);
    expect(screen.getByTestId("console-no-prompts")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Step" }).getAttribute("aria-disabled")).toBe("true");
  });
  test("no token decoder output invents a raw value for a masked token", () => {
    const masked = [{ ...hops[1], verdict: "ok", request: { body: { access_token: "eyJhbGciOiJIUzI1NiJ9…" } } }];
    fixture({ run: fixtureRun({ hops: masked, shown: masked }) });
    document.querySelector(".console-support .console-tokens").open = true;
    expect(screen.getByText(/Masked by the lab/)).toBeTruthy();
    expect(screen.queryByText(TOKEN)).toBeNull();
  });
});
function fixtureRun(overrides = {}) {
  return { hops, shown: hops, live: { shown: hops, done: true, playing: false, stepForward: vi.fn() }, selected: null, onSelect: vi.fn(), onClose: vi.fn(), JsonView: Json, mode: "mock", runKey: "run-one", ...overrides };
}
