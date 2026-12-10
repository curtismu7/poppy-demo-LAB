import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App, { MODE_LINES, STORY_PREFIX } from "./App";
import RunPanel from "./components/RunPanel";
import { storyKey } from "./story/StoryToggle.jsx";
import { loadChat, saveChat } from "./agent-run/chatResume";
import { setJsonView } from "./components/JsonPane";

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const STATE = { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [], hops: [] };
const READY_REAL = { hosted: false, configured: true, realAvailable: true };
const DISCOVERED = { ...STATE, config: { origin: "https://company.example", issuer: "https://pf.example", scope: "accounts:read" }, discovery: { ok: true, checks: [{ id: "resource", ok: true, note: "resource matches" }], poppy: { auth: { scopes: { "accounts:read": "Read" } } } } };

function mockApi({ info = { hosted: false, configured: true, agentClientId: "https://agent.example/client.json", source: "real", realAvailable: true }, state = STATE, post = {} } = {}) {
  globalThis.fetch = vi.fn((url, opts = {}) => {
    if (url === "/api/info") return info === "fail" ? Promise.reject(new Error("down")) : json({ ...info, source: info.source ?? (info.hosted ? "mock" : "real") });
    if (url === "/api/state") return json(state);
    if (url.startsWith("/api/cast")) return json({ verticals: ["banking", "retail"], cast: {}, talkTrack: [{ id: "say-first", title: "Say this first", say: "s" }, { id: "discover", title: "Discover", say: "d" }, { id: "signin", title: "Sign in", say: "i" }, { id: "call", title: "Call", say: "c" }, { id: "why", title: "Why two headers", say: "w" }] });
    if (url === "api/story" || url === "/api/story") return json({ overrides: null });
    if (url === "/api/sample") return json({ note: "EXAMPLE run: invented", steps: [{ kind: "call" }] });
    if (url.startsWith("/api/diagram")) return json({ title: "t", intro: "i", nodes: [{ id: "a", label: "A", kind: "actor", x: 0, y: 0 }, { id: "b", label: "B", kind: "idp", x: 200, y: 0 }], steps: [{ from: "a", to: "b", label: "go", say: "x" }] });
    if (opts.method === "POST" && post[url]) return typeof post[url] === "function" ? post[url]() : post[url];
    if (url === "/api/reset" || url === "/api/chat/reset") return json({ ok: true });
    return json({ error: "nope" }, 404);
  });
}

// The step-by-step tester (RunPanel) is the "Step by step" tab (#steps); the Agent run tab is the default.
const onSteps = () => { window.location.hash = "#steps"; };
const toCalls = () => fireEvent.click(screen.getByTestId("pager-next"));
const toToken = () => { toCalls(); fireEvent.click(screen.getByTestId("pager-next")); };

// While the Real-or-mock modal is open it owns the keyboard, so a test that presses keys marks both modes seen first.
const dismissModal = () => { for (const m of ["mock", "real"]) sessionStorage.setItem(`pat-mode-seen-${m}`, "1"); };
const actDelay = () => new Promise((r) => setTimeout(r, 80));
beforeEach(() => { window.history.replaceState(null, "", "/#run"); setJsonView("raw"); }); // the Form | JSON choice is shared module state: tests that read pane text say which view they read
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); sessionStorage.clear(); localStorage.clear(); });

// Holds /api/info on a promise so a test sees the page before the server has answered; the returned function releases it.
function holdInfo() {
  let release; const gate = new Promise((r) => { release = r; });
  const inner = globalThis.fetch;
  globalThis.fetch = vi.fn((url, opts) => (url === "/api/info" ? gate.then(() => inner(url, opts)) : inner(url, opts)));
  return release;
}

describe("Real-or-mock modal", () => {
  it("is held until the mode is known (no wrong label), then says REAL locally, with no simulation banner", async () => {
    mockApi();
    const release = holdInfo();
    render(<App />);
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    expect(screen.queryByTestId("banner")).toBeNull();
    release();
    const modal = await screen.findByTestId("mode-modal");
    expect(modal).toHaveAttribute("data-mode", "real");
    expect(modal.textContent).toMatch(/REAL/);
    expect(modal.textContent).toBe(`REAL${MODE_LINES.real}Got it`);
    expect(modal.textContent).toMatch(/the real Company and the real authorization server \(PingFederate, or PingOne\) you name/);
    expect(modal.textContent).toMatch(/chat agent also calls Claude when an Anthropic key is set; nothing else is contacted/);
    expect(document.querySelector("main > .banner")).toBeNull();
  });
  it("says MOCK, hosted simulation with invented values, on the hosted build and keeps every action off", async () => {
    onSteps();
    mockApi({ info: { hosted: true, configured: false } });
    render(<App />);
    toCalls();
    const modal = await screen.findByTestId("mode-modal");
    expect(modal).toHaveAttribute("data-mode", "mock");
    expect(modal.textContent).toMatch(/MOCK/);
    expect(modal.textContent).toMatch(/example run with invented values and throwaway keys/);
    expect(modal.textContent).toMatch(/reaches no Company and no issuer/);
    expect(modal.textContent).not.toMatch(/hosted build/); // a local run switched to Mock shows this same line
    expect(screen.getByTestId("discover")).toBeDisabled();
    expect(screen.getByTestId("signin")).toBeDisabled();
    expect(screen.getByTestId("call")).toBeDisabled();
  });
  it("uses the recordings-aware Mock line only when the server has a matching replay", async () => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", recorded: true } });
    render(<App />);
    expect((await screen.findByTestId("mode-modal")).textContent).toContain("Nothing on this page reaches a real system. Some runs replay a scrubbed recording of a real one.");
    expect(screen.getByTestId("mode-modal").textContent).not.toContain("every value is invented");
  });
  it("shows no modal when /api/info fails (the mode is not known), and offers no action", async () => {
    onSteps();
    mockApi({ info: "fail" });
    render(<App />);
    toCalls();
    await waitFor(() => expect(globalThis.fetch.mock.calls.some(([u]) => u === "/api/info")).toBe(true));
    await new Promise((r) => setTimeout(r, 50)); // let the failed /api/info settle
    await waitFor(() => expect(screen.getByTestId("mode-seg")).toBeInTheDocument());
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-disabled", "true"); // offers no action while the server is unreachable
    fireEvent.change(screen.getByLabelText("Company origin"), { target: { value: "https://company.example" } });
    fireEvent.change(screen.getByLabelText(/Authorization server issuer/), { target: { value: "https://pf.example" } });
    expect(screen.getByTestId("discover")).toBeDisabled();
    expect(screen.getByTestId("signin")).toBeDisabled();
    expect(screen.getByTestId("call")).toBeDisabled();
  });
  it("keeps typed Agent sends blocked when /api/info fails", async () => {
    dismissModal();
    mockApi({ info: "fail" });
    render(<App />);
    const input = await screen.findByTestId("composer-input");
    await actDelay();
    fireEvent.change(input, { target: { value: "What trips do I have coming up?" } });
    const send = screen.getByTestId("composer-send");
    expect(send).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(send);
    expect(globalThis.fetch.mock.calls.filter(([u, options]) => options?.method === "POST" && u !== "/api/chat/reset")).toHaveLength(0);
    expect(screen.queryByTestId("turn")).toBeNull();
  });
  it("offers no action while the mode is still loading", () => {
    onSteps();
    mockApi();
    render(<App />);
    toCalls();
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    expect(screen.getByTestId("discover")).toBeDisabled();
  });
  it("closes on Got it and does not come back in the same session", async () => {
    mockApi({ info: { hosted: true, configured: false } });
    const { unmount } = render(<App />);
    fireEvent.click(await screen.findByTestId("mode-modal-ok"));
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    unmount();
    mockApi({ info: { hosted: true, configured: false } });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-seg")).toBeInTheDocument());
    expect(screen.queryByTestId("mode-modal")).toBeNull();
  });
  it("is not shown over Story mode", async () => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    localStorage.setItem(storyKey(STORY_PREFIX), "story");
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByTestId("mode-modal")).toBeNull();
    localStorage.removeItem(storyKey(STORY_PREFIX));
  });
});

describe("run it", () => {
  beforeEach(onSteps);
  it("needs both typed origins before Read the Company origin is enabled, and shows the checks after", async () => {
    mockApi({ post: { "/api/discover": json({ ok: true, checks: [], poppy: { auth: { scopes: { "accounts:read": "Read" } } } }) } });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByTestId("discover")).toBeDisabled();
    expect(screen.getByTestId("discover")).toHaveTextContent("1. Read the Company origin");
    fireEvent.change(screen.getByLabelText('Company origin'), { target: { value: "https://company.example" } });
    fireEvent.change(screen.getByLabelText(/Authorization server issuer/), { target: { value: "https://pf.example" } });
    expect(screen.getByTestId("discover")).toBeEnabled();
    fireEvent.click(screen.getByTestId("discover"));
    await waitFor(() => expect(screen.getByTestId("msg").textContent).toMatch(/pass every check/));
  });
  it("shows the issuer the Company really publishes, and the checks, when the issuer does not match", async () => {
    mockApi({ post: { "/api/discover": json({ error: "issuer_mismatch", message: "The Company publishes issuer https://real-issuer.example, not the one you typed (https://other.example).", published: "https://real-issuer.example", discovery: { ok: false, checks: [{ id: "domain", ok: false, note: "organization.domain x must equal the host y" }] } }, 400) } });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    fireEvent.change(screen.getByLabelText('Company origin'), { target: { value: "https://company.example" } });
    fireEvent.change(screen.getByLabelText(/Authorization server issuer/), { target: { value: "https://other.example" } });
    fireEvent.click(screen.getByTestId("discover"));
    await waitFor(() => expect(screen.getByTestId("msg").textContent).toMatch(/real-issuer\.example/));
    expect(screen.getByLabelText("Discovery checks").textContent).toMatch(/organization\.domain/);
  });
  it("shows a warning check as 'warn' (not 'fail') and an unreachable host by name", async () => {
    mockApi({ state: { ...DISCOVERED, discovery: { ...DISCOVERED.discovery, checks: [{ id: "resource", ok: true, note: "resource matches" }, { id: "protected_resources", ok: false, level: "warn", note: "issuer metadata lists nothing" }] } } });
    render(<App />);
    toCalls();
    const list = await screen.findByLabelText("Discovery checks");
    expect(list.textContent).toMatch(/warn/);
    expect(list.textContent).not.toMatch(/fail/);
  });
  it("uses the server's recovery sentence without repeating typed URLs", async () => {
    const message = "Poppy could not reach the Company to read it (step 1). Check that the Company is running and its address is correct, then retry.";
    mockApi({ post: { "/api/discover": json({ error: "upstream", message }, 502) } });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    fireEvent.change(screen.getByLabelText("Company origin"), { target: { value: "https://company.example" } });
    fireEvent.change(screen.getByLabelText(/Authorization server issuer/), { target: { value: "https://pf.example" } });
    fireEvent.click(screen.getByTestId("discover"));
    await waitFor(() => expect(screen.getByTestId("msg").textContent).toBe(message));
    expect(screen.getByTestId("msg").textContent).not.toMatch(/company\.example|pf\.example/);
  });
  it("the resource option is off by default and is sent only when ticked", async () => {
    const authorize = vi.fn(() => json({ url: "about:blank#x", clientId: "c" }));
    mockApi({ state: DISCOVERED, post: { "/api/authorize": undefined } });
    const base = globalThis.fetch;
    globalThis.fetch = vi.fn((url, opts = {}) => (url === "/api/authorize" ? authorize(JSON.parse(opts.body)) : base(url, opts)));
    render(<App />);
    toCalls();
    const box = await screen.findByLabelText(/Send the Company as the resource/);
    expect(box).not.toBeChecked();
    await waitFor(() => expect(screen.getByTestId("signin")).toBeEnabled());
    fireEvent.click(screen.getByTestId("signin"));
    await waitFor(() => expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ resource: false, from: "steps" })));
    fireEvent.click(box);
    expect(box).toBeChecked();
    fireEvent.click(screen.getByTestId("signin"));
    await waitFor(() => expect(authorize).toHaveBeenLastCalledWith(expect.objectContaining({ resource: true })));
  });
  it("enables sign-in after discovery, and the call only once signed in", async () => {
    mockApi({ state: DISCOVERED });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("signin")).toBeEnabled());
    expect(screen.getByTestId("call")).toBeDisabled();
  });
  it("renders hostile token text as text, never markup", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    mockApi({ state: { ...DISCOVERED, signedIn: true, token: { access_token: evil, claims: { x: evil } } } });
    render(<App />);
    toToken();
    await waitFor(() => expect(screen.getByLabelText("Access token").textContent).toContain(evil));
    expect(document.querySelector("#panel-steps img")).toBeNull(); // the legitimate shell logo is not token content
  });
  it("shows token claims through the shared pane: a Form | JSON toggle, the JSON text in full view", async () => {
    mockApi({ state: { ...DISCOVERED, signedIn: true, token: { access_token: "opaque", claims: { sub: "person-1", scope: "accounts:read" } } } });
    render(<App />);
    toToken();
    const pane = await screen.findByLabelText("Token claims");
    expect(pane.tagName).toBe("PRE");
    expect(pane.textContent).toMatch(/"sub": "person-1"/);
    const toggle = screen.getByRole("group", { name: "Token claims view" });
    expect(Array.from(toggle.querySelectorAll("button"), (b) => b.textContent)).toEqual(["Form", "JSON"]);
    fireEvent.click(toggle.querySelector("button"));
    const form = screen.getByLabelText("Token claims");
    expect(form.classList.contains("json--form")).toBe(true);
    expect(form.textContent).toMatch(/person-1/);
  });
  it("says what to do next under the steps", async () => {
    mockApi();
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("step-hint").textContent).toMatch(/^Press Start flow/));
    expect(screen.getByTestId("one-click")).toHaveTextContent("Start flow");
    cleanup();
    mockApi({ state: DISCOVERED });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("step-hint").textContent).toMatch(/Sign in\. When you come back, the call runs by itself/));
  });
});

describe("back from sign-in", () => {
  const TOKEN = { access_token: "opaque", claims: { sub: "person-1" } };
  const STEP = {
    discover: { kind: "discover", request: { urls: ["https://company.example/.well-known/poppy.json"] }, response: { checks: [] } },
    authorize: { kind: "authorize", request: { url: "https://pf.example/as/authorization.oauth2?client_id=x" } },
    token: { kind: "token", request: { method: "POST", url: "https://pf.example/as/token.oauth2", body: "grant_type=authorization_code" }, response: { status: 200, body: {} } },
    call: { kind: "call", request: { method: "GET", url: "https://company.example/poppy/api/v1/me", headers: {} }, response: { status: 200, body: {} } },
  };
  const SIGNED_IN = { ...DISCOVERED, signedIn: true, token: TOKEN, steps: [STEP.discover, STEP.authorize, STEP.token] };
  const back = (q) => window.history.replaceState({}, "", `/?signin=${q}#steps`);
  afterEach(() => window.history.replaceState({}, "", "/"));
  const calls = () => globalThis.fetch.mock.calls.filter(([url, o]) => url === "/api/call" && o?.method === "POST");

  it("calls the Company once by itself after a good sign-in, and says so", async () => {
    back("ok");
    mockApi({ state: SIGNED_IN, post: { "/api/call": json({ ok: true }) } });
    render(<App />);
    await waitFor(() => expect(calls()).toHaveLength(1));
    expect(JSON.parse(calls()[0][1].body)).toEqual({ path: "/poppy/api/v1/me" });
    await waitFor(() => expect(screen.getByTestId("msg").textContent).toMatch(/^Signed in, then called the Company/));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls()).toHaveLength(1); // the refresh after the call does not trigger another
  });
  it("does not call again on a reload once the call was made", async () => {
    back("ok");
    mockApi({ state: { ...SIGNED_IN, steps: [...SIGNED_IN.steps, STEP.call] } });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("call")).toBeEnabled());
    expect(calls()).toHaveLength(0);
  });
  it("does not resume the signed call when Reset starts while state is outstanding", async () => {
    back("ok");
    mockApi();
    const realFetch = globalThis.fetch;
    let releaseState;
    const heldState = new Promise((resolve) => { releaseState = resolve; });
    globalThis.fetch = vi.fn((url, opts) => url === "/api/state" ? heldState.then(() => realFetch(url, opts)) : realFetch(url, opts));
    render(<App />);
    toCalls();
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/state")).toHaveLength(1));
    fireEvent.click(await screen.findByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u, o]) => (u === "/api/reset" || u === "/api/chat/reset") && o?.method === "POST")).toHaveLength(2));
    await act(async () => { releaseState(); await heldState; await actDelay(); });
    expect(calls()).toHaveLength(0);
  });
  it("does not call after a failed sign-in, or without one", async () => {
    back("error");
    mockApi({ state: SIGNED_IN });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("call")).toBeEnabled());
    expect(calls()).toHaveLength(0);
    cleanup();
    window.history.replaceState({}, "", "/#steps");
    mockApi({ state: SIGNED_IN });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("call")).toBeEnabled());
    expect(calls()).toHaveLength(0);
  });
});

describe("consumer shell integration", () => {
  it("a bare legacy Story link stays on Details without starting Mock; Demo clears the link", async () => {
    window.history.replaceState(null, "", "/?details=1&story=1#run");
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    dismissModal();
    const { unmount } = render(<App />);
    await screen.findByTestId("agent-run-tab");
    expect(screen.queryByTestId("console-view")).toBeNull();
    expect(screen.queryByTestId("story-bar")).toBeNull();
    expect(globalThis.fetch.mock.calls.filter(([u, o]) => u === "/api/sample" && (!o?.method || o.method === "GET"))).toHaveLength(0);
    fireEvent.click(screen.getByTestId("story-toggle-story"));
    await screen.findByTestId("story-simulated");
    fireEvent.click(screen.getByTestId("story-toggle-demo"));
    expect(localStorage.getItem(storyKey(STORY_PREFIX))).toBe("demo");
    expect(new URL(window.location.href).searchParams.has("story")).toBe(false);
    unmount();
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    render(<App />);
    await screen.findByTestId("story-toggle-story");
    fireEvent.click(screen.getByTestId("story-toggle-story"));
    expect(localStorage.getItem(storyKey(STORY_PREFIX))).toBe("story");
  });

  it("waits for an exact mock /api/info before starting an explicitly chosen Mock Story", async () => {
    const info = { hosted: true, configured: false, source: "mock", realAvailable: false };
    mockApi({ info });
    localStorage.setItem(storyKey(STORY_PREFIX), "story");
    const release = holdInfo();
    dismissModal();
    render(<App />);
    expect(screen.queryByTestId("story-bar")).toBeNull();
    expect(globalThis.fetch.mock.calls.filter(([u]) => u === "api/story" || u === "/api/story")).toHaveLength(0);
    release();
    await screen.findByTestId("story-toggle-story");
    await act(async () => { fireEvent.click(screen.getByTestId("story-toggle-story")); await new Promise((r) => setTimeout(r, 40)); });
    await waitFor(() => expect(screen.getByTestId("story-simulated")).toBeInTheDocument());
    expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "true");
    expect(globalThis.fetch.mock.calls.filter(([, o]) => o?.method === "POST")).toHaveLength(0);
  });

  it("a held Real sign-in resumes its friend-link Story only after /api/info, without a simulated chip or mode POST", async () => {
    window.history.replaceState(null, "", "/?details=1&signin=ok&story=1#run");
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "held", prompt: "What trips do I have coming up?", mark: 0 }));
    mockApi();
    localStorage.removeItem(storyKey(STORY_PREFIX)); // the friend link must work in Real too
    const release = holdInfo();
    dismissModal();
    render(<App />);
    expect(screen.queryByTestId("story-bar")).toBeNull();
    expect(globalThis.fetch.mock.calls.filter(([u]) => u === "api/story" || u === "/api/story")).toHaveLength(0);
    release();
    await waitFor(() => expect(screen.getByTestId("story-bar")).toHaveAttribute("data-step-key", "opening"));
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("story-simulated")).toBeNull();
    expect(localStorage.getItem(storyKey(STORY_PREFIX))).toBeNull(); // a friend link does not itself write a lasting preference
    expect(new URL(window.location.href).searchParams.get("story")).toBe("1");
    expect(globalThis.fetch.mock.calls.filter(([, o]) => o?.method === "POST")).toHaveLength(0);
  });

  it("starts no friend-link Story when the mode fails, is missing or is unknown", async () => {
    for (const info of ["fail", { hosted: false, configured: true, source: "unknown" }]) {
      window.history.replaceState(null, "", "/?details=1&story=1#run");
      mockApi({ info });
      dismissModal();
      const { unmount } = render(<App />);
      await waitFor(() => expect(globalThis.fetch.mock.calls.some(([u]) => u === "/api/info")).toBe(true));
      await actDelay();
      expect(screen.queryByTestId("story-bar")).toBeNull();
      expect(screen.queryByTestId("story-simulated")).toBeNull();
      expect(globalThis.fetch.mock.calls.filter(([u]) => u === "api/story" || u === "/api/story")).toHaveLength(0);
      expect(globalThis.fetch.mock.calls.filter(([, o]) => o?.method === "POST")).toHaveLength(0);
      unmount();
      document.querySelectorAll(".story-hl,.story-bub,.story-slide,.story-rail,.story-proof").forEach((e) => e.remove());
    }
  });

  it("offers Story in Real, and a Story click cannot change the server mode", async () => {
    mockApi();
    dismissModal();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    await actDelay();
    await waitFor(() => expect(screen.getByTestId("story-toggle-story")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("story-toggle-story"));
    await waitFor(() => expect(screen.getByTestId("story-bar")).toHaveAttribute("data-step-key", "opening"));
    expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/mode")).toHaveLength(0);
  });

  it("the full App retains its ordinary Details bar beside the ordinary run view", async () => {
    mockApi();
    dismissModal();
    render(<App />);
    await screen.findByTestId("agent-run-tab");
    expect(document.querySelectorAll("header.shell-bar")).toHaveLength(1);
  });

  it("desktop and phone-sheet nav share Arrow/Home/End navigation", async () => {
    mockApi(); dismissModal();
    render(<App />);
    await screen.findByRole("button", { name: "Console view" });
    fireEvent.click(screen.getByTestId("menu-button"));
    const sheetNav = screen.getByTestId("sheet-nav-why");
    sheetNav.focus();
    fireEvent.keyDown(sheetNav, { key: "End" });
    expect(window.location.hash).toBe("#talk");
    await waitFor(() => expect(screen.getByTestId("nav-talk")).toHaveFocus());
    fireEvent.keyDown(screen.getByTestId("nav-talk"), { key: "Home" });
    await waitFor(() => expect(screen.getByTestId("nav-run")).toHaveFocus());
  });

  it("announces Reset results on the agent's details view", async () => {
    window.history.replaceState(null, "", "/?details=1#run");
    mockApi({ post: { "/api/reset": json({ ok: true }) } }); dismissModal();
    render(<App />);
    await screen.findByRole("button", { name: "Console view" });
    fireEvent.click(screen.getByTestId("reset"));
    const announcement = document.querySelector('[data-testid="agent-reset-status"]');
    expect(announcement).not.toBeNull();
    await waitFor(() => expect(document.querySelector('[data-testid="agent-reset-status"]')).toHaveTextContent(/Reset: your sign-in/));
    expect(document.querySelector("main")).toContainElement(announcement);
  });

  it("bridges the real phone-sheet Reset to the agent's Start over exactly once", async () => {
    mockApi(); dismissModal();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    await act(async () => {});
    const onStart = vi.fn();
    window.addEventListener("lab:top-menu-reset", onStart);
    try {
      fireEvent.click(screen.getByTestId("menu-button"));
      fireEvent.click(screen.getByTestId("sheet-reset"));
      expect(onStart).toHaveBeenCalledOnce();
      expect(screen.queryByTestId("menu-sheet")).toBeNull();
    } finally { window.removeEventListener("lab:top-menu-reset", onStart); }
  });

  it("desktop and phone Reset each run Start over once after a completed run", async () => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false }, post: { "/api/reset": json({ ok: true }), "/api/chat/reset": json({ ok: true }) } });
    const appFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, opts = {}) => url === "/api/sample" ? json({ steps: [], hops: [{ n: 1, kind: "poppy-session-call", from: "agent", to: "api", verdict: "ok", request: { method: "GET", url: "https://company.example/poppy/api/v1/me" }, response: { status: 200, body: { user_id: "example-person" } } }] }) : appFetch(url, opts));
    dismissModal();
    render(<App />);
    await screen.findByTestId("composer-input");
    const sample = async () => {
      fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(screen.getByTestId("turn-answer-text")).toHaveTextContent("Company answered"));
    };
    await sample();
    const onStart = vi.fn();
    window.addEventListener("lab:top-menu-reset", onStart);
    try {
      fireEvent.click(screen.getByTestId("reset"));
      // The canonical kit emits once. Agent run's idempotent listener and callback path still
      // perform only one local Start over; App alone issues the two server Reset requests.
      expect(onStart).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url, options]) => url === "/api/chat/reset" && options?.method === "POST")).toHaveLength(1));
      await waitFor(() => expect(screen.queryAllByTestId("turn")).toHaveLength(0));
      await sample();
      fireEvent.click(screen.getByTestId("menu-button"));
      fireEvent.click(screen.getByTestId("sheet-reset"));
      expect(onStart).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url, options]) => url === "/api/chat/reset" && options?.method === "POST")).toHaveLength(2));
      await waitFor(() => expect(screen.queryAllByTestId("turn")).toHaveLength(0));
    } finally { window.removeEventListener("lab:top-menu-reset", onStart); }
  });

  it("retains an older Reset failure after a newer successful attempt completes", async () => {
    let oldWorkspace;
    let oldChat;
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    const appFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, opts = {}) => {
      if (url === "/api/reset" && !oldWorkspace) return new Promise((resolve) => { oldWorkspace = () => resolve(json({ error: "reset failed" }, 500)); });
      if (url === "/api/chat/reset" && !oldChat) return new Promise((resolve) => { oldChat = () => resolve(json({ error: "reset failed" }, 500)); });
      return appFetch(url, opts);
    });
    dismissModal();
    render(<App />);
    await screen.findByTestId("composer-input");
    fireEvent.click(screen.getByTestId("reset"));
    fireEvent.click(screen.getByTestId("reset"));
    await actDelay();
    expect(oldWorkspace).toBeTypeOf("function");
    expect(oldChat).toBeTypeOf("function");
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/sample")).toHaveLength(0);
    await act(async () => { oldWorkspace(); oldChat(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(document.querySelector('[data-testid="agent-reset-status"]')).toHaveTextContent(/Reset failed/));
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/sample")).toHaveLength(0);
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
  });

  it.each(["pending", "failed"])("keeps Agent-run resume and sign-in actions behind a %s Reset", async (kind) => {
    window.history.replaceState(null, "", "/?details=1&signin=ok#run");
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "resume", prompt: "What trips do I have coming up?", mark: 0 }));
    mockApi({ state: { ...DISCOVERED, signedIn: true, token: {}, steps: [{ kind: "token", response: { status: 200 } }] } });
    const realFetch = globalThis.fetch;
    let releaseState;
    const heldState = new Promise((resolve) => { releaseState = resolve; });
    globalThis.fetch = vi.fn((url, opts) => {
      if (url === "/api/state") return heldState.then(() => realFetch(url, opts));
      if (kind === "failed" && url === "/api/reset") return json({ error: "reset failed" }, 500);
      return realFetch(url, opts);
    });
    render(<App />);
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/state")).toHaveLength(1));
    fireEvent.click(await screen.findByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u, o]) => (u === "/api/reset" || u === "/api/chat/reset") && o?.method === "POST")).toHaveLength(2));
    // Reset removes the visible beat; release the held prerequisite to prove its continuation cannot send.
    await act(async () => { releaseState(); await heldState; await actDelay(); });
    if (kind === "failed") await waitFor(() => expect(screen.getByTestId("agent-reset-status")).toHaveTextContent(/Reset failed/));
    expect(globalThis.fetch.mock.calls.filter(([u, o]) => o?.method === "POST" && ["/api/call", "/api/recordings/cancel"].includes(u))).toHaveLength(0);
  });

  it.each(["pending", "failed"])("keeps Step-by-step actions behind a %s Reset", async (kind) => {
    onSteps();
    mockApi({ state: { ...DISCOVERED, signedIn: true, token: {}, steps: [] }, post: { "/api/discover": json({ ok: true, poppy: { auth: { scopes: { "accounts:read": "Read" } } } }) } });
    const realFetch = globalThis.fetch;
    const releaseResets = [];
    globalThis.fetch = vi.fn((url, opts) => {
      if (kind === "pending" && (url === "/api/reset" || url === "/api/chat/reset")) return new Promise((resolve) => { releaseResets.push(() => resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) })); });
      if (kind === "failed" && url === "/api/reset") return json({ error: "reset failed" }, 500);
      return realFetch(url, opts);
    });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("call")).toBeEnabled());
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u, o]) => (u === "/api/reset" || u === "/api/chat/reset") && o?.method === "POST")).toHaveLength(2));
    for (const id of ["one-click", "discover", "signin", "call"]) expect(screen.getByTestId(id)).toBeDisabled();
    for (const id of ["one-click", "discover", "signin", "call"]) await act(async () => { screen.getByTestId(id).click(); await actDelay(); });
    if (kind === "pending") await act(async () => { releaseResets.forEach((release) => release()); await actDelay(); });
    if (kind === "failed") {
      await waitFor(() => expect(screen.getByTestId("shell-reset-status")).toHaveTextContent(/Reset failed/));
      expect(screen.getByTestId("reset-error")).toHaveTextContent(/Workspace Reset failed.*Press Reset/);
    } else {
      await waitFor(() => expect(screen.getByTestId("shell-reset-status")).toHaveTextContent(/step log are cleared/));
    }
    expect(globalThis.fetch.mock.calls.filter(([u, o]) => o?.method === "POST" && ["/api/discover", "/api/authorize", "/api/call"].includes(u))).toHaveLength(0);
  });

  it("does not continue a one-click flow into authorization when Reset intervenes", async () => {
    onSteps();
    mockApi();
    const realFetch = globalThis.fetch;
    let releaseDiscovery;
    const heldDiscovery = new Promise((resolve) => { releaseDiscovery = resolve; });
    globalThis.fetch = vi.fn((url, opts) => {
      if (url === "/api/discover") return heldDiscovery.then(() => json({ ok: true, poppy: { auth: { scopes: { "accounts:read": "Read" } } } }));
      return realFetch(url, opts);
    });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("one-click")).toBeEnabled());
    fireEvent.click(screen.getByTestId("one-click"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/discover")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u, o]) => (u === "/api/reset" || u === "/api/chat/reset") && o?.method === "POST")).toHaveLength(2));
    await act(async () => { releaseDiscovery(); await heldDiscovery; await actDelay(); });
    expect(globalThis.fetch.mock.calls.filter(([u, o]) => u === "/api/authorize" && o?.method === "POST")).toHaveLength(0);
  });

  it("does not republish stale Step-by-step evidence from an invalidated cleanup", async () => {
    const signedIn = { ...DISCOVERED, signedIn: true, token: { claims: { sub: "before-reset" } }, steps: [] };
    mockApi({ state: signedIn, post: { "/api/discover": json({ ok: true, poppy: { auth: { scopes: { "accounts:read": "Read" } } } }) } });
    const realFetch = globalThis.fetch;
    let releaseDiscovery;
    const heldDiscovery = new Promise((resolve) => { releaseDiscovery = resolve; });
    let releaseCleanup;
    const heldCleanup = new Promise((resolve) => { releaseCleanup = resolve; });
    let stateReads = 0;
    globalThis.fetch = vi.fn((url, opts = {}) => {
      if (url === "/api/discover" && opts.method === "POST") return heldDiscovery.then(() => realFetch(url, opts));
      if (url === "/api/state" && ++stateReads === 3) return heldCleanup.then(() => json(signedIn));
      if (url === "/api/state" && stateReads > 1) return json(STATE);
      return realFetch(url, opts);
    });
    const workspaceReset = { pending: [], error: null, revision: 0, blocked() { return false; } };
    const { rerender } = render(<RunPanel info={READY_REAL} resetSignal={0} workspaceReset={workspaceReset} />);
    fireEvent.click(screen.getByTestId("pager-next"));
    fireEvent.click(screen.getByTestId("pager-next"));
    await screen.findByTestId("who-is-this");
    fireEvent.click(screen.getByTestId("pager-prev"));
    fireEvent.click(screen.getByTestId("pager-prev"));
    fireEvent.click(screen.getByTestId("one-click"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u, o]) => u === "/api/discover" && o?.method === "POST")).toHaveLength(1));
    workspaceReset.revision += 1;
    rerender(<RunPanel info={READY_REAL} resetSignal={1} workspaceReset={workspaceReset} />);
    await waitFor(() => expect(stateReads).toBe(2));
    await act(async () => { releaseDiscovery(); await heldDiscovery; await actDelay(); });
    fireEvent.click(screen.getByTestId("pager-next"));
    fireEvent.click(screen.getByTestId("pager-next"));
    await screen.findByTestId("no-token");
    await act(async () => { releaseCleanup(); await heldCleanup; await actDelay(); });
    expect(screen.getByTestId("no-token")).toBeInTheDocument();
    expect(screen.queryByTestId("who-is-this")).toBeNull();
  });

  it("does not let a pre-Reset state response restore evidence or resume sign-in", async () => {
    window.history.replaceState(null, "", "/?signin=ok#steps");
    const signedIn = { ...DISCOVERED, signedIn: true, token: { claims: { sub: "before-reset" } }, steps: [{ kind: "token", response: { status: 200 } }] };
    mockApi({ post: { "/api/call": json({ ok: true, steps: [{ kind: "call" }] }) } });
    const realFetch = globalThis.fetch;
    let releaseInitial;
    const initial = new Promise((resolve) => { releaseInitial = resolve; });
    let stateReads = 0;
    globalThis.fetch = vi.fn((url, opts) => {
      if (url === "/api/state" && ++stateReads === 1) return initial.then(() => json(signedIn));
      if (url === "/api/state") return json(STATE);
      return realFetch(url, opts);
    });
    const workspaceReset = { pending: [], error: null, revision: 0, blocked() { return false; } };
    const { rerender } = render(<RunPanel info={READY_REAL} resetSignal={0} workspaceReset={workspaceReset} />);
    await screen.findByRole("heading", { name: "The calls" });
    await act(async () => {
      workspaceReset.revision += 1;
      rerender(<RunPanel info={READY_REAL} resetSignal={1} workspaceReset={workspaceReset} />);
    });
    await waitFor(() => expect(stateReads).toBe(2));
    await act(async () => { releaseInitial(); await initial; await actDelay(); });
    expect(globalThis.fetch.mock.calls.filter(([u, o]) => u === "/api/call" && o?.method === "POST")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("pager-next"));
    expect(screen.getByTestId("no-token")).toBeInTheDocument();
    expect(screen.queryByTestId("who-is-this")).toBeNull();
  });

  it("does not revive the signed-in automatic call after Reset completes", async () => {
    window.history.replaceState(null, "", "/?signin=ok#steps");
    const signedIn = { ...DISCOVERED, signedIn: true, token: { claims: { sub: "before-reset" } }, steps: [{ kind: "token", response: { status: 200 } }] };
    let releaseInfo;
    const info = new Promise((resolve) => { releaseInfo = () => { infoReleased = true; resolve(); }; });
    let infoReleased = false;
    let releaseInitial;
    const initial = new Promise((resolve) => { releaseInitial = resolve; });
    let releaseCleared;
    const cleared = new Promise((resolve) => { releaseCleared = resolve; });
    let stateReads = 0;
    const calls = () => globalThis.fetch.mock.calls.filter(([url, o]) => url === "/api/call" && o?.method === "POST");
    globalThis.fetch = vi.fn((url, opts = {}) => {
      if (url === "/api/info") return info.then(() => json({ hosted: false, configured: true, source: "real", realAvailable: true }));
      if (url === "/api/state" && ++stateReads === 1) return initial.then(() => json(signedIn));
      if (url === "/api/state") return cleared.then(() => json(STATE));
      if (url.startsWith("/api/cast")) return json({ verticals: [], cast: {}, talkTrack: [] });
      if (url === "/api/story" || url === "api/story") return json({ overrides: null });
      if (url.startsWith("/api/diagram")) return json({ title: "t", intro: "i", nodes: [], steps: [] });
      if (url === "/api/reset" || url === "/api/chat/reset") return json({ ok: true });
      if (url === "/api/call" && opts.method === "POST") return json({ ok: true });
      return json({ error: "nope" }, 404);
    });
    render(<App />);
    await act(async () => { releaseInfo(); await info; });
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(stateReads).toBe(1));
    await waitFor(() => expect(screen.getByTestId("call")).toBeDisabled());
    await act(async () => {});
    // Signed-in state exists, but the initial response has not arrived.
    expect(screen.getByTestId("call")).toBeDisabled();
    expect(calls()).toHaveLength(0);
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(stateReads).toBe(2));
    await screen.findByText(/Reset: your sign-in, agent conversation and step log are cleared/);
    // The pre-Reset response is stale: releasing it must not restore sign-in or auto-call.
    await act(async () => { releaseInitial(); await initial; });
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    await act(async () => {});
    expect(calls()).toHaveLength(0);
    await act(async () => { releaseCleared(); await cleared; });
    await waitFor(() => expect(screen.getByTestId("call")).toBeDisabled());
    expect(calls()).toHaveLength(0);
  });

  it("does not let a pre-Reset rejected read erase the Reset-cleared state", async () => {
    mockApi();
    const realFetch = globalThis.fetch;
    let rejectInitial;
    const initial = new Promise((resolve, reject) => { rejectInitial = reject; });
    let stateReads = 0;
    globalThis.fetch = vi.fn((url, opts) => {
      if (url === "/api/state" && ++stateReads === 1) return initial;
      if (url === "/api/state") return json(STATE);
      return realFetch(url, opts);
    });
    const workspaceReset = { pending: [], error: null, revision: 0, blocked() { return false; } };
    const { rerender } = render(<RunPanel info={READY_REAL} resetSignal={0} workspaceReset={workspaceReset} />);
    await act(async () => {
      workspaceReset.revision += 1;
      rerender(<RunPanel info={READY_REAL} resetSignal={1} workspaceReset={workspaceReset} />);
    });
    await waitFor(() => expect(stateReads).toBe(2));
    toToken();
    await screen.findByTestId("no-token");
    await act(async () => { rejectInitial(new Error("old state failure")); await initial.catch(() => {}); await actDelay(); });
    expect(screen.getByTestId("no-token")).toBeInTheDocument();
  });

  it.each(["pending", "failed"])("invalidates a Mock continuation during a %s Reset", async (kind) => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    const realFetch = globalThis.fetch;
    let firstSample = true;
    const heldSamples = [];
    globalThis.fetch = vi.fn((url, opts) => {
      if (url === "/api/sample" && firstSample) { firstSample = false; return new Promise((resolve) => heldSamples.push(() => resolve({ ok: true, status: 200, json: () => Promise.resolve({ note: "Stubbed example", hops: [{ n: 1, kind: "prompt", from: "browser", to: "agent", verdict: "ok", fact: "done", title: "Stubbed hop" }] }) }))); }
      if (kind === "failed" && url === "/api/reset") return json({ error: "reset failed" }, 500);
      return realFetch(url, opts);
    });
    localStorage.removeItem("agent-run.chat:/poppy-demo/");
    dismissModal();
    render(<App />);
    await screen.findByTestId("composer-input");
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(heldSamples).toHaveLength(1));
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u, o]) => (u === "/api/reset" || u === "/api/chat/reset") && o?.method === "POST")).toHaveLength(2));
    await act(async () => { heldSamples.shift()(); await actDelay(); });
    expect(screen.queryByTestId("turn")).toBeNull();
    if (kind === "failed") await waitFor(() => expect(screen.getByTestId("agent-reset-status")).toHaveTextContent(/Reset failed/));
    expect(globalThis.fetch.mock.calls.filter(([u, o]) => o?.method === "POST" && ["/api/discover", "/api/authorize", "/api/call", "/api/chat"].includes(u))).toHaveLength(0);
  });

  it.each(["discover", "authorize", "chat"])("invalidates an Agent-run %s continuation when Reset intervenes", async (endpoint) => {
    mockApi({ state: { ...DISCOVERED, seq: 4, steps: [{ kind: "par" }], hops: [] }, post: { "/api/discover": json({ ok: true }) }, info: { hosted: false, configured: true, source: "real", realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example" }, chatAgent: { live: endpoint === "chat", model: "stub-model" } } });
    const realFetch = globalThis.fetch;
    let releaseRequest;
    const heldRequest = new Promise((resolve) => { releaseRequest = resolve; });
    globalThis.fetch = vi.fn((url, opts) => {
      if (url === `/api/${endpoint}`) return heldRequest.then(() => json({ ok: true, url: "https://pf.example/stub", reply: "Late stubbed answer", runGeneration: 4 }));
      return realFetch(url, opts);
    });
    render(<App />);
    await screen.findByTestId("composer-input");
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    if (screen.getByTestId("mode-modal-ok")) await act(async () => { screen.getByTestId("mode-modal-ok").click(); });
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    await waitFor(() => expect(screen.getByTestId("composer-input")).toHaveValue("What trips do I have coming up?"));
    await act(async () => { screen.getByTestId("composer-send").click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u, o]) => u === `/api/${endpoint}` && o?.method === "POST"), JSON.stringify({ requests: globalThis.fetch.mock.calls.map(([u]) => u), agent: screen.getByTestId("agent-column").textContent })).toHaveLength(1));
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u, o]) => (u === "/api/reset" || u === "/api/chat/reset") && o?.method === "POST")).toHaveLength(2));
    await act(async () => { releaseRequest(); await heldRequest; await actDelay(); });
    expect(screen.queryByTestId("signin-go")).toBeNull();
    expect(screen.queryByTestId("turn-answer-text")).toBeNull();
    expect(screen.queryByTestId("turn")).toBeNull();
    expect(sessionStorage.getItem("pat.ask")).toBeNull();
  });

  it.each(["successful", "failed"])("clears saved conversation, Story and sign-in continuation on an off-tab %s Reset", async (kind) => {
    window.history.replaceState(null, "", "/?details=1&signin=ok&keep=1#run");
    sessionStorage.setItem("pat.ask", JSON.stringify({ id: "off-tab-reset", prompt: "Abandoned sign-in request", mark: 0 }));
    mockApi({ post: { "/api/reset": kind === "failed" ? json({ error: "reset failed" }, 500) : json({ ok: true }) } });
    const releaseResets = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, opts = {}) => {
      if (url === "/api/reset" || url === "/api/chat/reset") return new Promise((resolve) => { releaseResets.push(() => resolve(json(kind === "failed" && url === "/api/reset" ? { error: "reset failed" } : { ok: true }, kind === "failed" && url === "/api/reset" ? 500 : 200))); });
      return realFetch(url, opts);
    });
    const releaseInfo = holdInfo();
    dismissModal();
    saveChat(STORY_PREFIX, [{ id: "saved", you: "Saved request", answer: "Saved answer", done: true }]);
    expect(loadChat(STORY_PREFIX).map((t) => t.you)).toEqual(["Saved request"]);
    render(<App />);
    expect(screen.getByRole("link", { name: "Step by step" })).toBeInTheDocument();
    // Navigate synchronously, before effects run or /api/info can release the saved resume.
    fireEvent.click(screen.getByRole("link", { name: "Step by step" }));
    await waitFor(() => expect(screen.queryByTestId("composer-input")).toBeNull());
    expect(sessionStorage.getItem("pat.ask")).not.toBeNull();
    await act(async () => { releaseInfo(); });
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    expect(sessionStorage.getItem("pat.ask")).not.toBeNull();
    // Remember Story again after leaving its full-screen host, then Reset must revoke that next-visit choice too.
    localStorage.setItem(storyKey(STORY_PREFIX), "story");
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/reset" || u === "/api/chat/reset")).toHaveLength(2));
    expect(sessionStorage.getItem("pat.ask")).toBeNull();
    expect(new URL(window.location.href).searchParams.get("keep")).toBe("1");
    expect(new URL(window.location.href).searchParams.has("signin")).toBe(false);
    await act(async () => { releaseResets.forEach((release) => release()); await actDelay(); });
    expect(loadChat(STORY_PREFIX)).toEqual([]);
    expect(localStorage.getItem(storyKey(STORY_PREFIX))).toBe("demo");
    // Prove the browser's saved data is empty without trivially saving through the product helper under test.
    expect(sessionStorage.getItem("agent-run.chat:/poppy-demo/")).toBeNull();
    expect(sessionStorage.getItem("pat.ask")).toBeNull();
    expect(new URL(window.location.href).searchParams.get("keep")).toBe("1");
    expect(new URL(window.location.href).searchParams.has("signin")).toBe(false);
    expect(window.location.hash).toBe("#steps");
    fireEvent.click(screen.getByRole("link", { name: "Agent run" }));
    await waitFor(() => expect(screen.getByTestId("composer-input")).toBeInTheDocument());
    await actDelay();
    expect(screen.queryByText("Saved request")).toBeNull();
    expect(screen.queryByText("Saved answer")).toBeNull();
    expect(screen.queryByText("Abandoned sign-in request")).toBeNull();
    expect(screen.queryByTestId("turn")).toBeNull();
    expect(screen.getByTestId("story-toggle-demo")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("story-simulated")).toBeNull();
    expect(globalThis.fetch.mock.calls.filter(([, o]) => o?.method === "POST")).toHaveLength(2);
  });

  it.each([
    ["an HTTP failure", json({ error: "reset failed" }, 500)],
    ["a transport failure", () => Promise.reject(new Error("socket closed"))],
  ])(
"fails closed for a new Mock send after %s, then recovers only after a successful Reset", async (_label, failure) => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    let fail = true;
    const appFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, opts = {}) => {
      if (url === "/api/sample") return json({ steps: [], hops: [
        { n: 1, kind: "prompt", from: "browser", to: "agent", verdict: "ok", request: {}, response: {} },
        { n: 2, kind: "poppy-session-call", from: "agent", to: "api", verdict: "ok", request: { method: "GET", url: "https://company.example/poppy/api/v1/me" }, response: { status: 200, body: { user_id: "example-person" } } },
      ] });
      if (url !== "/api/reset" || !fail) return appFetch(url, opts);
      fail = false;
      return typeof failure === "function" ? failure() : failure;
    });
    dismissModal();
    render(<App />);
    const input = await screen.findByTestId("composer-input");
    fireEvent.change(input, { target: { value: "Show me Poppy" } });
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/chat/reset")).toHaveLength(1));
    await waitFor(() => expect(document.querySelector('[data-testid="agent-reset-status"]')).toHaveTextContent(/Workspace Reset failed/));
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("composer-step")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(globalThis.fetch.mock.calls.some(([url]) => url === "/api/sample")).toBe(false);
    await act(async () => { fireEvent.click(screen.getByTestId("reset")); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(document.querySelector('[data-testid="agent-reset-status"]')).toHaveTextContent(/step log are cleared/));
    fireEvent.change(document.querySelector('[data-testid="composer-input"]'), { target: { value: "What trips do I have coming up?" } });
    await waitFor(() => expect(screen.getByTestId("composer-send")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/sample")).toHaveLength(1));
  });

  it("fails closed after an agent-conversation Reset failure and releases after both Reset calls succeed", async () => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    let fail = true;
    const appFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, opts = {}) => {
      if (url !== "/api/chat/reset" || !fail) return appFetch(url, opts);
      fail = false;
      return json({ error: "chat reset failed" }, 500);
    });
    dismissModal();
    render(<App />);
    await screen.findByTestId("composer-input");
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "Show me Poppy" } });
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(document.querySelector('[data-testid="agent-reset-status"]')).toHaveTextContent(/Agent conversation Reset failed/));
    const send = screen.getByTestId("composer-send");
    expect(send).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(send);
    expect(globalThis.fetch.mock.calls.some(([url]) => url === "/api/sample")).toBe(false);
    await act(async () => { fireEvent.click(screen.getByTestId("reset")); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(document.querySelector('[data-testid="agent-reset-status"]')).toHaveTextContent(/step log are cleared/));
    fireEvent.change(document.querySelector('[data-testid="composer-input"]'), { target: { value: "What trips do I have coming up?" } });
    await waitFor(() => expect(screen.getByTestId("composer-send")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/sample")).toHaveLength(1));
  });

     it("retains an overlapping off-tab workspace Reset and its failure after returning to Agent run", async () => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    const releases = [];
    const appFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, opts = {}) => url === "/api/reset" && opts?.method === "POST" ? new Promise((resolve) => releases.push(() => resolve(json({ error: "reset failed" }, 500)))) : appFetch(url, opts));
    dismissModal();
    render(<App />);
    await screen.findByTestId("composer-input");
    act(() => { window.location.hash = "#diagram"; });
    await waitFor(() => expect(screen.queryByTestId("composer-input")).toBeNull());
    fireEvent.click(screen.getByTestId("reset"));
    // Diagram may issue GET /api/reset. Only the visitor's POST owns the Reset barrier.
    // This request is absent on 9e3dbad because the mounted Agent run owned the only listener.
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url, opts]) => url === "/api/chat/reset" && opts?.method === "POST")).toHaveLength(1));
    act(() => { window.location.hash = "#run"; });
    const input = await screen.findByTestId("composer-input");
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(input, { target: { value: "Show me Poppy" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(globalThis.fetch.mock.calls.some(([url]) => url === "/api/sample")).toBe(false);
    await act(async () => { releases[0](); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(document.querySelector('[data-testid="agent-reset-status"]')).toHaveTextContent(/Workspace Reset failed/));
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(globalThis.fetch.mock.calls.some(([url]) => url === "/api/sample")).toBe(false);
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
  });

  it("clears an empty conversation draft synchronously and still resets the server conversation once", async () => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    dismissModal();
    render(<App />);
    const input = await screen.findByTestId("composer-input");
    fireEvent.change(input, { target: { value: "unsent draft" } });
    expect(input).toHaveValue("unsent draft");
    fireEvent.click(screen.getByTestId("reset"));
    expect(input).toHaveValue("");
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/chat/reset")).toHaveLength(1));
    expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/reset")).toHaveLength(1);
  });

  it("blocks a new run until overlapping workspace resets finish, without a late clear", async () => {
    const releases = [];
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false }, post: { "/api/chat/reset": json({ ok: true }) } });
    const appFetch = globalThis.fetch;
    let samples = 0;
    globalThis.fetch = vi.fn((url, opts = {}) => url === "/api/sample" ? (samples += 1, json({ steps: [], hops: [{ n: 1, kind: "prompt", from: "browser", to: "agent", verdict: "ok", request: {}, response: {} }] })) : url === "/api/reset" ? new Promise((resolve) => releases.push(() => resolve({ ok: true }))) : appFetch(url, opts));
    dismissModal();
    render(<App />);
    await screen.findByTestId("composer-input");
    fireEvent.click(screen.getByTestId("reset"));
    fireEvent.click(screen.getByTestId("reset")); // a later explicit Reset while the first backend reset is held
    expect(releases).toHaveLength(2); // one workspace reset per visitor click, phone included
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
    expect(samples).toBe(0);
    expect(screen.queryAllByTestId("turn")).toHaveLength(0);
    await act(async () => { releases[0](); });
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true"); // the second callback's backend reset still owns the barrier
    await act(async () => { releases[1](); });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(screen.getAllByTestId("turn")).toHaveLength(1));
    expect(samples).toBe(1);
  });

  it("phone Reset clears a finished conversation and its unsent draft", async () => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false }, post: { "/api/reset": json({ ok: true }), "/api/chat/reset": json({ ok: true }) } });
    const appFetch = globalThis.fetch;
    const sample = { steps: [], hops: [{ n: 1, kind: "prompt", from: "browser", to: "agent", verdict: "ok", request: {}, response: {} }] };
    globalThis.fetch = vi.fn((url, opts = {}) => url === "/api/sample" ? json(sample) : appFetch(url, opts));
    dismissModal();
    render(<App />);
    const composer = await screen.findByTestId("composer-input");
    fireEvent.change(composer, { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getAllByTestId("turn")).toHaveLength(1));
    fireEvent.change(composer, { target: { value: "Unsent question" } });
    fireEvent.click(screen.getByTestId("menu-button"));
    fireEvent.click(screen.getByTestId("sheet-reset"));
    await waitFor(() => expect(screen.queryAllByTestId("turn")).toHaveLength(0));
    expect(screen.getByTestId("composer-input")).toHaveValue("");
    expect(globalThis.fetch.mock.calls.filter(([url, options]) => url === "/api/chat/reset" && options?.method === "POST")).toHaveLength(1);
    expect(globalThis.fetch.mock.calls.filter(([url, options]) => url === "/api/reset" && options?.method === "POST")).toHaveLength(1);
    expect(screen.queryByTestId("menu-sheet")).toBeNull();
  });
});

describe("shell", () => {
  beforeEach(() => { window.history.replaceState(null, "", "/?details=1#run"); });
  it("shell bar first (brand, then the TopMenu with the nav pills in it and one mode switch), then <main> with no simulation banner in it", async () => {
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-modal")).toHaveAttribute("data-mode", "mock"));
    const bar = document.querySelector("header.shell-bar");
    expect(bar).not.toBeNull();
    expect(document.querySelector(".app").firstElementChild).toBe(bar);
    expect(bar.parentElement.querySelector("[data-testid=agent-run-tab]").tagName).toBe("SECTION");
    expect(bar.querySelector(".shell-brand__logo")).toHaveAttribute("alt", "Ping Identity");
    expect(bar.querySelector(".shell-brand__logo")).toHaveAttribute("src", "./branding/ping-identity.svg");
    expect(bar.querySelector("[data-testid=mode-badge]")).toBeNull(); // one mode control: the TopMenu's switch
    expect(bar.querySelector("[data-testid=mode-mock]")).toHaveAttribute("aria-pressed", "true");
    expect(bar.querySelector('[aria-current="page"]')).toHaveTextContent("Agent run");
    expect(bar.querySelector("[data-testid=top-menu]")).toHaveClass("shell-right");
    expect(screen.queryByTestId("banner")).toBeNull();
    expect(document.querySelector("main > .banner")).toBeNull();
    expect(document.querySelectorAll("h1").length).toBeLessThanOrEqual(1);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getByTestId("agent-run-tab")).toContainElement(screen.getByRole("main"));
  });
  it("the diagram has one named heading and one main landmark, including when it fails", async () => {
    dismissModal();
    mockApi();
    render(<App />);
    await screen.findByTestId("agent-run-tab");
    fireEvent.click(screen.getByRole("link", { name: "Diagram" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /simulate/i })).toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "Poppy protocol flow", level: 1 })).toBeInTheDocument();
    expect(screen.getAllByRole("main")).toHaveLength(1);
    globalThis.fetch = vi.fn((url) => url.startsWith("/api/diagram") ? json({}, 500) : json({}));
    fireEvent.click(screen.getByRole("link", { name: "Why Poppy" }));
    fireEvent.click(screen.getByRole("link", { name: "Diagram" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the diagram");
    expect(screen.getByRole("heading", { name: "Poppy protocol flow", level: 1 })).toBeInTheDocument();
  });
  it("the mode switch says Real when the server runs real", async () => {
    mockApi();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
  });
  it("nav pills switch by click and arrow keys, and the hash follows", async () => {
    dismissModal();
    mockApi();
    render(<App />);
    fireEvent.click(screen.getByRole("link", { name: "Talk track" }));
    expect(window.location.hash).toBe("#talk");
    expect(screen.getByRole("link", { name: "Talk track" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText("Why two headers")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("link", { name: "Talk track" }), { key: "ArrowRight" });
    expect(screen.getByRole("link", { name: "Agent run" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Talk track" })).not.toHaveAttribute("aria-current");
  });
  it("Ctrl/Cmd+P (print) does not toggle presenter mode, and Home/End move across the nav pills", async () => {
    dismissModal();
    mockApi();
    render(<App />);
    // One modifier per assertion: a combined sequence toggles on and back off and can pass with the guard removed.
    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    expect(screen.queryByTestId("presenter-say")).toBeNull();
    fireEvent.keyDown(window, { key: "P", metaKey: true });
    expect(screen.queryByTestId("presenter-say")).toBeNull();
    fireEvent.keyDown(screen.getByRole("link", { name: "Agent run" }), { key: "End" });
    expect(screen.getByRole("link", { name: "Talk track" })).toHaveAttribute("aria-current", "page");
    fireEvent.keyDown(screen.getByRole("link", { name: "Talk track" }), { key: "Home" });
    expect(screen.getByRole("link", { name: "Agent run" })).toHaveAttribute("aria-current", "page");
  });
  it("presenter mode shows the talk track; Esc leaves it", async () => {
    dismissModal();
    mockApi();
    onSteps();
    render(<App />);
    fireEvent.keyDown(window, { key: "p" });
    expect(screen.getByTestId("presenter-say")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("presenter-say")).toBeNull();
  });
  it("teaching stays off the Agent run tab (criterion 26): no intro line and no presenter talk track there, both still on the other tabs", async () => {
    dismissModal();
    mockApi();
    render(<App />);
    expect(screen.getByRole("link", { name: "Agent run" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByText(/^Play the personal agent from the Personal Agent Protocol/)).toBeNull();
    fireEvent.keyDown(window, { key: "p" });
    expect(screen.queryByTestId("presenter-say")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("link", { name: "Step by step" }));
    expect(screen.getByText(/^Play the personal agent from the Personal Agent Protocol/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "p" });
    expect(screen.getByTestId("presenter-say")).toBeInTheDocument();
  });
  it("Reset calls the server", async () => {
    mockApi();
    render(<App />);
    fireEvent.click(screen.getByTestId("reset"));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/reset", expect.objectContaining({ method: "POST" })));
  });
  it("the diagram tab loads the flow with Simulate and Reset controls", async () => {
    mockApi();
    render(<App />);
    fireEvent.click(screen.getByRole("link", { name: "Diagram" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /simulate/i })).toBeInTheDocument());
    expect(screen.getAllByRole("button", { name: /reset/i }).length).toBeGreaterThanOrEqual(2); // the page's and the diagram's
  });
});

describe("one-click defaults", () => {
  beforeEach(onSteps);
  it("pre-fills the Company origin and issuer from /api/info defaults so the visitor can 1-click run", async () => {
    const withDefaults = { hosted: false, configured: true, agentClientId: "https://agent.example/client.json", source: "real", realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031", scope: "accounts:read" } };
    mockApi({
      info: withDefaults,
      post: {
        "/api/discover": json({ ok: true, checks: [], poppy: { auth: { scopes: { "accounts:read": "Read" } } } }),
        "/api/authorize": json({ url: "https://pf.example:9031/as/authorization.oauth2?client_id=x" }),
      },
    });
    render(<App />);
    toCalls();
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    // the form is pre-filled from the deployment's defaults
    expect(screen.getByLabelText("Company origin").value).toBe("https://company.example");
    expect(screen.getByLabelText(/Authorization server issuer/).value).toBe("https://pf.example:9031");
    // one click: discover then authorize, and the browser is sent to PingFederate
    const loc = window.location;
    try {
      delete window.location;
      window.location = { assign: vi.fn() };
      fireEvent.click(screen.getByTestId("one-click"));
      await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith(expect.stringContaining("/as/authorization.oauth2")));
    } finally { window.location = loc; }
  });
});

describe("the lab opens on the agent chat (sweep §5: the default tab is the agent)", () => {
  beforeEach(() => { vi.stubEnv("VITE_START_VIEW", ""); });
  it("a fresh load with no hash lands on the Agent run tab, and #chat (the old chat tab) opens it too", async () => {
    dismissModal();
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    render(<App />);
    await waitFor(() => expect(screen.getByRole("link", { name: "Agent run" })).toHaveAttribute("aria-current", "page"));
    await screen.findByTestId("console-view");
    expect(screen.getByTestId("agent-column")).toBeInTheDocument();
    expect(screen.queryByTestId("one-click")).toBeNull(); // no Run button on the agent view
    cleanup();
    window.location.hash = "#chat";
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("console-view")).toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Agent run" })).toHaveAttribute("aria-current", "page");
  });
  it("the agent view on a fresh Mock load greets, has left-column presets and a type box with Send, and no inside-Chat suggestions", async () => {
    dismissModal();
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } } });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("console-view")).toBeInTheDocument());
    expect(screen.getByTestId("starters")).toHaveTextContent("Your personal agent");
    expect(screen.getByRole("region", { name: "Preset prompts" })).toBeInTheDocument();
    expect(screen.queryByTestId("wtt")).toBeNull(); // no Try one chips beneath Chat
    expect(screen.queryByTestId("wtt-select")).toBeNull(); // no All prompts picker beneath Chat
    expect(screen.getByRole("img", { name: "Ping Identity" })).toHaveAttribute("src", "./branding/ping-identity.svg");
    expect(screen.getByTestId("composer-input")).toBeInTheDocument();
    expect(screen.getByTestId("composer-send")).toBeInTheDocument();
  });
  it("shows a failed Real activation and keeps Mock selected in every destination", async () => {
    window.history.replaceState(null, "", "/#steps");
    dismissModal();
    mockApi({ info: { hosted: false, configured: false, source: "mock", realAvailable: true }, post: { "/api/mode": json({ error: "real_unavailable", message: "Real activation failed" }, 503) } });
    render(<App />);
    await screen.findByTestId("rp");
    await waitFor(() => expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(screen.getByTestId("mode-real")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId("mode-real"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Real activation failed");
    expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("checkbox", { name: "Take it step by step" }));
    fireEvent.click(screen.getByRole("link", { name: "Step by step", exact: true }));
    expect(screen.getByTestId("rp")).toHaveAttribute("data-real-ready", "false");
    expect(screen.queryByRole("button", { name: "Load state" })).not.toBeInTheDocument();
    for (const id of ["one-click", "discover", "signin", "call"]) expect(screen.getByTestId(id)).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Real activation failed");
    fireEvent.click(screen.getByRole("link", { name: "Diagram" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Real activation failed");
    expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/state")).toHaveLength(0);
  });

  it.each([
    { from: "real", to: "mock", other: "real" },
    { from: "mock", to: "real", other: "mock" },
  ])("confirms a successful $from to $to switch and re-enables Agent sends", async ({ from, to, other }) => {
    dismissModal();
    let current = from;
    mockApi({
      info: { hosted: from === "mock", configured: true, source: from, realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } },
      post: { "/api/mode": () => { current = to; return json({ ok: true }); } },
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, options) => url === "/api/info" ? json({ hosted: current === "mock", configured: true, source: current, realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } }) : realFetch(url, options));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId(`mode-${from}`)).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(screen.getByTestId("console-prompt-bookings")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId(`mode-${to}`));
    await waitFor(() => expect(screen.getByTestId(`mode-${to}`)).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByTestId(`mode-${other}`)).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(screen.getByTestId("console-prompt-bookings")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    expect(screen.getByTestId("composer-send")).not.toHaveAttribute("aria-disabled", "true");
  });

  it("serializes reversed mode selections and confirms the latest source", async () => {
    dismissModal();
    let current = "real";
    let firstPost = true;
    let releaseFirst;
    const held = new Promise((resolve) => { releaseFirst = () => { current = "mock"; resolve(json({ ok: true })); }; });
    mockApi({ info: { hosted: false, configured: true, source: "real", realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } } });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, options) => {
      if (url === "/api/mode") {
        if (firstPost) { firstPost = false; return held; }
        current = JSON.parse(options.body).source;
        return json({ ok: true });
      }
      if (url === "/api/info") return json({ hosted: current === "mock", configured: true, source: current, realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } });
      return realFetch(url, options);
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(screen.getByTestId("console-prompt-bookings")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId("mode-mock"));
    await waitFor(() => expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/mode")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("mode-real"));
    await act(async () => { releaseFirst(); await held; });
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    expect(current).toBe("real");
    expect(globalThis.fetch.mock.calls.filter(([url]) => url === "/api/mode")).toHaveLength(2);
    await waitFor(() => expect(screen.getByTestId("console-prompt-bookings")).not.toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true");
  });

  it("reconciles the applied server mode instead of restoring stale Real when the POST response is lost", async () => {
    dismissModal();
    let current = "real";
    const info = () => ({ hosted: current === "mock", configured: true, source: current, realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } });
    mockApi({ info: info() });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, options) => {
      if (url === "/api/mode") { current = "mock"; return Promise.reject(new Error("lost response")); }
      if (url === "/api/info") return json(info());
      return realFetch(url, options);
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    await waitFor(() => expect(screen.getByTestId("console-prompt-bookings")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId("mode-mock"));
    expect(await screen.findByTestId("mode-error")).toHaveTextContent("Could not switch to Mock");
    await waitFor(() => expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(screen.getByTestId("console-prompt-bookings")).not.toHaveAttribute("aria-disabled", "true"));
  });

  it("ends an active Story instead of restarting it when the mode is confirmed again", async () => {
    dismissModal();
    let current = "mock";
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: true } });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, options) => {
      if (url === "/api/mode") { current = JSON.parse(options.body).source; return json({ ok: true }); }
      if (url === "/api/info") return json({ hosted: current === "mock", configured: current === "real", source: current, realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } });
      return realFetch(url, options);
    });
    render(<App />);
    fireEvent.click(await screen.findByTestId("extra-view-switch"));
    fireEvent.click(await screen.findByTestId("story-toggle-story"));
    await screen.findByTestId("story-bar");
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "What trips do I have coming up?" } });
    fireEvent.click(screen.getByTestId("mode-real"));
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    await screen.findByTestId("agent-run-tab");
    expect(screen.queryByTestId("story-bar")).toBeNull();
    expect(localStorage.getItem(storyKey(STORY_PREFIX))).toBe("demo");
    await waitFor(() => expect(screen.getByTestId("story-toggle-story")).toHaveAttribute("aria-pressed", "false"));
    fireEvent.click(screen.getByTestId("mode-mock"));
    await waitFor(() => expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByTestId("story-bar")).toBeNull();
    expect(screen.getByTestId("story-toggle-story")).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps both modes and Real execution blocked when an ambiguous switch cannot be reconciled", async () => {
    dismissModal();
    window.history.replaceState(null, "", "/#steps");
    let current = "real";
    let reads = 0;
    mockApi({ info: { hosted: false, configured: true, source: current, realAvailable: true } });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, options) => {
      if (url === "/api/mode") { current = "mock"; return Promise.reject(new Error("lost response")); }
      if (url === "/api/info" && ++reads > 1) return Promise.reject(new Error("still offline"));
      return realFetch(url, options);
    });
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("one-click")).toBeEnabled());
    fireEvent.click(screen.getByTestId("mode-mock"));
    expect(await screen.findByTestId("mode-error")).toHaveTextContent("current server mode could not be confirmed");
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("one-click")).toBeDisabled();
    expect(globalThis.fetch.mock.calls.filter(([url]) => ["/api/discover", "/api/authorize", "/api/call", "/api/sample"].includes(url))).toHaveLength(0);
    expect(reads).toBeGreaterThan(1);
  });

  it("leaves the confirmed server source selected when activation fails or confirmation is malformed", async () => {
    dismissModal();
    const oldInfo = { hosted: false, configured: true, source: "real", realAvailable: true };
    mockApi({ info: oldInfo, post: { "/api/mode": () => { throw new Error("offline"); } } });
    render(<App />);
    await screen.findByTestId("console-view");
    fireEvent.click(screen.getByTestId("mode-mock"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not switch to Mock");
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "false");
    expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/discover")).toHaveLength(0);
  });

  it("keeps an accepted but unconfirmed Mock activation blocked after malformed reconciliation", async () => {
    window.history.replaceState(null, "", "/#steps");
    dismissModal();
    const currentInfo = { hosted: false, configured: true, source: "real", realAvailable: true };
    mockApi({ info: currentInfo });
    const realFetch = globalThis.fetch;
    let confirmationReads = 0;
    globalThis.fetch = vi.fn((url, options) => {
      if (url === "/api/info" && ++confirmationReads === 2) return json({ ...currentInfo, source: "unknown" });
      if (url === "/api/mode") return json({ ok: true });
      return realFetch(url, options);
    });
    render(<App />);
    await screen.findByTestId("rp");
    toCalls();
    await waitFor(() => expect(screen.getByTestId("one-click")).toBeEnabled());
    fireEvent.click(screen.getByTestId("mode-mock"));
    expect(await screen.findByTestId("mode-error")).toHaveTextContent("Could not switch to Mock: the current server mode could not be confirmed");
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("one-click")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Load state" })).not.toBeInTheDocument();
    expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/sample")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("nav-run"));
    await waitFor(() => expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("console-prompt-bookings")).toHaveAttribute("aria-disabled", "true");
    expect(globalThis.fetch.mock.calls.filter(([u]) => u === "/api/sample")).toHaveLength(0);
  });

  it("blocks Real execution while a switch is unconfirmed, then restores the rejected mode", async () => {
    dismissModal();
    window.history.replaceState(null, "", "/#steps");
    let rejectMode;
    mockApi({ post: { "/api/mode": () => new Promise((_, reject) => { rejectMode = reject; }) } });
    render(<App />);
    await screen.findByTestId("rp");
    await waitFor(() => expect(screen.getByTestId("one-click")).toBeEnabled());
    fireEvent.click(screen.getByTestId("mode-mock"));
    await waitFor(() => expect(screen.getByTestId("one-click")).toBeDisabled());
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("mode-mock")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Load state" })).not.toBeInTheDocument();
    await act(async () => { rejectMode(new Error("offline")); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not switch to Mock");
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(screen.getByTestId("one-click")).toBeEnabled());
  });

  it("blocks Agent sends during an unconfirmed mode switch and restores confirmed Real after refusal", async () => {
    dismissModal();
    let rejectMode;
    mockApi({ info: { hosted: false, configured: true, source: "real", realAvailable: true, defaults: { origin: "https://company.example", issuer: "https://pf.example:9031" } }, post: { "/api/mode": () => new Promise((_, reject) => { rejectMode = reject; }) } });
    render(<App />);
    const input = await screen.findByTestId("composer-input");
    await waitFor(() => expect(screen.getByTestId("console-prompt-bookings")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId("mode-mock"));
    fireEvent.change(input, { target: { value: "What trips do I have coming up?" } });
    expect(screen.getByTestId("console-prompt-bookings")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
    await waitFor(() => expect(rejectMode).toBeTypeOf("function"));
    fireEvent.click(screen.getByTestId("composer-send"));
    fireEvent.click(screen.getByTestId("console-prompt-bookings"));
    expect(globalThis.fetch.mock.calls.filter(([url]) => ["/api/discover", "/api/authorize", "/api/chat"].includes(url))).toHaveLength(0);
    await act(async () => { rejectMode(new Error("offline")); });
    expect(await screen.findByTestId("mode-error")).toHaveTextContent("Could not switch to Mock");
    expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(screen.getByTestId("console-prompt-bookings")).not.toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("composer-send")).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("composer-input")).toHaveValue("What trips do I have coming up?");
  });

  it("the early Story return leaves exactly one shell bar, then hands that same bar back to Demo", async () => {
    localStorage.removeItem(storyKey(STORY_PREFIX));
    dismissModal();
    mockApi({ info: { hosted: true, configured: false, source: "mock", realAvailable: false } });
    render(<App />);
    await screen.findByTestId("console-view");
    expect(document.querySelectorAll("header.shell-bar")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    fireEvent.click(await screen.findByTestId("story-toggle-story"));
    await screen.findByTestId("story-bar");
    expect(document.querySelectorAll("header.shell-bar")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("story-toggle-demo"));
    await screen.findByTestId("agent-run-tab");
    expect(document.querySelectorAll("header.shell-bar")).toHaveLength(1);
  });
});
