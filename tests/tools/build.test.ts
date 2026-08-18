import { describe, it, expect } from "vitest";
import { summariseBuild, summariseArtifactBuild } from "../../src/tools/build.js";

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

  // runProcess faithfully returns whatever arrived before the kill, so discarding it threw away
  // the only explanation the caller was ever going to get for a build cut short.
  it("keeps the diagnostics printed before a timeout instead of discarding them", () => {
    const r = summariseBuild({
      stdout: `/game/N.cs(3,9): error CS0246: The type 'Foo' could not be found [/game/G.csproj]\n`,
      stderr: "", exitCode: null, timedOut: true, durationMs: 120000,
    }, "dotnet build");
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(true);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ code: "CS0246" });
  });

  // P22: measured on .NET 10.0.110, `dotnet build` writes compile diagnostics to stdout and
  // nothing to stderr — but host-level failures (MSB1009, a missing SDK) do go to stderr, and
  // reading one stream because it carried everything in testing is the assumption P16 punished.
  it("parses MSBuild diagnostics from stderr as well as stdout", () => {
    const r = summariseBuild({
      stdout: "", stderr: `/game/N.cs(9,2): error CS1002: ; expected [/game/G.csproj]\n`,
      exitCode: 1, timedOut: false, durationMs: 300,
    }, "dotnet build");
    expect(r.ok).toBe(false);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ code: "CS1002" });
  });

  it("does not report success merely because the exit code was 0 while errors were printed", () => {
    const r = summariseBuild({
      stdout: `/game/N.cs(1,1): error CS0103: The name 'X' does not exist [/game/G.csproj]\n`,
      stderr: "", exitCode: 0, timedOut: false, durationMs: 100,
    }, "dotnet build");
    expect(r.ok).toBe(false);
  });
});

/**
 * `godot --build-solutions` is not an MSBuild run. It is the editor invoking its own build
 * callback, and what it prints on failure is Godot engine output on STDERR — the fixtures below
 * are the literal lines a real 4.7 mono binary emitted for a project with a deliberate CS0029.
 * Routed through summariseBuild (MSBuild form, stdout only) `findings` was structurally always
 * empty and `ok` collapsed to `exitCode === 0`.
 */
describe("summariseArtifactBuild", () => {
  const REAL_FAILURE_STDERR = [
    "ERROR: An EditorPlugin build callback failed.",
    "   at: call_build (editor/editor_node.cpp:7679)",
    "ERROR: Command line option --build-solutions was passed, but the build callback failed. Aborting.",
    "   at: iteration (main/main.cpp:5187)",
    "",
  ].join("\n");

  it("reports the engine-level failure Godot prints to stderr", () => {
    const r = summariseArtifactBuild(
      { stdout: "[   0% ] dotnet_build_project | Building project\n", stderr: REAL_FAILURE_STDERR,
        exitCode: 1, timedOut: false, durationMs: 3458 },
      "godot --headless --build-solutions --quit"
    );
    expect(r.ok).toBe(false);
    expect(r.findings).toHaveLength(2);
    expect(r.findings[0].message).toMatch(/EditorPlugin build callback failed/);
    expect(r.findings[1].message).toMatch(/build callback failed. Aborting/);
  });

  it("reports success with no findings when the artifact build is clean", () => {
    const r = summariseArtifactBuild(
      { stdout: "[ DONE ] dotnet_build_project\n", stderr: "", exitCode: 0, timedOut: false, durationMs: 3354 },
      "godot --headless --build-solutions --quit"
    );
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
  });

  it("does not report success merely because the exit code was 0 while errors were printed", () => {
    const r = summariseArtifactBuild(
      { stdout: "", stderr: REAL_FAILURE_STDERR, exitCode: 0, timedOut: false, durationMs: 100 },
      "godot --headless --build-solutions --quit"
    );
    expect(r.ok).toBe(false);
  });

  it("reports a timeout as failure, keeping anything already printed", () => {
    const r = summariseArtifactBuild(
      { stdout: "", stderr: REAL_FAILURE_STDERR, exitCode: null, timedOut: true, durationMs: 300000 },
      "godot --headless --build-solutions --quit"
    );
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(true);
    expect(r.findings).toHaveLength(2);
  });
});
