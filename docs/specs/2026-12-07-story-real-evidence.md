# Honest Real Story evidence

**Status:** implemented and stub-verified; owner live Real check or waiver pending. PR #87 remains draft/unmerged. **Owner:** curtismu7  **Tier:** 2

## Goal
Poppy Story in Real must describe only the run that happened and must let the presenter control sign-in. Mock's existing example-run wording remains available only to Mock. No live Real system, pinned file, video, caption file or take is changed.

## Acceptance criteria
1. With Real APIs stubbed to stop at Poppy's sign-in and no token or signed call, Story never applies `video/captions.md`'s Mock answer, signed-call verdict or closing success wording. It derives its answer, hops and verdict from the actual pending run.
2. Real Play reaches the existing sign-in beat through the unchanged Auto Story engine's `hold-1` step. It remains on that step with **Go to the sign-in page** visible; it does not navigate, cancel, approve, change mode, call `/api/call`, or reach the end.
3. The hold bubble names Poppy's own sign-in control rather than the shared generic phone/approval control. Manual Next/Back remain available; only Play waits for the presenter.
4. A completed stubbed Real run still follows its actual answer and hops; if no sign-in is pending its hold target is absent and the hold step skips. Mock keeps the existing prompts, `/api/story` caption overrides and success wording.
5. The new focused test fails on the unfixed head. Full tests, build, doctor, independent scoped review and an internal-network production image built and run with `docker run` and no env file are verified before completion. PR #87 remains draft/unmerged.

## Unhappy paths
- Pending sign-in: no signed-call or Company-success claim; Play waits indefinitely for presenter action.
- Discovery/authorization failure or missing answer: no success caption is substituted for the actual result.
- Presenter leaves or cancels sign-in: Story never initiates navigation/cancellation itself.
- Story starts after a completed sign-in: no stale hold replaces the completed run.
- `/api/story` or mode state unavailable: Real does not silently adopt Mock's success wording.

## Out of scope
Live Real execution or a live-Real claim; edits to `video/`, `captions.md`, takes, recordings, pinned/vendored Story or kit code; unrelated UI/checker fixes; merge, deployment or new credentials/tenant objects.
