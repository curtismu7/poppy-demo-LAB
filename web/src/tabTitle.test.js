// The browser tab says the same name as the header's brand (renamed from "Poppy Agent Tester" to "Poppy demo").
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (f) => fs.readFileSync(path.join(process.cwd(), f), "utf8");

describe("tab title", () => {
  it("matches the header's brand name", () => {
    const title = read("index.html").match(/<title>([^<]*)<\/title>/)?.[1];
    const brand = read("src/App.jsx").match(/brand:\s*\{[^}]*name:\s*"([^"]*)"/)?.[1];
    expect(brand).toBe("Poppy demo");
    expect(title).toBe(brand);
  });
});
