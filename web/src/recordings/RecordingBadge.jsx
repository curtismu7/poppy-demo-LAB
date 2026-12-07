// recordings (shared, vendored; pin recordings.sha256): the "Recorded from Real, <date>" label (spec section 4, criterion 30).
// Put it in the evidence column's header and in each step detail of a recorded run (hop.source === "recorded"). It is never shown in the
// consumer views (criterion 29.6): the evidence column is not drawn there, and recording-badge.css hides it inside any .ca view but details.
import "./recording-badge.css";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-07" -> "7 Dec 2026" (read as a calendar date, so no time zone moves it). */
export function recordedDate(recordedAt) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(recordedAt || ""));
  if (!m) return "";
  const mon = MONTHS[Number(m[2]) - 1];
  return mon ? `${Number(m[3])} ${mon} ${m[1]}` : "";
}

/** True when a run or hop came from a recording. */
export const isRecorded = (x) => Boolean(x && x.source === "recorded" && x.recordedAt);

export default function RecordingBadge({ recordedAt, className = "" }) {
  const date = recordedDate(recordedAt);
  if (!date) return null;
  return (
    <span className={`rec-badge ${className}`.trim()} data-testid="recording-badge" title="Mock replays a scrubbed recording of a Real run. Every id, name and token in it is a placeholder.">
      Recorded from Real, {date}
    </span>
  );
}
