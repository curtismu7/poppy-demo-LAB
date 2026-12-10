// Run the canonical shared-agent tests against Poppy's vendored bytes, without editing a source
// or test: a disposable shared/ layout, with Poppy's installation and a minimal Vite harness.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export const KIT_REVISION = "49983044210a27d08fcc190f3d61764a20221a92";
export const CANONICAL_TEST_SOURCES = {
  "shared/recordings/recordings.test.mjs": "d6bf9270a5cadc234d85f0ffea316bff0993b76f3cd437d76b4779d9d7b44c28",
  "shared/recordings/check-mock-text.test.mjs": "7b51e5b2cb7c08bd7fd95bada14868a288fe909ccd9ddd23dcf68360dfb484ea",
  "shared/recordings/check-mock-text.mjs": "5b86216def0c38cfe41eaf8c6aad843587907cd05c0289fa6c4d0ccadc29cb9c",
  "shared/recordings/check-recordings.mjs": "7dd7b1964fd1177b243dbbdd2ff535210da683df5a0b7463cc36bdbc8c689a79",
  "agent-ui-mocks/web/src/testSetup.js": "6712c94c93e4bf2228b94287d196e38394809f1659225cfacd9e35e6e24040dd",
  "shared/agent-run/README.md": "c3f12d162ced42eb26c0bc04e4ca21f3837874c42e2595d0aa67e0f9e082ee4e",
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const local = (file) => path.join(root, file);
const sha = (contents) => createHash("sha256").update(contents).digest("hex");
const pins = readFileSync(local("web/src/agent-run/agent-run.sha256"), "utf8").split("\n")
  .filter((line) => /^[0-9a-f]{64}  /.test(line)).map((line) => line.split(/\s+/));

export async function makeKitFixture(dir) {
  for (const [expected, file] of pins) {
    const bytes = readFileSync(local(`web/src/agent-run/${file}`));
    if (sha(bytes) !== expected) throw new Error(`Kit fixture refuses an unpinned or changed file: agent-run/${file}`);
  }
  const link = (from, to, type = "dir") => {
    const target = path.join(dir, to);
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(from, target, type);
  };
  link(local("node_modules"), "node_modules");
  // Canonical tests resolve ../../ from the source package's web/ directory.
  cpSync(local("web/src"), path.join(dir, "source/web/src"), { recursive: true });
  for (const directory of ["agent-run", "evidence", "diagram-kit", "top-menu", "story", "json", "floating-dialog", "error-boundary"]) {
    link(local(`web/src/${directory}`), `shared/${directory}`);
  }
  for (const file of ["scrub.mjs", "replay.mjs", "capture.mjs"]) link(local(`server/src/recordings/${file}`), `shared/recordings/${file}`, "file");
  link(local("recordings/recordings.sha256"), "shared/recordings/recordings.sha256", "file");
  link(local("server/src/runObservability.js"), "shared/run-observability/runObservability.js", "file");
  link(local("server/src/vendor/hopDetail.mjs"), "shared/hop-detail/hopDetail.mjs", "file");
  for (const [file, expected] of Object.entries(CANONICAL_TEST_SOURCES)) {
    // Immutable upstream test source, not a dependency or a production fetch. Poppy deliberately
    // vendors only the recording runtimes its README assigns to server/src/recordings.
    const response = await fetch(`https://raw.githubusercontent.com/curtismu7/AI-DEMO-Standalone/${KIT_REVISION}/${file}`);
    if (!response.ok) throw new Error(`Cannot read pinned canonical test ${file}: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (sha(bytes) !== expected) throw new Error(`Canonical test does not match ${KIT_REVISION}: ${file}`);
    const target = file.endsWith("agent-ui-mocks/web/src/testSetup.js") ? path.join(dir, "source/web/testSetup.js") : path.join(dir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  writeFileSync(path.join(dir, "vite.config.mjs"), `import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  // Extensionless .jsx imports load as an esbuild-only SSR transform; run their JSX too.
  esbuild: { include: /\\/src\\/.*\\.jsx$/, loader: "jsx" },
  test: { environment: "jsdom", globals: true, setupFiles: "./testSetup.js", css: false },
});
`);
  return dir;
}

export function runCanonicalKits(webRoot) {
  const env = { ...process.env, VITE_START_VIEW: "", MOCK_RECORDINGS: "off" };
  const web = spawnSync(process.execPath, [local("node_modules/vitest/vitest.mjs"), "run", "--config", path.join(webRoot, "vite.config.mjs"), "src/agent-run", "--passWithNoTests"], { cwd: path.join(webRoot, "source/web"), stdio: "inherit", env });
  if (web.status !== 0) return web.status ?? 1;
  return spawnSync(process.execPath, ["--test", "shared/recordings/recordings.test.mjs", "shared/recordings/check-mock-text.test.mjs"], { cwd: webRoot, stdio: "inherit", env }).status ?? 1;
}

const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const fixture = mkdtempSync(path.join(tmpdir(), "poppy-kit-tests-"));
  try {
    process.exitCode = runCanonicalKits(await makeKitFixture(fixture));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}
