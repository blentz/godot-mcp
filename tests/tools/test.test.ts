import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { summariseTestRun } from "../../src/tools/test.js";

const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, "../fixtures/output", n), "utf8");

describe("summariseTestRun", () => {
  it("reports a passing run", () => {
    const r = summariseTestRun(
      { stdout: fx("dotnet-test-passed.txt"), stderr: "", exitCode: 0, timedOut: false, durationMs: 900 }, "dotnet test"
    );
    expect(r).toMatchObject({ ok: true, ranTests: true });
    expect(r.results).toMatchObject({ passed: 46, failed: 0 });
  });

  it("reports failing tests with their locations", () => {
    const r = summariseTestRun(
      { stdout: fx("dotnet-test-failed.txt"), stderr: "", exitCode: 1, timedOut: false, durationMs: 900 }, "dotnet test"
    );
    expect(r).toMatchObject({ ok: false, ranTests: true });
    expect(r.results!.failures[0].line).toBe(17);
  });

  it("distinguishes a build failure from zero tests passing", () => {
    const r = summariseTestRun(
      { stdout: fx("msbuild-errors.txt"), stderr: "", exitCode: 1, timedOut: false, durationMs: 900 }, "dotnet test"
    );
    expect(r.ok).toBe(false);
    expect(r.ranTests).toBe(false);
    expect(r.results).toBe(null);
    expect(r.buildFindings).toHaveLength(2);
  });
});
