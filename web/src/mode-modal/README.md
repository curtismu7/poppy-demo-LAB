# mode-modal: one word, MOCK or REAL

`ModeModal` (owner, 2026-11-28) replaces the long "Simulation —" banner. When the page opens it shows a big **MOCK** or **REAL**, one short line and a "Got it" button. It comes back only when the mode changes, and not over Story mode. While it is open it owns the keyboard: Escape closes it wherever focus is, Tab and Shift+Tab cycle through interactive dialog content (including a lab's link in the line) and wrap at either end, no other key reaches the page behind it (presenter hotkeys, tab arrows), and focus returns to where it was. Spec: `docs/specs/2026-11-28-real-or-mock-modal.md`. Runbook and status: `ROLLOUT.md` here.

## Vendor it

1. Copy `ModeModal.jsx` and `mode-modal.css` byte for byte into `web/src/mode-modal/`, plus the pin file `mode-modal.sha256`. Never edit the copy; change this folder first.
2. Add `{ dir: "web/src/mode-modal", pin: "mode-modal.sha256" }` to the lab's vendored-component pin list (in `scripts/repo-checks.mjs` or its equivalent).
3. Render `<ModeModal mode={source} lines={{ mock: "...", real: "..." }} suppress={storyOn} />` once, near the root of the app. A lab that ships recorded Real runs (`shared/recordings`) passes `lines={{ mock: MOCK_LINE_WITH_RECORDINGS }}`; every other lab keeps the default Mock line. `mode` is the lab's own Mock/Real state (`"mock"` or `"real"`; `undefined` or anything else reads as MOCK). **Pass `mode={null}` while the lab does not know yet** (its `/api/info` is still in flight or failed): nothing is shown, so a Real lab never flashes MOCK and no "Got it" is spent on a wrong label.
4. Delete the old banner element and component; nothing else should still say "banner".

## Props

| Prop | Default | Meaning |
|---|---|---|
| `mode` | `"mock"` | `"real"` shows REAL; `null` shows nothing (not known yet); anything else MOCK |
| `lines` | `DEFAULT_LINES` | `{ mock, real }`: the lab's own one or two sentences. Keep what the old banner said that matters (what is simulated, what is measured, hosted vs local); drop the rest |
| `suppress` | `false` | hide it (Story mode is on) |
| `storageKey` | `"mode-modal"` | sessionStorage prefix; the "seen" flag is per mode, per browser session. **Always pass a unique one per lab** (`<lab>-mode`): labs behind the lab-proxy share one origin, so the default key would let one lab's "Got it" silence another's |

Test ids: `mode-modal` (the dialog, `data-mode="mock|real"`) and `mode-modal-ok` (the button). The component's own tests are `ModeModal.test.jsx` here; the lab's tests cover its wiring.
