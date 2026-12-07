import { labKey } from "./agentPlacement";

// Keep the chat on reload (criterion 29.9): the conversation as SHOWN TEXT only, in sessionStorage, per lab and per tab.
// Stored per turn: what was said, the reply text already shown, the status word, the outcome word and the use-case id. Nothing else, ever:
// never a run, a hop, a token, a header or a request. Each field is checked on the way in and on the way out; anything shaped like a JWT
// is cut out of the text. Capped at 30 turns and 32 KB (the oldest turns go first). Storage that is missing or throws is ignored.
// A turn that was still working, or waiting on a hold, is stored as done with no outcome and no reply: a reload never brings back a hold.
// Labs never call these: useChatResume.js does (and AgentColumn's Start over calls clearChat).
export const MAX_TURNS = 30;
export const MAX_BYTES = 32 * 1024;
const STATUS = ["done", "refused", "handoff", "nomatch", "note"];
const OUTCOME = /^[A-Z][A-Z_]{1,30}$/;
const HOLDS = /HOLD|HITL|STEP_UP|WAIT|PENDING/;
const ID = /^[A-Za-z0-9._-]{1,40}$/;
const JWT = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.?[A-Za-z0-9_-]*/g;
const keyOf = (labId) => labKey("chat", labId);
const text = (v, n) => (typeof v === "string" ? v.replace(JWT, "[token removed]").slice(0, n) : "");

// One live turn -> the stored fields. `textOf(turn)` lets a lab whose turn keeps its reply elsewhere say what was shown.
export function slimTurn(t, textOf) {
  if (!t || typeof t !== "object") return null;
  const said = text(t.said ?? t.you, 400);
  if (t.status === "note") return said ? { status: "note", said } : null;
  const held = t.held === true || t.status === "held" || t.status === "waiting" || (typeof t.outcome === "string" && HOLDS.test(t.outcome));
  const out = { said, status: STATUS.includes(t.status) ? t.status : "done" };
  const uc = t.ucId ?? t.uc?.id;
  if (typeof uc === "string" && ID.test(uc)) out.ucId = uc;
  if (t.working || held) return out.said || out.ucId ? { ...out, status: "done" } : null;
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
