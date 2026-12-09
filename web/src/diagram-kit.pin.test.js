// The vendored diagram kit (web/src/diagram-kit) must stay byte for byte what diagram-kit.sha256 pins, and the pin names the
// AI-DEMO-Standalone commit it came from. To update: copy shared/diagram-kit from AI-DEMO-Standalone main again, then re-pin.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "diagram-kit");

describe("vendored diagram-kit", () => {
  it("matches diagram-kit.sha256, which names the AI-DEMO-Standalone commit", () => {
    const text = fs.readFileSync(path.join(dir, "diagram-kit.sha256"), "utf8");
    // The canonical pin file is copied unchanged (its first line is shared/diagram-kit's own re-pin note); the AI-DEMO-Standalone
    // commit it came from is recorded in docs/FINAL-UI-CONVERSION.md.
    expect(text.split("\n")[0]).toMatch(/^# sha256 of the files apps copy unchanged into web\/src\/diagram-kit\//);
    const pins = text.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(/\s+/));
    expect(pins.map(([, f]) => f).sort()).toEqual(["DiagramKit.jsx", "DiagramKit.test.jsx", "diagram-kit.css", "diagramKit.js", "diagramKit.test.js"]);
    for (const [h, f] of pins) expect(createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex"), f).toBe(h);
    // Canonical documentation and controls are unpinned additions, not permission for a changed pinned file.
    expect(fs.readdirSync(dir).sort()).toEqual([...pins.map(([, f]) => f), "README.md", "animation", "controls", "diagram-kit.sha256"].sort());
  });
  it("the vendored animation folder matches its own animation.sha256 (shared/diagram-kit/animation)", () => {
    const sub = path.join(dir, "animation");
    const pins = fs.readFileSync(path.join(sub, "animation.sha256"), "utf8").split("\n").filter((l) => /^[0-9a-f]{64}\s/.test(l)).map((l) => l.split(/\s+/));
    expect(pins.length).toBeGreaterThan(0);
    for (const [h, f] of pins) expect(createHash("sha256").update(fs.readFileSync(path.join(sub, f))).digest("hex"), f).toBe(h);
    expect(fs.readdirSync(sub).sort()).toEqual([...pins.map(([, f]) => f), "README.md", "animation.sha256"].sort());
  });
});
