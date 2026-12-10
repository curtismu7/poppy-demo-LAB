import { useEffect, useRef, useState } from "react";
import PatternDiagram from "./PatternDiagram";
import { getJson } from "../api";

// Match a recorded request to the canonical diagram, not to an imagined response.
// Diagram order and lanes decide the edge; only the five request kinds are eligible.
// The browser's sign-in request uses the diagram's agent-to-issuer authorization leg.
const POPPY_SPEC = { label: "Personal Agent Protocol 1.0 specification", url: "https://personalagentprotocol.org/docs/1.0/spec" };
const REQUEST_STEP = { "poppy-discovery": 0, par: 2, "redirect-sign-in": 4, "code-exchange": 6, "poppy-session-call": 8 };
const REQUEST_LANES = { "poppy-discovery": ["agent", "api"], par: ["agent", "idp"], "redirect-sign-in": ["browser", "idp"], "code-exchange": ["agent", "idp"], "poppy-session-call": ["agent", "api"] };
const HOP_LANE = { agent: "agent", api: "company", idp: "pf", browser: "agent" };
export function activeEdgeForRealHops(hops = [], pattern = null) {
  return (Array.isArray(hops) ? hops : []).reduce((active, hop) => {
    const [from, to] = REQUEST_LANES[hop?.kind] || [];
    const step = pattern?.steps?.[REQUEST_STEP[hop?.kind]];
    // Kind selects the request step. Its edge, not a guessed diagram position, validates both lanes.
    const edge = step;
    const nodes = new Set(pattern?.nodes?.map((node) => node.id));
    if (edge?.reply || !Array.isArray(edge?.edges) || edge.edges.length !== 1 || edge.edges[0] !== REQUEST_STEP[hop.kind]
        || !nodes.has(edge?.from) || !nodes.has(edge?.to)
        || from !== hop?.from || to !== hop?.to
        || HOP_LANE[hop?.from] !== edge?.from || HOP_LANE[hop?.to] !== edge?.to) return active;
    return REQUEST_STEP[hop.kind];
  }, -1);
}

export default function DiagramTab({ resetSignal = 0, info, modePermission = null, workspaceReset = null }) {
  const [pattern, setPattern] = useState(null);
  const [diagramError, setDiagramError] = useState(null);
  const [error, setError] = useState(null);
  const [hops, setHops] = useState(null);
  const latest = useRef({ info, realSelected: info?.realSelected !== false });
  latest.current = { info, realSelected: info?.realSelected !== false };
  const permitted = (epoch = null) => modePermission
    ? epoch ? modePermission.permitsEpoch(epoch) : modePermission.permits("real")
    : latest.current.info?.source === "real" && latest.current.realSelected;
  const real = info?.source === "real" && info?.realSelected !== false && permitted();
  const patternRead = useRef(0);
  useEffect(() => {
    const read = ++patternRead.current;
    const revision = workspaceReset?.revision;
    const valid = () => read === patternRead.current && workspaceReset?.revision === revision;
    getJson("/api/diagram?name=poppy-flow").then((value) => { if (valid()) setPattern(value); }, (e) => { if (valid()) setDiagramError(`Could not load the diagram (${e.message}).`); });
  }, [workspaceReset?.revision]);
  useEffect(() => {
    let current = true;
    const revision = workspaceReset?.revision;
    const epoch = modePermission?.capture("real");
    const valid = () => current && permitted(epoch) && workspaceReset?.revision === revision && !workspaceReset?.blocked();
    setHops(null); // Reset initiation removes old evidence before either server request settles.
    setError(null);
    if (!real || workspaceReset?.blocked()) return () => { current = false; };
    getJson("/api/state").then((run) => {
      if (valid()) setHops(Array.isArray(run?.hops) ? run.hops : []);
    }, (e) => { if (valid()) setError(`Could not load the current Real run (${e.message}).`); });
    return () => { current = false; };
  }, [real, resetSignal, workspaceReset?.revision, workspaceReset?.blocked(), workspaceReset?.error]);
  const blocked = real && workspaceReset?.blocked();
  const currentHops = blocked ? null : hops;
  return <>
    <h1 className="sr-only">Poppy protocol flow</h1>
    {workspaceReset?.error ? <p className="field-error" role="alert">Could not load the current Real run ({workspaceReset.error}).</p> : diagramError ? <p className="field-error" role="alert">{diagramError}</p> : error && <p className="field-error" role="alert">{error}</p>}
    {!pattern && !diagramError ? <p className="muted">Loading...</p> : pattern && <>
      {real && currentHops === null && <p className="muted" role="status">{blocked || workspaceReset?.error ? "No protocol hops are assumed after Reset until a fresh Real run is loaded." : error ? "No protocol hops are assumed." : "Loading current run..."}</p>}
      {real && currentHops !== null && <p className="muted">The latest recorded protocol request is highlighted. No response or successful outcome is implied.</p>}
      <PatternDiagram pattern={pattern} spec={POPPY_SPEC} resetSignal={resetSignal} {...(real && currentHops !== null ? { activeEdge: activeEdgeForRealHops(currentHops, pattern) } : {})} />
    </>}
  </>;
}
