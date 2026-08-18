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

describe("summariseTestRun timeout vs build failure", () => {
  // Before `timedOut`, the timeout branch returned {ok:false, ranTests:false, results:null,
  // buildFindings:[]} — byte-identical to "the build failed and nothing parsed". Five minutes of
  // waiting and a compile error are not the same fact and do not call for the same next action.
  it("marks a timeout as such, distinguishably from a build failure that parsed nothing", () => {
    const timedOut = summariseTestRun(
      { stdout: "", stderr: "", exitCode: null, timedOut: true, durationMs: 300000 }, "dotnet test"
    );
    const buildFailed = summariseTestRun(
      { stdout: "Build FAILED.\n", stderr: "", exitCode: 1, timedOut: false, durationMs: 900 }, "dotnet test"
    );
    expect(timedOut.timedOut).toBe(true);
    expect(buildFailed.timedOut).toBe(false);
    expect(timedOut).not.toEqual(buildFailed);
    expect(timedOut.ok).toBe(false);
    expect(buildFailed.ok).toBe(false);
  });

  it("keeps diagnostics printed before the timeout", () => {
    const r = summariseTestRun({
      stdout: `/game/N.cs(3,9): error CS0246: The type 'Foo' could not be found [/game/G.csproj]\n`,
      stderr: "", exitCode: null, timedOut: true, durationMs: 300000,
    }, "dotnet test");
    expect(r.timedOut).toBe(true);
    expect(r.buildFindings).toHaveLength(1);
  });

  it("marks a passing run as not timed out", () => {
    const r = summariseTestRun(
      { stdout: fx("dotnet-test-passed.txt"), stderr: "", exitCode: 0, timedOut: false, durationMs: 900 }, "dotnet test"
    );
    expect(r.timedOut).toBe(false);
  });

  // P22 again: nothing reaches stderr today, but a host-level failure would, and reading only
  // stdout would report it as an unexplained build failure with zero findings.
  it("reads MSBuild diagnostics that arrive on stderr", () => {
    const r = summariseTestRun({
      stdout: "", stderr: `/game/N.cs(1,1): error CS0103: The name 'X' does not exist [/game/G.csproj]\n`,
      exitCode: 1, timedOut: false, durationMs: 500,
    }, "dotnet test");
    expect(r.ranTests).toBe(false);
    expect(r.buildFindings).toHaveLength(1);
  });
});
