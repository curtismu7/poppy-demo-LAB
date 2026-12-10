# Poppy on the merged shared Console kit

**For:** a presenter or developer inspecting one Poppy conversation in Console, then in Agent + Evidence.
**Tier:** 2. Source: AI-DEMO-Standalone `origin/main` `60171045a04f236d451e3ffbb06cf8ecd2ca1660` (the branch moved during the audit and pickup, so this immutable revision is authoritative); implementation only on `feat/shared-console-kit`. No merge, submodule pin, deployment, shared-container restart or live Real run.

## What changes and what stays

Re-vendor every shared UI dependency byte for byte, including pins, from that revision. Keep `web/src/AgentRunTab.jsx` and `App.jsx` as the only behavioral integration: one `ask(text)`, the existing reveal, sign-in beat and one-time return, Start over / server conversation reset, Story, recording actions and run observability. The agent and run remain mounted when Console / Details changes. Step by step, Diagram, Why Poppy, Talk track, mode switching, Reset and hash destinations stay reachable.

Console remains the default Demo view. Presets fill the real composer and submit once through `ask`; typed text submits only with Send or Enter. A local no-match reply retains a newer draft and the previous run. Step advances only the existing paused reveal. Details has Sequence, Movie reel, Topology, Tokens and Flow, plus the existing decision and recording evidence. Real follows the same wiring, shows its actual source, carries no MOCK badge and does not restore/re-run a turn automatically.

## Inventory

| Existing capability | Destination |
|---|---|
| Agent engine, hops, sign-in beat/cancel, generation reset | unchanged in `AgentRunTab.jsx` |
| Chat, presets, Step, API teaching, Activity and shared token viewer | merged `ConsoleViews` + one controlled `AgentColumn` composer |
| Five evidence views, decision, save/replay and recording panel | Details `RecordingEvidenceColumn`, unchanged server data |
| Mock resume and one-time Real issuer return | unchanged lab state; no Real rebuild |
| Story outer control, prompts, holds and completion | existing `ConsumerViews` branch with canonical Story kit |
| Step by step, Diagram, Why, Talk, shell controls | unchanged `App.jsx` routes and props unless canonical kit wiring requires an adapter |

## Acceptance

- Canonical kits and all pin checks match the source revision; no vendored-file edit.
- Fresh regression tests prove Console default, preset visible-fill + one submission, one-hop Step, same-node/no-new-request view continuity, Start over, Story, recording evidence and previous-run/no-match draft retention.
- Stubbed Real tests fail if the Real branch is removed, exercise success, refusal and sign-in return, verify redaction plus no MOCK label or automatic rerun, and make no live request.
- Full tests, E2E, build, doctor, stylesheet/standard/pin/forbidden/gitleaks checks pass; isolated Mock Docker health/info and desktop/phone light/dark browser matrix pass with inspected evidence.
- An independent reviewer examines the exact committed diff. The PR is ready, green and unmerged.

## Unhappy paths / out of scope

Unknown text sends nothing and loses neither the previous run nor a newer draft. Empty/incomplete modes cannot run. Sign-in cancellation leaves recording capture disabled. Reset and mode changes invalidate late replies. Failed sample/reset APIs remain honest. No live tenant, Claude or Company contact, new credential, Privilege change, draft #81/#89 edit, other-worktree edit, vendored patch, `externalHeader` or `onViewChange` adoption. Pre-copy kit gaps are reported as `BLOCKED: kit` instead of being hidden in a local vendor edit.
