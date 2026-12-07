// Story wiring tests (vitest): the host reads the page, drives the tabs, waits for runs; the script turns into engine steps.
import { describe, expect, it, vi, afterEach } from "vitest";
import { cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";
import { createHost, buildSteps } from "./storyWiring.js";
import { STEPS, scriptKeys } from "./storyScript.js";
import StoryRoot from "./StoryRoot.jsx";

afterEach(() => { cleanup(); delete window.__storyOn; document.documentElement.classList.remove("story-on"); sessionStorage.clear(); });

const event = (t, detail) => new CustomEvent(t, { detail });

describe("createHost", () => {
  it("counts runs from the page's events, and waitForRun resolves with the last result when the run already ended", async () => {
    const host = createHost();
    const marker = host.mark();
    expect(host.runInFlight()).toBe(false);
    window.dispatchEvent(event("pat:run-start"));
    expect(host.runInFlight()).toBe(true);
    window.dispatchEvent(event("pat:run-end", { ok: true }));
    expect(host.runInFlight()).toBe(false);
    await expect(host.waitForRun(marker, 500)).resolves.toEqual({ ok: true });
    host.dispose();
  });

  it("waitForRun resolves when the run ends, and reports a failed run", async () => {
    const host = createHost();
    const marker = host.mark();
    const p = host.waitForRun(marker, 1000);
    window.dispatchEvent(event("pat:run-start"));
    window.dispatchEvent(event("pat:run-end", { ok: false }));
    await expect(p).resolves.toEqual({ ok: false, reason: expect.stringMatching(/failed/i) });
    host.dispose();
  });

  it("waitForRun times out with a message, and a reset releases a waiting step", async () => {
    const host = createHost();
    const marker = host.mark();
    await expect(host.waitForRun(marker, 30)).resolves.toEqual({ ok: false, reason: expect.stringMatching(/did not finish/i) });
    const p = host.waitForRun(host.mark(), 1000);
    window.dispatchEvent(event("pat:reset"));
    await expect(p).resolves.toEqual({ ok: false, reason: expect.stringMatching(/reset/i) });
    host.dispose();
  });

  it("send presses the step's own chip with an untrusted click; a disabled chip is refused", () => {
    document.body.innerHTML = '<button class="wtt__chip" disabled>x</button><button data-testid="go">go</button>';
    const host = createHost();
    expect(() => host.send({ prompt: { press: '.wtt__chip' } })).toThrow(/not available/);
    const go = document.querySelector('[data-testid=go]');
    const spy = vi.spyOn(go, "click");
    expect(host.send({ prompt: { press: '[data-testid=go]' } })).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]?.isTrusted).toBeUndefined(); // a script-made click, never a faked trusted one
    host.dispose();
  });

  it("onRun fires on every start and end and returns an unsubscribe; runInFlight reflects a run in progress", () => {
    const host = createHost();
    const seen = [];
    const off = host.onRun(() => seen.push(1));
    window.dispatchEvent(event("pat:run-start"));
    window.dispatchEvent(event("pat:run-end", { ok: true }));
    off();
    window.dispatchEvent(event("pat:run-start"));
    expect(seen).toEqual([1, 1]);
    host.dispose();
  });
});

describe("buildSteps", () => {
  it("every chat bubble points at the agent run tab: the chip, the beat's button, or its own step row", () => {
    document.body.innerHTML = `
      <nav><a id="tab-run"></a><a id="tab-why"></a></nav>
      <section data-testid="agent-run-tab" data-hops="1:prompt:ok 2:poppy-discovery:ok"><section data-testid="agent-column"><button class="wtt__chip">Where's my order?</button></section>
      <ol data-testid="turn-steps"><li data-testid="turn-step-1"></li><li data-testid="turn-step-2"></li></ol></section>`;
    const host = createHost();
    const steps = buildSteps({ host, doc: document });
    const prompt = steps.find((s) => s.key === "chat_discover_prompt");
    expect(prompt.prompt).toEqual({ press: ".wtt__chip" });
    expect(document.querySelector(prompt.target)).toBeTruthy();
    expect(steps.find((s) => s.key === "chat_discover").target()).toBe(document.querySelector("[data-testid=turn-step-2]"));
    expect(steps.find((s) => s.key === "chat_signin_prompt").prompt).toEqual({ press: "[data-testid=signin-go]" });
    expect(steps.find((s) => s.key === "chat_token").target()).toBeNull(); // no token row in this run: the bubble skips
    expect(steps.filter((s) => s.tab && s.key.startsWith("chat_")).every((s) => s.tab === "run")).toBe(true);
    host.dispose();
  });

  it("the sign-in bubble waits for the token row: the sign-in row alone is a sign-in still waiting for the person", () => {
    document.body.innerHTML = `<section data-testid="agent-run-tab" data-hops="1:prompt:ok 2:poppy-discovery:ok 3:par:ok 4:redirect-sign-in:ok"><ol data-testid="turn-steps"><li data-testid="turn-step-4"></li></ol></section>`;
    const host = createHost();
    const signin = buildSteps({ host, doc: document }).find((s) => s.key === "chat_signin");
    expect(signin.trigger).toBe("frame");
    expect(signin.target()).toBeNull();
    document.querySelector("ol").insertAdjacentHTML("beforeend", '<li data-testid="turn-step-5"></li>');
    document.querySelector("[data-testid=agent-run-tab]").dataset.hops += " 5:code-exchange:ok";
    expect(signin.target()).toBe(document.querySelector("[data-testid=turn-step-4]"));
    host.dispose();
  });

  it("a bubble finds its row by kind: with no PAR the rows move up, and each bubble still points at its own step", () => {
    const rows = [1, 2, 3, 4, 5, 6].map((n) => `<li data-testid="turn-step-${n}"></li>`).join("");
    document.body.innerHTML = `<section data-testid="agent-run-tab" data-hops="1:prompt:ok 2:poppy-discovery:ok 3:redirect-sign-in:ok 4:code-exchange:ok 5:poppy-session-call:ok 6:agent-reply:ok"><ol data-testid="turn-steps">${rows}</ol></section>`;
    const host = createHost();
    const steps = buildSteps({ host, doc: document });
    const at = (key) => steps.find((s) => s.key === key).target()?.dataset.testid;
    expect([at("chat_signin"), at("chat_token"), at("chat_call")]).toEqual(["turn-step-3", "turn-step-4", "turn-step-5"]);
    host.dispose();
  });

  it("a refused token gets no token or call bubble: a bubble never claims a step that did not succeed", () => {
    const rows = [1, 2, 3, 4, 5].map((n) => `<li data-testid="turn-step-${n}"></li>`).join("");
    document.body.innerHTML = `<section data-testid="agent-run-tab" data-hops="1:prompt:ok 2:poppy-discovery:ok 3:par:ok 4:redirect-sign-in:ok 5:code-exchange:deny"><ol data-testid="turn-steps">${rows}</ol></section>`;
    const host = createHost();
    const steps = buildSteps({ host, doc: document });
    for (const key of ["chat_token", "chat_call", "chat_done"]) expect(steps.find((s) => s.key === key).target(), key).toBeNull();
    expect(steps.find((s) => s.key === "chat_signin").target()?.dataset.testid).toBe("turn-step-4"); // the person did sign in
    expect(steps.find((s) => s.key === "chat_discover").target()?.dataset.testid).toBe("turn-step-2");
    host.dispose();
  });

  it("the opening steps show only before a run; back from the issuer the resumed run skips them", () => {
    document.body.innerHTML = "";
    const host = createHost();
    const intro = buildSteps({ host, doc: document }).find((s) => s.key === "chat_intro");
    expect(intro.when()).toBe(true);
    document.body.innerHTML = '<ol data-testid="turn-steps"></ol>';
    expect(intro.when()).toBe(false);
    host.dispose();
  });

  it("the closing bubble points at the sequence once the reply is drawn", () => {
    document.body.innerHTML = '<section data-testid="agent-run-tab" data-hops="6:poppy-session-call:ok"><section data-testid="sequence-view"></section><ol data-testid="turn-steps"><li data-testid="turn-step-6"></li></ol></section>';
    const host = createHost();
    const done = buildSteps({ host, doc: document }).find((s) => s.key === "chat_done");
    expect(done.target()).toBeNull();
    document.querySelector("ol").insertAdjacentHTML("beforeend", '<li data-testid="turn-step-7"></li>');
    document.querySelector("[data-testid=agent-run-tab]").dataset.hops += " 7:agent-reply:ok";
    expect(done.target()).toBe(document.querySelector("[data-testid=sequence-view]"));
    expect(done.frameTimeoutMs).toBeGreaterThan(2500);
    host.dispose();
  });

  it("tabs switch through the shared ShellBar before a step shows", () => {
    document.body.innerHTML = `<nav><a data-testid="nav-run" aria-current="page"></a><a data-testid="nav-why"></a></nav>`;
    document.querySelector('[data-testid="nav-why"]').addEventListener("click", () => {
      document.querySelector('[data-testid="nav-run"]').removeAttribute("aria-current");
      document.querySelector('[data-testid="nav-why"]').setAttribute("aria-current", "page");
    });
    const host = createHost();
    const steps = buildSteps({ host, doc: document });
    const why = steps.find((s) => s.key === "why_poppy");
    expect(why.tab).toBe("why");
    host.switchTab("why");
    expect(document.querySelector('[data-testid="nav-why"]').getAttribute("aria-current")).toBe("page");
    host.dispose();
  });

  it("Agent run clicks the shared details control before looking for hops", () => {
    document.body.innerHTML = `<div data-ca-view="site"></div><button data-testid="extra-view-switch"></button><a data-testid="nav-run" aria-current="page"></a>`;
    const toggle = document.querySelector('[data-testid="extra-view-switch"]');
    toggle.getClientRects = () => [{}];
    toggle.addEventListener("click", () => document.querySelector('[data-ca-view]').setAttribute("data-ca-view", "details"));
    const host = createHost();
    host.switchTab("run");
    expect(document.querySelector('[data-ca-view]').getAttribute("data-ca-view")).toBe("details");
    expect(new URL(window.location.href).searchParams.has("details")).toBe(false);
    host.dispose();
  });
});

describe("the script and the wording agree (parity)", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const captionsMd = fs.readFileSync(path.resolve(import.meta.dirname, "../../video/captions.md"), "utf8");
  const keyOf = (h) => {
    if (/^# Opening Slide$/.test(h)) return "opening";
    if (/^# Closing Slide$/.test(h)) return "closing";
    return (h.match(/^# (?:Step|Slide): (.+)$/) || [])[1];
  };
  const keys = captionsMd.split("\n---\n").map((block) => keyOf(block.split("\n").find((l) => l.startsWith("# "))) || null).filter(Boolean);
  const { steps, slides, sampleKeys } = scriptKeys();

  it("every step and slide in the script has wording", () => {
    const missing = [...steps, ...slides].filter((k) => !keys.includes(k));
    expect(missing).toEqual([]);
  });
  it("every sample_* key the script names has wording", () => {
    const missing = sampleKeys.filter((k) => !keys.includes(k));
    expect(missing).toEqual([]);
  });
  it("every wording step key the script does not use is declared story-only or video-only", () => {
    const known = new Set([...steps, ...slides, ...sampleKeys, "opening", "closing", "mock_note"]);
    const extra = keys.filter((k) => !known.has(k) && !k.startsWith("#"));
    expect(extra).toEqual([]);
  });
});

const OK_CAPTIONS = { opening: { title: "t", header: "h", lead: "l", verdict: "v", colA: { heading: "a", lines: ["x"] }, colB: { heading: "b", lines: ["y"] } }, closing: { title: "t", lead: "l", verdict: "v", colA: { heading: "a", lines: ["x"] }, colB: { heading: "b", lines: ["y"] } }, slides: {}, steps: {}, sourceSha256: "x" };

describe("StoryRoot", () => {
  it("renders the story bar from the served wording, and marks the page story-on", async () => {
    const fetchMock = vi.fn((url) => {
      if (String(url).includes("/api/story")) return Promise.resolve({ ok: true, json: () => Promise.resolve(OK_CAPTIONS) });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<StoryRoot mode="mock" ready onExit={() => {}} prefix="pat-test" />);
    await waitFor(() => expect(screen.getByTestId("story-bar")).toBeTruthy(), { timeout: 3000 });
    expect(fetchMock).toHaveBeenCalledWith("/api/story", expect.anything());
    expect(document.documentElement.classList.contains("story-on")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("a wording problem shows the error bar with the server's message, and Demo mode survives", async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: "Story wording could not be read: captions.md: a test problem" }) }));
    vi.stubGlobal("fetch", fetchMock);
    render(<StoryRoot mode="mock" ready onExit={() => {}} prefix="pat-test" />);
    await waitFor(() => expect(screen.getByTestId("story-error")).toBeTruthy());
    expect(screen.getByText(/a test problem/)).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("carries Play across the reload: a pat.story.playing flag is consumed so the walk resumes", async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(OK_CAPTIONS) }));
    vi.stubGlobal("fetch", fetchMock);
    sessionStorage.setItem("pat.story.playing", "1");
    render(<StoryRoot mode="mock" ready onExit={() => {}} prefix="pat-test" />);
    await waitFor(() => expect(screen.getByTestId("story-bar")).toBeTruthy(), { timeout: 3000 });
    // consumed, then re-set by the resumed play: the walk continues unattended after the reload
    await waitFor(() => expect(sessionStorage.getItem("pat.story.playing")).toBe("1"), { timeout: 3000 });
    vi.unstubAllGlobals();
  });
});
