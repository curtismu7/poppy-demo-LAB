// recordings (shared, vendored; pin recordings.sha256): Mock replays a committed, scrubbed recording of a Real run when one matches.
// Spec: docs/specs/2026-12-07-recorded-real-runs.md, section 3 and owner decision 6 (stale on a lab version change or after 90 days).
// Replay is a file read at start: Mock still makes no network call. Nothing here is fatal: a bad file is reported to the doctor and ignored.
import fs from 'node:fs';
import path from 'node:path';
import { FORMAT, decodeJwt, encodeJwt, findLeaks, hasRealHosts, NO_REAL_HOSTS, ptrKey } from './scrub.mjs';

export const MAX_AGE_DAYS = 90;
export const WARN_FROM_DAY = 76;
export const CONFIG_FILE = 'recordings.config.json';
const DAY = 86_400_000;
const TIME_KEYS = new Set(['at', 't', 'ts', 'time', 'timestamp', 'started_at', 'ended_at', 'start', 'end', 'sent_at', 'received_at']);
const TIME_CLAIMS = new Set(['exp', 'iat', 'nbf', 'auth_time']);
const JWT_IN_TEXT = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const norm = (k) => String(k).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/-/g, '_');

/** Params compared as canonical JSON: key order never matters. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** Whole days between a recording's date (YYYY-MM-DD, UTC) and now. */
export function ageDays(recordedAt, now) {
  const t = Date.parse(`${String(recordedAt).slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) ? Math.floor((now.getTime() - t) / DAY) : Infinity;
}

/** Why a valid recording would not replay today, or ''. */
export function staleReason(rec, { labVersion, now }) {
  if (labVersion != null && String(rec.labVersion) !== String(labVersion)) return `re-record ${rec.useCase}: recorded on lab version ${rec.labVersion}, the lab is ${labVersion}`;
  const days = ageDays(rec.recordedAt, now);
  if (days > MAX_AGE_DAYS) return `re-record ${rec.useCase}: older than ${MAX_AGE_DAYS} days (${days} days)`;
  return '';
}

/** "expires in N days" from day 76, or ''. A warning only: never a CI failure. */
export function expiryWarning(rec, now) {
  const days = ageDays(rec.recordedAt, now);
  return days >= WARN_FROM_DAY && days <= MAX_AGE_DAYS ? `${rec.useCase} recording expires in ${MAX_AGE_DAYS - days} days: re-record it` : '';
}

/** Shape check of a parsed file; '' when it is a recording/1. */
export function shapeProblem(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return 'not a JSON object';
  if (rec.format !== FORMAT) return `not a ${FORMAT} file`;
  if (typeof rec.useCase !== 'string' || !rec.useCase) return 'no useCase';
  if (!rec.params || typeof rec.params !== 'object') return 'no params';
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(rec.recordedAt || ''))) return 'no recordedAt date';
  if (!Array.isArray(rec.hops) || !rec.hops.length) return 'no hops';
  return '';
}

export function readConfig(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8')) || {}; } catch { return {}; }
}

// Shift a recording's relative times to "now": hop times back to epoch ms or ISO, token time claims back to epoch seconds. A number moves only
// when the scrubber rebased it (its JSON pointer is in rec.relTimes): a small offset (t: 350) or epoch seconds stay as recorded.
function shift(value, nowMs, key = '', depth = 0, ptr = '', rel = new Set()) {
  if (depth > 60) return value;
  const k = norm(key);
  if (typeof value === 'number') return rel.has(ptr) ? nowMs + value : value;
  if (typeof value === 'string') {
    // A JSON-string body with rebased times inside (relTimes entries <ptr>#/...): parse, shift, write back.
    if (rel.size && [...rel].some((r) => r.startsWith(`${ptr}#`))) {
      try { return JSON.stringify(shift(JSON.parse(value), nowMs, key, depth + 1, `${ptr}#`, rel)); } catch { /* not JSON after all: as text */ }
    }
    const relMs = /^\+(-?\d+)ms$/.exec(value);
    if (TIME_KEYS.has(k) && relMs) return new Date(nowMs + Number(relMs[1])).toISOString();
    return value.replace(JWT_IN_TEXT, (t) => {
      const d = decodeJwt(t);
      if (!d) return t;
      const sec = Math.floor(nowMs / 1000);
      const fix = (p) => Object.fromEntries(Object.entries(p).map(([c, v]) => [c, TIME_CLAIMS.has(c) && typeof v === 'number' ? sec + v : (c === 'act' || c === 'may_act') && v && typeof v === 'object' ? fix(v) : v]));
      return encodeJwt(d.header, fix(d.payload));
    });
  }
  if (Array.isArray(value)) return value.map((v, i) => (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' ? [v[0], shift(v[1], nowMs, v[0], depth + 1, `${ptr}/${i}/1`, rel)] : shift(v, nowMs, '', depth + 1, `${ptr}/${i}`, rel)));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([kk, v]) => [kk, shift(v, nowMs, kk, depth + 1, `${ptr}/${ptrKey(kk)}`, rel)]));
  return value;
}

/**
 * Load a lab's recordings at start.
 *   dir         the lab's recordings/ folder (its recordings.config.json gives cast, realHosts, extraClaims)
 *   labVersion  the lab's version now (package.json or VERSION)
 *   now         () => Date (injectable clock)
 *   env         process.env by default; MOCK_RECORDINGS=off turns replay off
 * Returns { find(useCase, params) -> run | null, doctorChecks() -> [{ id, level, detail }], list() }.
 */
// A recording is a few hops (a run over 256 KB is never recorded): a bigger file is not one, and scanning it would slow the lab's start.
export const MAX_FILE_BYTES = 256 * 1024;

export function loadRecordings({ dir, labVersion, now = () => new Date(), env = process.env } = {}) {
  const off = String(env.MOCK_RECORDINGS || '').toLowerCase() === 'off';
  const config = dir ? readConfig(dir) : {};
  const issues = [];
  const recs = [];
  let names = [];
  try { names = dir ? fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== CONFIG_FILE).sort() : []; } catch { names = []; }
  // Without the lab's Real hosts the leak check cannot judge a file: replay none of them.
  if (names.length && !hasRealHosts(config.realHosts)) { issues.push(`${CONFIG_FILE}: ${NO_REAL_HOSTS}; recordings ignored`); names = []; }
  for (const file of names) {
    let rec;
    let size = 0;
    try { size = fs.statSync(path.join(dir, file)).size; } catch { /* read below reports it */ }
    if (size > MAX_FILE_BYTES) { issues.push(`${file}: too large (${size} bytes, max 256 KB), ignored`); continue; }
    try { rec = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { issues.push(`${file}: not valid JSON, ignored`); continue; }
    const bad = shapeProblem(rec);
    if (bad) { issues.push(`${file}: ${bad}, ignored`); continue; }
    const leaks = findLeaks(rec, config);
    if (leaks.length) { issues.push(`${file}: ${leaks[0]}${leaks.length > 1 ? ` (+${leaks.length - 1} more)` : ''}, ignored`); continue; }
    const key = `${rec.useCase}\u0000${canonical(rec.params)}`;
    // Two files for one (use case, params): which one replays would depend on file names. Keep the first, say so (check-recordings fails it).
    const twin = recs.find((r) => r.key === key);
    if (twin) { issues.push(`${file}: same use case and params as ${twin.file}, ignored (only ${twin.file} replays)`); continue; }
    recs.push({ file, rec, key });
  }

  function find(useCase, params = {}) {
    if (off) return null;
    const key = `${useCase}\u0000${canonical(params)}`;
    const hit = recs.find((r) => r.key === key);
    if (!hit || staleReason(hit.rec, { labVersion, now: now() })) return null;
    const { rec } = hit;
    const nowMs = now().getTime();
    const rel = new Set(Array.isArray(rec.relTimes) ? rec.relTimes : []);
    const label = { source: 'recorded', recordedAt: rec.recordedAt };
    return {
      ...label,
      useCase: rec.useCase,
      params: rec.params,
      outcome: rec.outcome,
      reply: rec.reply,
      hops: rec.hops.map((h, i) => ({ ...shift(h, nowMs, '', 0, `/hops/${i}`, rel), ...label })),
    };
  }

  function doctorChecks() {
    const t = now();
    const out = [];
    if (off) out.push({ id: 'recordings', level: 'info', detail: 'MOCK_RECORDINGS=off: Mock uses made-up data only' });
    for (const i of issues) out.push({ id: 'recordings', level: 'info', detail: i });
    for (const { rec } of recs) {
      const why = staleReason(rec, { labVersion, now: t });
      if (why) out.push({ id: 'recordings', level: 'info', detail: `${why}; Mock uses made-up data for it` });
      else {
        const w = expiryWarning(rec, t);
        out.push({ id: 'recordings', level: 'info', detail: w || `${rec.useCase} replays the recording of ${rec.recordedAt}` });
      }
    }
    if (!out.length) out.push({ id: 'recordings', level: 'pass', detail: 'no recordings: Mock uses made-up data' });
    return out;
  }

  return { find, doctorChecks, list: () => recs.map(({ file, rec }) => ({ file, useCase: rec.useCase, params: rec.params, recordedAt: rec.recordedAt })) };
}
