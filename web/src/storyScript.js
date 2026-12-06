// The Story script: one entry per caption key, in the order the walk-through shows them. Pure data, no DOM: storyWiring.js turns each entry into an engine
// step (a selector, a live line). The wording is in video/captions.md; storyWiring.test.jsx checks the two agree.
//
//   target   a CSS selector | () => Element|null (missing at show time => the step is skipped)
//   prompt   { press } the viewer (or Play) presses that existing button
//   lines    the name of a live value the page reads for the bubble's fact lines (storyWiring.js)
//   when     the name of a condition (storyWiring.js CONDITIONS)
//   sampleKey the Mock wording key
//   tab      switch to this tab before the step shows
// Hold times for Play for me come from the wording and the shared hold.js — no fixed holds (no video to match yet).

const RUN = 'run';
const WHY = 'why';
// How long a 'frame' step waits for its row: the Mock reveal draws a hop every ~0.65 s, and Real resumes (state read + the call) after the reload.
const FRAME_MS = 15000;

// The Agent run tab: one press of the first Try one chip runs the chain. Mock plays the whole example run; Real reads the Company, pushes the sign-in and
// docks the sign-in beat, whose button leaves for the issuer's page. Back from it (the page reloads, StoryRoot carries Play across), the run resumes and the
// call is made once. The later bubbles wait ('frame') for their own step row in the agent's reply, so a row this run never drew skips its bubble.
export const STEPS = [
  { key: 'mock_note', type: 'slide', trigger: 'load', modes: ['mock'] },   // Mock says so first
  { key: 'opening', type: 'slide', trigger: 'load' },
  { key: 'why_poppy', type: 'slide', trigger: 'load', tab: WHY, when: 'noRun' },

  { key: 'chat_intro', type: 'bubble', tab: RUN, trigger: 'load', target: '[data-testid=agent-column]', prefer: 'right', when: 'noRun' },
  { key: 'chat_discover_prompt', type: 'bubble', tab: RUN, trigger: 'load', target: '.wtt__chip', prefer: 'below', when: 'noRun', prompt: { press: '.wtt__chip' }, sampleKey: 'sample_chat_discover_prompt' },
  { key: 'chat_discover', type: 'bubble', tab: RUN, trigger: 'run-done', targetKind: 'discover', prefer: 'right', sampleKey: 'sample_chat_discover' },
  // Real only: the beat's one button goes to the issuer's own page.
  { key: 'chat_signin_prompt', modes: ['real'], type: 'bubble', tab: RUN, trigger: 'frame', target: '[data-testid=signin-go]', prefer: 'below', prompt: { press: '[data-testid=signin-go]' }, frameTimeoutMs: FRAME_MS },
  // The sign-in row exists before the person signs in (it waits for them); the bubble claims the sign-in only once the token row shows it landed.
  { key: 'chat_signin', type: 'bubble', tab: RUN, trigger: 'frame', targetKind: 'authorize', after: 'token', prefer: 'right', sampleKey: 'sample_chat_signin', frameTimeoutMs: FRAME_MS },
  { key: 'chat_token', type: 'bubble', tab: RUN, trigger: 'frame', targetKind: 'token', prefer: 'right', sampleKey: 'sample_chat_token', frameTimeoutMs: FRAME_MS },
  { key: 'chat_call', type: 'bubble', tab: RUN, trigger: 'frame', targetKind: 'call', prefer: 'right', sampleKey: 'sample_chat_call', frameTimeoutMs: FRAME_MS },
  { key: 'chat_done', type: 'bubble', tab: RUN, trigger: 'frame', target: 'sequence', after: 'reply', prefer: 'left', sampleKey: 'sample_chat_done', frameTimeoutMs: FRAME_MS },

  // ---- the end
  { key: 'closing', type: 'slide', trigger: 'load' },
];

// Mock wording keys the script names that are not steps of their own.
export const EXTRA_SAMPLE_KEYS = [];

// Story-only bubbles (none: this lab has no video, so every key is live in Story).
export const STORY_ONLY = [];
export const VIDEO_ONLY = [];

// What the parity test hands to captions.js parity(): the caption keys this script needs.
export function scriptKeys() {
  return {
    steps: STEPS.filter((s) => s.type === 'bubble').map((s) => s.key),
    slides: STEPS.filter((s) => s.type === 'slide').map((s) => s.key),
    sampleKeys: [...STEPS.map((s) => s.sampleKey).filter(Boolean), ...EXTRA_SAMPLE_KEYS],
  };
}
