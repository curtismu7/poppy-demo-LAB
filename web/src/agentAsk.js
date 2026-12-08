// The Agent run tab's words: the prompts it offers, the guided reader that maps typed text to the run, and the agent's replies.
// One handler takes typed and picked text alike (criterion 21); only Claude (Real with a model key) reads text more freely.

export const PROMPTS = [
  { id: "trips", text: "What trips do I have coming up?", outcome: "allowed" },
  { id: "bookings", text: "Show my bookings", outcome: "allowed" },
  { id: "me", text: "What does the Company know about me?", outcome: "allowed" },
];

// Console uses Poppy's existing uncategorized prompt group; it invents no category or stopping case.
export const CONSOLE_PROMPTS = PROMPTS;

// The separate outer Story uses the same airline prompts. Real sign-in stays a presenter hold; Mock needs no hold step.
export const STORY_PROMPTS = { mock: PROMPTS, real: PROMPTS.map((p) => ({ ...p, outcome: "held" })) };
export const STORY_OVERRIDES = { mock: undefined, real: { steps: {
  "hold-1": { title: "You choose whether to sign in", text: "The run is waiting at the issuer sign-in. Press Go to the sign-in page to continue in your browser, or Not now; Story never chooses for you." },
  "hold-2": { title: "You choose whether to sign in", text: "The run is waiting at the issuer sign-in. Press Go to the sign-in page to continue in your browser, or Not now; Story never chooses for you." },
  "hold-3": { title: "You choose whether to sign in", text: "The run is waiting at the issuer sign-in. Press Go to the sign-in page to continue in your browser, or Not now; Story never chooses for you." },
} } };

// Everything this agent can answer goes through the same chain: read the Company, sign in, one signed call. Other text gets a question.
const RUN = /\b(trip|trips|itinerary|itineraries|flight|flights|booking|bookings|reservation|reservations|seat|seats|boarding|departure|departures|arrival|arrivals|check.?in|account|know about me|my details|who am i)/i;
export const intentOf = (text) => (RUN.test(String(text || "")) ? "run" : null);

export const QUESTION = "I can only ask this Company about your airline trips, bookings, flight status, seats, or profile information. For example “What trips do I have coming up?”";

// The agent's answer from the Company's reply (the call hop's response), never invented beyond what came back.
export function replyOf(callHop, { mock = false, recorded = false, question = "" } = {}) {
  const status = callHop?.response?.status;
  const b = callHop?.response?.body;
  if (status === 200 && b && typeof b === "object") {
    const scopes = Array.isArray(b.scopes) ? b.scopes.join(", ") : "";
    const prefix = mock ? (recorded ? "Recorded run, scrubbed values: " : "Example run, invented values: ") : "";
    if (Array.isArray(b.bookings) && !/\b(account|know about me|my details|who am i)\b/i.test(question)) {
      if (!b.bookings.length) return `${prefix}the Company returned no bookings.`;
      const trips = b.bookings.map((trip) => [trip.flight, trip.route, trip.departure, trip.seat ? `seat ${trip.seat}` : "", trip.reference ? `booking ${trip.reference}` : ""].filter((value) => typeof value === "string" && value).join(" · ")).join("; ");
      return `${prefix}your bookings: ${trips}.`;
    }
    return `${prefix}the Company answered for user ${b.user_id ?? b.sub ?? "you"}${b.session_id ? `, session ${b.session_id}` : ""}${scopes ? `, scopes ${scopes}` : ""}. It checked my token and the Poppy-Session I signed for this one call.`;
  }
  return `The Company answered ${status ?? "nothing"} to my signed call, so I have no answer. The call is on the right.`;
}

// Why a run stopped, from the hop that stopped it.
export function stopOf(hops) {
  const stop = (hops || []).find((h) => h.verdict === "deny" || h.verdict === "error");
  if (!stop) return null;
  const word = stop.verdict === "deny" ? "refused" : "failed";
  return `${stop.title} ${word}. ${stop.label || ""}`.trim();
}

// The server's hops carry an empty prompt and reply; the page fills in the visitor's words and the agent's answer.
export const withWords = (hops, prompt, reply) => (hops || []).map((h) => {
  if (h.kind === "prompt") return { ...h, request: { body: { text: prompt } } };
  if (h.kind === "agent-reply") return { ...h, response: { body: { text: reply } } };
  return h;
});

export const callOf = (hops) => [...(hops || [])].reverse().find((h) => h.kind === "poppy-session-call");
