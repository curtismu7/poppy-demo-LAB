import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import RecordingBadge, { isRecorded, recordedDate } from "./RecordingBadge";

afterEach(cleanup);

describe("RecordingBadge (criterion 30, spec section 4)", () => {
  test("reads Recorded from Real with the day it was recorded", () => {
    render(<RecordingBadge recordedAt="2026-12-07" />);
    expect(screen.getByTestId("recording-badge")).toHaveTextContent("Recorded from Real, 7 Dec 2026");
  });
  test("a made-up run shows nothing", () => {
    const { container } = render(<RecordingBadge recordedAt={undefined} />);
    expect(container).toBeEmptyDOMElement();
    expect(recordedDate("not a date")).toBe("");
  });
  test("isRecorded is true only for a recorded hop with its date", () => {
    expect(isRecorded({ source: "recorded", recordedAt: "2026-12-07" })).toBe(true);
    expect(isRecorded({ source: "mock" })).toBe(false);
    expect(isRecorded(null)).toBe(false);
  });
});
