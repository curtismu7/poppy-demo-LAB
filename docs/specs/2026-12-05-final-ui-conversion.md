# poppy-demo final UI conversion spec

**Status:** agreed (owner, 2026-12-05: "Full conversion", built in this session; supersedes the 2026-11-30 rollback #72)   **Owner:** curtismu7   **Tier 2**

## Goal
Bring poppy-demo onto the final UI standard (`AI-DEMO-Standalone/docs/specs/2026-11-29-final-ui-standard.md`, criteria 1 to 23) by the runbook `docs/CONVERT-A-LAB-TO-FINAL-UI.md`. The visitor lands on one **Agent run** tab: a chat with the personal agent on the left, the shared evidence column (Sequence, Movie reel, Topology) on the right, drawing every protocol step as a hop. Mock plays the existing example run; Real does exactly what it does today.

## Decisions (defaults taken; the owner can overrule in review)
1. **One Agent run tab, first and default.** It replaces the "Agent" (RunPanel's agent page) and "Details" (Atlas chat) tabs. `#run` and `#chat` keep working and open it. The step-by-step tester (RunPanel's form pages, calls page, token page, RunObs) stays as a second tab, **Step by step**. Diagram, Why Poppy and Talk track stay.
2. **Hops come from the server**, one mapper `server/src/hopsOf.js` over the same step records both modes already make (`/api/state` steps in Real, `buildSample()` steps in Mock). Lanes from the shared `lanes.js`: `browser` (the person and their browser), `agent`, `idp` (PingFederate or PingOne), `api` (the Company). Per run: prompt (browser → agent), read the Company (agent → api), PAR (agent → idp), sign in (browser → idp; a person step), token (agent → idp), the signed call (agent → api), the reply (agent → browser). No gateway exists in this lab, so criterion 23 does not apply.
3. **Mock plays the example run**: the same invented values and throwaway-key signatures `/api/sample` shows today, revealed hop by hop and labelled MOCK. Mock still reaches no Company and no issuer (netguard test).
4. **Real is unchanged**: the same `/api/discover`, `/api/authorize` (browser redirect to the issuer's own page), `/cb`, `/api/call` and `/api/chat` (Claude, when the key is set). The sign-in is a human beat docked in the chat with one button that goes to the issuer's page. Client id, redirect URI, scopes and every Real identifier stay as they are.
5. **One handler for typed and picked text** (criterion 21): Send, Try one chips and All prompts call `ask(text)`. With Claude on (Real + key) the text goes to `/api/chat`; otherwise a guided reader maps it to the next step (Company / sign-in / call) or answers with a question and sends nothing.
6. **Airline default**: vertical `airlines` is the default and reads **PingAir Airlines** from the vendored `shared/brand/`; banking, retail and travel stay. Released videos are not touched or re-recorded.
7. Poppy's own Sequence (`SequenceView`, `SequenceFlowDiagram`, `liveSequence`) is replaced by the shared one and removed with its pin.

## Acceptance criteria
1. Runbook step 2: every vendored package `cmp`-equal to `shared/` on `origin/main`; pins regenerated; `check-pins`, `check-ui-standard` (canonical variable) green; `check-ui-patterns` no more DRIFT than the baseline.
2. Header: shared top-menu with the tabs in its nav slot, one View menu, Shelf (`check-shelf-link` OK); no second mode badge.
3. The Agent run tab is the default; a fresh Mock load and one chip draw all 7 hops ("7 of 7 hops"), each with a plain-English title (criterion 22 test) and its call line (criterion 19).
4. Typed "where's my order" in Mock runs the same as the chip; "book me a hotel" gets the agent's question and draws nothing.
5. A server test runs `hopsOf` over a Real-shaped step list (discover, par, authorize, token, call, including a failed token and a 401 call) and over the Mock sample; every hop validates against `demo-hop/1`; a refusal is a `deny` hop, never a missing one.
6. A test proves Real still posts to `/api/authorize` and redirects, and that Mock makes no outbound request (netguard).
7. PingAir Airlines on a fresh Mock load; `findRetiredNames()` over the airline text returns `[]`.
8. Lab suites green (baseline: server 152, web 274, scripts 121, company 124, adjusted for removed and added tests, each named in the PR).
9. Browser: 1600 and 375 wide, light and dark, empty state and a run; Story walk with Play for me; screenshots read.

## Unhappy paths
- Mock with no example (server error): the chat says it could not load the example; no hops; no verdict claimed.
- Real, sign-in cancelled or failed (`?signin=error`): the beat shows the issuer's answer; the run shows the failed hop as `deny`; nothing auto-calls.
- Real without `PAT_AGENT_BASE_URL`: the chat says sign-in needs it (today's text) and sends nothing.
- Reload mid-run (Real, back from the issuer): the run resumes from `/api/state`; the call is made once (today's auto-call rule).
- Long or hostile typed text: 500-character limit and control-character refusal stay (server `MAX_TEXT`).

## Out of scope
Re-recording or editing released videos; changing Real identifiers or the Company; the Diagram tab's own design; a Flow view (off, as for every lab but HITL).

## Protected
Real sign-in (PAR, PKCE, private_key_jwt, CIMD client id), Poppy-Session signing, netguard, run observability, the Company service, `video/releases`.

## Verification plan
Tests above locally (the Air is unreachable; say so), the runbook's meta checks, the browser walk on my own Mock server, then `/code-review` on the PR diff by an independent reviewer. Merge, pin bump and rebuild only on the owner's go.
