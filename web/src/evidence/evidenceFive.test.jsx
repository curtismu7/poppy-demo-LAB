// Criterion 26 (final UI standard, 2026-12-06): the Movie reel as a player, the Run record, and Sequence's lane colours.
// Runs in a lab that vendors this folder at web/src/evidence/ (vitest + Testing Library + jsdom), from web/.
import fs from "node:fs";
import path from "node:path";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import MovieReel, { SPEEDS } from "./MovieReel";
import RunRecord, { outcomeOf } from "./RunRecord";
import SequenceView from "./SequenceView";

const css = () => fs.readFileSync(path.join(process.cwd(), "src", "evidence", "evidence.css"), "utf8");
const motion = (reduce) => vi.stubGlobal("matchMedia", (q) => ({ matches: reduce && /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} }));
const H = (n, extra = {}) => ({ n, from: "agent", to: "gateway", title: `Step ${n}`, kind: "gateway-check", verdict: "ok", mock: true, ...extra });

function Reel({ hops, start = null, onPick, holds }) {
  const [sel, setSel] = useState(start);
  return <MovieReel hops={hops} selected={sel} holds={holds} onSelect={(n) => { onPick?.(n); setSel(n); }} />;
}
const stageN = () => Number(screen.getByTestId("reel-stage").querySelector(".rl2-n--big").textContent);

beforeEach(() => { motion(false); try { localStorage.clear(); } catch { /* none */ } });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Movie reel player", () => {
  test("Play walks the revealed steps at the chosen speed and stops at the end; then it offers Replay", () => {
    vi.useFakeTimers();
    render(<Reel hops={[H(1), H(2), H(3)]} start={1} />);
    const steady = SPEEDS.find((s) => s.label === "Steady").ms;
    expect(steady).toBe(2500);
    expect(SPEEDS.map((s) => [s.label, s.ms])).toEqual([["Fast", 1200], ["Steady", 2500], ["Slow", 4500]]);
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => { vi.advanceTimersByTime(steady - 10); });
    expect(stageN()).toBe(1);
    act(() => { vi.advanceTimersByTime(20); });
    expect(stageN()).toBe(2);
    act(() => { vi.advanceTimersByTime(steady * 5); });
    expect(stageN()).toBe(3);
    expect(screen.getByRole("button", { name: "Replay" })).toBeTruthy();
  });

  test("the chosen speed is used and remembered", () => {
    vi.useFakeTimers();
    render(<Reel hops={[H(1), H(2)]} start={1} />);
    fireEvent.change(screen.getByLabelText(/Speed/), { target: { value: "1200" } });
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => { vi.advanceTimersByTime(1210); });
    expect(stageN()).toBe(2);
    cleanup();
    render(<Reel hops={[H(1), H(2)]} start={1} />);
    expect(screen.getByLabelText(/Speed/)).toHaveValue("1200");
  });

  test("Play and Next stop at a visible held hop the run is waiting at, and never answer it", () => {
    vi.useFakeTimers();
    const pick = vi.fn();
    // the reveal (holds: "pause") stops at the hold, so the held hop is the last one the player is given
    render(<Reel hops={[H(1), H(2, { verdict: "held" })]} start={1} onPick={pick} />);
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => { vi.advanceTimersByTime(20000); });
    expect(stageN()).toBe(2);
    expect(screen.getByRole("button", { name: "Next step" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Replay" })).toBeNull();
    expect(pick).not.toHaveBeenCalledWith(3);
    expect(screen.queryByRole("button", { name: /approve|deny|answer/i })).toBeNull();
  });

  test("hops past a hold (a terminal hold, or a hold already answered): Next, Play and Prev walk every revealed step", () => {
    vi.useFakeTimers();
    // aeroguard's human-in-the-loop run with holds: "terminal": step-up held, then tool-held held
    const hops = [H(1), H(2), H(3, { verdict: "held" }), H(4, { verdict: "held" })];
    render(<Reel hops={hops} start={3} holds="terminal" />);
    const next = screen.getByRole("button", { name: "Next step" });
    expect(next).not.toBeDisabled();
    fireEvent.click(next);
    expect(stageN()).toBe(4);
    expect(screen.getByRole("button", { name: "Next step" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    expect(stageN()).toBe(3);
    fireEvent.click(screen.getByTestId("frame-1"));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    for (let i = 0; i < 6; i += 1) act(() => { vi.advanceTimersByTime(SPEEDS[1].ms); });
    expect(stageN()).toBe(4);
    cleanup();
    render(<Reel hops={[H(1), H(2, { verdict: "held" }), H(3)]} start={2} />);
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(stageN()).toBe(3);
  });

  test("a terminal hold that ends the run offers Replay; a run waiting at its hold does not", () => {
    render(<MovieReel hops={[H(1), H(2, { verdict: "held" })]} selected={2} onSelect={() => {}} holds="terminal" />);
    expect(screen.getByRole("button", { name: "Replay" })).toBeTruthy();
    cleanup();
    render(<MovieReel hops={[H(1), H(2, { verdict: "held" })]} selected={2} onSelect={() => {}} />);
    expect(screen.getByRole("button", { name: "Play" })).toHaveAttribute("aria-disabled", "true");
  });

  test("the speed select keeps its accessible name", () => {
    render(<Reel hops={[H(1), H(2)]} start={1} />);
    expect(screen.getByLabelText("Walk-through speed")).toBeTruthy();
  });

  test("Prev and Next stop at the ends", () => {
    render(<Reel hops={[H(1), H(2)]} start={1} />);
    expect(screen.getByRole("button", { name: "Previous step" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(stageN()).toBe(2);
    expect(screen.getByRole("button", { name: "Next step" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    expect(stageN()).toBe(1);
  });

  test("Teach shows only the parts a hop carries", () => {
    render(<Reel hops={[H(1, { spec: { why: "Without it any caller is trusted." } })]} start={1} />);
    expect(screen.getByText("Why it matters")).toBeTruthy();
    expect(screen.queryByText("What the spec says")).toBeNull();
    expect(screen.queryByText("If you skip it")).toBeNull();
  });

  test("the stage names the recorded tool and leaves the query out (criterion 19: the reel stage drops it)", () => {
    const hop = H(1, { tool: "get_balance", request: { method: "POST", url: "https://mcp.example/mcp?session=abc&x=1" }, response: { status: 200 } });
    render(<Reel hops={[hop]} start={1} />);
    const line = screen.getByTestId("reel-call-1");
    expect(line).toHaveTextContent("POST");
    expect(line.querySelector(".rl2-req__p").textContent).toBe("/mcp");
    expect(line).not.toHaveTextContent("?");
    expect(line).toHaveTextContent("200");
    expect(line).toHaveTextContent("get_balance");
    expect(line).not.toHaveTextContent("session=abc");
  });

  test("a real hop's thumbnails name the real actors", () => {
    render(<Reel hops={[H(1, { from: "browser", to: "idp", source: "real", mock: false })]} start={1} />);
    expect(screen.getByTestId("frame-1")).toHaveTextContent(/Identity provider/);
  });

  test("the filmstrip and the strip are focusable labelled regions and picking a step never moves the page", () => {
    const into = vi.spyOn(Element.prototype, "scrollIntoView");
    const winScroll = vi.fn();
    vi.stubGlobal("scrollTo", winScroll);
    vi.stubGlobal("scrollBy", winScroll);
    const { unmount } = render(<Reel hops={[H(1), H(2), H(3)]} start={1} />);
    const film = screen.getByRole("region", { name: /All steps/ });
    expect(film).toHaveAttribute("tabindex", "0");
    fireEvent.click(within(film).getByTestId("frame-3"));
    expect(stageN()).toBe(3);
    unmount();
    render(<MovieReel hops={[H(1), H(2)]} selected={1} onSelect={() => {}} strip />);
    const strip = screen.getByRole("region", { name: /Steps of this run/ });
    expect(strip).toHaveAttribute("tabindex", "0");
    fireEvent.click(screen.getByTestId("frame-2"));
    expect(into).not.toHaveBeenCalled();
    expect(winScroll).not.toHaveBeenCalled();
    into.mockRestore();
  });

  test("reduced motion: no moving dot and Play does not auto-advance (Prev and Next stay)", () => {
    motion(true);
    vi.useFakeTimers();
    render(<Reel hops={[H(1), H(2), H(3)]} start={1} />);
    expect(document.querySelector(".rl2-arrow__dot")).toBeNull();
    const play = screen.getByRole("button", { name: "Play" });
    expect(play).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(play);
    act(() => { vi.advanceTimersByTime(20000); });
    expect(stageN()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(stageN()).toBe(2);
  });

  test("the stage keeps its moving dot when motion is allowed", () => {
    render(<Reel hops={[H(1)]} start={1} />);
    expect(document.querySelector(".rl2-arrow__dot")).not.toBeNull();
  });
});

describe("Run record", () => {
  const req = (url = "https://api.example/v1/x") => ({ method: "POST", url });
  test.each([
    ["deny", {}, "Refused"], ["held", {}, "Held"], ["obligation", {}, "Needs approval"], ["error", {}, "Failed"], ["skip", {}, "Not run"],
    ["ok", { request: req(), response: { status: 503 } }, "Failed"],
    ["ok", { request: req(), response: { status: 403 } }, "Refused"],
    ["ok", { request: req(), response: { status: 201 } }, "Allowed"],
    ["ok", { request: req(), response: { status: 302 } }, "Allowed"],
    ["ok", { request: req() }, "Sent"],
    ["ok", {}, "Sent"],
  ])("verdict %s with %o reads %s", (verdict, extra, word) => {
    const h = H(1, { verdict, ...extra });
    expect(outcomeOf(h, [h])[0]).toBe(word);
  });

  test("a reply to the caller is Allowed, a refused reply hop is Refused, a 4xx reply is Refused (never Allowed)", () => {
    const call = H(1, { from: "agent", to: "gateway", request: req() });
    const reply = H(2, { from: "gateway", to: "agent", answers: 1 });
    const refused = H(2, { from: "gateway", to: "agent", answers: 1, verdict: "deny" });
    const fourxx = H(2, { from: "gateway", to: "agent", answers: 1, response: { status: 403 } });
    expect(outcomeOf(reply, [call, reply])[0]).toBe("Allowed");
    expect(outcomeOf(refused, [call, refused])[0]).toBe("Refused");
    expect(outcomeOf(fourxx, [call, fourxx])[0]).toBe("Refused");
  });

  test("the API call column shortens the query, names answers and says when there is none; a row click picks the step", () => {
    const onSelect = vi.fn();
    const hops = [
      H(1, { request: req("https://idp.example/as/authorize?client_id=a&state=b"), response: { status: 302 } }),
      H(2, { from: "gateway", to: "agent", answers: 1, response: { status: 200 } }),
      H(3, { from: "agent", to: "gateway", request: req() }),
      H(4, { from: "gateway", to: "agent", answers: 3 }),
      H(5, { from: "agent", to: "llm" }),
    ];
    render(<RunRecord hops={hops} selected={null} onSelect={onSelect} />);
    expect(screen.getByTestId("rr-row-1")).toHaveTextContent("POST /as/authorize?… → 302");
    expect(screen.getByTestId("rr-row-1")).not.toHaveTextContent("client_id=a");
    expect(screen.getByTestId("rr-row-2")).toHaveTextContent("200 to call 1");
    expect(screen.getByTestId("rr-row-4")).toHaveTextContent("reply to call 3");
    expect(screen.getByTestId("rr-row-5")).toHaveTextContent("no API call");
    fireEvent.click(screen.getByTestId("rr-row-3"));
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  test("each outcome is a word with its chip, never colour alone; the badge says Simulated or Real", () => {
    const { rerender } = render(<RunRecord hops={[H(1, { verdict: "deny" })]} />);
    const chip = screen.getByTestId("rr-row-1").querySelector(".rr__out");
    expect(chip).toHaveAttribute("data-state", "bad");
    expect(chip).toHaveTextContent("Refused");
    expect(screen.getByTestId("run-record")).toHaveTextContent("Simulated");
    rerender(<RunRecord hops={[H(1, { source: "real", mock: false })]} />);
    expect(screen.getByTestId("run-record")).toHaveTextContent("Real");
    expect(screen.getByTestId("run-record")).not.toHaveTextContent("Simulated");
  });

  test("a run with real and mock hops is not labelled Real over the mock ones: the badge says Mixed and each simulated row says so", () => {
    render(<RunRecord hops={[H(1, { from: "browser", to: "idp", source: "real", mock: false }), H(2), H(3, { verdict: "skip" })]} />);
    const badge = screen.getByTestId("run-record").querySelector(".rr__src");
    expect(badge).toHaveTextContent("Mixed: 1 of 2 steps real");
    expect(badge).toHaveAttribute("data-real", "mixed");
    expect(screen.getByTestId("rr-row-2")).toHaveTextContent("Simulated");
    expect(screen.getByTestId("rr-row-1")).not.toHaveTextContent("Simulated");
  });
});

describe("Sequence lane colour (arrows and box outlines only)", () => {
  test("each row carries its sender's lane, with a stroke kept at 3:1", () => {
    render(<SequenceView hops={[H(1, { from: "agent", to: "gateway" }), H(2, { from: "gateway", to: "mcp" })]} selected={null} onSelect={() => {}} />);
    const row = screen.getByTestId("row-1");
    expect(row.style.getPropertyValue("--lane")).toBe("var(--lane-agent)");
    expect(row.style.getPropertyValue("--lane-stroke")).toBe("var(--sq-stroke-agent, var(--lane-agent))");
    expect(screen.getByTestId("row-2").style.getPropertyValue("--lane-stroke")).toBe("var(--sq-stroke-gateway, var(--lane-gateway))");
  });

  test("a refused row is --status-deny and dashed with a bold label; a held or needs-approval row is --status-warn and dashed", () => {
    const sheet = css().replace(/\s+/g, " ");
    expect(sheet).toMatch(/\.sq-row\[data-verdict="deny"\] \.sq-msg, \.sq-row\[data-verdict="deny"\] \.sq-albox \{ stroke: var\(--status-deny\); \}/);
    expect(sheet).toMatch(/\.sq-row\[data-verdict="deny"\] \.sq-msg \{ stroke-dasharray: 6 3; \}/);
    expect(sheet).toMatch(/\.sq-row\[data-verdict="deny"\] \.sq-al \{ fill: var\(--danger-text\); font-weight: 700; \}/);
    expect(sheet).toMatch(/\.sq-row:is\(\[data-verdict="held"\], \[data-verdict="obligation"\]\) \.sq-msg, [^{]*\{ stroke: var\(--status-warn\); \}/);
    expect(sheet).toMatch(/\.sq-row:is\(\[data-verdict="held"\], \[data-verdict="obligation"\]\) \.sq-msg \{ stroke-dasharray: 6 3; \}/);
    // lane strokes read the contrast-kept stroke, and no fill takes the lane
    expect(sheet).toMatch(/\.sq-msg \{ stroke: var\(--lane-stroke, var\(--lane, var\(--muted\)\)\); stroke-width: 2\.5; \}/);
    expect(sheet).not.toMatch(/\.sq-(msg|albox|lbox|actor)[^{]*\{[^}]*(fill|background): var\(--lane/);
  });
});
