import { useEffect, useState } from "react";
import PatternDiagram from "./PatternDiagram";
import { getJson } from "../api";

export default function DiagramTab({ resetSignal }) {
  const [pattern, setPattern] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { getJson("/api/diagram?name=poppy-flow").then(setPattern, (e) => setError(e.message)); }, []);
  return <>
    <h1 className="sr-only">Poppy protocol flow</h1>
    {error ? <p className="field-error" role="alert">Could not load the diagram ({error}).</p>
      : !pattern ? <p className="muted">Loading...</p>
        : <PatternDiagram pattern={pattern} resetSignal={resetSignal} />}
  </>;
}
