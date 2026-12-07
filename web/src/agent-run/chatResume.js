import { labKey } from "./agentPlacement";

// Keep the chat on reload (criterion 29.9): the conversation as SHOWN TEXT only, in sessionStorage, per lab and per tab.
// Stored per turn: what was said, the reply text already shown, the status word, the outcome word and the use-case id. Nothing else, ever:
// never a run, a hop, a token, a header or a request. Each field is checked on the way in and on the way out; anything shaped like a JWT
// is cut out of the text. Capped at 30 turns and 32 KB (the oldest turns go first). Storage that is missing or throws is ignored.
// A turn that was still working, pending, ended in an error, or waiting on a hold (its status or outcome says so, or any step held the call,
// needs approval or is a held tool with no hitl-receipt step after it, whatever follows: skip hops, a step-up's next hop) is stored as done with
// no outcome and no reply, marked interrupted: a reload never brings back a hold or re-runs a failure, and useChatResume never re-runs it.
// The steps are read from `steps`, or from `hops` when `steps` is missing or empty. A turn whose hold WAS answered (a hitl-receipt after it)
// keeps one boolean, answeredHold, so useChatResume can pass { noHold: true }: the lab rebuilds that turn in Mock from its final result and
// never runs up to the hold again. Every other rebuilt turn gets { noHold: false }; it never held, so a plain re-run is right.
// Labs never call these: useChatResume.js does (and AgentColumn's Start over calls clearChat).
export const MAX_TURNS = 30;
export const MAX_BYTES = 32 * 1024;
const STATUS = ["done", "refused", "handoff", "nomatch", "note"];
const STOPPED = new Set(["held", "waiting", "pending", "error"]);
const OUTCOME = /^[A-Z][A-Z_]{1,30}$/;
const HOLDS = /HOLD|HITL|STEP_UP|WAIT|PENDING/;
// Walk the steps once: a held / needs-approval / held-tool step opens a hold; a later hitl-receipt step answers it.
const holdState = (t) => {
  const steps = Array.isArray(t.steps) && t.steps.length ? t.steps : Array.isArray(t.hops) ? t.hops : [];
  let open = false;
  let answered = false;
  for (const s of steps) {
    if (!s || typeof s !== "object") continue;
    if (s.kind === "hitl-receipt") { if (open) { open = false; answered = true; } }
    else if (s.verdict === "held" || s.verdict === "obligation" || s.kind === "tool-held") open = true;
  }
  return { open, answered };
};
const ID = /^[A-Za-z0-9._-]{1,40}$/;
const JWT = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.?[A-Za-z0-9_-]*/g;
const keyOf = (labId) => labKey("chat", labId);
// Cut to the cap first, so the JWT search reads at most n characters (a 180 KB run would otherwise take seconds), then cap again.
const text = (v, n) => (typeof v === "string" ? v.slice(0, n).replace(JWT, "[token removed]").slice(0, n) : "");

// One live turn -> the stored fields. `textOf(turn)` lets a lab whose turn keeps its reply elsewhere say what was shown.
export function slimTurn(t, textOf) {
  if (!t || typeof t !== "object") return null;
  const said = text(t.said ?? t.you, 400);
  if (t.status === "note") return said ? { status: "note", said } : null;
  const hold = holdState(t);
  const held = t.held === true || STOPPED.has(t.status) || (typeof t.outcome === "string" && HOLDS.test(t.outcome)) || hold.open;
  const out = { said, status: STATUS.includes(t.status) ? t.status : "done" };
  const uc = t.ucId ?? t.uc?.id;
  if (typeof uc === "string" && ID.test(uc)) out.ucId = uc;
  if (t.working || held || t.interrupted === true) return out.said || out.ucId ? { ...out, status: "done", interrupted: true } : null;
  if (hold.answered || t.answeredHold === true) out.answeredHold = true;
  if (typeof t.outcome === "string" && OUTCOME.test(t.outcome)) out.outcome = t.outcome;
  let reply = t.text ?? t.reply;
  if (typeof textOf === "function") { try { reply = textOf(t) ?? reply; } catch { /* keep the turn's own text */ } }
  const r = text(reply, 1200);
  if (r) out.text = r;
  return out.said || out.ucId || out.text ? out : null;
}

export function saveChat(labId, turns, textOf) {
  let slim = (Array.isArray(turns) ? turns : []).map((t) => slimTurn(t, textOf)).filter(Boolean).slice(-MAX_TURNS);
  let s = JSON.stringify({ v: 1, turns: slim });
  while (s.length > MAX_BYTES && slim.length) { slim = slim.slice(1); s = JSON.stringify({ v: 1, turns: slim }); }
  try {
    if (!slim.length) globalThis.sessionStorage.removeItem(keyOf(labId)); else globalThis.sessionStorage.setItem(keyOf(labId), s);
  } catch { /* storage unavailable: the chat lasts for this page only */ }
}

// The stored chat as turns the page can show ({ id, said, you, text, status, outcome, ucId, restored: true }), or [].
export function loadChat(labId) {
  let raw;
  try {
    const s = globalThis.sessionStorage.getItem(keyOf(labId));
    if (!s || s.length > MAX_BYTES) return [];
    raw = JSON.parse(s);
  } catch { return []; }
  const list = raw && Array.isArray(raw.turns) ? raw.turns.slice(-MAX_TURNS) : [];
  return list.map((t) => slimTurn(t)).filter(Boolean).map((t, i) => ({ ...t, you: t.said, id: `restored-${i + 1}`, restored: true }));
}

export function clearChat(labId) {
  try { globalThis.sessionStorage.removeItem(keyOf(labId)); } catch { /* nothing stored */ }
}
