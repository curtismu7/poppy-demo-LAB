# Poppy Story in Real

**Status:** building (owner correction, 2026-12-07)  **Owner:** curtismu7  **Tier:** 2

## Goal
**Story in Real: supported.** Poppy's Story can honestly use its Real run: the same guided questions drive the Company's read and authorization request, and Story reads the hops and answer that the run actually produced. No live Real system is contacted for these checks: all Real evidence is stubbed. The B7 replay/capture contract and all vendored kit files stay unchanged.

## Acceptance criteria
1. A remembered or friend-link Story waits for exact `mock` or `real` from `/api/info`; a loading, failed or unknown mode starts nothing. Confirming Real no longer resets Story to Demo or removes `?story=1`.
2. Real exposes the Demo | Story control and passes the current run's hops, sign-in hold, mode and known-mode state to the unchanged shared Story host. The Story bar has no `Simulated` chip in Real.
3. Stubbed Real Story fills and sends a chosen prompt through Poppy's existing `ask`, discovers and authorizes through the normal endpoints, waits at the actual sign-in beat, then reads the answer and actual hops. Tests cover a stubbed completed signed-call run too.
4. Real **Play for me** never approves or dismisses the sign-in beat: it waits for the presenter. A Story control never changes the server mode; only the viewer's explicit mode control click does that, and a confirmed mode change ends the walk rather than mixing evidence.
5. Replacing the pass-through `story` with `null`, treating an unknown/loading mode as known Mock, or restoring the Real clearing effect makes the tests fail. The Real-Story test does not pass by merely rendering a Story bar. (`modeKnown: true` alone is not a behavioral mutation because the unchanged pinned host separately requires exact `mock`/`real`.)
6. Preserve B7: identical vendored pins and recordings, fixed-PERMIT Mock replay, memory-only capture and explicit download/cancel behavior; no `findLeaks` or allowlist changes and no `video/`, caption or take changes.
7. Run focused Mock/stubbed-Real Story suites, mutation checks, the full gate/build/doctor and isolated browser walks. Inspect desktop and phone screenshots; report pre-existing blockers without claiming they are fixed. An independent reviewer sees the exact diff before push; PR #87 remains draft and unmerged.

## Unhappy paths
- `/api/info` fails or has an unknown source: no Story, no run and no mode POST.
- A Real Company read or authorization fails: the agent's truthful error answer is used; no successful signed call is fabricated.
- A Real sign-in hold stays pending during Play until the presenter acts; no hidden approval, navigation or recording capture occurs.
- A viewer leaves a hold unanswered: the Story wait times out honestly and offers Next or Exit, not a made-up answer.
- Reset, Start over or a mode switch clears the old run; Story cannot carry Mock evidence into Real or continue a cancelled turn.
- An absent answer/hop target or an unreadable live value is skipped or reported by the shared engine; Poppy never substitutes Mock evidence.

## Out of scope
Live Real execution, tenant objects/doors/keys/credentials, an owner live-Real check or waiver, new recordings or captures, vendored-kit edits, recording policy changes, `video/` changes, or unrelated UI/checker defects. Nothing is merged.
