// The Agent run tab's words: the prompts it offers, the guided reader that maps typed text to the run, and the agent's replies.
// One handler takes typed and picked text alike (criterion 21); only Claude (Real with a model key) reads text more freely.

export const PROMPTS = [
  { id: "order", text: "Where's my order?", outcome: "allowed" },
  { id: "stock", text: "Do they have my size in stock?", outcome: "allowed" },
  { id: "me", text: "What does the Company know about me?", outcome: "allowed" },
];

// Console uses Poppy's existing uncategorized prompt group; it invents no category or stopping case.
export const CONSOLE_PROMPTS = PROMPTS;

// Auto Story gives a held prompt its hold step only in Real, where the presenter's sign-in beat is a real hold.
// /api/story continues to build its Mock walk from PROMPTS, so the existing captions and recording stay unchanged.
export const STORY_PROMPTS = { mock: PROMPTS, real: PROMPTS.map((p) => ({ ...p, outcome: "held" })) };
// Poppy has a presenter sign-in, not the shared generic phone approval. This lab-only wording accompanies its real hold;
// it is not the video/captions.md Mock success document, which Real never loads or applies.
export const STORY_OVERRIDES = { mock: undefined, real: { steps: {
  "hold-1": { title: "You choose whether to sign in", text: "The run is waiting at the issuer sign-in. Press Go to the sign-in page to continue in your browser, or Not now; Story never chooses for you." },
  "hold-2": { title: "You choose whether to sign in", text: "The run is waiting at the issuer sign-in. Press Go to the sign-in page to continue in your browser, or Not now; Story never chooses for you." },
  "hold-3": { title: "You choose whether to sign in", text: "The run is waiting at the issuer sign-in. Press Go to the sign-in page to continue in your browser, or Not now; Story never chooses for you." },
} } };

// Everything this agent can answer goes through the same chain: read the Company, sign in, one signed call. Other text gets a question.
const RUN = /\b(order|orders|stock|size|deliver|shipp|parcel|package|account|know about me|where is it|where's it|my details|who am i)/i;
export const intentOf = (text) => (RUN.test(String(text || "")) ? "run" : null);

export const QUESTION = "I can only ask this Company about you: your order, its stock, what it holds on you. Which one? For example “Where's my order?”";

// The agent's answer from the Company's reply (the call hop's response), never invented beyond what came back.
export function replyOf(callHop, { mock = false, recorded = false } = {}) {
  const status = callHop?.response?.status;
  const b = callHop?.response?.body;
  if (status === 200 && b && typeof b === "object") {
    const scopes = Array.isArray(b.scopes) ? b.scopes.join(", ") : "";
    const prefix = mock ? (recorded ? "Recorded run, scrubbed values: " : "Example run, invented values: ") : "";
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
