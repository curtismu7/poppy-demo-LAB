import { defaultExclude, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
// Vitest config is also imported by the canonical kit suite's disposable package layout.

// Dev: the API runs on PORT (default 5450, npm start) and Vite on VITE_PORT (default 5451). /api is proxied, so the browser only ever
// talks to one origin (same-origin writes). Ports stay inside 5450-5199.
const api = { target: `http://127.0.0.1:${Number(process.env.PORT) || 5450}` };

export default defineConfig({
  plugins: [react()],
  // Canonical kit sources import relative .jsx files without the extension. Include those resolved
  // modules in JSX transformation as well as directly named test files; only app source is matched.
  esbuild: { include: /\/src\/.*\.jsx$/, loader: "jsx" },
  server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT) || 5451, strictPort: true, proxy: { "/api": api } },
  // This canonical test requires the meta repo's shared/ sibling and is run in full by test:kits.
  test: { exclude: [...defaultExclude, "src/agent-run/ConsoleViews.test.jsx"], environment: "jsdom", globals: true, setupFiles: "./src/testSetup.js", env: { VITE_START_VIEW: "details", MOCK_RECORDINGS: "off" } }, // existing suites test the details page
});
