// Poppy's details-page recording adapter. The vendored evidence column supplies the header and children slots.
import { useEffect, useRef, useState } from "react";
import EvidenceColumn from "../agent-run/EvidenceColumn.jsx";
import RecordingBadge, { isRecorded } from "../recordings/RecordingBadge.jsx";
import { workspaceFetch } from "../workspace.js";

export function SaveRecording({ complete, useCase = "poppy-demo" }) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function save() {
    if (!complete || saving) return;
    setSaving(true); setError("");
    try {
      const response = await workspaceFetch("/api/recordings/capture", { method: "POST", body: JSON.stringify({ useCase }) });
      if (!response.ok) {
        let body = {};
        try { body = await response.json(); } catch { /* status below */ }
        setError(body.error || `The recording could not be saved (HTTP ${response.status}).`);
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement("a");
      a.href = url; a.download = `${useCase}.json`; document.body.appendChild(a); a.click(); a.remove();
      timer.current = setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch { setError("The lab server did not answer; the recording was not saved."); }
    finally { setSaving(false); }
  }
  return <>
    <button type="button" className="evcol__act" data-testid="save-recording" aria-disabled={complete && !saving ? undefined : "true"} aria-describedby={complete ? undefined : "recording-act-why"} onClick={save}>{saving ? "Saving…" : "Save as recording"}</button>
    {!complete && <span id="recording-act-why" className="sr-only">Available when the run is complete.</span>}
    <span className="evcol__save-error" role="status" data-testid="recording-error">{error}</span>
  </>;
}

export default function RecordingEvidenceColumn({ real = false, headerExtra, lead, children, holding = false, ...props }) {
  const { hops = [], shown = [], started, working, selected } = props;
  const complete = !holding && Boolean(started) && !working && hops.length > 0 && shown.length >= hops.length && shown.at(-1)?.verdict !== "held";
  const recorded = isRecorded(hops[0]);
  const selectedHop = hops.find((hop) => hop.n === selected);
  const extras = <>{headerExtra}{recorded && <RecordingBadge recordedAt={hops[0].recordedAt} />}{real && started && <SaveRecording complete={complete} />}</>;
  const leadWithProof = <>{lead}{isRecorded(selectedHop) && <div className="recorded-step-proof" data-testid="step-recording-proof"><RecordingBadge recordedAt={selectedHop.recordedAt} /></div>}</>;
  return <EvidenceColumn {...props} real={real} headerExtra={extras} lead={leadWithProof}>{children}</EvidenceColumn>;
}
