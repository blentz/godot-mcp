import { describe, it, expect } from "vitest";
import { renderDiff } from "../../src/core/diff.js";

describe("renderDiff", () => {
  it("shows changed lines with the res path as the label", () => {
    const out = renderDiff("res://ui/HUD.tscn", "a\nb\n", "a\nc\n");
    expect(out).toContain("res://ui/HUD.tscn");
    expect(out).toContain("-b");
    expect(out).toContain("+c");
  });

  it("returns an empty string when nothing changed", () => {
    expect(renderDiff("res://x.tscn", "same\n", "same\n")).toBe("");
  });
});
