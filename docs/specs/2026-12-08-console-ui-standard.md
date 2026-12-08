# Console UI standard — app-neutral candidate (2026-12-08)

**Owner:** curtismu7 · **Tier 2** · **Base:** Poppy `feat/console-view` candidate `d6600ba`, worktree `poppy-demo-LAB-wt/console-view` · **Supersedes:** the Console-first candidate in `2026-12-07-console-first-standard.md` only after this candidate is approved · **Shared-kit pin:** none; this Poppy candidate is deliberately not claimed to match the canonical `AI-DEMO-Standalone/shared/agent-run`.

This is the contract a future app-neutral shared kit must preserve. It is not approval to commit, merge, publish, deploy, re-vendor or change A2A. Poppy's implementation is the reference candidate; A2A is a separate older implementation and is read-only in this consolidation. Live sign-in and delegated Real remain owner-only acceptance.

## 1. Destinations and navigation

| Destination | Contract | Entry |
|---|---|---|
| Console (default) | Compact title, short explanation, collapsed teaching, flow, progress, four work panels and transport metadata | initial Agent run page |
| Details | Existing Agent + Evidence / Topology / token inspector, same agent and selected run/hop | Show details or Details |
| Lab pages | Existing protocol/reference, tester, observability and Talk-track pages | the app's page tabs |
| Outer Story | Separate shared lifecycle; never a Console controller or a third Console view | outer Demo \| Story |

`?story=1` is a legacy deep link to Details with a **Continue your sign-in** story start when callbacks are held; it never starts Mock. Any other `story` value uses Console, with or without `?details=1`; direct `?details=1` remains Details. Returning to Console after a visit to Details preserves the draft-only presets until the first run. After that, the shared agent/run state is authoritative.

## 2. One flow, one answer, no hidden transport steering

### 2a. Approved Request-flow visual reference

The owner-selected reference is the self-contained **[`AI-DEMO-Standalone/docs/console-view-mock/index.html`](../../../AI-DEMO-Standalone-wt/console-consolidation/docs/console-view-mock/index.html)** on `feat/console-standard-reference` (consolidation candidate, 2026-12-08). Read the whole HTML, not just its screenshot. It defines the target **calm, spacious actor map**: broad primary actor row with secondary rows where needed, large cards with short role captions, subdued explicit routes and compact labels, restrained run-state highlights, and a compact run-derived legend. It also demonstrates collapsed evidence and pop-outs, Light/Dark and actual blocked output.

Copy the visual intent, never its sample A2A/MCP/LLM actor names, identities, values or static JavaScript. Poppy's React Flow remains driven by its actual revealed hops. **Run to end / Next step** remain the one Chat reveal workflow; Story stays outside Console. The full Details Agent + Evidence view remains unchanged.

Poppy's current compact four-actor row and pale lane-tinted actor cards **do not yet pass this approved reference**. Its console-diagram conversion must include broad multi-row layouts for richer actor topologies, a darker main-agent anchor with white text where a main agent is identified, quiet endpoint outlines, and a run-derived legend. Both dark paths must use the dark actor surface `#1b3450`, never pale lane fills with luminous text; the main-agent anchor stays dark in both themes. Wide, intermediate and phone layouts keep actors and routes readable through reflow and route fitting, not unreadable miniaturization.

### 2b. Run-derived flow and answer

The same run-derived diagram routes and hidden progress status cover request start, discovery, redirect sign-in, code exchange, Poppy-Session, API call and answer. Route labels/evidence are **revealed / pending / held / refused** and progress announces **complete / running / held / refused**, not a one-run favicon or id lookup. There is no second visible numbered step strip or progress-badge row.

- No unauthorized outcome is a giant red terminal mock error. One concise inline verdict names the policy/refusal, recorded evidence and next permitted route.
- There is one live answer surface. It changes only when the run resolves, when the selected hop changes or when the user starts a new question.
- Transport/signature choices are independent inputs. A hop's teaching line describes its actual run record; it must not mutate a radio or hide another transport.
- Unknown/unrelated text causes no request. Progress, run records, evidence, selected hop, expanded Trace/Request/Response disclosures, modal-opener identity and the draft remain intact.

## 3. Four panels, seven desktop tracks

Desktop order and purpose:

1. Preset prompts (draft-only until the first run). This is the only prompt chooser: Chat has no `Try one` chip block, prompt drop-down or `Show all (N tried)` control. A prompt used in the conversation has a subtle left-rail background/border highlight and an accessible used state; it remains rerunnable and clears with Start over.
2. Chat + one composer + labelled agent.
3. Agent activity: compact Trace disclosures, flow and diagram.
4. **Active Tokens**: evidence chain, viewers and full pop-out.

The explicit grid is **prompts / Chat splitter / Chat / reserved gap / Agent activity / evidence splitter / Active Tokens**: seven tracks, **two interactive 12px splitters and one noninteractive 12px gap**. There is no structural spacer DOM element. Agent activity explicitly occupies grid column five; the gap is not a third separator.

The measured sizing hook applies the desktop grid when the attached Console agent host reports its initial size. Browser assertions wait for that post-portal measurement before reading geometry. All four panels and their tracks remain on one desktop row. Only a panel immediately after a separator takes a left border. Track sizing uses the grid's `clientWidth`, not its border-box rectangle.

The Console uses the page's available width rather than a separate 1600px ceiling. Until the visitor explicitly resizes a column, Chat receives 60% of the flexible width and Agent activity and Active Tokens share 40% in their selected proportion where the evidence minimums permit it; narrower compact rows retain 240px Chat and 220px evidence minimums. The visitor's saved splitter choices and the stacked narrow layout remain authoritative. At a 2504px viewport the Console must exceed its former 1632px width and Chat its former 240px minimum.

At **1100px measured content and above**, the hook applies the explicit seven-track fractional template. Below it, a CSS compact row retains the default tracks while the content can fit that row's minimums; at 1100/1099px viewports in the current outer layout the CSS query stacks the panels. Thus 1134/1133px are compact single rows even though `data-seven-tracks` is absent. Narrow splitters remain rendered but are hidden by CSS, untabbable and ignored by their handlers; the detached-agent scope remains the existing `.console-view [data-flow="console"]`, not a second `.console-agent` host.

## 4. Resizing and collapse

- The Chat splitter moves Chat's boundary with the evidence columns; the Preset prompts rail keeps its 260px width. Until explicitly resized, Chat remains elastic; after a pointer or keyboard resize its saved choice is an exact pixel track (bounded between 240px and the two evidence minimums), and Agent activity and Active Tokens share the remaining space. Double-click restores elastic Chat.
- The shared evidence splitter trades space between Agent activity and Active Tokens; it does not reset either neighbour or move Chat. Keyboard steps are whole percentages; pointer geometry retains hundredth-percent precision so actual rectangles follow the pointer within 1px.
- Both splitters support Left/Right (24px or 5 percentage points respectively; Chat Shift+arrow is 96px), Home/End, double-click reset and touch action; arrows move in the labelled direction. Bounds include neighbours, all separators/gap and the content-box width. An unsaved elastic Chat starts its pointer drag at the actual rendered track, not its maximum.
- `minmax()` maxima must carry the `fr` unit. Do not pass unitless ratios: Chrome rejects the entire grid template and silently falls back to the fixed default tracks.
- Saved Chat/evidence choices are scoped per lab, restored defensively, and contradictory/oversized values are reconciled without overflow, clipping or a blank right rail.
- Trace and Active Tokens collapse independently using labelled buttons, `aria-expanded` and `aria-controls`. The shared evidence splitter stays rendered with `aria-disabled=true` and no resize action while either side is collapsed; keyboard and pointer handlers do nothing. Restoring both panels restores the splitter and prior share.
- Diagram height has its own labelled separator with pointer drag, ArrowUp/ArrowDown in 40px steps, Home/End, and a 160–720px bound. Desktop and stacked layouts use the same measured geometry.
- Independent assertions read `getBoundingClientRect()` on the handle and every affected panel for both drag directions and each viewport. Saved storage values alone are not resize evidence.

## 5. Evidence, details and progress

Trace's compact cards have independent Request/Response disclosures. Refusal/token/body evidence remains available without changing the answer surface. The expanded Details evidence and full pop-outs retain complete request/response/token records and previous/next step navigation.

The screen-reader-only progress status exposes its state and step text, including held/awaiting-user and upcoming states, without pre-announcing a future hold. There is no additional visible progressbar. Expanded details and selected-hop identity survive unknown input and ordinary disclosure state changes.

## 6. Trace/token pop-outs versus Details Full screen

Trace/Active Tokens pop-outs are bounded centered modals, not fullscreen replacements:

- backdrop plus `dialog` semantics, Close, internal scrolling and no body scroll leak;
- focus trap, inert background (with fallback branch exclusion), Escape close and focus return to the exact opener;
- opener lookup uses elements/see refs, not captured rectangles; no remount, DOM move, portal or browser Fullscreen API is required;
- reduced-motion rules remove backdrop/modal animation.

Details' existing Full screen remains unchanged and is not replaced by this modal behavior. The detached phone sheet retains its own labelled close/back behavior and focus scope; compact-CSS selectors must exclude that stack rather than stealing its border or click surface.

## 7. Teaching and API examples

The app supplies its own hop descriptions, teaching steps and diagram actor catalogue, grouped by category rather than duplicating prose per run. All **eight API descriptions** have an adjacent **Example API call**, using `.example` hosts and placeholders, nested in the collapsed **Understand the APIs** guide. Poppy's eight are:

1. `poppy.json`: discover the Company.
2. `client.json`: identify Poppy.
3. `jwks.json`: verify Poppy's public keys.
4. OAuth/PAR and token exchange: approve and obtain access.
5. `GET /cb`: return from sign-in.
6. Access token: the person's approved permission.
7. Poppy-Session: Poppy's request signature.
8. `GET /poppy/api/v1/me`: the person's information.

An app with different API operations supplies its actual eight equivalents; do not force Poppy-specific protocol text into A2A or invent Orders/Stock endpoints. A described operation without an endpoint must visibly explain its non-HTTP example instead of claiming a fabricated request. Educational examples never become executable requests. Poppy retains its PAR/CIMD, PCT/dPoP, POp/DPoP and Poppy-Session explanations without claiming unsupported service-to-service delegation.

## 8. Continuity, accessibility and styling

The compact actor-and-route diagram, left-only prompt buttons and detailed evidence are the visual base. Discovery and signed-call routes remain distinct outward detours. At phone width Poppy's seven short captions may use run-kind-keyed graph-space centres in genuinely open corridors (through the diagram kit's optional `at` input); a repeated or unknown hop uses the kit's measured collision avoidance. Complete route/caption bounds fit at every supported diagram height, zooming below 1 only when needed. Never stack same-path captions, crop actors, omit captions or reduce type below the standard's pre-fit minimum. Supplied graphs and ordinary Evidence diagrams retain automatic caption placement. Prompt buttons remain compact, the composer remains attached beneath Chat, and a run does not steal typing focus. Modals, splitters, disclosures and diagram handles have accessible names/values, keyboard controls and visible focus. Focus-opaque diagram internals are not made mount-level tabbable; inspection remains a labelled action. Theme choices (including airline/system, contrast and reduced motion) apply to flow, code, evidence, pop-outs and sheets without adding uncontrolled color literals in scripts.

Console-only branding uses the exact shared `ShellBar.jsx`, `top-menu.css` and `ping-identity.svg` treatment: a white bar, horizontal Ping Identity logo, dark navigation and light controls. Details restores the app's own mark/name and normal dark header. No lab-owned top-menu stylesheet or unrelated `TopMenu.jsx` change is introduced.

The compact standard preserves Poppy behavior; A2A-specific draft presets, sign-in mechanics, protocol teaching and navigation are not silently imported. The Console-only logo/light-shell treatment is the single shared-menu presentation adopted from A2A. A2A's initial unknown-text evidence guard and other Console/Details behavior require their own later comparison; no A2A/shared worktree is edited here.

## 9. Required verification and exemptions

Every adopting app must prove:

- failing-first tests for wrong track placement, overflow, wrong-direction pointer movement, collapse restoration, unrelated-input retention and modal focus/Escape;
- focused and complete source gates, build, pin manifests and diff check;
- isolated hosted **Mock `#run`** with explicit current `WEB_DIST`, not `?story=1`;
- desktop 1440/≥1260, intermediate 1280/1120 and 1099px boundary, phone 390px, light/dark/system themes and reduced motion;
- track strings/grid gaps, actual panel/handle rectangles in both resize directions, screenshot inspection, unknown-input continuity, collapse controls, eight examples and modal accessibility;
- absence of every inside-Chat prompt-chip/picker control, working left-column prompts, the Console white logo bar and Details brand restoration, shell menus and Story;
- response-labelled Mock bookings at 2504/1440/1280px, exact saved Chat widths and no page overflow at 375px;
- no live-Real request unless the owner separately authorizes it.

**Poppy exemption:** Console consolidation may keep app-owned Poppy guide/hop metadata and transport explanations while retaining the common Console behavior; it is not evidence of shared-kit parity.

**A2A exemption:** A2A remains outside this candidate's edits and may retain its existing initial-intent/preset/heuristic behavior pending a separate owner-approved adoption. No claim is made that its Console, storage or teaching is already compliant.

Current candidate gate and browser evidence are recorded in the Poppy builder handoff and final-UI conversion note. Until all current-source checks pass and independent exact-diff review returns no defects, status remains **unapproved, unmerged candidate**.
