import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import EvidenceColumn from "./RecordingEvidenceColumn.jsx";
import RecordingBadge from "../recordings/RecordingBadge.jsx";

const hop = (extra = {}) => ({ n: 1, kind: "poppy-session-call", from: "agent", to: "api", title: "Signed call", label: "Signed call", fact: "answered", verdict: "ok", request: {}, response: { status: 200 }, ...extra });
const base = { hops: [hop()], shown: [hop()], started: true, selected: null, onSelect: vi.fn(), onCloseDetail: vi.fn(), working: false, views: ["sequence"] };
let clicks;
beforeEach(() => {
  clicks = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() { clicks.push(this); });
  URL.createObjectURL = vi.fn(() => "blob:recording"); URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Poppy recording controls", () => {
  it("shows Save as recording only in Real, beside Save run, and calls capture only once complete", async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, blob: () => Promise.resolve(new Blob(["{}"])) }));
    const { rerender } = render(<EvidenceColumn {...base} real={false} />);
    expect(screen.queryByTestId("save-recording")).toBeNull();
    expect(screen.getByTestId("save-run")).toBeInTheDocument();
    rerender(<EvidenceColumn {...base} working real />);
    const button = screen.getByTestId("save-recording");
    expect(button.compareDocumentPosition(screen.getByTestId("save-run")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(button);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    rerender(<EvidenceColumn {...base} real />);
    fireEvent.click(screen.getByTestId("save-recording"));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/recordings/capture", expect.objectContaining({ method: "POST" })));
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toEqual({ useCase: "poppy-demo" });
    await waitFor(() => expect(clicks).toHaveLength(1));
    expect(clicks[0].download).toBe("poppy-demo.json");
  });
  it("keeps capture unavailable while the sign-in beat is pending", () => {
    globalThis.fetch = vi.fn();
    const { rerender } = render(<EvidenceColumn {...base} working real holding />);
    expect(screen.getByTestId("save-recording")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("save-recording"));
    expect(globalThis.fetch).not.toHaveBeenCalled();
    rerender(<EvidenceColumn {...base} real />);
    expect(screen.getByTestId("save-recording")).not.toHaveAttribute("aria-disabled", "true");
  });
  it("surfaces a refused capture without fabricating a download", async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "no Real run of poppy-demo to record" }) }));
    render(<EvidenceColumn {...base} real />);
    fireEvent.click(screen.getByTestId("save-recording"));
    await waitFor(() => expect(screen.getByTestId("recording-error")).toHaveTextContent("no Real run"));
    expect(clicks).toHaveLength(0);
  });
  it("labels a recorded details header and selected step, never a made-up run", async () => {
    const { rerender } = render(<EvidenceColumn {...base} />);
    expect(screen.queryAllByTestId("recording-badge")).toHaveLength(0);
    const recorded = hop({ source: "recorded", recordedAt: "2026-12-07T12:01:00Z" });
    rerender(<EvidenceColumn {...base} hops={[recorded]} shown={[recorded]} selected={1} />);
    expect(screen.getAllByTestId("recording-badge")).toHaveLength(2);
    expect(screen.getByTestId("step-recording-proof")).toBeInTheDocument();
    expect(within(screen.getByTestId("step-recording-proof")).getByText("Recorded from Real, 7 Dec 2026")).toBeInTheDocument();
    expect(screen.getByTestId("step-detail")).toBeInTheDocument();
  });
  it("renders the vendored badge component as a calendar date", () => {
    render(<RecordingBadge recordedAt="2026-12-07T23:59:00-08:00" />);
    expect(screen.getByTestId("recording-badge")).toHaveTextContent("Recorded from Real, 7 Dec 2026");
  });
});
