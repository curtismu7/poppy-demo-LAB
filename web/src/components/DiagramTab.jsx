import { useEffect, useState } from "react";
import PatternDiagram from "./PatternDiagram";
import { getJson } from "../api";

// The canonical numbered arrows are requests, not both halves of an exchange.
// A hop says that a request happened; it does not license a reply, success or future step.
const POPPY_SPEC = { label: "Personal Agent Protocol 1.0 specification", url: "https://personalagentprotocol.org/docs/1.0/spec" };
const REQUEST_EDGE = {
  "poppy-discovery": { from: "agent", to: "api", edge: 0 },
  par: { from: "agent", to: "idp", edge: 2 },
  "redirect-sign-in": { from: "browser", to: "idp", edge: 4 },
  "code-exchange": { from: "agent", to: "idp", edge: 6 },
  "poppy-session-call": { from: "agent", to: "api", edge: 8 },
};
export function activeEdgeForRealHops(hops = []) {
  return hops.reduce((active, hop) => {
    const request = REQUEST_EDGE[hop?.kind];
    return request && hop.from === request.from && hop.to === request.to ? request.edge : active;
  }, -1);
}

export default function DiagramTab({ resetSignal, info, modePermission }) {
  const [pattern, setPattern] = useState(null);
  const [diagramError, setDiagramError] = useState(null);
  const [run, setRun] = useState({ error: null });
  const real = info?.source === "real" && info?.realSelected === true && (!modePermission || modePermission.permits("real"));
  useEffect(() => { getJson("/api/diagram?name=poppy-flow").then(setPattern, (e) => setDiagramError(`Could not load the diagram (${e.message}).`)); }, []);
  useEffect(() => {
    if (!real) { setRun({ error: null }); return undefined; }
    let current = true;
    const epoch = modePermission?.capture("real");
    const permitted = () => current && (!modePermission || modePermission.permitsEpoch(epoch));
    setRun({ error: null });
    getJson("/api/state").then(
      (state) => { if (permitted()) setRun({ error: null, edge: activeEdgeForRealHops(Array.isArray(state.hops) ? state.hops : []) }); },
      // A stale highlight while its state cannot be read would imply current evidence we do not have.
      (e) => { if (permitted()) setRun({ error: `Could not load the current Real run (${e.message}).` }); },
    );
    return () => { current = false; };
  }, [real, resetSignal]);
  return <>
    <h1 className="sr-only">Poppy protocol flow</h1>
    {diagramError && <p className="field-error" role="alert">{diagramError}</p>}
    {run.error && <p className="field-error" role="alert">{run.error}</p>}
    {!pattern && !diagramError ? <p className="muted">Loading...</p> : pattern && <>
      {real && run.error === null && run.edge === undefined && <p className="muted" role="status">Loading current run...</p>}
      {real && run.edge !== undefined && <p className="muted">The latest recorded protocol request is highlighted. No response or successful outcome is implied.</p>}
      <PatternDiagram pattern={pattern} spec={POPPY_SPEC} resetSignal={resetSignal} {...(real && !run.error && run.edge !== undefined ? { activeEdge: run.edge } : {})} />
    </>}
  </>;
}
