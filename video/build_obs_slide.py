#!/usr/bin/env python3
"""Builds assets/observability.json (the observability slide) from the run-observability record take.py
saved for the main take it recorded (obs-record.json, from the lab's GET /api/run-observability for the
run's own workspace). Nothing here is typed by hand: every line is a row the lab's panel held, with its
exact timestamp and its origin tag (logged / response / simulated). A layer with no row is named as not
logged, never filled in.

Usage: python3 video/build_obs_slide.py <take-work-dir>      (reads <dir>/obs-record.json, writes video/assets/observability.json)
"""
import json, sys
from pathlib import Path

work = Path(sys.argv[1])
rec = json.loads((work / "obs-record.json").read_text())
LAYER = {"person": "Person (sign-in)", "agent": "Agent", "authorize": "Authorize", "privilege": "Privilege",
         "gateway": "Agent gateway", "resource": "Company (Poppy server)"}
TAG = {"logged": "logged", "response": "response", "simulated": "simulated"}

if not rec.get("rows"):
    raise SystemExit("the record has no rows: refusing to build a slide that claims anything")

def hhmmss(r):
    t = r.get("atExact") or r.get("at") or ""
    return t[11:23] if len(t) >= 23 else (t[11:19] if len(t) >= 19 else "")

BOILER = (" This is a reply the lab received, not a log line.", " This is a reply the lab received, not a logline.")

def line(r):
    msg = r["message"]
    for b in BOILER:
        if msg.endswith(b): msg = msg[: -len(b)]
    msg = msg if len(msg) <= 72 else msg[:msg.rfind(" ", 0, 69)] + " ..."   # cut at a word, never mid-word
    return f'{hhmmss(r)}  {LAYER.get(r.get("layer"), r.get("layer") or "?")}  [{TAG.get(r.get("origin"), r.get("origin"))}]  {msg}'

def pick(rec, outcomes, limit, origins=None):
    rs = [r for r in rec["rows"] if r.get("origin") != "not-logged" and r.get("outcome") in outcomes
          and (origins is None or r.get("origin") in origins)]
    # a logged row first (it is the product's own line), then the replies the lab holds; at most `limit`
    rs.sort(key=lambda r: (r.get("origin") != "logged", r.get("at") or ""))
    return rs[:limit]

allowed = pick(rec, {"allowed"}, 3)
refused = pick(rec, {"refused", "blocked"}, 3)
col_a = [line(r) for r in allowed]
col_b = [line(r) for r in refused]
if not col_a: col_a = ["No allowed row was recorded for this run (the layers below say why)."]
if not col_b: col_b = ["No refused or blocked row was recorded for this run (the layers below say why)."]

# What was NOT logged, said plainly, never implied. Coverage: logged/simulated/response/not-logged/unreachable.
missing = [LAYER[l] for l in LAYER if rec.get("coverage", {}).get(l) in ("not-logged", "unreachable")]
verdict = ("Excerpt, ids and tokens masked, times UTC. This lab reads the products' logs from Elasticsearch (read-only); they stream to a SIEM. " +
           ("Not logged or not readable here: " + ", ".join(missing) + ". " if missing else ""))
out = {"title": "What this run left behind",
       "lead": "The log lines and replies this run produced, read straight after the recording.",
       "col_a_heading": "Allowed", "col_a_lines": col_a,
       "col_b_heading": "Refused and blocked", "col_b_lines": col_b,
       "verdict": verdict.strip()}
dest = Path(__file__).parent / "assets" / "observability.json"
dest.parent.mkdir(parents=True, exist_ok=True)
dest.write_text(json.dumps(out, indent=1))
print("wrote", dest)
print(json.dumps(out, indent=1))
