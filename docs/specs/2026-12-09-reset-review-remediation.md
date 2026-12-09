# Reset review remediation spec

**Status:** fifth-review signed-call-after-successful-Reset race corrected with a valid red/green App regression; phone sheet close-on-switch remains `BLOCKED: kit`. Fresh complete committed diff approval and exact-head CI pending for the next correction. Exact-head CI for `9a34ecf` passed but is historical. Current `main` independently conflicts in `RunPanel`; no base change or integration is presumed.  **Owner:** Curtis Muir  **Tier:** 2  **PR:** poppy-demo-LAB #95 (draft, unmerged)

## Goal

Keep typed sends, presets, Step and Story from continuing until the current workspace and agent conversation have both been confirmed reset. Reset remains synchronous locally; server failures close the run boundary until a later header Reset succeeds on every tab.

## Acceptance criteria

1. Given `/api/reset` or `/api/chat/reset` responds unsuccessfully or rejects, a Mock or guided-Real send makes no run request and Story remains busy; a later header Reset with both successful releases work.
2. Given Reset starts on Step by step, Diagram, Why Poppy or Talk track, its outstanding/failed state survives returning to Agent run and exactly one `/api/chat/reset` accompanies `/api/reset`.
3. Given Agent run has no visible turns but contains a draft, header Reset clears it synchronously and calls `/api/chat/reset` exactly once, despite canonical `AgentColumn`'s empty-turn guard.
4. Successful overlapping Reset coverage remains green: all outstanding requests block new work and a same-turn submission cannot pass the synchronous barrier.
5. Existing failed-Claude-conversation reset retry remains intact. No vendored source changes.
6. Given a completed conversation is saved or Story is remembered while Agent run is not mounted, Reset clears `agent-run.chat:/poppy-demo/` and restores the Story choice to Demo. Neither remount nor full reload restores the turn, replays its Mock request or re-enters Story.
7. Given an Agent-run request is awaiting discovery, authorization, chat, state-after-mark, sign-in resume or cancellation, a Reset revision change blocks its remaining requests and discards its late result. Typed/preset sends, Step, Story and every Step-by-step request also wait for or are refused by an outstanding or failed shell Reset. This applies across off-tab unmounts.
8. Given a Step-by-step operation has reached cleanup after a Reset revision change, its finally block issues no new state read. A Reset-driven cleared-state read stays current; no signed-in token claims or session evidence from the invalidated operation can be restored by a late response.
9. Given an initial signed-in `/api/state` read is held, then Reset completes and its newer cleared-state read publishes, releasing the older read changes neither token/session evidence nor defaults and issues no `/api/call`. The same ownership rule applies to a rejected state read: a stale failure cannot erase newer cleared evidence.
10. Given signed-in state has published while mode is unknown and Reset then completes but its cleared-state read is still held, Real mode becoming available must not reclaim the previous journey's pending automatic signed call. The regression starts with no legitimate `/api/call`, observes both successful Reset requests, and reproduces one erroneous call on `9a34ecf`. It passes with Reset-signal consumption of that continuation; ordinary first-mount sign-in auto-call still passes.

## Unhappy paths

- Any workspace/chat HTTP failure or rejection is sticky fail-closed until a subsequent fully successful Reset; statuses do not imply server success.
- A later Reset overlaps an earlier one; completion order cannot bypass remaining work or erase a later failure.
- Unmounted Agent run owns no Reset listener, so App supplies the conversation call and persistent barrier. Its `tab` effect cleanup runs before the next effect's `clearChat`, so App must delete the saved conversation before mounting that tab and restore Demo in persistent storage as well as mounted Story wiring.
- A request's original generation may remain current when only a shell Reset occurred. Capture the Reset revision before its first prerequisite and check both that revision and the sticky barrier before every later request or result publication. Never issue a previously blocked action when a failed Reset settles.
- The isolated Agent-run fallback retains `pending`, `error`, `revision` and `blocked()` compatibility for existing tests; it must not treat its own nonzero revision as permanently blocked.
- Step-by-step `finally` runs after both completion and failure. If its captured Reset revision is stale or the sticky barrier is blocked, it clears local busy state but makes no replacement `/api/state` read. The Reset-driven refresh is authoritative, and older evidence cannot win response ordering.
- Each Step-by-step `/api/state` read captures a request sequence and Reset revision. Its success and rejection branches publish only if both still match. In particular, an initial pre-Reset read cannot restore a signed-in token that would satisfy the automatic post-sign-in follow-up effect; Reset must also leave that follow-up consumed.

## Out of scope / protected

No live tenant, Claude or Company calls, deployment, merge, credentials, container or submodule-pin action. Keep one `ask(text)`, one run across Console/Details/Story, recordings and run observability. Canonical `AgentColumn` empty-turn guard and `TopMenu` phone-extra close-on-activation gap are reported `BLOCKED: kit`; no vendored source is patched. Browser activation of Poppy's one phone view-switch (`Show details`) succeeds but leaves `menu-button[aria-expanded=true]`. There is no extra-close hook for the lab to supply; the duplicate-switch observation in Console's own `newView` site is not reproduced in Poppy's actual integration.

## Verification plan

Add real-App regressions for failed workspace/chat reset, off-tab mounting and empty-turn Reset, prove each red against `9e3dbad`, then green. Re-run affected suites, complete tests, production build, E2E, doctor, security/pin/static gates and hosted-Mock desktop/phone light/dark browser acceptance including failure/off-tab coverage. Fresh independent reviewer receives the complete updated committed PR diff; exact-head CI must pass before #95 leaves draft. No deployment or merge.
