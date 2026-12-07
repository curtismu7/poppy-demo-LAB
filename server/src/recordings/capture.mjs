// recordings (shared, vendored; pin recordings.sha256): capture the last Real run as a scrubbed recording, on request.
// Spec: docs/specs/2026-12-07-recorded-real-runs.md, section 1. The raw run lives in this process's memory only: never on disk, never
// logged, cleared by Start over (clear) and gone on restart. The route returns the scrubbed file as a download and writes nothing.
// In Mock and in hosted the route does not exist (404).
import { scrubRun, ScrubError } from './scrub.mjs';

const MAX_BODY = 16384;
const TOO_BIG = Symbol('too big');

/**
 * createCapture({ mode, hosted, scrub })
 *   mode    () => 'mock' | 'real'   the lab's current mode
 *   hosted  () => boolean           true on a hosted copy (always Mock)
 *   scrub   options for scrubRun: { cast, realHosts, extraClaims, forbidden, now, mock } (mock: the made-up run for the use case,
 *           or (useCase, params) => it; the allowlist borrows its words and values instead of keeping the Real ones)
 * Returns { hold(useCase, raw), has(useCase), clear(), handle({ method, body }) -> { status, headers, body }, route(req, res) }.
 *   hold   after each Real run: raw = { params, hops, reply, outcome, startedAt, labVersion, inFlight? } (the latest run per use case wins)
 *   clear  on Start over
 */
export function createCapture({ mode, hosted = () => false, scrub = {} } = {}) {
  const held = new Map(); // useCase -> raw run (memory only)
  const live = () => !hosted() && mode() === 'real';
  const json = (status, body) => ({ status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body });

  function hold(useCase, raw) {
    if (!live() || !useCase || !raw) return;
    held.set(String(useCase), { ...raw, useCase: String(useCase) });
  }

  async function handle({ method, body } = {}) {
    if (!live()) return json(404, { error: 'not found' });
    if (method !== 'POST') return json(405, { error: 'POST only' });
    const useCase = body && typeof body.useCase === 'string' ? body.useCase.trim() : '';
    if (!useCase) return json(400, { error: 'useCase is required' });
    const raw = held.get(useCase);
    if (!raw) return json(404, { error: `no Real run of ${useCase} to record: run it in Real first` });
    if (raw.inFlight) return json(409, { error: `${useCase} is still running: record it when it has finished` });
    try {
      const rec = scrubRun(raw, scrub);
      const name = `${useCase.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}.json`;
      return { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }, body: `${JSON.stringify(rec, null, 2)}\n` };
    } catch (e) {
      // The reason names the kind of leak and where, never the value.
      return json(422, { error: e instanceof ScrubError ? e.message : 'capture refused: the run could not be scrubbed' });
    }
  }

  // Express or node:http: reads req.body when a JSON parser ran, else the raw body (16 KB cap, 413 over it).
  async function route(req, res) {
    let body = req.body;
    if (body === undefined && req.method === 'POST') {
      body = await new Promise((resolve) => {
        let s = '';
        let done = false;
        const finish = (v) => { if (!done) { done = true; resolve(v); } };
        const onData = (c) => {
          s += c;
          // Over the cap: stop reading (drain the rest) and answer 413 instead of waiting for an end that never comes.
          if (s.length > MAX_BODY) { req.removeListener('data', onData); s = ''; if (typeof req.resume === 'function') req.resume(); finish(TOO_BIG); }
        };
        req.on('data', onData);
        req.on('end', () => { if (done) return; try { finish(JSON.parse(s || '{}')); } catch { finish({}); } });
        req.on('error', () => finish({}));
      });
    }
    if (body === TOO_BIG) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'request body too large' }));
      return;
    }
    const r = await handle({ method: req.method, body });
    res.writeHead(r.status, r.headers);
    res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
  }

  return { hold, has: (useCase) => held.has(String(useCase)), clear: () => held.clear(), handle, route };
}
