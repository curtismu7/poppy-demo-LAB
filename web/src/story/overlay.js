// overlay.js: the numbered pop-up bubbles and the slide cards. Ported from the video's OVERLAY (take.py), so the live Story and the recorded video look
// the same. It draws and clears; it never decides what to show (engine.js does) and it never makes a network call. All text goes in with textContent,
// never innerHTML with data. Vendor to web/src/story/overlay.js, byte-for-byte; never edit a lab's copy.
//
//   const overlay = createOverlay({ scale: 1 });          // scale: 1 normal; the video's monitor profile uses a larger one for large text; follow: false (the video) draws once and never redraws
//   overlay.cap({ n, total, title, text, target, lines, prefer, place });   // a bubble pointing at `target` (an Element or a CSS selector)
//   overlay.slide({ title, lead, colA:{heading,lines}, colB:{heading,lines}, verdict, image, wide });
//   overlay.slide({ ..., style: 'receipt' });   // the run receipt: the lines of both columns become timestamped rows, each with its origin tag (logged / simulated / reply / not logged)
//   overlay.rail({ scenes:[{ key, label, weight }], index, step, steps, elapsed });   // the chapter rail (the video): one segment per scene, the current one filling; rail() with no scenes removes it
//   overlay.cap({ ..., spot: true });   // spotlight (opt-in, the video): dim everything but the target and magnify it (spot: a number sets the largest zoom, default 1.7); a caption without spot is unchanged
//   overlay.slide({ ..., style: 'compare', left: SIDE, right: SIDE, diff });   // an allowed call and a refused call side by side (video idea 4). The overlay does NOT resolve hops: the take
//     passes records it resolved from the run (proof.js compareCheck refuses a pair that is not allowed-then-refused). SIDE = { outcome, title, request, tool, amount, key, status, decision, reason }, every field
//     copied from the hop's own record, a missing one is simply not drawn. `decision` names the policy decision; a refused side without one says "refused: no policy decision recorded", never "policy check".
//     `diff` is the pill between the halves (proof.js compareDiff(left, right).text), shown only if given.
//   overlay.cap({ ..., basis: { kind: 'proven'|'spec'|'simulated', source } });   // a chip and a source line in the bubble (video idea 5); no basis, no change
//   overlay.proof({ cells: [{ label, value, note }], tag, elapsed });   // the proof counter (video idea 2): a strip along the TOP (the rail owns the bottom). A cell whose value is not a whole number >= 0 is left out, never drawn as 0; proof(null) removes it
//   overlay.scrollSlide();  overlay.clear();  overlay.destroy();

export const OVERLAY_Z = 2147483640;   // the Story bar sits above this (OVERLAY_Z + 7)

export function createOverlay({ scale = 1, follow = true, doc = (typeof document !== 'undefined' ? document : null) } = {}) {
  if (!doc) throw new Error('createOverlay needs a document');
  const S = scale; const px = (n) => `${Math.round(n * S)}px`; const z = OVERLAY_Z;
  const css = `
  .story-hl{position:fixed;z-index:${z + 4};border:3px solid var(--accent);border-radius:10px;box-shadow:0 0 0 9999px color-mix(in srgb, var(--box-dark) 30%, transparent);pointer-events:none;transition:all .25s}
  .story-bub{box-sizing:border-box;position:fixed;z-index:${z + 5};width:${px(470)};max-width:calc(100vw - 24px);background:var(--surface);color:var(--text);border:3px solid var(--accent);border-radius:20px;padding:${px(14)} ${px(20)} ${px(14)} ${px(64)};font:${px(18)}/1.4 var(--font-primary),sans-serif;box-shadow:0 14px 36px var(--shadow-ink)}
  .story-bub .n{position:absolute;left:${px(14)};top:${px(14)};width:${px(36)};height:${px(36)};border-radius:50%;background:var(--accent);color:var(--on-accent);font:700 ${px(19)}/${px(36)} var(--font-primary),sans-serif;text-align:center}
  .story-bub h3{margin:0 0 4px;font-size:${px(19)};color:var(--text) !important;font-weight:800}
  .story-bub p{margin:0;color:var(--text-body)}
  .story-bub ul{margin:8px 0 0;padding:0;list-style:none}
  .story-bub li{margin:6px 0;padding:6px 9px;background:var(--surface-2);border-radius:6px;font:${px(15)}/1.5 var(--font-mono);color:var(--box-dark);font-weight:600;word-break:break-word;overflow-wrap:anywhere}
  .story-bub .of{position:absolute;right:14px;top:10px;font-size:${px(12)};color:var(--muted)}
  .story-tail{position:absolute;width:22px;height:22px;background:var(--surface);border:3px solid var(--accent);transform:rotate(45deg)}
  .story-slide{box-sizing:border-box;position:fixed;z-index:${z + 6};inset:0;display:flex;align-items:center;justify-content:center;background:var(--box-dark);font:17px/1.5 var(--font-primary),sans-serif;padding:24px}
  .story-slide .card{zoom:${S};box-sizing:border-box;width:min(1100px,calc(94vw / ${S}));max-height:calc(92vh / ${S});overflow-y:auto;background:color-mix(in srgb,var(--box-dark) 90%,var(--on-box));color:var(--on-box);border:3px solid var(--accent);border-radius:24px;padding:32px 40px;box-shadow:0 24px 60px var(--shadow-ink)}   /* dark card (owner 2026-11-29, VIDEO.md): the slide backdrop is --box-dark, so the card and its text use the on-box pair, never the light surface */
  .story-slide h1{margin:0 0 10px;font-size:32px;font-weight:800;color:var(--on-box)}
  .story-slide .header{margin:0 0 8px;font-size:22px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:color-mix(in srgb,var(--danger-text) 45%,var(--on-box))}
  .story-slide .lead{margin:0 0 20px;color:color-mix(in srgb,var(--on-box) 78%,transparent);font-size:19px}
  .story-slide .cols{display:grid;grid-template-columns:1fr 1fr;gap:28px}
  @media (max-width:760px){ .story-slide .cols{grid-template-columns:1fr} }
  .story-slide .card.withimg{width:min(1400px,calc(98vw / ${S}))}
  .story-slide .card.withimg h1{font-size:28px;margin-bottom:6px}.story-slide .card.withimg .lead{margin-bottom:12px}
  .story-slide .split{display:grid;grid-template-columns:1.25fr 1fr;gap:26px;align-items:start;margin-bottom:6px}
  .story-slide .split img{width:100%;border-radius:10px;border:1px solid var(--border);background:var(--surface)}
  .story-slide .col h2{margin:0 0 8px;font-size:19px;color:color-mix(in srgb,var(--status-info) 40%,var(--on-box))}
  .story-slide .col.colb h2{color:color-mix(in srgb,var(--danger-text) 45%,var(--on-box))}
  .story-slide .col ul{margin:0;padding-left:20px}
  .story-slide .col li{margin:7px 0;font-size:18px}
  .story-slide .verdict{margin:22px 0 0;padding-top:16px;border-top:1px solid color-mix(in srgb,var(--on-box) 22%,transparent);font-weight:700;color:var(--on-box);font-size:18px}
  .story-slide .card.rcpt{width:min(1500px,calc(96vw / ${S}));background:transparent;border:0;box-shadow:none;padding:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.05fr);gap:56px;align-items:center;overflow:visible}
  .story-slide .card.rcpt .rcpt-l h1{font-size:54px;line-height:1.05;margin:0 0 18px}
  .story-slide .card.rcpt .rcpt-l .header{font-size:20px;letter-spacing:.18em;margin:0 0 14px;color:color-mix(in srgb,var(--danger-text) 45%,var(--on-box))}
  .story-slide .card.rcpt .rcpt-l .lead{font-size:24px;line-height:1.45;color:color-mix(in srgb,var(--on-box) 85%,transparent);margin:0 0 18px}
  .story-slide .card.rcpt .rcpt-l .verdict{font-size:19px;margin-top:0}
  @media (max-width:760px){ .story-slide .card.rcpt{grid-template-columns:1fr;gap:28px} }
  .story-slide .paper{filter:drop-shadow(0 22px 30px var(--shadow-ink));transform:rotate(1.4deg)}
  .story-slide .receipt{width:100%;border-collapse:collapse;background:var(--surface);color:var(--text);font:16px/1.35 ui-monospace,Menlo,monospace;
    -webkit-mask:linear-gradient(black,black) top/100% calc(100% - 12px) no-repeat,conic-gradient(from -45deg at bottom,transparent,black 1deg 89deg,transparent 90deg) bottom/24px 12px repeat-x;
    mask:linear-gradient(black,black) top/100% calc(100% - 12px) no-repeat,conic-gradient(from -45deg at bottom,transparent,black 1deg 89deg,transparent 90deg) bottom/24px 12px repeat-x;padding-bottom:12px}
  .story-slide .receipt caption{display:table-caption;caption-side:top;text-align:center;font:800 30px system-ui,sans-serif;letter-spacing:.2em;text-transform:uppercase;color:var(--text);background:var(--surface);padding:22px 12px 2px}
  .story-slide .receipt th.sub{font:400 14px/1.3 ui-monospace,Menlo,monospace;color:var(--muted);text-align:center;padding:0 18px 12px}
  .story-slide .receipt td{padding:9px 14px;border-top:1px dashed color-mix(in srgb,var(--muted) 45%,transparent);vertical-align:top}
  .story-slide .receipt td.t{color:var(--muted);white-space:nowrap;width:1%}
  .story-slide .receipt td.m b{display:block;font-weight:800}
  .story-slide .receipt td.m span{display:block;color:var(--text);opacity:.85;font-size:14px}
  .story-slide .receipt td.tg{text-align:right;white-space:nowrap;width:1%}
  .story-slide .receipt .tag{display:inline-block;font:800 13px system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;padding:2px 9px;border-radius:5px;color:var(--tg);background:color-mix(in srgb,var(--tg) 12%,var(--surface))}
  .story-slide .receipt .tag.logged{--tg:var(--status-ok)}.story-slide .receipt .tag.simulated{--tg:var(--status-warn)}
  .story-slide .receipt .tag.reply{--tg:var(--status-info)}.story-slide .receipt .tag.not-logged{--tg:var(--muted)}
  .story-slide .receipt tfoot td{border-top:3px solid var(--text);font-weight:800;padding:14px 14px 10px;font-size:16px}
  .story-hl.spot{box-shadow:0 0 0 9999px color-mix(in srgb,var(--box-dark) 80%,transparent)}
  .story-rail{box-sizing:border-box;position:fixed;left:0;right:0;bottom:0;z-index:${z + 5};padding:${px(10)} ${px(18)} ${px(10)};background:color-mix(in srgb,var(--box-dark) 95%,transparent);border-top:${px(2)} solid color-mix(in srgb,var(--on-box) 25%,transparent);color:var(--on-box);font:${px(14)}/1.3 system-ui,sans-serif;pointer-events:none}
  .story-rail .now{display:flex;justify-content:space-between;gap:12px;margin:0 0 ${px(7)};font-weight:700}
  .story-rail .now .t{font-family:ui-monospace,Menlo,monospace;white-space:nowrap;opacity:.85}
  .story-rail .trk,.story-rail .lbl{display:flex;gap:${px(4)}}
  .story-rail .seg{position:relative;height:${px(6)};border-radius:99px;background:color-mix(in srgb,var(--on-box) 30%,transparent);overflow:hidden}
  .story-rail .seg.cur{height:${px(8)};margin-top:${px(-1)};outline:${px(1)} solid color-mix(in srgb,var(--on-box) 90%,transparent);outline-offset:${px(1)}}
  .story-rail .seg i{position:absolute;inset:0;background:var(--on-box);transform-origin:left;border-radius:99px}
  .story-rail .lbl{margin-top:${px(6)}}
  .story-rail .lbl span{font-size:${px(12)};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.7}
  .story-rail .lbl span.cur{opacity:1;font-weight:700}
  .story-slide .card.cmp{width:min(1500px,calc(96vw / ${S}));background:transparent;border:0;box-shadow:none;padding:0;overflow:visible;color:var(--on-box)}
  .story-slide .card.cmp h1{font-size:30px;margin:0 0 4px}
  .story-slide .card.cmp .lead{margin:0 0 14px;font-size:18px;color:color-mix(in srgb,var(--on-box) 78%,transparent)}
  .story-slide .card.cmp .verdict{margin:16px 0 0;padding-top:0;border-top:0;text-align:center;font-size:20px}
  .story-slide .cmp-grid{position:relative;display:grid;grid-template-columns:1fr 1fr;border-radius:18px;overflow:hidden}
  .story-slide .cmp-side{position:relative;box-sizing:border-box;padding:66px 34px 98px;min-height:430px;color:var(--on-box)}
  .story-slide .cmp-side.ok{background:color-mix(in srgb,var(--status-ok) 26%,var(--box-dark))}
  .story-slide .cmp-side.no{background:color-mix(in srgb,var(--danger-text) 30%,var(--box-dark))}
  .story-slide .cmp-side.na{background:color-mix(in srgb,var(--muted) 22%,var(--box-dark))}
  .story-slide .cmp-side + .cmp-side{border-left:3px solid var(--on-box)}
  .story-slide .cmp-side h2{margin:0 0 6px;font-size:32px;line-height:1.15;font-weight:800;color:var(--on-box)}
  .story-slide .cmp-side h2 + .cmp-box{margin-top:14px}
  .story-slide .cmp-side .req{margin:0 0 14px;font:14px/1.4 ui-monospace,Menlo,monospace;color:color-mix(in srgb,var(--on-box) 75%,transparent)}
  .story-slide .cmp-box{border:1px solid color-mix(in srgb,var(--on-box) 22%,transparent);background:color-mix(in srgb,var(--on-box) 8%,transparent);border-radius:12px;padding:14px 18px;font:17px/1.6 ui-monospace,Menlo,monospace;overflow-wrap:anywhere}
  .story-slide .cmp-box b{color:color-mix(in srgb,var(--status-warn) 35%,var(--on-box));font-weight:700}
  .story-slide .cmp-resp{margin-top:18px;padding-left:16px;border-left:4px solid color-mix(in srgb,var(--on-box) 70%,transparent);font:17px/1.5 ui-monospace,Menlo,monospace;overflow-wrap:anywhere}
  .story-slide .cmp-resp small{display:block;margin-bottom:4px;font:800 12px system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:color-mix(in srgb,var(--on-box) 65%,transparent)}
  .story-slide .cmp-stamp{position:absolute;left:30px;bottom:26px;transform:rotate(-4deg);border:5px solid currentColor;border-radius:10px;padding:2px 18px;font:900 42px/1.15 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase}
  .story-slide .cmp-side.ok .cmp-stamp{color:color-mix(in srgb,var(--status-ok) 68%,var(--on-box))}
  .story-slide .cmp-side.no .cmp-stamp{color:color-mix(in srgb,var(--danger-text) 62%,var(--on-box))}
  .story-slide .cmp-side.na .cmp-stamp{color:color-mix(in srgb,var(--muted) 40%,var(--on-box))}
  .story-slide .cmp-pill{position:absolute;left:50%;top:14px;z-index:1;transform:translateX(-50%);background:var(--on-box);color:var(--box-dark);border-radius:99px;padding:8px 20px;font:900 14px system-ui,sans-serif;letter-spacing:.1em;text-transform:uppercase;white-space:nowrap}
  @media (max-width:760px){ .story-slide .cmp-grid{grid-template-columns:1fr} .story-slide .cmp-side + .cmp-side{border-left:0;border-top:3px solid var(--on-box)} .story-slide .cmp-pill{display:none} }
  .story-bub .basis{margin:${px(10)} 0 0;padding-top:${px(8)};border-top:1px solid var(--border);font-size:${px(13)};line-height:1.4;color:var(--muted)}
  .story-bub .basis .chip{display:inline-block;margin:0 ${px(8)} 0 0;padding:${px(2)} ${px(9)};border-radius:99px;font:800 ${px(11)} system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--tg);background:color-mix(in srgb,var(--tg) 12%,var(--surface))}
  .story-bub .basis .chip.proven{--tg:var(--status-ok)}.story-bub .basis .chip.spec{--tg:var(--status-info)}.story-bub .basis .chip.simulated{--tg:var(--status-warn)}
  .story-proof{box-sizing:border-box;position:fixed;left:0;right:0;top:0;z-index:${z + 5};display:flex;align-items:stretch;background:color-mix(in srgb,var(--box-dark) 95%,transparent);border-bottom:${px(2)} solid color-mix(in srgb,var(--on-box) 25%,transparent);color:var(--on-box);font:${px(13)}/1.2 system-ui,sans-serif;pointer-events:none}
  .story-proof .cell{flex:1 1 0;min-width:0;padding:${px(7)} ${px(18)};border-left:1px solid color-mix(in srgb,var(--on-box) 18%,transparent)}
  .story-proof .cell:first-child{border-left:0}
  .story-proof .l{font-size:${px(11)};font-weight:800;letter-spacing:.1em;text-transform:uppercase;opacity:.7}
  .story-proof .v{font-size:${px(28)};font-weight:900;line-height:1.1}
  .story-proof .n{margin-left:${px(8)};font-size:${px(12)};font-weight:400;opacity:.75}
  .story-proof .tag,.story-proof .t{align-self:center;margin:0 ${px(16)};white-space:nowrap;font-size:${px(12)};font-weight:700;text-transform:uppercase;letter-spacing:.08em}
  .story-proof .tag{padding:${px(2)} ${px(10)};border-radius:99px;border:1px solid color-mix(in srgb,var(--on-box) 45%,transparent)}
  .story-proof .t{font-family:ui-monospace,Menlo,monospace;opacity:.85}`;
  const root = () => doc.documentElement;
  const els = [];
  const ensure = () => {
    if (!root() || doc.getElementById('story-style')) return;
    const st = doc.createElement('style'); st.id = 'story-style'; st.textContent = css; (doc.head || root()).appendChild(st);
  };
  // Spotlight: the page body is scaled around the target (a transform, so nothing re-renders and nothing is re-read) and put back by wipe().
  let zoomed = null;
  const unzoom = () => { if (!zoomed) return; const b = doc.body; if (b) { b.style.transform = zoomed.t; b.style.transformOrigin = zoomed.o; } root().style.overflow = zoomed.ov; zoomed = null; };
  const wipe = () => { unzoom(); while (els.length) els.pop().remove(); };
  let lastCap = null; let raf = null;
  let tick = null; let lastKey = null;
  const stopTick = () => { if (tick !== null) { clearInterval(tick); tick = null; } };
  const clear = () => { lastCap = null; stopTick(); wipe(); };   // an explicit clear also stops the bubble following scrolls
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const view = doc.defaultView || globalThis;
  // A target is a selector, an Element or a function returning one, found again on every redraw: a page that re-renders replaces its nodes.
  const resolve = (t) => { const v = typeof t === 'function' ? t() : t; const e = typeof v === 'string' ? doc.querySelector(v) : v || null; return e && e.isConnected !== false ? e : null; };

  // The run receipt: both columns' lines, "HH:MM:SS[.mmm]  layer  [tag]  message" (what build_obs_slide.py writes), as timestamped rows in time order, each with
  // its origin tag, and a total that counts the tags. Nothing is added: a line that does not parse is kept as a plain row, never dropped or invented.
  const BASIS_LABEL = { proven: '✓ Proven in this run', spec: 'From the spec', simulated: 'Simulated' };
  const LINE = /^(\d\d:\d\d:\d\d(?:\.\d+)?)\s+(.+?)\s+\[([a-z -]+)\]\s+(.*)$/;
  const TAGS = { logged: ['logged', 'Logged'], simulated: ['simulated', 'Simulated'], response: ['reply', 'Reply'], reply: ['reply', 'Reply'], 'not logged': ['not-logged', 'Not logged'], 'not-logged': ['not-logged', 'Not logged'] };
  function receipt(o) {
    const rows = [...o.colA.lines, ...o.colB.lines].map((l) => { const m = LINE.exec(l); return m ? { t: m[1], who: m[2], tag: TAGS[m[3]] || null, text: m[4] } : { t: '', who: '', tag: null, text: l }; });
    // Time order for the timed rows; an unparsed row keeps its own index (a comparator that answers 0 for it is not a consistent order and leaves timed rows out of order).
    const timed = rows.filter((r) => r.t).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)); let k = 0;
    rows.forEach((r, i) => { if (r.t) rows[i] = timed[k++]; });
    const paper = el('div', 'paper'); const tb = el('table', 'receipt'); tb.append(el('caption', '', 'Run receipt'));
    const times = rows.map((r) => r.t).filter(Boolean);
    if (times.length) { const th = el('thead'); const tr = el('tr'); const h = el('th', 'sub', `${times[0].slice(0, 8)} – ${times[times.length - 1].slice(0, 8)} UTC · ${rows.length} line${rows.length === 1 ? '' : 's'}`); h.colSpan = 3; tr.append(h); th.append(tr); tb.append(th); }
    const body = el('tbody');
    rows.forEach((r) => {
      const tr = el('tr'); const m = el('td', 'm');
      if (r.who) m.append(el('b', '', r.who)); m.append(el(r.who ? 'span' : 'b', '', r.text));
      tr.append(el('td', 't', r.t), m);
      const td = el('td', 'tg'); if (r.tag) td.append(el('span', `tag ${r.tag[0]}`, r.tag[1])); tr.append(td); body.append(tr);
    });
    const count = (k) => rows.filter((r) => r.tag && r.tag[0] === k).length;
    const foot = el('tfoot'); const ftr = el('tr'); const fd = el('td', '', `${count('logged')} logged · ${count('simulated')} simulated · ${count('reply')} reply · ${count('not-logged')} not logged`); fd.colSpan = 3; ftr.append(fd); foot.append(ftr);
    tb.append(body, foot); paper.append(tb); return paper;
  }

  // The compare slide (idea 4): two halves, an ALLOWED stamp and a REFUSED stamp. Every value is a field of a hop record the take resolved; a field that is missing is not drawn.
  function compareSide(sd) {
    const out = sd.outcome === 'allowed' ? 'ok' : sd.outcome === 'refused' ? 'no' : 'na';
    const d = el('div', `cmp-side ${out}`);
    if (sd.title) d.append(el('h2', '', String(sd.title)));
    if (sd.request) d.append(el('p', 'req', String(sd.request)));
    const rows = [['tool', sd.tool], ['amount', sd.amount], ['agent key', sd.key]].filter(([, v]) => v !== undefined && v !== null && String(v) !== '');
    if (rows.length) { const bx = el('div', 'cmp-box'); rows.forEach(([k, v]) => { const ln = el('div'); ln.append(`${k}: `, el('b', '', String(v))); bx.append(ln); }); d.append(bx); }
    const head = [sd.status, out === 'no' ? (sd.decision ? `refused: ${sd.decision}` : 'refused: no policy decision recorded') : sd.decision].filter((v) => v !== undefined && v !== null && String(v) !== '').join(' · ');
    if (head || sd.reason) { const rs = el('div', 'cmp-resp'); rs.append(el('small', '', 'Gateway response')); if (head) rs.append(el('div', '', head)); if (sd.reason) rs.append(el('div', '', String(sd.reason))); d.append(rs); }
    d.append(el('div', 'cmp-stamp', out === 'na' ? String(sd.outcome === undefined || sd.outcome === null ? 'unknown' : sd.outcome) : sd.outcome));
    return d;
  }
  function compare(o) {
    const g = el('div', 'cmp-grid'); const ok = (v) => v && typeof v === 'object';
    if (ok(o.left)) g.append(compareSide(o.left)); if (ok(o.right)) g.append(compareSide(o.right));
    if (typeof o.diff === 'string' && o.diff && g.children.length === 2) g.append(el('div', 'cmp-pill', o.diff));
    return g;
  }

  function slide(o) {
    lastCap = null; ensure(); wipe();
    const card = el('div', 'card');
    const cols = o.style === 'receipt' ? receipt(o) : o.style === 'compare' ? compare(o) : el('div', 'cols');
    const col = (cls, c) => { const d = el('div', `col ${cls}`); d.append(el('h2', '', c.heading)); const ul = el('ul'); c.lines.forEach((l) => ul.append(el('li', '', l))); d.append(ul); return d; };
    if (o.style !== 'receipt' && o.style !== 'compare') cols.append(col('cola', o.colA), col('colb', o.colB));
    if (o.style === 'compare') card.classList.add('cmp');
    if (o.header && o.style !== 'receipt') card.append(el('p', 'header', o.header));   // what the demo is (rule 29: every first page has a title)
    if (o.style === 'receipt') {
      card.classList.add('rcpt'); const rl = el('div', 'rcpt-l');
      if (o.header) rl.append(el('p', 'header', o.header));
      rl.append(el('h1', '', o.title), el('p', 'lead', o.lead), el('p', 'verdict', o.verdict)); card.append(rl, cols);
    } else card.append(el('h1', '', o.title), el('p', 'lead', o.lead), cols, el('p', 'verdict', o.verdict));
    // An image is shown only when the page was given one (a local, gitignored assets folder). Nothing ships in the repo; a broken one is removed.
    if (o.image) {
      card.classList.add('withimg');
      const split = el('div', 'split'); const im = el('img'); im.src = o.image; im.alt = '';
      // A missing image removes only the image: the columns go back into the card where they were.
      im.addEventListener('error', () => { cols.style.gridTemplateColumns = ''; card.insertBefore(cols, split); split.remove(); card.classList.remove('withimg'); });
      if (o.wide) { split.style.gridTemplateColumns = '1fr'; cols.parentNode.insertBefore(split, cols); split.append(im); }
      else { cols.style.gridTemplateColumns = '1fr'; cols.parentNode.insertBefore(split, cols); split.append(im, cols); }
    }
    card.style.maxHeight = `${Math.round((view.innerHeight || 800) * 0.88 / S)}px`;
    const wrap = el('div', 'story-slide'); wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-label', o.title); wrap.append(card);
    root().appendChild(wrap); els.push(wrap);
  }

  // The chapter rail (the recorded video): one segment per scene, sized by `weight` (default 1), done scenes full, the current one filling by step/steps, the label of the current scene
  // above it with the elapsed time the caller formats. It sits under every slide card and above the spotlight dim (z + 5; the bubble is drawn after it, so it stays on top), so the opening and closing slides stay clean, and
  // it is not part of what a caption or a slide wipes: it stays until rail() is called with no scenes (or destroy). It never takes a click.
  let railEl = null;
  function rail(o) {
    if (railEl) { railEl.remove(); railEl = null; }
    if (!o || !Array.isArray(o.scenes) || !o.scenes.length) return;
    ensure();
    const n = o.scenes.length; const idx = Math.max(0, Math.min(n - 1, o.index | 0));
    const frac = o.steps > 0 ? Math.max(0, Math.min(1, (o.step || 0) / o.steps)) : 0;
    const w = (s) => (s.weight > 0 ? s.weight : 1);
    const bar = el('div', 'story-rail'); bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Chapters');
    const now = el('div', 'now'); now.append(el('span', '', `Scene ${idx + 1} of ${n} · ${o.scenes[idx].label}`)); if (o.elapsed) now.append(el('span', 't', o.elapsed));
    const trk = el('div', 'trk'); const lbl = el('div', 'lbl');
    o.scenes.forEach((s, i) => {
      const seg = el('div', i === idx ? 'seg cur' : 'seg'); seg.style.flex = `${w(s)} 1 0px`; if (i === idx) seg.setAttribute('aria-current', 'step');
      const fill = el('i'); fill.style.transform = `scaleX(${i < idx ? 1 : i === idx ? frac : 0})`; seg.append(fill); trk.append(seg);
      const l = el('span', i === idx ? 'cur' : '', s.label); l.style.flex = `${w(s)} 1 0px`; lbl.append(l);
    });
    bar.append(now, trk, lbl); root().appendChild(bar); railEl = bar;
  }

  // The proof counter (idea 2): a strip along the top. Values are computed by the take from the run (proof.js proofCounts / proofCells); a cell that is not a whole number >= 0 is left OUT, never
  // shown as 0 or blank. Not wiped by a caption or a slide's clear; proof() with nothing removes it. The highlight and bubble treat its bottom edge as the top of the viewport (the rail is the bottom).
  let proofEl = null;
  function proof(o) {
    if (proofEl) { proofEl.remove(); proofEl = null; }
    if (!o || !Array.isArray(o.cells)) return;
    const cells = o.cells.filter((c) => c && typeof c.label === 'string' && c.label !== '' && Number.isInteger(c.value) && c.value >= 0);
    if (!cells.length) return;
    ensure();
    const bar = el('div', 'story-proof'); bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Proof counters');
    cells.forEach((c) => { const d = el('div', 'cell'); const v = el('div', 'v', String(c.value)); if (typeof c.note === 'string' && c.note) v.append(el('span', 'n', c.note)); d.append(el('div', 'l', c.label), v); bar.append(d); });
    if (typeof o.tag === 'string' && o.tag) bar.append(el('span', 'tag', o.tag));
    if (typeof o.elapsed === 'string' && o.elapsed) bar.append(el('span', 't', o.elapsed));
    root().appendChild(bar); proofEl = bar;
  }

  // The highlight and the bubble are measured when drawn; they are measured again when the page scrolls or the window is resized.
  // `follow: false` (the recorded video) draws a caption ONCE and leaves it exactly there: no re-measuring on scroll or resize, no watching the bar. Live Story follows.
  const reflow = () => { if (!follow) return; if (raf !== null || !lastCap) return; raf = (view.requestAnimationFrame || ((f) => view.setTimeout(f, 16)))(() => { raf = null; if (lastCap) draw(lastCap, false); }); };
  const listen = () => { if (!follow) return; view.addEventListener('resize', reflow); view.addEventListener('scroll', reflow, true); };
  const unlisten = () => { view.removeEventListener('resize', reflow); view.removeEventListener('scroll', reflow, true); };

  // The bar changes size as its message changes, and may not be mounted yet when the first bubble is drawn: watch it, and draw once more on the next frame.
  let ro = null; let watched = null;
  const watch = (bar) => { if (watched === bar || typeof ResizeObserver === 'undefined') return; if (!ro) ro = new ResizeObserver(() => reflow()); ro.observe(bar); watched = bar; };

  // A target that moves or resizes with nothing scrolling (a modal that opens with an animation or grows when its device list loads, a floating panel that is dragged)
  // would leave the red box where the target WAS. While a caption is up, look at the target's box a few times a second and redraw when it changed.
  const boxKey = (o) => { const t = resolve(o.target); if (!t) return ''; const r = t.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(','); };
  const startTick = () => { if (!follow || tick !== null) return; tick = view.setInterval(() => { if (!lastCap) return stopTick(); if (boxKey(lastCap) !== lastKey) draw(lastCap, false); }, 120); };
  function cap(o) { lastCap = o; listen(); draw(o, true); reflow(); startTick(); }

  function zoomTo(t, o, vw, vh, vt = 0) {
    const b = doc.body; if (!b) return;
    const r = t.getBoundingClientRect(); const w = r.right - r.left; const h = r.bottom - r.top; if (!(w > 0 && h > 0)) return;
    const k = Math.min(typeof o.spot === 'number' ? o.spot : 1.7, 0.6 * vw / w, 0.62 * vh / h); if (!(k > 1.05)) return;   // a target that already fills the screen is not zoomed
    const bo = b.getBoundingClientRect();
    zoomed = { t: b.style.transform, o: b.style.transformOrigin, ov: root().style.overflow };
    b.style.transformOrigin = `${(r.left + r.right) / 2 - bo.left}px ${(r.top + r.bottom) / 2 - bo.top}px`; b.style.transform = `scale(${k})`; root().style.overflow = 'hidden';
    const z = t.getBoundingClientRect(); const M = 24; let dx = 0; let dy = 0;   // keep the magnified box on screen
    if (z.right - z.left > vw - 2 * M || z.left < M) dx = M - z.left; else if (z.right > vw - M) dx = vw - M - z.right;
    if (z.bottom - z.top > vh - vt - 2 * M || z.top < M + vt) dy = M + vt - z.top; else if (z.bottom > vh - M) dy = vh - M - z.bottom;
    if (dx || dy) b.style.transform = `translate(${dx}px, ${dy}px) scale(${k})`;
  }

  function draw(o, scroll) {
    ensure(); wipe();
    const vw = view.innerWidth || 1200; const vh = (view.innerHeight || 800) - (railEl ? railEl.getBoundingClientRect().height : 0); let W = Math.round(470 * S); const vt = proofEl ? proofEl.getBoundingClientRect().height : 0;   // the proof strip is the top edge   // the chapter rail is the bottom edge: a highlight or bubble never sits under it
    const GAP = 26; const M = 12;
    const t = resolve(o.target); lastKey = boxKey(o);
    if (scroll && t && t.scrollIntoView) {   // instant: a smooth scroll would be measured half way; the proof strip (top) and the chapter rail (bottom) are not part of the room the target may scroll into
      const st = t.style; const pt = st.scrollMarginTop; const pb = st.scrollMarginBottom;
      if (vt) st.scrollMarginTop = `${vt}px`; if (railEl) st.scrollMarginBottom = `${railEl.getBoundingClientRect().height}px`;
      t.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); st.scrollMarginTop = pt; st.scrollMarginBottom = pb;
    }
    if (o.spot && t) zoomTo(t, o, vw, vh, vt);
    const r0 = t ? t.getBoundingClientRect() : null;
    // Clamp the highlight to the viewport: a target wider or taller than the screen (a floating panel dragged
    // partly off-screen, a modal that hangs over an edge) drew a red box cut off by the screen, which reads
    // as "the box is too small / off". What stays visible is exactly what is on screen.
    const r = r0 ? { left: Math.max(r0.left, 0), top: Math.min(Math.max(r0.top, vt), vh), right: Math.min(r0.right, view.innerWidth || 1200), bottom: Math.min(r0.bottom, vh) } : null;
    if (r) {
      const h = el('div', o.spot ? 'story-hl spot' : 'story-hl'); h.style.cssText = `left:${r.left - 5}px;top:${r.top - 5}px;width:${r.right - r.left + 10}px;height:${r.bottom - r.top + 10}px`;
      root().appendChild(h); els.push(h);
    }
    const b = el('div', 'story-bub'); b.setAttribute('role', 'status');
    const n = el('span', 'n', String(o.n)); const of = el('span', 'of', `${o.n} of ${o.total}`);
    b.append(n, of, el('h3', '', o.title), el('p', '', o.text));
    if (o.lines && o.lines.length) { const ul = el('ul'); o.lines.forEach((l) => ul.append(el('li', '', l))); b.append(ul); }
    if (o.basis && BASIS_LABEL[o.basis.kind]) {   // idea 5: where the claim comes from
      const bs = el('div', 'basis'); bs.append(el('span', `chip ${o.basis.kind}`, BASIS_LABEL[o.basis.kind]));
      if (typeof o.basis.source === 'string' && o.basis.source) bs.append(el('span', 'src', `Source: ${o.basis.source}`));
      b.append(bs);
    }
    b.style.visibility = 'hidden'; root().appendChild(b); els.push(b);
    const br = b.getBoundingClientRect(); const H = br.height; if (br.width) W = br.width;   // measured: on a narrow screen the bubble is narrower than 470
    let left; let top; let side = null;
    if (o.place === 'bl') { left = M + 8; top = vh - H - 24; }
    else if (!r) { left = (vw - W) / 2; top = vh - H - 40; }
    else {
      const fits = { right: r.right + GAP + W + M <= vw, left: r.left - GAP - W >= M, below: r.bottom + GAP + H + M <= vh, above: r.top - GAP - H >= M + vt };
      const order = o.prefer ? [o.prefer, 'right', 'left', 'below', 'above'] : ['right', 'left', 'below', 'above'];
      side = order.find((s) => fits[s]) || (vw - r.right > r.left ? 'right' : 'left');
      if (side === 'right') { left = r.right + GAP; top = r.top + (r.bottom - r.top) / 2 - H / 2; }
      else if (side === 'left') { left = r.left - GAP - W; top = r.top + (r.bottom - r.top) / 2 - H / 2; }
      else if (side === 'below') { left = (r.left + r.right) / 2 - W / 2; top = r.bottom + GAP; }
      else { left = (r.left + r.right) / 2 - W / 2; top = r.top - GAP - H; }
    }
    left = Math.max(M, Math.min(vw - W - M, left)); top = Math.max(M + vt, Math.min(vh - H - M, top));
    // The Story bar sits on top of everything. A bubble that would run under it moves to the nearest place that clears the bar and, if it can, the highlighted
    // target too; with no room it stays (nothing better exists). The bubble's side of its target follows where it ended up, so the tail points at the target,
    // or is left off when the bubble sits on it.
    const bar = doc.querySelector('.story-bar'); const bb = bar ? bar.getBoundingClientRect() : null;
    if (bar) watch(bar);
    const hit = (a, c) => !!a && !!c && a.left < c.right && a.right > c.left && a.top < c.bottom && a.bottom > c.top;
    const box = (l, t2) => ({ left: l, top: t2, right: l + W, bottom: t2 + H });
    const ring = r ? { left: r.left - 5, top: r.top - 5, right: r.right + 5, bottom: r.bottom + 5 } : null;    if (bb && bb.width && hit(box(left, top), bb)) {
      const tries = [[left, bb.top - 8 - H], [bb.left - 8 - W, top], [bb.left - 8 - W, bb.top - 8 - H], [left, bb.bottom + 8], [bb.right + 8, top], [left, M], [M, top]];   // above, beside, below and the far side of the bar, then the screen's edges
      const clearsBar = (c) => c[0] >= M && c[1] >= M && c[0] + W <= vw - M && c[1] + H <= vh - M && !hit(box(c[0], c[1]), bb);
      const pick = tries.find((c) => clearsBar(c) && !hit(box(c[0], c[1]), ring)) || tries.find(clearsBar);
      if (pick) { left = pick[0]; top = pick[1]; }
    }
    if (r && o.place !== 'bl') {
      const fin = box(left, top);
      side = fin.left >= r.right ? 'right' : fin.right <= r.left ? 'left' : fin.top >= r.bottom ? 'below' : fin.bottom <= r.top ? 'above' : null;
    }
    b.style.left = `${left}px`; b.style.top = `${top}px`; b.style.visibility = 'visible';
    if (r && side && o.place !== 'bl') {
      const tail = el('div', 'story-tail');
      const cx = Math.max(left + 26, Math.min(left + W - 26, (r.left + r.right) / 2)); const cy = Math.max(top + 26, Math.min(top + H - 26, (r.top + r.bottom) / 2));
      if (side === 'right') { tail.style.left = '-13px'; tail.style.top = `${cy - top - 11}px`; tail.style.borderRight = 'none'; tail.style.borderTop = 'none'; }
      if (side === 'left') { tail.style.right = '-13px'; tail.style.top = `${cy - top - 11}px`; tail.style.borderLeft = 'none'; tail.style.borderBottom = 'none'; }
      if (side === 'below') { tail.style.top = '-13px'; tail.style.left = `${cx - left - 11}px`; tail.style.borderBottom = 'none'; tail.style.borderRight = 'none'; }
      if (side === 'above') { tail.style.bottom = '-13px'; tail.style.left = `${cx - left - 11}px`; tail.style.borderTop = 'none'; tail.style.borderLeft = 'none'; }
      b.appendChild(tail);
    }
  }

  // A card taller than the viewport: scroll it to its end so the verdict line is seen (the video does this halfway through a slide's hold).
  const scrollSlide = () => {
    const c = doc.querySelector('.story-slide .card');
    if (c && c.scrollHeight > c.clientHeight + 4 && c.scrollTo) c.scrollTo({ top: c.scrollHeight - c.clientHeight, behavior: 'smooth' });
  };
  const destroy = () => { unlisten(); stopTick(); if (ro) { ro.disconnect(); ro = null; watched = null; } clear(); rail(null); proof(null); const st = doc.getElementById('story-style'); if (st) st.remove(); };
  return { cap, slide, clear, rail, proof, scrollSlide, destroy };
}
