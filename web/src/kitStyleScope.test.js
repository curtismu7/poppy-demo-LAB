// The lab's stylesheet never restyles the shared kit (agent-run README; criterion 26 "no red outside the primary button and refusals").
// The kit's own headings carry a .step-num badge ("1" on the agent's greeting, "2" on Evidence); the lab's accent badge is for its
// own Step by step pages only.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "app.css"), "utf8");
const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((r) => r.split("{")[0]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);

describe("app.css keeps to the lab's own markup", () => {
  it("styles .step-num only inside the lab's own page titles, never the kit's headings", () => {
    const stepNum = selectors.filter((s) => /\.step-num\b/.test(s));
    expect(stepNum.length).toBeGreaterThan(0);
    for (const s of stepNum) expect(s, s).toMatch(/^\.rp-title \.step-num/);
  });
  it("has no rule on the kit's columns, turns or composer", () => {
    for (const s of selectors) expect(s, s).not.toMatch(/\.(agentcol|evcol|turn|composer|starters)(\b|__)/);
  });
});
