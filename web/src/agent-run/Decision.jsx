const BANNER = { PERMIT: ["ALLOWED", "allow"], DENY: ["REFUSED", "deny"], HOLD: ["WAITING FOR APPROVAL", "wait"] };
// Unknown outcomes are never ALLOWED. Shared by Evidence Details and the agent-first Console.
export const bannerOf = (decision) => BANNER[decision.outcome] || [decision.outcome ? String(decision.outcome).slice(0, 40) : "RESULT", "none"];

export default function Decision({ decision }) {
  const [word, status] = bannerOf(decision);
  return <div className="verdict" data-verdict={status} data-testid="verdict-banner">
    <svg className="verdict__mark" width="36" height="36" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="16" fill="none" stroke="currentColor" strokeWidth="2" /><path d={status === "allow" ? "m11 18 5 5 10-10" : status === "deny" ? "m12 12 12 12m0-12L12 24" : status === "wait" ? "M18 10v9l6 4" : "M12 18h12"} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
    <strong className="verdict__word">{word}</strong>
    <p className="verdict__why">{decision.text}</p>
  </div>;
}
