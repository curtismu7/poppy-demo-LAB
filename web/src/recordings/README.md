# recordings: recorded Real runs in Mock (criterion 30)

Spec: `docs/specs/2026-12-07-recorded-real-runs.md` (owner decisions 1 to 6 are binding).

Mock replays a scrubbed, committed recording of a Real run when one matches the use case and its parameters exactly. Otherwise it keeps its made-up data.

**A recording shows the shape of a Real run, not its raw values** (owner decision, 2026-12-07). The scrubber is an allowlist. It keeps only what the evidence views render and that identifies nobody:
- verdicts, kinds and status codes;
- claim and scope names;
- token types, token counts and times;
- tool names and the lab's cast values;
- re-issued tokens with allow-listed claims.

Every other value takes the made-up run's value at the same place, or a placeholder (`[not kept]`). The Real reply's prose is never committed; the Mock reply for the use case stands in for it. The full table, with the view that renders each kept field, is in the spec under "Scrub model: allowlist".

## Vendor (byte for byte, pinned by `recordings.sha256`)

| File | Where in the lab | Does |
|---|---|---|
| `scrub.mjs` | `server/src/recordings/` | Turns raw hops into a recording: the allowlist (`allowlistRun`), then the second-layer check (`findLeaks`). It fails closed. It imports nothing from another folder; its copy of hop-detail's secret key sets is checked by a test. |
| `capture.mjs` | `server/src/recordings/` | Holds the last Real run in memory only. Handles `POST /api/recordings/capture { useCase }`. |
| `replay.mjs` | `server/src/recordings/` | Loads `recordings/*.json` at start and gives Mock the recorded run, or `null`. |
| `check-recordings.mjs` | run from the meta checkout | The CI scan. It runs in meta CI and in `lab-standards.yml`, so labs need no copy. |
| `check-mock-text.mjs` | run from the meta checkout | `node shared/recordings/check-mock-text.mjs <lab dir>`: runs `findLeaks` over the lab's own Mock runs (the `mockRuns` module named in `recordings.config.json`) and lists every refusal with its path and rule only, never any part of the value (a lab's Mock may read real values); the path, such as `hops[4].label`, finds the string in the lab's files. A key in the path prints only when the scrubber knows it by name (a fixed key or a recording field), an index or `field-N`; any other key the Mock run chose prints as `[key]`. A run is named by its useCase only when that is an id, else `run N`; an error prints its name only when it is a standard one (`Error`, `TypeError`, `RangeError`, `SyntaxError`, `ReferenceError`, `ScrubError`, `AbortError`), else `error`. Exits 1 on any refusal, 2 on a usage error or a module that cannot be read. |
| `RecordingBadge.jsx`, `recording-badge.css` | `web/src/recordings/` | The "Recorded from Real, 7 Dec 2026" label. |

A lab that ships recordings also passes the Mock line that says so to its mode modal: `<ModeModal ... lines={{ mock: MOCK_LINE_WITH_RECORDINGS }} />` (exported by `shared/mode-modal/ModeModal.jsx`). Labs without recordings keep the default line.

## Wire it into a lab server

```js
import { createCapture } from "./recordings/capture.mjs";
import { loadRecordings } from "./recordings/replay.mjs";
import config from "../../recordings/recordings.config.json" with { type: "json" };

// scrub.mock: the made-up run for the same use case (its hops, reply and params), so a recording borrows the Mock's words, not the Real ones.
const capture = createCapture({ mode: () => state.mode, hosted: () => HOSTED, scrub: { ...config, mock: (useCase, params) => mockRun(useCase, params) } });
const recordings = loadRecordings({ dir: path.join(ROOT, "recordings"), labVersion: pkg.version });

app.post("/api/recordings/capture", capture.route);                          // 404 in Mock and hosted
// after each Real run:  capture.hold(useCase, { params, hops: rawHops, reply, outcome, startedAt, labVersion: pkg.version });
// on Start over:        capture.clear();
// a Mock run:           const rec = recordings.find(useCase, params); if (rec) return rec; else run the made-up data
// the doctor:           checks.push(...recordings.doctorChecks());
```

`recordings/recordings.config.json` is committed in the lab:

```json
{ "cast": [{ "name": "Emma Hartley", "email": "emma.hartley@pingair.example" }], "realHosts": ["<the lab's gateway and API hosts>"], "extraClaims": [], "mockRuns": "server/src/mock/runs.mjs" }
```

`mockRuns` (for check-mock-text) names a module whose `mockRuns` export, or default export, is the lab's Mock runs: an array, or a function returning one.

- `cast` is the lab's personas (`shared/brand`). Each real email and name maps to a persona; a cast name found in the run stays itself.
- `realHosts` lists the hosts that must never appear, and it is required: with none, the capture route refuses (422), replay ignores every recording (the doctor says why) and `check-recordings` fails the folder. PingOne, Ping Identity, `ping-eng.com`, `*.ping-devops.com` and `procyon.ai` are always included.
- `cast` and `realHosts` also feed the second layer (`findLeaks`, the old denylist rules, now a check only). It refuses a recording that still holds:
  - a token that was not re-issued;
  - a UUID that is not a placeholder;
  - an email outside the cast, or a Real host;
  - a secret under a secret-named key, or a credential pattern in text;
  - an encoded blob holding any of these;
  - a person name the run held;
  - a forbidden string.
- Pass the lab's Mock run as `scrub.mock`: a tool name, a scope beyond `openid profile email address phone offline_access`, a non-catalog hop kind, a path segment off `ROUTE_WORDS`, an extra claim's value or any key off `FIXED_KEYS` is kept only when the Mock run shows the same value at the same key (spec §2a lists the fixed lists with their lines). Without it, those become `[not kept]`, `field-N`, `:id` or `0`.
- What the allowlist cannot see: a Real value equal to one the Mock run or a fixed list shows, and the value-free keys of `FIXED_KEYS`. Free prose is never kept; a string over 256 characters takes the Mock value or the placeholder. Those limits are why a person reviews every recording PR (criterion 30, decision 5).
- **Before a lab captures, its Mock text must pass check-mock-text. Reword any flagged label; never loosen findLeaks** (owner, 2026-12-07). A recording borrows the Mock run's words, so a Mock label the denylist reads as a credential ("with no token: the gateway ...", "Bearer tokens", "Authorization: Bearer <MOCK token>") refuses every capture. A Mock UUID borrowed as a fallback becomes a placeholder UUID.
- The use case must be an id (`[A-Za-z0-9._-]`, at most 48 characters); anything else refuses the capture.
- One file per (use case, params): with two, replay keeps the first by file name and the doctor says which it ignored; `check-recordings` fails the folder.
- Limits: the capture route answers 413 to a body over 16 KB. A raw run over 256 KB is not recorded, and a single text over 32 KB in it is dropped (`[omitted: N KB of text]`). Replay ignores a recording file over 256 KB, and the scan fails a string over 32 KB or a dotted word over 253 characters (the doctor or CI says which). The scans run in linear time: emails and hosts are judged word by word.
- `extraClaims` lists claims the lab needs kept beyond the allow-list.

## Rules the code keeps

- **Re-issued tokens**:
  - Allow-listed claim names only (`ALLOW_CLAIMS`, `VIEW_CLAIMS` and `extraClaims`; `act` and `may_act` are filtered recursively), each value by its claim rule (spec table).
  - `kid: "recorded"` and the signature `base64url("recorded-not-valid")`.
  - Time claims and hop times (epoch ms) are stored relative to the run's start; `relTimes` lists the JSON pointer of each rebased hop number (inside a JSON-string body: `<pointer to the string>#<pointer inside it>`). Replay shifts exactly those to now: a small offset (`t: 350`) or epoch seconds stay as recorded.
- **Stable placeholders**:
  - `sub`, `client_id`, `azp`, `user_id` and UUIDs in URL paths become `00000000-0000-4000-8000-00000000000N`.
  - PingOne hosts become `auth.pingone.example`; any other host that is not `.example` becomes `gateway.example` (then `gateway-N.example`).
  - Session and device ids become `session-N`; trace ids a numbered placeholder.
- **Secrets** stay `[write-only]`. Opaque tokens become `[redacted]`. Everything else the allowlist does not keep is the Mock value or `[not kept]`.
- **Fail closed (second layer, `findLeaks`).** If any of these is left, capture refuses with the reason (never the value):
  - an `eyJ` that was not re-issued;
  - a UUID that is not a placeholder;
  - an email outside the cast;
  - a Real host or a non-placeholder IP;
  - an encoded blob holding any of these;
  - a forbidden string.
- **Stale.** A recording is ignored, and the doctor says why ("re-record UC8: ..."), when:
  - its `labVersion` differs from the lab's;
  - it is more than 90 days old.

  From day 76 the doctor and `check-recordings` warn "expires in N days". The warning never fails CI.
- **`MOCK_RECORDINGS=off`** turns replay off. Use it for goldens and for takes that must not change.
- **Labels.** Every recorded hop carries `source: "recorded"` and `recordedAt`. The badge shows on the details page, never in the consumer views (criterion 29.6).
