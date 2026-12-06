import { useEffect, useMemo, useRef, useState } from "react";
import { callOf, statusOf } from "./calls";
import { actorOf, laneVar, readPref, stepKey, txt, verdictWord, verdictState, withSkipped, writePref, readsReal } from "./lanes";
import "./evidence.css";

// The movie reel (REDESIGN MOCK for owner approval, 2026-12-06). One run, three designs to choose from (the Design control, or ?reel=):
//   storyboard  wide self-contained cards: who to whom, the step, one plain sentence, the request inside the card, the spec it follows
//   player      a stage for the current step (route, request, what the spec says, why, what goes wrong) with Prev / Play / Next and a filmstrip
//   timeline    a vertical list; the chosen step opens in place with its teaching
// `strip` is the one-row filmstrip shown under the other views: number, title, route and status only; a click picks the step.
// Everything is read from the hops (title, narrative, fact, spec, request, response); nothing is invented. A frame click calls onSelect(n).
export const SPEEDS = [
  { ms: 1200, label: "Fast" },
  { ms: 2500, label: "Steady" },
  { ms: 4500, label: "Slow" },
];
export const DESIGNS = [["player", "Player"], ["storyboard", "Storyboard"], ["timeline", "Timeline"]];
const K = { design: "cal.ev.reel.design", speed: "cal.ev.reel.speed2" };
const fromUrl = () => { try { const v = new URLSearchParams(window.location.search).get("reel"); return DESIGNS.some(([d]) => d === v) ? v : null; } catch { return null; } };

// The request as a demo reads it: method, path (no query: the full address is in the step detail), status.
function requestOf(h, hops) {
  const call = callOf(h, hops);
  const r = call.request;
  if (!r || (!r.method && !r.url)) return null;
  let path = r.url || "";
  try { path = new URL(path).pathname; } catch { path = String(path).split("?")[0]; }
  const status = statusOf(call);
  return { method: r.method || "", path, status, bad: call.response?.status >= 400, query: /\?/.test(r.url || "") };
}

function Route({ h, hops, big = false }) {
  const a = actorOf(h.from, readsReal(h, hops)), b = actorOf(h.to, readsReal(h, hops));
  return (
    <span className={`rl2-route${big ? " rl2-route--big" : ""}`} aria-label={`${a.label} to ${b.label}`}>
      <span className="rl2-actor" style={{ "--lane": laneVar(h.from) }}>{a.label}</span>
      <span className="rl2-arrow" aria-hidden="true"><span className="rl2-arrow__dot" /></span>
      <span className="rl2-actor" style={{ "--lane": laneVar(h.to) }}>{b.label}</span>
    </span>
  );
}

function Request({ h, hops }) {
  const q = requestOf(h, hops);
  if (!q) return <span className="rl2-req rl2-req--none">{txt(h.fact) || "No HTTP call"}</span>;
  return (
    <span className="rl2-req" title={`${q.method} ${q.path}${q.query ? "?…" : ""}${q.status ? ` → ${q.status}` : ""}`}>
      {q.method && <b className="rl2-req__m">{q.method}</b>}
      <code className="rl2-req__p">{q.path}{q.query && <span className="ev-muted">?…</span>}</code>
      {q.status && <span className={`rl2-req__s${q.bad ? " rl2-req__s--bad" : ""}`}>{q.status}</span>}
    </span>
  );
}

const Verdict = ({ v }) => <span className="rl2-verdict" data-state={verdictState(v)}>{verdictWord(v)}</span>;
const Refs = ({ spec }) => (spec?.refs?.length ? (
  <span className="rl2-refs">{spec.refs.map((r) => <a key={r.url} className="rl2-ref" href={r.url} target="_blank" rel="noreferrer" title={r.title} onClick={(e) => e.stopPropagation()}>{r.label}</a>)}</span>
) : null);

function Teach({ spec }) {
  if (!spec || (!spec.mandate && !spec.why && !spec.failure)) return null;
  return (
    <div className="rl2-teach">
      {spec.mandate && <section><h4>What the spec says</h4><p>{txt(spec.mandate)}</p></section>}
      {spec.why && <section><h4>Why it matters</h4><p>{txt(spec.why)}</p></section>}
      {spec.failure && <section className="rl2-teach__bad"><h4>If you skip it</h4><p>{txt(spec.failure)}</p></section>}
    </div>
  );
}

export default function MovieReel({ hops = [], selected = null, onSelect, strip = false }) {
  const [design, setDesign] = useState(() => fromUrl() || readPref(K.design, (v) => DESIGNS.some(([d]) => d === v), "player"));
  const [speed, setSpeed] = useState(() => Number(readPref(K.speed, (v) => SPEEDS.some((s) => String(s.ms) === v), SPEEDS[1].ms)));
  const [running, setRunning] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);
  useEffect(() => writePref(K.design, design), [design]);
  useEffect(() => writePref(K.speed, speed), [speed]);

  const skipped = hops.filter((h) => h.verdict === "skip");
  const shown = useMemo(() => withSkipped(hops, showSkipped), [hops, showSkipped]);
  const ns = shown.map((h) => h.n);
  const cur = ns.includes(selected) ? selected : ns[0];
  const at = ns.indexOf(cur);
  const atEnd = ns.length > 0 && at === ns.length - 1;

  const tick = useRef(null);
  tick.current = () => { if (at >= ns.length - 1) { setRunning(false); return; } onSelect?.(ns[at + 1]); };
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => tick.current?.(), speed);
    return () => clearInterval(t);
  }, [running, speed]);
  const toggleRun = () => {
    if (running) { setRunning(false); return; }
    if (atEnd || !ns.includes(selected)) onSelect?.(ns[0]);
    setRunning(true);
  };
  const go = (d) => { setRunning(false); const n = ns[Math.min(ns.length - 1, Math.max(0, at + d))]; if (n != null) onSelect?.(n); };

  const frames = useRef({});
  const onKey = (e, n) => { const next = stepKey(e, n, ns, onSelect); if (next != null && next !== n) frames.current[next]?.focus(); };
  // Keep the chosen frame in view (the filmstrip and the strip scroll sideways).
  useEffect(() => { frames.current[cur]?.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "smooth" }); }, [cur]);

  if (!hops.length) return <p className="ev-empty" data-testid="reel-empty">Run a use case to fill the reel.</p>;

  const thumb = (h, cls = "rl2-thumb") => (
    <button key={h.n} type="button" className={cls} ref={(el) => { frames.current[h.n] = el; }} style={{ "--lane": laneVar(h.to) }}
      data-verdict={h.verdict || "ok"} aria-current={h.n === selected ? "step" : undefined} tabIndex={h.n === cur ? 0 : -1}
      aria-label={`Step ${h.n}, ${txt(h.title)}, ${verdictWord(h.verdict)}`} data-testid={`frame-${h.n}`}
      onClick={() => { setRunning(false); onSelect?.(h.n); }} onKeyDown={(e) => onKey(e, h.n)}>
      <span className="rl2-thumb__top"><span className="rl2-n">{h.n}</span><Verdict v={h.verdict} /></span>
      <b className="rl2-thumb__t">{txt(h.title)}</b>
      <span className="rl2-thumb__r">{actorOf(h.from).label} → {actorOf(h.to).label}</span>
    </button>
  );

  // The one-row strip under Topology, Flow and Tokens.
  if (strip) return <nav className="rl2-strip" aria-label="Steps of this run, click one" data-testid="movie-reel">{shown.map((h) => thumb(h))}</nav>;

  const step = shown[at];
  const controls = (
    <div className="sq-bar rl2-bar" role="toolbar" aria-label="Movie reel controls">
      <span className="sq-grp rl2-design" role="group" aria-label="Reel design (mock: pick one)">
        <span className="rl2-design__k">Design</span>
        {DESIGNS.map(([d, label]) => <button key={d} type="button" aria-pressed={design === d} onClick={() => setDesign(d)} data-testid={`reel-design-${d}`}>{label}</button>)}
      </span>
      <span className="ev-spacer" />
      <button type="button" onClick={() => go(-1)} disabled={at <= 0} aria-label="Previous step">‹ Prev</button>
      <button type="button" className="primary" onClick={toggleRun}>{running ? "Pause" : atEnd ? "Replay" : "Play"}</button>
      <button type="button" onClick={() => go(1)} disabled={atEnd} aria-label="Next step">Next ›</button>
      <label className="sq-speed">Speed{" "}
        <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>{SPEEDS.map((s) => <option key={s.ms} value={s.ms}>{s.label}</option>)}</select>
      </label>
    </div>
  );
  const progress = (
    <ol className="rl2-progress" aria-hidden="true">
      {shown.map((h, i) => <li key={h.n} data-on={i <= at ? "true" : "false"} data-verdict={h.verdict || "ok"} />)}
    </ol>
  );

  return (
    <section className="ev-root rl2" data-design={design} aria-label="Movie reel" data-testid="movie-reel">
      {controls}
      {progress}

      {design === "player" && step && (
        <>
          <article className="rl2-stage" style={{ "--lane": laneVar(step.to) }} aria-live="polite" data-testid="reel-stage">
            <header className="rl2-stage__head">
              <span className="rl2-stage__count"><span className="rl2-n rl2-n--big">{step.n}</span><span className="ev-muted">of {shown.length}</span></span>
              <Verdict v={step.verdict} />
            </header>
            <h3 className="rl2-stage__t">{txt(step.title)}</h3>
            <Route h={step} hops={hops} big />
            {step.narrative && <p className="rl2-stage__say">{txt(step.narrative)}</p>}
            <p className="rl2-stage__req"><Request h={step} hops={hops} /><Refs spec={step.spec} /></p>
            <Teach spec={step.spec} />
          </article>
          <nav className="rl2-film" aria-label="All steps, click one">{shown.map((h) => thumb(h))}</nav>
        </>
      )}

      {design === "storyboard" && (
        <ol className="rl2-board">
          {shown.map((h) => (
            <li key={h.n}>
              <button type="button" className="rl2-card" ref={(el) => { frames.current[h.n] = el; }} style={{ "--lane": laneVar(h.to) }}
                data-verdict={h.verdict || "ok"} aria-current={h.n === selected ? "step" : undefined} tabIndex={h.n === cur ? 0 : -1}
                data-testid={`frame-${h.n}`} onClick={() => { setRunning(false); onSelect?.(h.n); }} onKeyDown={(e) => onKey(e, h.n)}>
                <span className="rl2-card__top"><span className="rl2-n">{h.n}</span><Verdict v={h.verdict} /></span>
                <Route h={h} hops={hops} />
                <b className="rl2-card__t">{txt(h.title)}</b>
                {h.narrative && <span className="rl2-card__say">{txt(h.narrative)}</span>}
                <span className="rl2-card__foot"><Request h={h} hops={hops} /><Refs spec={h.spec} /></span>
              </button>
            </li>
          ))}
        </ol>
      )}

      {design === "timeline" && (
        <ol className="rl2-line">
          {shown.map((h) => {
            const open = h.n === cur;
            return (
              <li key={h.n} data-open={open ? "true" : "false"} data-verdict={h.verdict || "ok"} style={{ "--lane": laneVar(h.to) }}>
                <span className="rl2-line__dot" aria-hidden="true">{h.n}</span>
                <div className="rl2-line__body">
                  <button type="button" className="rl2-line__row" ref={(el) => { frames.current[h.n] = el; }} aria-expanded={open}
                    aria-current={h.n === selected ? "step" : undefined} tabIndex={h.n === cur ? 0 : -1} data-testid={`frame-${h.n}`}
                    onClick={() => { setRunning(false); onSelect?.(h.n); }} onKeyDown={(e) => onKey(e, h.n)}>
                    <b className="rl2-line__t">{txt(h.title)}</b>
                    <Route h={h} hops={hops} />
                    <Request h={h} hops={hops} />
                    <Verdict v={h.verdict} />
                  </button>
                  {open && <div className="rl2-line__more">{h.narrative && <p className="rl2-stage__say">{txt(h.narrative)}</p>}<Refs spec={h.spec} /><Teach spec={h.spec} /></div>}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {skipped.length > 0 && (
        <div className="rl-more">
          <button type="button" className="ev-chipbtn" aria-expanded={showSkipped} onClick={() => setShowSkipped((v) => !v)}>
            {showSkipped ? "Hide" : "+"} {skipped.length} {skipped.length === 1 ? "step" : "steps"} not in this run
          </button>
        </div>
      )}
    </section>
  );
}
