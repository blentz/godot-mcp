import { describe, it, expect } from "vitest";
import { summariseBuild } from "../../src/tools/build.js";

describe("summariseBuild", () => {
  it("reports failure with structured findings when the compiler errored", () => {
    const r = summariseBuild({
      stdout: `/game/N.cs(7,17): error CS0029: Cannot implicitly convert type 'string' to 'int' [/game/G.csproj]\n\nBuild FAILED.\n`,
      stderr: "", exitCode: 1, timedOut: false, durationMs: 900,
    }, "dotnet build /game/G.csproj");
    expect(r.ok).toBe(false);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ code: "CS0029", line: 7, column: 17 });
  });

  it("reports success with no findings on a clean build", () => {
    const r = summariseBuild({
      stdout: "Build succeeded.\n", stderr: "", exitCode: 0, timedOut: false, durationMs: 400,
    }, "dotnet build");
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
  });

  it("reports a timeout as failure and says so, rather than as an empty success", () => {
    const r = summariseBuild(
      { stdout: "", stderr: "", exitCode: null, timedOut: true, durationMs: 120000 }, "dotnet build"
    );
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/timed out/i);
  });

  it("does not report success merely because the exit code was 0 while errors were printed", () => {
    const r = summariseBuild({
      stdout: `/game/N.cs(1,1): error CS0103: The name 'X' does not exist [/game/G.csproj]\n`,
      stderr: "", exitCode: 0, timedOut: false, durationMs: 100,
    }, "dotnet build");
    expect(r.ok).toBe(false);
  });
});
