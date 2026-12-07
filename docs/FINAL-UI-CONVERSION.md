# Final UI conversion: poppy-demo-LAB

Date: 2026-12-05   Standard: docs/specs/2026-11-29-final-ui-standard.md @ AI-DEMO-Standalone `25f52bbe` (standard last changed in `3b4ed098`)   PR: (this branch, `final-ui/convert-poppy-demo`)
Spec: [docs/specs/2026-12-05-final-ui-conversion.md](specs/2026-12-05-final-ui-conversion.md). Supersedes the 2026-11-30 rollback (#72), on the owner's word "Full conversion".
Classification: agent run **chat** · business story **yes** (personal agent asks a Company about an order) · Story **yes** · take **yes**
State at the end: **NOT COMPLETE: parked items below**

- [x] 2 Palette and shared packages: re-vendored from main (`7ce4068`; run-observability CSS again from `a30df22d` in `c65bd5b`). Story overlay files (`engine.js`, `hold.js`, `overlay.js`, `proof.js`, `StoryBar.jsx`, `StoryToggle.jsx`, `story.css`) cmp equal to `shared/story` on main. Pin tests pass; check-pins 0 drift (baseline had top-menu drift). The hop catalog (`server/src/vendor/hop-catalog.json`) is cmp equal to `shared/hop-detail/hop-catalog.json` on main at `7e2cb899` (meta #959, merged 2026-12-05).
- [x] 3 Header: shared TopMenu, nav in its children slot (`shell-nav sheet__nav`) before VerifyMark, one View menu (`view-menu`, `view-theme-*`), old mode badge removed, test ids moved. check-shelf-link OK.
- [x] 4 Mode modal with honest lines: Mock "This plays an example run with invented values and throwaway keys. It reaches no Company and no issuer; to try it for real, run the standalone and switch to Real." Backed by `server/test/hops.test.js` "Mock reaches nothing" (a recording `fetchImpl`: `/api/info`, `/api/sample`, `/api/state` make no outbound call).
- [x] 5 Agent run (criterion 21, the agent is a chat): `web/src/AgentRunTab.jsx` with shared AgentColumn + EvidenceColumn (Sequence, Movie reel, Topology). Hops from `server/src/hopsOf.js` (demo-hop/1, lanes browser/agent/idp/api, 7 hops on a full run, Mock raw tokens, Real redacted, plain titles set after enrichHop per criterion 22). One `ask()` for typed and picked text; Real sign-in through a beat (`signin-go`/`signin-cancel`) and a one-time resume. Criterion 23 (gateway lane): N/A, poppy has no gateway. Tests: `server/test/hops.test.js` (12), `web/src/AgentRunTab.test.jsx` (13).
- [x] 6 Story: overlay files are the shared copies (item 2); wiring rewritten for the Agent run tab (`storyScript.js`, `storyWiring.js`, `storyWiring.test.jsx`), Mock and Real. Browser: Play for me in Mock walked every bubble to "End of the story", 7 of 7 hops, no console errors.
- [x] 7 Ping names applied where the lab owns the text; the shared lane labels are parked (see Parked).
- [x] 8 Airline default: `airlines` is the default vertical, PingAir Airlines from the vendored `server/src/brand/airlineBrand.js` (`bc5f639`); `server/test/story.test.js` checks the name and `findRetiredNames`.
- [x] 9 Take updated (`video/take.py`: opens `/#run`, one-press flow, SAMPLE reads no credentials). Rehearsal on my own Mock server (`REHEARSE=1 SAMPLE=1 SEGMENT=main`, port 5461, source mock): ok true, main_ok true; stills read. No video was re-recorded.
- [x] 10 README, CLAUDE.md (`c5c2026`), content-pack and talk-track regenerated; shelf description still accurate, unchanged.
- [x] 11 Tests, css, pins, ui-patterns and ui-standard: run locally because `air-test` could not reach the Air (ssh timeout).
  - `npm test` (after the review fixes): server 178, web 746 (38 files), scripts 121, company 124: all pass, 0 fail. `npm run build` OK.
  - check-ui-standard OK; check-css exit 0 (baseline 1); check-pins 0 drift; check-shelf-link OK.
  - ui-patterns: run and diagram ENFORCED PASS; steps PASS (advisory). One expected FAIL: see Expected red.
  - Correction after merge (2026-12-05): the pass above ran before this record existed. With the record present P10 is enforced, and run and diagram failed on the unused `ModeToggle`'s red selected style in `app.css`. Fixed in the follow-up PR by removing `ModeToggle.jsx` and its override; ui-patterns then exits 0 (run, diagram ENFORCED PASS; steps PASS). Web 746 pass, build OK (local, Air unreachable).
  - CI on the PR: build, forbidden-strings, gitleaks all pass. The stylesheet check in `ci.yml` now compares with the canonical copy on main (it pointed at an older meta branch until this lab converted, per #74).
- [x] Browser (my own Mock server, 127.0.0.1:5461): ui-walk on `#run` at 1600x950 and 375x812, light and dark: axe 0 violations, 0 console errors; screenshots read. Empty state (before a run) and long text (a 500-character prompt) at 1600 and 375: text wraps, `scrollWidth` equals the viewport, 7 of 7 hops, no errors; screenshots read. Fixed on the way: missing shared CSS import, reveal stuck at 0, reply shown at 2 of 7.
- [x] Independent review: two `/code-review` passes, each handed the diff, not a summary. Pass 1 (whole PR, high): five defects and three nits. Pass 2 (the fix commits, medium): five defects in the fixes and three nits. Every defect is fixed with a test that failed first:
  - a new question redrew the last run and its verdict (server `seq` and `/api/state?after=`; one counter that never goes back; a mark that cannot be read stops the question);
  - a refused sign-in drew two sign-in hops, one "waiting" (merged into one hop that keeps its request);
  - the resume after sign-in said nothing when the Company did not answer, and stuck on a dropped connection;
  - switching Mock and Real kept the other mode's run, tried prompts and pending sign-in;
  - an abandoned run told Story it failed;
  - Story and the take pointed at rows by position (now by kind, ok verdict only, newest turn);
  - the Mock example kept the banking scope under the airline default (now the default cast's scope); "move money" is now "spend money".
  Take rehearsal and the browser check were rerun after the fixes: ok.

Parked (step, what it waits for, PR number):
- Step 7: the shared lane labels ("Mock IdP", "Resource server", the browser card's "pi.flow (no redirect)") come from the vendored `lanes.js` and have no override: owner decision 9.4-2. The vendored file was not edited.
- Talk-track template wording "PingAir Airlines's" (possessive on a plural name): left for the owner.
- The take's "n of 14" counter is unchanged from before the conversion.
- Story in Real: supported (owner correction, 2026-12-07). Poppy removed only its three lab-owned Mock-only exclusions; the unchanged shared host waits for an exact mode and follows the actual answer and hops in either mode. Poppy's real sign-in stays the presenter's explicit choice: Play for me never approves or dismisses it. Tests cover a held sign-in and a completed signed call with fully stubbed Real endpoints; no live Real run was made.
- Review notes left open, for the owner: the chips and the story ask about an order and stock, but the one call is `/poppy/api/v1/me`, so the agent answers with who you are there (the reply says only what came back; changing the story is a content call). The guided reader also starts a sign-in for any text with "account", "size" or "package". The Mock example uses the default cast's scope even when another vertical is picked (already so for two of three verticals before this conversion). The forbidden-name scan still skips some shared files by name (unchanged, older than this conversion).

Blocked (the question for the owner): none beyond 9.4-2 above.

Expected red (and the lab's main baseline):
- Meta `ui-patterns`: `poppy-demo-LAB/chat` is still listed in `scripts/ui-pattern-converted.txt`; the tab is now `run`. The post-merge pin PR bumps the submodule and removes that line.
- At 375 the shared stack puts Evidence above the chat after a run: vendored CSS, not changed here.

## Refresh 2026-12-06: Agent + Evidence standard (criteria 24-27), pilot

State: **refresh, done (one parked item: a shared test, below)** · Branch `feat/agent-evidence` · Handoff `docs/HANDOFF-2026-12-06-agent-evidence-sweep.md` (AI-DEMO-Standalone, with #1025's additions) · Reference: mock v2 (`mock/evidence-agent-v2`, owner-approved 2026-12-06; lab wiring from its `424046a` and `3c6ff7c`).

- Kit: agent-run, evidence, diagram-kit (+animation), floating-dialog, top-menu, json (JsonPane), error-boundary, `standalone-ui.css` and every `.sha256` pin from AI-DEMO-Standalone main `dad8fe5a` byte for byte (kit round 3, #1039: Topology and Flow colour a step by its sender's lane; the light-mode agent outline is `#a35800`; #1041: the shared `top-menu.sha256`, copied as is; #1025: criterion 27 and the four-arrow cursor; #993: yellow-orange agent lane). The lab's own `Json.jsx` (a JsonPane re-export with `POPPY_HOT`) is not a shared copy and was kept. elkjs 0.12.2 (exact) with its EPL-2.0 notice in the README; it builds into its own chunk.
- Criterion 24: docked by default; the resize bar drags and moves with the arrow keys; Float and Put back; pop-out to its own window, with the "In its own window / Put it back" side tab, and closing the window returns it; no float, pop-out or resize bar at 768 and 375. Browser, Mock.
- Criterion 25: Show each step is off beside the evidence ("7 steps hidden. The evidence shows each one."); on lists the steps. Start over is `aria-disabled` before a run, then clears the chat, the evidence and the prompt history, puts the cursor in the type box, ends Story, and stops a run in progress (no discover, chat or signed call goes out after it). Owner decision 2026-12-06: it also clears the live Claude agent's conversation on the server (`POST /api/chat/reset`, the same in Mock); a turn still in flight stops: it makes no further model call and starts no further step (a step already running at that instant finishes), its reply is dropped (409 `started_over`), and the next message starts fresh. The page confirms the reset before the next live-agent message, tries it once more if the server refused it, and sends nothing if it still fails (`server/test/chat.test.js` five tests, `web/src/AgentRunTab.test.jsx`; all written first). Tests in `web/src/AgentRunTab.test.jsx`.
- Criterion 26: five views in order, Sequence first, Run record off by default (test and browser). The Agent run tab re-announces Story when a Story step brings it back from another tab, so each step still shows (`AgentRunTab.test.jsx` "Story across a tab switch"; `StoryRoot.test.jsx`).
- Criterion 27: hold left, then right: drag and wheel both move the page, over a Topology canvas too (its viewport does not move); the four-arrow cursor shows; release gives the wheel back; a right click alone still opens the menu. The lab has no gesture or cursor of its own.
- Moved off the demo view: the intro line and the presenter talk track no longer show on the Agent run tab; both still show on Step by step, Diagram and Why Poppy, and the talk track stays on its own tab and in the dialog. The greeting stays (criterion 21). The lab's accent `.step-num` badge is scoped to its own Step by step titles, so the kit's "1" and "2" heading badges are no longer red (`web/src/kitStyleScope.test.js`).
- Brand: N/A, left to the step-3 handoff (pingair swap §4); the lab already reads PingAir Airlines from the vendored brand file.

Parked:
- `hopDetail.test.mjs` beside `hopDetail.mjs`: waits for the shared test to run stand-alone (it reads `../evidence/lanes.js` and `README.md`).
