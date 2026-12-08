# Console layout, modal pop-outs and API examples — implementation handoff

**Status:** `e2dff8c` is pushed on draft #90; independently reviewed correction candidate locally verified; commit/push and new-head CI before merge

**Owner:** curtismu7 · **Tier 2** · **Last updated:** 2026-12-08

**Worktree:** `/Users/cmuir/Development/poppy-demo-LAB-wt/console-view` · **Branch:** `feat/console-view`, based on `dfa343d`
**App-neutral contract:** [`2026-12-08-console-ui-standard.md`](2026-12-08-console-ui-standard.md)

## Start here

Read `CLAUDE.md`, `docs/FINAL-UI-CONVERSION.md` and the app-neutral contract in this exact worktree. It contains earlier Phase B work and candidate `d6600ba`; do not reset/prune it. Never edit Poppy's shared checkout, `poppy-demo-LAB-wt/agent-decision-ui`, A2A/shared worktrees or another agent's files.

Load `standalone-demo` and `spec-first` before building. Follow `AI-DEMO-Standalone/docs/HANDOFF-TEMPLATE.md` sections 1 and 1a. The read-only joint lessons are `AI-DEMO-Standalone-wt/console-system-theme/docs/HANDOFF-2026-12-08-console-joint-lessons.md` (section D). This document is the newer Poppy evidence record.

This does not authorize force-push, deploy, live tenant access or live Real. The owner subsequently authorized commit, push, PR and merge in the active conversation; publication still uses ordinary pushes and waits for corrected-head CI. GitHub operations use `curtismu7`; no AI attribution; explicit staging only. Report and `bw-queue` any new credential. No such actions or credentials occurred here.

## Scope and behavior

Poppy retains its detailed evidence, saved widths, themes, drafts, run continuity, outer Story and Poppy/PingFederate/PingOne sign-in. The former numbered `ConsoleFlow` is replaced by compact run-derived actor cards and colored routes, plus the `ConsoleFlow.jsx` progress calculation exposed as one screen-reader-only status. A2A-compatible presentation supplies diagram height, independent evidence collapse, compact Trace payload disclosures, shared evidence split and scroll/pointer corrections. Do not import A2A's protocol behavior, `pi.flow` or replace Poppy's sign-in, evidence or Story behavior.

The four desktop panels use seven tracks: prompts / Chat handle / Chat / **noninteractive gap** / Agent activity / evidence handle / **Active Tokens**. There are two interactive splitters, no third handle and no spacer DOM element. Agent activity explicitly occupies track five; the shared splitter is `aria-disabled=true` while either evidence panel is collapsed. Diagram height has separate pointer/keyboard controls.

All eight Poppy API descriptions have adjacent illustrative calls in the collapsed guide: discovery, client identity, public keys, PAR/token exchange, callback, access token, Poppy-Session and signed `/me`. Only `.example` hosts/placeholders occur; no example initiates a request.

Unknown text stays local and preserves the completed run, reveal progress, evidence, global selected hop, expanded Trace/Request/Response disclosures and draft. Pop-outs are bounded centered modal dialogs (backdrop, scrolling, Close, focus trap, inert background, Escape/opener-focus restoration). Details' explicit Full screen is unchanged.

## Acceptance and unhappy paths

1. At 2504/1920/1440/1280/1200 and the explicit 1134/1133, 1100/1099 boundaries, verify CSS tracks and all handle/panel rectangles. The explicit template applies while the grid's measured content is at least 1100px; the outer layout stacks at a viewport of at most 1100px. Thus the tested 1134/1133 viewports retain seven tracks, while 1100/1099 stack. `grid.scrollWidth <= grid.clientWidth + 1`. Measure the content box, not a border-box rectangle. A page-width assertion alone is insufficient. The 60/20/20 proportions apply only where evidence minimums permit them.
2. Drag each real splitter in both directions and assert each affected rectangle changes by the pointer delta (within 1px), its neighbours stay put, and bounds/restoration/double-click work. An elastic, unsaved Chat starts at its rendered track, not its maximum. Evidence pointer precision retains hundredth-percent values; keyboard stays whole-percent.
3. Inject `{"chat":99999,"trace":99999,"tokens":99999}` before load. At 1440, current geometry is `260px 12px 638px 12px 220px 12px 220px` with client/scroll widths both 1374px. Test corrupt/negative/missing values and resize narrow→wide too.
4. Verify diagram pointer/keyboard height (160–720px), both evidence collapse states and inert splitter, no Chat remount, no request from presentation controls.
5. Verify eight collapsed/wrapped examples, flow/progress, holds/refusals and expanded evidence. Unknown input performs none of `/api/sample`, discover, authorize, call or chat and preserves global selection/disclosures/draft.
6. Exercise Trace and Token pop-outs on desktop and phone, including rectangle/backdrop/inert/Escape/opener focus; check focus trapping in unit/browser tests.
7. Verify light/dark and reduced-motion desktop/intermediate/375px screenshots. No `?story=1`; no live-Real calls. Console↔Details and reload do not resend/reconstruct the run beyond the explicitly counted initial/reload sample restores. Start over clears it.

Unhappy coverage includes unavailable localStorage, long evidence/prompt text, future holds, empty/partial runs, phone-sheet focus/close and resize-to-boundary. Full AST/static-theme gates may expose inherited findings; disclose, never silently waive.

## Implementation map

| File | Change |
|---|---|
| `web/src/consoleGuide.js` | Eight Poppy teaching entries with illustrative requests. |
| `web/src/agent-run/ConsoleViews.jsx`, `ConsoleFlow.jsx` | Four panels, explicit Trace placement/collapse, compact disclosures, progress, modal wiring. |
| `web/src/agent-run/useConsoleWidths.js` | Grid `clientWidth`, seven-track template, real computed evidence/Chat tracks, bounded persistence and splitters, diagram-height hook. |
| `web/src/agent-run/TopologyView.jsx`, `console.css` | Run-derived compact actors/routes, distinct outward call detours and complete painted fit at every supported height; unique known Poppy phone captions use reserved corridors, repeats/unknown graphs use measured automatic placement. |
| `web/src/diagram-kit/DiagramKit.jsx`, `diagramKit.js`, their tests and pin | Candidate-local optional `at` graph-space caption centre; ordinary labels remain automatic. |
| `web/src/agent-run/console.css` | Track-5 rule, adjacent separator borders, responsive/themes/modal/collapse/disclosure styles. |
| `web/src/agent-run/FullScreen.jsx` | Optional bounded `modal`; default Details fullscreen remains. |
| `web/src/evidence/StepDetailPanel.jsx` | Compact Trace versus complete full evidence. |
| `web/src/AgentRunTab.jsx`, `agentAsk.js` | Local nomatch without clearing run/selected hop; one shared run across Console/Details. |
| `web/src/agent-run/ConsoleViews.test.jsx`, `AgentRunTab.test.jsx`, `consumerStory.test.jsx` | Failing-first geometry, continuity, modal and selected-hop regressions. |
| `web/src/agent-run/agent-run.sha256`, `evidence.sha256` | Candidate-local pin manifests only; regenerate as their headers prescribe. Not canonical-kit parity. |
| earlier Phase B files | App, AgentColumn, prompts, Classic/Step-by-step, Story, README/PDF/tests belong to this candidate; preserve. |

## Current evidence

Production evidence uses the explicitly selected `web/dist` in an isolated disposable hosted Mock on port 5464 (`127.0.0.1/#run` solely for automation; owner-facing lab URLs remain the lab-proxy hostname). `/api/info`: `source=mock`, `hosted=true`, `realAvailable=false`. Port 5450 was not touched. Earlier 5462 evidence is historical.

External scripts:

- `/private/var/folders/mr/z8wwjmr13c30csw2p9btb1q00000gp/T/opencode/poppy-console-layout-regression.mjs`
- `/private/var/folders/mr/z8wwjmr13c30csw2p9btb1q00000gp/T/opencode/poppy-console-browser.mjs`
- `/private/var/folders/mr/z8wwjmr13c30csw2p9btb1q00000gp/T/opencode/poppy-console-final.mjs`
- `/private/var/folders/mr/z8wwjmr13c30csw2p9btb1q00000gp/T/opencode/poppy-console-flow-check.mjs`
- `/private/var/folders/mr/z8wwjmr13c30csw2p9btb1q00000gp/T/opencode/poppy-review-fix-browser.mjs`
- screenshots/logs: `/private/var/folders/mr/z8wwjmr13c30csw2p9btb1q00000gp/T/opencode/poppy-console-browser/`, `poppy-console-final/` and `poppy-*.log`

Final local evidence on the current 5464 bundle after `e2dff8c` review corrections (the 1,627/181 original-candidate counts are replaced by this correction evidence):

- Complete `npm test` **1,631/1,631 PASS**: 197 server +1,188 web in 52 files +122 scripts +124 Company (`poppy-final-fix-full3.log`, `npm test` exit 0). Focused Console/Agent/pins **162/162 PASS** in four files (`poppy-final-fix-focused2.log`). Only known `TokensView` React `act(...)` warnings and Vite local-storage/chunk-size warnings remain; none is hidden.
- Production build **PASS**, 740 modules (`poppy-final-fix-build3.log`). Two independent production Chromium acceptance scripts **PASS/exit 0** (`poppy-console-final-publication.log`, `poppy-console-browser-publication.log`): saved and interactive widths, presets/reuse, response-derived bookings, Console/Details/Story continuity, unknown input without a request, pop-outs, examples and phone stack. Zero page errors.
- Painted SVG `getPointAtLength()`/`getScreenCTM()` geometry **PASS at all 28 normal-height width/theme combinations** (`poppy-console-flow-check4.log`), including 2504, 1440, 1280, 1134/1133, 1100/1099, intermediate widths and 375px, in light/dark. Complete actor/caption/path bounds, sampled painted paths and type minima pass; screenshots inspected at 1133 dark and 375 light. The test accepts the implemented bounded 0.2 fit zoom, never a type-size reduction.
- Targeted correction browser proof **PASS/exit 0** (`poppy-review-fix-browser4.log`): actual-returned-profile reply without a booking flight, both actual bookings for a trip question, and no clipping at actual 160px canvas height for 900/600/390 viewport widths in both themes. 390 screenshots inspected in light/dark. No discover/authorize/call/live-Real requests or page errors.
- Independent re-review of the final product/source delta (`poppy-review-fixes-final-source.patch`, SHA-256 `2620467d0571139ba375595cfd3414558140569c00d808f17fa4c772ebbe3901`) reports **no P0–P3 findings**. The same reviewer clears question-scoped replies, newer-draft preservation, complete short-canvas fitting and automatic fallback for repeated/unknown phone captions; that read-only review does not claim execution or final rendered repeated-caption measurements. Documentation evidence is recorded separately here.
- Isolation record from the acceptance script: `source=mock`, `hosted=true`, `realAvailable=false`; its recorded requests are only same-origin page/assets, `/api/info`, `/api/cast`, `/api/sample`, `/api/chat/reset`, `/api/state` and `/api/run-observability`; zero discover/authorize/call/live-Real requests. Port 5450 was untouched.
- Candidate-local pin regeneration covers changed bytes only; vendored-pin and diagram-kit pin suites PASS, `git diff --check` clean. This is explicitly **not canonical-kit parity**.
- `npm audit --omit=dev`: **0 vulnerabilities**. `gitleaks dir . --redact --no-banner`: no leaks. Forbidden host/UUID checks PASS for 372 tracked files; no local `FORBIDDEN_STRINGS_FILE`, so the secret-list portion remains unverified locally.
- Stylesheet canonical copy/hash PASS. `check-pins.sh` accepts each supplied candidate-local pin in canonical history; this is not evidence that modified files equal canonical head.
- Inherited/red checks: `check-css` reports Console/media/literal/`!important` findings; correctly named `check-ui-patterns` reports advisory run/diagram/static drift. Shelf-link checker **SKIPS** Poppy (`ShellBar`, no `<TopMenu>`); this is not PASS.
- `doctor` with the deliberately occupied preview port 5462 reports the expected port-free EADDRINUSE failure; no listener was killed/replaced. The clean rerun on unused **5463** (`poppy-doctor-free-port.log`) **PASSES all checks**, including 8/8 netguard and port-free. It reports INFO that no public agent URL is configured, which is correct for this isolated Mock.
- `git diff --check` was clean after manifest regeneration; rerun after final files settle.
- `air-test` previously exited 3/SSH timeout. Current full testing is an explicitly disclosed local fallback, not Air evidence.

## Definition of done

1. Green focused/complete gates and build on final bytes; regenerate only changed candidate-local manifests.
2. Both browser scripts green on that exact build and screenshots inspected at every required viewport/theme/motion state.
3. Accurate final logs, inherited findings, doctor-port explanation and Air/live-Real limits recorded here, in `FINAL-UI-CONVERSION.md`, the app-neutral candidate and Poppy's row in `/Users/cmuir/Development/UI-STANDARD-STATUS.md`.
4. Independent exact-diff review has the actual complete patch (including six untracked files and binary PDF), applied to current HEAD `2705f3d` as its parent. Frozen patch: `poppy-console-exact-full.patch` (43 changed/deleted paths, including the six new files), SHA-256 `0f11bb330f84ae8830e1a1439c49eb8882521bfa07965edda920f8d1545cd1ea` as handed over before these evidence-only record edits. Fresh reconstruction from HEAD plus patch byte-matched all 43 paths. Any later doc-only delta is included in a refreshed hash/review.
5. Owner authorized commit/push/PR/merge; candidate `d6600ba` is normally pushed to draft #90 with no force-push or deployment. Merge waits for exact-diff review and new-head CI. Live sign-in/delegated Real remains owner verification only.
