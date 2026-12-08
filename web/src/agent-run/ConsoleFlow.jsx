// Reading progress for the same revealed run shown in TopologyView. It never invents a step or an alternate route.
export function runProgress({ hops = [], shown = [] } = {}) {
  const seen = new Set(shown.filter(Boolean).map((hop) => hop.n));
  const latest = shown.at(-1)?.n;
  const steps = hops.filter((hop) => hop && hop.from !== hop.to && hop.verdict !== "skip");
  const position = Math.max(1, steps.findIndex((hop) => hop.n === latest) + 1);
  const nextHop = steps[latest == null ? 0 : Math.min(position, steps.length - 1)];
  const currentHop = nextHop && !seen.has(nextHop.n) ? nextHop : steps[position - 1];
  const refused = seen.has(currentHop?.n) && (currentHop?.verdict === "deny" || currentHop?.verdict === "error");
  const held = seen.has(currentHop?.n) && ["held", "obligation"].includes(currentHop?.verdict);
  const waitingLabel = currentHop?.verdict === "obligation" ? "Waiting for you" : "Waiting for approval";
  const complete = steps.every((hop) => seen.has(hop.n)) && !refused && !held;
  const state = refused ? "refused" : held ? "held" : complete ? "complete" : "running";
  const status = refused ? `Run stopped at step ${position} of ${steps.length}` : complete ? `Run complete · ${steps.length} of ${steps.length} steps` : `Step ${position} of ${steps.length}`;
  const stateLabel = refused ? "Refused" : held ? waitingLabel : complete ? "Complete" : position < steps.length ? `Up next · step ${position + 1}` : "In progress";
  const accessible = `${status} · ${refused ? "Refused" : held ? waitingLabel : complete ? "Complete" : position < steps.length ? `Up next: ${steps[position]?.title || `step ${position + 1}`}` : "In progress"}`;
  return { state, status, stateLabel, accessible, operation: currentHop?.title || "", position, total: steps.length };
}
