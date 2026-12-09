import { useEffect, useState } from "react";
import PatternDiagram from "./PatternDiagram";
import { getJson } from "../api";

// Match a recorded request to the canonical diagram, not to an imagined response.
// Diagram order and lanes decide the edge; only the five request kinds are eligible.
// The browser's sign-in request uses the diagram's agent-to-issuer authorization leg.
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

export default function DiagramTab({ resetSignal = 0, info, workspaceReset = null }) {
  const [pattern, setPattern] = useState(null);
  const [error, setError] = useState(null);
  const [hops, setHops] = useState(null);
  const real = info?.source === "real";
  useEffect(() => { getJson("/api/diagram?name=poppy-flow").then(setPattern, (e) => setError(e.message)); }, []);
  useEffect(() => {
    let current = true;
    const revision = workspaceReset?.revision;
    const valid = () => current && workspaceReset?.revision === revision && !workspaceReset?.blocked();
    setHops(null); // Reset initiation removes old evidence before either server request settles.
    if (!real) { setError(null); return () => { current = false; }; }
    if (workspaceReset?.blocked()) { setError(null); return () => { current = false; }; }
    setError(null);
    getJson("/api/state").then((run) => {
      if (valid()) setHops(Array.isArray(run?.hops) ? run.hops : []);
    }, (e) => { if (valid()) setError(`Could not load the current Real run (${e.message}).`); });
    return () => { current = false; };
  }, [real, resetSignal, workspaceReset?.revision, workspaceReset?.blocked(), workspaceReset?.error]);
  const blocked = real && workspaceReset?.blocked();
  const currentHops = blocked ? null : hops;
  return <>
    <h1 className="sr-only">Poppy protocol flow</h1>
    {blocked && workspaceReset.error ? <p className="field-error" role="alert">Could not load the current Real run ({workspaceReset.error}).</p> : error && <p className="field-error" role="alert">{error.startsWith("Could not load") ? error : `Could not load the diagram (${error}).`}</p>}
    {!pattern ? <p className="muted">Loading...</p> : <>
      {real && currentHops === null && <p className="muted" role="status">{blocked ? "No protocol hops are assumed after Reset until a fresh Real run is loaded." : error ? "No protocol hops are assumed." : "Loading current run..."}</p>}
      {real && currentHops !== null && <p className="muted">The latest recorded protocol request is highlighted. No response or successful outcome is implied.</p>}
      <PatternDiagram pattern={pattern} resetSignal={resetSignal} {...(real && currentHops !== null ? { activeEdge: activeEdgeForRealHops(currentHops, pattern) } : {})} />
    </>}
  </>;
}
