// MOCK ONLY (owner approval of the five-view Evidence column, 2026-12-06). Not for merge.
// Serves this worktree's web over https on https://local.ping-devops.com:5460 (shared wildcard cert), proxies /api to the Poppy container
// already running (https 127.0.0.1:5451), and answers /api/info as Mock so the page plays the example run without switching the shared
// container's mode (Poppy's mode is server-wide).
import fs from "node:fs";
import https from "node:https";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const TLS = "/Users/cmuir/Development/AI-DEMO-Standalone/shared/tls";
const mockInfo = {
  name: "mock-info",
  configureServer(server) {
    server.middlewares.use("/api/info", async (_req, res) => {
      // loopback is the container's accepted host; its cert names the hostname, so name it for TLS (servername).
      const r = await new Promise((ok) => https.get({ host: "127.0.0.1", port: 5451, path: "/api/info", servername: "local.ping-devops.com", ca: fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS || `${TLS}/local.ping-devops.com-wild.pem`), checkServerIdentity: () => undefined }, (x) => { let b = ""; x.on("data", (d) => { b += d; }).on("end", () => { try { ok(JSON.parse(b)); } catch { ok({}); } }); }).on("error", () => ok({})));
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify({ ...r, hosted: true, simulated: true, source: "mock", chatAgent: { live: false, reason: "hosted" } }));
    });
  },
};

// The mock's own name (owner, 2026-12-06): tab title and page header say "Evidence mock"; the lab's source is not touched.
const mockName = {
  name: "mock-name",
  enforce: "pre",
  transformIndexHtml: (html) => html.replace(/<title>[^<]*<\/title>/, "<title>Evidence mock</title>"),
  transform: (code, id) => (id.endsWith("/src/App.jsx") ? code.replace("<h1>Poppy demo</h1>", "<h1>Evidence mock</h1>") : null),
};

export default defineConfig({
  plugins: [mockInfo, mockName, react()],
  server: {
    host: "127.0.0.1", port: 5460, strictPort: true, allowedHosts: ["local.ping-devops.com"],
    https: { cert: fs.readFileSync(`${TLS}/local.ping-devops.com-wild.pem`), key: fs.readFileSync(`${TLS}/local.ping-devops.com-wild-key.pem`) },
    proxy: { "/api": { target: "https://127.0.0.1:5451", secure: false, changeOrigin: true } },
  },
});
