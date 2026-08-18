// tests/cli/parse.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  parseGodotOutput,
  parseBothStreams,
  parseMsbuildDiagnostics,
  parseDotnetTestOutput,
} from "../../src/cli/parse.js";

const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, "../fixtures/output", n), "utf8");

describe("parseGodotOutput", () => {
  it("extracts a GDScript parse error with its file and line", () => {
    const [f] = parseGodotOutput(fx("gdscript-parse-error.txt"));
    expect(f).toMatchObject({
      severity: "error",
      source: "gdscript",
      file: "res://broken.gd",
      line: 4,
    });
    expect(f.message).toContain("Expected expression as the function argument");
  });

  it("extracts a shader error with its file and line", () => {
    const findings = parseGodotOutput(fx("shader-error.txt"));
    const shader = findings.find((f) => f.source === "shader")!;
    expect(shader).toMatchObject({ file: "res://bad.gdshader", line: 4 });
    expect(shader.message).toContain("Expected ',' or ')' after argument");
  });

  it("extracts a C# exception with the throwing frame's file and line", () => {
    const findings = parseGodotOutput(fx("csharp-runtime-exception.txt"));
    const cs = findings.find((f) => f.source === "csharp")!;
    expect(cs.message).toContain("System.InvalidOperationException: probe-boom");
    expect(cs.file).toBe("/home/u/game/nodes/ProbeThrow.cs");
    expect(cs.line).toBe(16);
  });

  it("attributes the FIRST user frame, not a Godot-internal one", () => {
    const cs = parseGodotOutput(fx("csharp-runtime-exception.txt")).find((f) => f.source === "csharp")!;
    expect(cs.file).not.toContain("/root/godot/modules");
  });

  it("extracts engine errors that carry no file at all", () => {
    const findings = parseGodotOutput(fx("godot-autoload-failure.txt"));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({ severity: "error", source: "godot", file: null, line: null });
    expect(findings[0].message).toContain("Failed to instantiate an autoload");
  });

  it("returns no findings for clean output", () => {
    expect(parseGodotOutput("Godot Engine v4.7.stable.mono.official - https://godotengine.org\n")).toEqual([]);
  });

  it("keeps the line number for a headless shader error even though the file portion is empty", () => {
    const findings = parseGodotOutput(fx("shader-error-headless.txt"));
    const shader = findings.find((f) => f.source === "shader")!;
    expect(shader).toMatchObject({ file: null, line: 3 });
    expect(shader.message).toContain("Expected ',' or ')' after argument");
  });

  it("recognises the 'Error:' (no ERROR: prefix, no at: continuation) format", () => {
    const findings = parseGodotOutput(fx("godot-cannot-run.txt"));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: "error", source: "godot", file: null, line: null });
    expect(findings[0].message).toContain("Can't run project: no main scene defined in the project");
  });
});

describe("fixture regression guard", () => {
  const fixtureDir = path.join(import.meta.dirname, "../fixtures/output");
  const names = fs.readdirSync(fixtureDir).filter((n) => /error|fail/i.test(n));

  it("covers at least the fixtures this guard depends on", () => {
    expect(names.length).toBeGreaterThan(0);
  });

  for (const name of names) {
    it(`"${name}" — a failure fixture must parse to at least one finding`, () => {
      const text = fx(name);
      if (name.startsWith("msbuild-")) {
        expect(parseMsbuildDiagnostics(text).length).toBeGreaterThan(0);
      } else if (name.startsWith("dotnet-test-")) {
        const r = parseDotnetTestOutput(text);
        expect(r).not.toBeNull();
        expect(r!.failures.length).toBeGreaterThan(0);
      } else {
        expect(parseGodotOutput(text).length).toBeGreaterThan(0);
      }
    });
  }
});

describe("parseMsbuildDiagnostics", () => {
  it("extracts every diagnostic with file, line, column and code", () => {
    const findings = parseMsbuildDiagnostics(fx("msbuild-errors.txt"));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({
      severity: "error",
      source: "msbuild",
      file: "/home/u/game/nodes/ProbeThrow.cs",
      line: 7,
      column: 17,
      code: "CS0029",
    });
    expect(findings[1].code).toBe("CS0103");
  });

  it("does not double-count the repeated summary block", () => {
    const doubled = fx("msbuild-errors.txt") + "\n" + fx("msbuild-errors.txt");
    expect(parseMsbuildDiagnostics(doubled)).toHaveLength(2);
  });

  it("returns nothing for a clean build", () => {
    expect(parseMsbuildDiagnostics("  Determining projects to restore...\nBuild succeeded.\n")).toEqual([]);
  });
});

describe("parseDotnetTestOutput", () => {
  it("reads counts from a passing run", () => {
    expect(parseDotnetTestOutput(fx("dotnet-test-passed.txt"))).toMatchObject({
      passed: 46, failed: 0, skipped: 0, total: 46, durationMs: 652,
    });
  });

  it("reads counts and per-test detail from a failing run", () => {
    const r = parseDotnetTestOutput(fx("dotnet-test-failed.txt"))!;
    expect(r).toMatchObject({ passed: 45, failed: 1, total: 46 });
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatchObject({
      test: "MapGenTests.Always_solvable_across_shapes_levels_seeds",
      file: "/home/u/game/tests/MapGenTests.cs",
      line: 17,
    });
    expect(r.failures[0].message).toContain("Rectangle L1 seed 1 unsolvable");
  });

  it("returns null when the run never reached testing", () => {
    expect(parseDotnetTestOutput(fx("msbuild-errors.txt"))).toBe(null);
  });
});

describe("parseGodotOutput warnings", () => {
  // `Finding.severity: "warning"` was unreachable from Godot output entirely — every WARNING line
  // the engine printed was silently dropped. This is the real 4.7 shape, captured from
  // `push_warning("…")` in a `_ready()`: headline on stderr, then an `at:` pointing into Godot's
  // OWN C++ sources, which (like every engine-source `at:`) must not become the finding's file.
  const REAL_WARNING = [
    "WARNING: a deprecated thing was used",
    "     at: push_warning (core/variant/variant_utility.cpp:1033)",
    "     GDScript backtrace (most recent call first):",
    "         [0] _ready (res://w.gd:4)",
    "",
  ].join("\n");

  it("parses a Godot WARNING line as a warning finding", () => {
    const findings = parseGodotOutput(REAL_WARNING);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: "warning",
      source: "godot",
      message: "a deprecated thing was used",
      file: null,
    });
  });

  it("keeps a res:// location on a warning that carries one", () => {
    const [f] = parseGodotOutput("SCRIPT WARNING: unused variable\n   at: (res://w.gd:12)\n");
    expect(f).toMatchObject({ severity: "warning", source: "gdscript", file: "res://w.gd", line: 12 });
  });

  it("does not let a warning turn a run into a failure", () => {
    const findings = parseGodotOutput(REAL_WARNING);
    expect(findings.some((f) => f.severity === "error")).toBe(false);
  });

  it("still parses errors as errors alongside warnings", () => {
    const findings = parseGodotOutput("WARNING: careful\nERROR: broken\n");
    expect(findings.map((f) => f.severity)).toEqual(["warning", "error"]);
  });
});

describe("parseBothStreams", () => {
  // P16, as a function rather than a convention: the idiom was copy-pasted at five call sites, and
  // any tool that reads one stream reports a project that never started as a clean run.
  it("merges findings from stdout and stderr, stdout first", () => {
    const findings = parseBothStreams({
      stdout: "Error: Can't run project: no main scene defined in the project.\n",
      stderr: "ERROR: Failed to instantiate an autoload, script is not a tool script.\n",
    });
    expect(findings.map((f) => f.message)).toEqual([
      "Can't run project: no main scene defined in the project.",
      "Failed to instantiate an autoload, script is not a tool script.",
    ]);
  });

  it("returns nothing for two clean streams", () => {
    expect(parseBothStreams({ stdout: "Godot Engine v4.7.stable\n", stderr: "" })).toEqual([]);
  });
});
