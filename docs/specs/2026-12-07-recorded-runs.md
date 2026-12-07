# Poppy recorded-run wiring spec

**Status:** agreed (B7)   **Owner:** curtismu7   **Tier:** 2

## Goal
Wire the vendored recording kit into Poppy's existing Mock and stubbed-Real runs. A future owner-captured recording can replace the made-up evidence without changing the run's outcome; Real presenters can explicitly download a scrubbed recording. This change captures no live run and commits no real recording.

## Acceptance criteria (runnable checks)
1. Vendor the canonical `shared/recordings` source at `f079129997248d0013ffe96bb3727e8c968c9d71`; every file pinned by `recordings.sha256` matches byte-for-byte, and the common pin checker passes.
2. `node shared/recordings/check-mock-text.mjs <lab>` starts with a captured baseline, then exits 0 after only Poppy-owned Mock-label rewording. No scrubber, leak check or allowlist changes. Every changed screen string is listed under PR **Video impact**; `video/` stays untouched.
3. `/api/sample` first tries `recordings.find('poppy-demo', {})`. A scrubber-generated made-up fixture returns recorded hops, each with `source: 'recorded'` and `recordedAt`; the details badge and selected step detail show the date; the outcome equals the made-up run's. Different params/`MOCK_RECORDINGS=off` fall back to generated data.
4. A stubbed full Real flow holds raw hops in that workspace's memory only; `POST /api/recordings/capture { useCase: 'poppy-demo' }` downloads scrubbed JSON and writes no recording file. Start over/reset clears it. Removing the Real capture-hold branch or capture route makes the tests fail.
5. `POST /api/recordings/capture` answers 404 in Mock/hosted; browser tests prove **Save as recording** occurs only in Real, beside **Save run (JSON)**, and calls the endpoint only after completion. Removing that Real conditional makes the test fail.
6. `recordings/` contains only `.gitkeep`, `recordings.config.json` and the `recordings.sha256` pin manifest; test-generated recordings stay in temporary directories. Every server test runs with `MOCK_RECORDINGS=off`; Vite test env does too.
7. Full tests, production build, doctor, recording pins/checks, ui-patterns, agent-standard, mock-text, Story walks, and details-page 1600/375 light/dark browsers are run; screenshots are inspected and existing known blockers are reported honestly.

## Unhappy paths
- No matching file, invalid file, version mismatch or stale recording: generated run and doctor explanation; never fatal.
- No Real run, an in-flight discovery/PAR/browser sign-in/token exchange/Company call, missing/invalid use case, or scrub refusal: the shared route returns its defined error and writes nothing.
- Reset, Start over, mode change, expiry or replacement invalidates the exact session/run identity. A late discovery, PAR, token or Company reply answers `409 started_over` and cannot write into or publish over the replacement.
- Raw Real hops never go to `GET /api/state` unchanged, to disk or to logs. Separate workspaces cannot capture one another's runs. The capture route itself performs a bounded current-session lookup, so TTL expiry is enforced even with no intervening state poll; TTL/capacity eviction removes that workspace's capture and run identity. Empty capture/cancel and evicted/reset workspaces leave no capture or generation metadata outside the session bound.
- Capture applies the deployment `FORBIDDEN_STRINGS` list through the shared scrubber's unmodified `forbidden` option; a hit answers 422 without a recording body.
- The authorization response supplies the opaque server `runGeneration`; Not now returns that exact identity to `POST /api/recordings/cancel`. A delayed/stale or mismatched request gets 409 `stale_run` and cannot clear/invalidate a replacement run. An active session requires the identity; an absent session remains an idempotent no-op with no session/metadata creation.
- Not now waits for acknowledgement from Real-only `POST /api/recordings/cancel` before clearing the browser's pending sign-in. Save stays disabled during cancellation. An HTTP/transport failure preserves the pending state, shows an error and leaves Not now retryable; acknowledged cancellation leads to 404 on subsequent capture. Full `/api/reset` also stops an old model turn before it can call tools against a replacement workspace.
- `/api/sample`, `/api/info.recorded` and doctor share the accepted-replay decision; a DENY recording neither changes the fixed PERMIT lesson nor enables recording-aware Mock wording.
- Recorded Mock starter/reply copy says scrubbed values, never invented values; ordinary Mock keeps its invented-values label.
- Save failure is shown to the presenter; it never fabricates a file or switches to Mock.

## Out of scope
- Live Real execution, tenant objects/credentials, real capture, a committed real recording, video/caption/take changes, unrelated kit defects, editing any vendored file.
