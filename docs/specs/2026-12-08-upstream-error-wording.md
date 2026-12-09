# Poppy upstream error wording spec

**Status:** draft  **Owner:** curtismu7

## Goal
When an upstream request throws, tell the person in plain language what could not be reached, which step stopped and how to recover, while leaving the technical cause in Activity and the run record.

## Acceptance criteria (each one a runnable check)
1. A failed Company discovery response identifies reading the Company (step 1), says the Company could not be reached and advises checking its running state/address before retrying.
2. A failed authorization/PAR identifies starting sign-in and names the issuer rather than blaming the Company, with safe retry guidance. A failed token exchange during `/cb` keeps the existing generic `signin=error` redirect rather than returning the API JSON envelope; its technical Activity step and cause remain available.
3. A failed Company call identifies calling the Company (step 3).
4. Every such user-facing message excludes raw exception text, internal URLs and stack text. Existing structured logs, hops and run-observability events keep `upstream`/technical failure information.
5. The existing guided/Claude chat response path consumes the new `{error,message}` without requiring changes to forbidden web files.

## Unhappy paths (each needs a check too)
- `Error.message` containing newline-delimited stack frames and URLs is never reflected.
- Invalid Company documents still use the existing `DiscoverError` response and emitted diagnostic; transport failures alone use the new mapping.
- Unknown live routes use a neutral upstream-step message rather than inventing a Company or issuer cause.

## Out of scope
`web/src/AgentRunTab.jsx`, `web/src/App.jsx`, vendored kit folders, broader error redesign, transport retries, containers, deployment, real upstreams, new kit versions and merging.

## Protected / must not break
Structured `{error:'upstream',message}`, existing discovery validation messages, Run records and Activity diagnostics, netguard, workspace isolation, Mock behavior and no real outbound calls.

## Verification plan
Add failing-first API/server regressions with injected `fetchImpl` failures; verify the new responses and retained records before and after the change. Run Poppy's complete local gate sequentially because the Air is unreachable and local load is above 60. Use isolated stubbed upstream servers and inspect browser error/recovery evidence without live requests. Give an independent reviewer the exact diff. Open a draft PR based on Poppy `c49f1eb`; never merge.
