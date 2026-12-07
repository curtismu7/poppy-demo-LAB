// The shared packages this lab copies unchanged from curtismu7/AI-DEMO-Standalone shared/ (final UI conversion, docs/FINAL-UI-CONVERSION.md
// names the commit). Each copy carries its package's own pin file; every pinned file must hash to it. Never edit a copy: change
// shared/, re-pin there, copy again.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { checkPin as checkStoryPin } from "../../scripts/story-checkPin.mjs";

const src = path.dirname(fileURLToPath(import.meta.url));
const pinsOf = (file) => fs.readFileSync(file, "utf8").split("\n").filter((l) => /^[0-9a-f]{64}\s/.test(l)).map((l) => l.trim().split(/\s+/));
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const PACKAGES = [
  ["agent-run", "agent-run/agent-run.sha256"],
  ["evidence", "evidence/evidence.sha256"],
  ["top-menu", "top-menu/top-menu.sha256"],
  ["floating-dialog", "floating-dialog/floating-dialog.sha256"],
];

describe("vendored shared packages", () => {
  for (const [name, pin] of PACKAGES) {
    it(`${name} matches its pin`, () => {
      const pins = pinsOf(path.join(src, pin));
      expect(pins.length).toBeGreaterThan(0);
      for (const [h, f] of pins) expect(sha(path.join(src, name, f)), `${name}/${f}`).toBe(h);
    });
  }
  it("run-observability matches its pin (paths from the lab root)", () => {
    const root = path.join(src, "..", "..");
    for (const [h, f] of pinsOf(path.join(src, "run-observability", "run-observability.sha256"))) expect(sha(path.join(root, f)), f).toBe(h);
  });
  it("story matches its pin on both the server and the page", () => {
    expect(checkStoryPin(path.join(src, "..", ".."))).toEqual([]);
  });
  it("hop-detail keeps the shared pin beside Poppy's flat server/vendor implementation", () => {
    const [[h, f]] = pinsOf(path.join(src, "..", "..", "server", "src", "vendor", "hop-detail", "hop-detail.sha256"));
    expect(f).toBe("hopDetail.mjs");
    expect(sha(path.join(src, "..", "..", "server", "src", "vendor", f))).toBe(h);
  });
  it("the JSON pane matches its pins", () => {
    const [[h]] = pinsOf(path.join(src, "components", "JsonPane.sha256"));
    expect(sha(path.join(src, "components", "JsonPane.jsx"))).toBe(h);
    expect(sha(path.join(src, "components", "JsonPane.css"))).toBe(fs.readFileSync(path.join(src, "components", "JsonPane.css.sha256"), "utf8").trim().split(/\s+/)[0]);
  });
});
