#!/usr/bin/env node
// recordings (shared; pin recordings.sha256): the CI scan of committed recordings (spec criterion 2). Fails on anything the scrubber should have
// removed, with the same rules (scrub.mjs findLeaks); warns, never fails, from day 76 of a recording's 90 days.
//
//   node check-recordings.mjs [dir ...] [--now YYYY-MM-DD]
//
// dir defaults to ./recordings. A missing folder passes (no recordings yet). Each folder's recordings.config.json gives the lab's cast,
// realHosts and extraClaims. FORBIDDEN_STRINGS (newline-separated, from the CI secret) is applied when set; a hit is counted, never printed.
// Exit 0 clean (warnings allowed), 1 on any failure, 2 on a usage error.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLeaks, hasRealHosts, NO_REAL_HOSTS } from './scrub.mjs';
import { CONFIG_FILE, canonical, expiryWarning, shapeProblem } from './replay.mjs';

/** files: [{ file, text }]; opts: { cast, realHosts, extraClaims, forbidden, now: Date }. Returns { fails: [string], warns: [string] }. */
export function checkRecordings(files, opts = {}) {
  const fails = [];
  const warns = [];
  const now = opts.now instanceof Date ? opts.now : new Date();
  // Without the lab's own Real hosts a recording could keep one: the scan cannot pass a folder it cannot judge.
  if (files.length && !hasRealHosts(opts.realHosts)) fails.push(`${CONFIG_FILE}: ${NO_REAL_HOSTS}`);
  const seen = new Map();
  for (const { file, text } of files) {
    let rec;
    try { rec = JSON.parse(text); } catch { fails.push(`${file}: not valid JSON`); continue; }
    const bad = shapeProblem(rec);
    if (bad) { fails.push(`${file}: ${bad}`); continue; }
    for (const l of findLeaks(rec, opts)) fails.push(`${file}: ${l}`);
    const key = `${rec.useCase}\u0000${canonical(rec.params)}`;
    if (seen.has(key)) fails.push(`${file}: same use case and params as ${seen.get(key)} (replay would ignore one of them)`);
    else seen.set(key, file);
    const w = expiryWarning(rec, now);
    if (w) warns.push(`${file}: ${w}`);
  }
  return { fails, warns };
}

function main(argv) {
  const dirs = [];
  let now = new Date();
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--now') {
      const t = Date.parse(`${argv[i + 1] || ''}T12:00:00Z`);
      if (!Number.isFinite(t)) { console.error('usage: check-recordings.mjs [dir ...] [--now YYYY-MM-DD]'); return 2; }
      now = new Date(t);
      i += 1;
    } else if (argv[i].startsWith('-')) { console.error(`unknown option ${argv[i]}`); return 2; } else dirs.push(argv[i]);
  }
  if (!dirs.length) dirs.push('recordings');
  const forbidden = String(process.env.FORBIDDEN_STRINGS || '').split('\n').map((s) => s.trim()).filter(Boolean);
  let failed = 0;
  let count = 0;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) { console.log(`${dir}: no recordings folder`); continue; }
    let config = {};
    try { config = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8')); } catch { /* no config: the default cast */ }
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== CONFIG_FILE).sort().map((f) => ({ file: path.join(dir, f), text: fs.readFileSync(path.join(dir, f), 'utf8') }));
    count += files.length;
    const { fails, warns } = checkRecordings(files, { ...config, forbidden, now });
    for (const w of warns) console.log(`WARN ${w}`);
    for (const f of fails) console.log(`FAIL ${f}`);
    failed += fails.length;
  }
  console.log(failed ? `check-recordings: ${failed} problem(s) in ${count} recording(s)` : `check-recordings: ${count} recording(s) clean`);
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
