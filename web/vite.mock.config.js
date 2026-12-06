// MOCK ONLY (owner approval of the five-view Evidence column, 2026-12-06). Not for merge.
// Serves this worktree's web over https on https://local.ping-devops.com:5461 (shared wildcard cert) and proxies /api to THIS worktree's own
// server, run in Mock (MODE=mock, isolated HOME, no .env) on http://127.0.0.1:5455 (MOCK_API overrides), so the page shows this branch's
// server output (the running Poppy container has older server code). /api/info still answers source: mock whatever the server says.
import fs from "node:fs";
import http from "node:http";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const TLS = "/Users/cmuir/Development/AI-DEMO-Standalone/shared/tls";
const API = new URL(process.env.MOCK_API || "http://127.0.0.1:5455");
const mockInfo = {
  name: "mock-info",
  configureServer(server) {
    server.middlewares.use("/api/info", async (_req, res) => {
      const r = await new Promise((ok) => http.get({ host: API.hostname, port: API.port, path: "/api/info" }, (x) => { let b = ""; x.on("data", (d) => { b += d; }).on("end", () => { try { ok(JSON.parse(b)); } catch { ok({}); } }); }).on("error", () => ok({})));
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify({ ...r, hosted: true, simulated: true, source: "mock", chatAgent: { live: false, reason: "hosted" } }));
    });
  },
};

// The v2 mock (owner, 2026-12-06: "start from scratch and build mock again using our new standards"): built only from the shared kit (criteria 24-26); the lab source changes only by vendoring and the wiring the kit READMEs ask for (names, Start over, Story and take events).
const mockName = {
  name: "mock-name",
  enforce: "pre",
  transformIndexHtml: (html) => html.replace(/<title>[^<]*<\/title>/, "<title>Evidence + Agent mock v2</title>"),
  transform: (code, id) => (id.endsWith("/src/App.jsx") ? code.replace("<h1>Poppy demo</h1>", "<h1>Evidence + Agent mock v2</h1>") : null),
};

export default defineConfig({
  plugins: [mockInfo, mockName, react()],
  server: {
    host: "127.0.0.1", port: 5461, strictPort: true, allowedHosts: ["local.ping-devops.com"],
    https: { cert: fs.readFileSync(`${TLS}/local.ping-devops.com-wild.pem`), key: fs.readFileSync(`${TLS}/local.ping-devops.com-wild-key.pem`) },
    proxy: { "/api": { target: API.origin, changeOrigin: true } },
  },
});
