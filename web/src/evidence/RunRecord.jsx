import { callOf, callText, statusOf } from "./calls";
import { actorOf, readsReal, txt, verdictWord, verdictState } from "./lanes";

// The run record (MOCK for owner approval, 2026-12-06): the whole run as one table, one row per hop: who to whom, what, the API call it made
// (or the answer it was, or none) and the outcome. Read only from the hops; a row click picks that step in every view.
export default function RunRecord({ hops = [], selected = null, onSelect }) {
  if (!hops.length) return null;
  const real = hops.some((h) => h.source === "real");
  const callCell = (h) => {
    const call = callOf(h, hops);
    if (call.kind === "answer") return `${statusOf(call) || "reply"} to call ${call.hop?.n ?? "?"}`;
    if (call.kind === "recorded" && (call.request?.method || call.request?.url)) {
      // the path only: a query string (step 4's sign-in address) would take the width; the full address is in the step detail
      const line = callText(call, { compact: true }).replace(/\?\S*/, "?…");
      return `${line}${statusOf(call) ? ` → ${statusOf(call)}` : ""}`;
    }
    return "no API call";
  };
  return (
    <section className="rr card" aria-label="Run record" data-testid="run-record">
      <header className="rr__head">
        <h3 className="rr__title">Run record</h3>
        <span className="rr__src" data-real={real ? "true" : "false"}><span aria-hidden="true">●</span> {real ? "Real" : "Simulated"}</span>
      </header>
      <div className="rr__scroll">
        <table className="rr__table">
          <thead><tr><th scope="col">Hop</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">API call</th><th scope="col">Outcome</th></tr></thead>
          <tbody>
            {hops.map((h) => (
              <tr key={h.n} aria-current={h.n === selected ? "step" : undefined} onClick={() => onSelect?.(h.n)} data-testid={`rr-row-${h.n}`}>
                <td><button type="button" className="rr__n" onClick={(e) => { e.stopPropagation(); onSelect?.(h.n); }} aria-label={`Step ${h.n}: show it`}>{h.n}</button></td>
                <td>{actorOf(h.from, readsReal(h, hops)).label} to {actorOf(h.to, readsReal(h, hops)).label}</td>
                <td>{txt(h.title)}</td>
                <td><code className="rr__call">{callCell(h)}</code></td>
                <td><span className="rr__out" data-state={verdictState(h.verdict)}><span aria-hidden="true">●</span> {verdictWord(h.verdict)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
