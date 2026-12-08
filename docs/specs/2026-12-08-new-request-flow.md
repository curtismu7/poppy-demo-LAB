# New Request-flow diagram spec

**Status:** agreed  **Owner:** curtismu7

## Goal

Give Poppy's Console a calm, spacious Request-flow diagram matching the already approved actor-map reference. It is a broad primary flow with secondary actors below, a persistent dark personal-agent anchor, restrained endpoints and a legend derived from the run. Preserve Poppy's existing protocol, run controls, evidence and theme behavior.

This is a scoped refinement of the existing diagram inside `feat/console-view`; it does not revive general Console/product navigation work, and the separate unfinished Console resize experiment remains untouched.

## Acceptance criteria

1. Poppy's three principal actors occupy a broad primary row; sign-in forms a secondary row on desktop. Intermediate and phone layouts use two readable actor columns, never an unreadable miniature desktop or over-shrunk single column.
2. Arbitrary richer graphs use a general balanced multi-row layout, not four fixed copies of Poppy geometry. An actor identified as the main agent keeps a dark surface and white text in light, explicit dark and system dark; endpoints retain quiet outlines.
3. Every route continues to come from actual run hops. Revealed, pending, held/waiting and refused legend items reflect only the records present. Existing selection, dragging, Reset positions, passport inspection and fitting remain available.
4. Desktop, intermediate and phone flows fit actual actors, paths and labels in the existing 160–720px canvas; no route interior crosses an actor, no captions collide, and ordinary text remains at the established minimum.
5. Console/Details/Story, Mock booking responses, presets, composer behavior, evidence continuity and resize limits are unchanged. Real mode stays wired; existing stubbed Real coverage still passes.
6. Failing-first regressions cover the new general layout and actor theme/legend behavior. Production Chromium exercises desktop, intermediate, phone, light/dark, pause/refusal evidence, fitting and Reset; screenshots are inspected.

## Unhappy paths

- Unknown or repeated hops retain automatic, collision-avoiding placement; no fabricated route state.
- Long actor names wrap without making page-level horizontal overflow.
- Empty/partial runs keep the diagram's established empty and pending states.
- Refusal/waiting never becomes a green completed route; selection and Reset do not issue network requests.
- A supplied diagram's positions and ordinary Evidence Topology behavior remain unaffected.

## Out of scope

Live Real or tenant access; protocol/hop production; Console width behavior; resizing, navigation or shared-kit canonicalization; deployment; commit, push, PR or merge without separate authorization.
