import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseSceneFile, serializeSceneFile } from "../../src/scene/model.js";

const DIR = path.join(import.meta.dirname, "../fixtures/scenes");
const files = fs.readdirSync(DIR);

describe("round-trip corpus", () => {
  it("has a non-trivial corpus", () => {
    expect(files.length).toBeGreaterThanOrEqual(11);
  });

  for (const name of files) {
    it(`re-serializes ${name} byte-identically`, () => {
      const original = fs.readFileSync(path.join(DIR, name), "utf8");
      expect(serializeSceneFile(parseSceneFile(original))).toBe(original);
    });
  }
});
