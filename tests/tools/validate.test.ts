import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { summariseShaderCheck, filterFindingsForFile } from "../../src/tools/validate.js";

describe("summariseShaderCheck", () => {
  it("reports the shaders it checked and the errors found", () => {
    const out = summariseShaderCheck({
      stdout: "MCP_SHADER_CHECK: res://a.gdshader\nMCP_SHADER_CHECK: res://b.gdshader\nMCP_SHADER_TOTAL: 2\n",
      stderr: `SHADER ERROR: Expected ',' or ')' after argument.\n          at: (null) (res://b.gdshader:4)\n`,
      exitCode: 0, timedOut: false, durationMs: 500,
    }, "godot -s check_shaders.gd");
    expect(out.checked).toEqual(["res://a.gdshader", "res://b.gdshader"]);
    expect(out.ok).toBe(false);
    expect(out.findings[0]).toMatchObject({ file: "res://b.gdshader", line: 4 });
  });

  it("reports ok when a project has no shaders at all, and says so", () => {
    const out = summariseShaderCheck({
      stdout: "MCP_SHADER_TOTAL: 0\n", stderr: "", exitCode: 0, timedOut: false, durationMs: 200,
    }, "godot -s check_shaders.gd");
    expect(out.ok).toBe(true);
    expect(out.checked).toEqual([]);
  });

  // Correlation trap, fix round 1: P17 says headless shader errors omit the file entirely
  // (`at: (null) (:3)`), so parseGodotOutput hands back `file: null` here — unlike the fixture
  // above, which used an explicit path and needed no correlation at all. The FIRST attempt at
  // this correlation put markers on stdout and errors on stderr and picked entries off the tail
  // of `checked` — which happened to satisfy a single-trailing-failure fixture, but real Godot
  // proved it wrong: "good shader then bad shader" attributed the error to the GOOD one. The
  // fix moved the marker onto the SAME stream (stderr) as the error, via printerr(), so ordering
  // within one string is real rather than reconstructed. This fixture interleaves markers and
  // errors within `stderr` the way the real helper script actually emits them — a clean shader's
  // marker with NO following error, then two broken shaders each with their own error
  // immediately after their own marker — and cannot pass under a cross-stream (stdout-marker)
  // scheme at all, since stdout carries no markers here.
  it("attributes each stderr-interleaved shader error to the marker that actually preceded it, not by position in `checked`", () => {
    const out = summariseShaderCheck({
      stdout: "",
      stderr: [
        "MCP_SHADER_CHECK: res://good.gdshader",
        "MCP_SHADER_CHECK: res://bad1.gdshader",
        "SHADER ERROR: Expected ',' or ')' after argument.",
        "          at: (null) (:4)",
        "MCP_SHADER_CHECK: res://bad2.gdshader",
        "SHADER ERROR: Unexpected token: identifier.",
        "          at: (null) (:7)",
        "",
      ].join("\n"),
      exitCode: 0, timedOut: false, durationMs: 500,
    }, "godot -s check_shaders.gd");
    expect(out.ok).toBe(false);
    expect(out.checked).toEqual(["res://good.gdshader", "res://bad1.gdshader", "res://bad2.gdshader"]);
    expect(out.findings).toHaveLength(2);
    expect(out.findings[0]).toMatchObject({ file: "res://bad1.gdshader", line: 4 });
    expect(out.findings[1]).toMatchObject({ file: "res://bad2.gdshader", line: 7 });
  });

  /**
   * The latent re-creation of the Task 7 bug. The previous shape built rawFindings from
   * stdout+stderr but attributions from stderr ONLY, then joined them on the running index of
   * shader findings — so one shader finding arriving on stdout consumed attributions[0] and shifted
   * every later attribution by one. It could not fire in practice only because Godot happens to
   * print SHADER ERROR: to stderr; a latent bug whose absence rests on a happenstance of the
   * engine is asleep, not fixed. This fixture puts a shader finding on stdout deliberately.
   */
  it("does not let a shader finding on stdout shift the stderr attributions by one", () => {
    const out = summariseShaderCheck({
      stdout: "SHADER ERROR: something from the other stream\n          at: (null) (:1)\n",
      stderr: [
        "MCP_SHADER_CHECK: res://good.gdshader",
        "MCP_SHADER_CHECK: res://bad1.gdshader",
        "SHADER ERROR: Expected ',' or ')' after argument.",
        "          at: (null) (:4)",
        "MCP_SHADER_CHECK: res://bad2.gdshader",
        "SHADER ERROR: Unexpected token: identifier.",
        "          at: (null) (:7)",
        "",
      ].join("\n"),
      exitCode: 0, timedOut: false, durationMs: 500,
    }, "godot -s check_shaders.gd");
    // The stdout finding belongs to no marker — cross-stream ordering carries no information — so
    // it stays unattributed rather than stealing bad1's marker.
    expect(out.findings[0]).toMatchObject({ file: null, line: 1 });
    // …and crucially, the two stderr findings keep their OWN markers.
    expect(out.findings[1]).toMatchObject({ file: "res://bad1.gdshader", line: 4 });
    expect(out.findings[2]).toMatchObject({ file: "res://bad2.gdshader", line: 7 });
  });

  it("keeps a non-shader stderr error unattributed even when markers are in flight", () => {
    const out = summariseShaderCheck({
      stdout: "",
      stderr: [
        "MCP_SHADER_CHECK: res://a.gdshader",
        "ERROR: Failed to instantiate an autoload, script is not a tool script.",
        "",
      ].join("\n"),
      exitCode: 0, timedOut: false, durationMs: 100,
    }, "godot -s check_shaders.gd");
    expect(out.ok).toBe(false);
    expect(out.findings[0]).toMatchObject({ source: "godot", file: null });
  });
});

describe("filterFindingsForFile", () => {
  it("keeps only findings for the requested script", () => {
    const findings = [
      { severity: "error", source: "msbuild", file: "/g/A.cs", line: 1, column: 1, code: "CS0103", message: "x" },
      { severity: "error", source: "msbuild", file: "/g/B.cs", line: 2, column: 1, code: "CS0029", message: "y" },
    ] as const;
    expect(filterFindingsForFile([...findings], "/g/B.cs")).toHaveLength(1);
  });
});

/**
 * Integration tests against a fake "godot" binary, mirroring tests/tools/run.test.ts: a shell
 * script that answers --version like a real build and, for --check-only or --script runs,
 * inspects its received args to decide behaviour. This exercises validateScript's and
 * checkShaders' real process wiring (args, exit-code fast path, stream parsing) without
 * requiring a real Godot install.
 */
function writeFakeGodot(dir: string, body: string): string {
  const p = path.join(dir, "fake-godot.sh");
  fs.writeFileSync(
    p,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "4.7.0.stable"
  exit 0
fi
${body}
`
  );
  fs.chmodSync(p, 0o755);
  return p;
}

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-validate-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("validateScript", () => {
  it("reports ok for a GDScript file that check-only accepts (exit 0)", async () => {
    const { validateScript } = await import("../../src/tools/validate.js");
    fs.writeFileSync(path.join(root, "good.gd"), "extends Node\n");
    const binary = writeFakeGodot(root, "exit 0");
    const report = await validateScript(root, "res://good.gd", { binary });
    expect(report.ok).toBe(true);
    expect(report.findings).toEqual([]);
  });

  it("reports failure with a parsed location for a GDScript parse error (exit 1)", async () => {
    const { validateScript } = await import("../../src/tools/validate.js");
    fs.writeFileSync(path.join(root, "broken.gd"), "func broke(:\n");
    const stderr =
      "SCRIPT ERROR: Parse Error: Expected expression as the function argument.\n" +
      "          at: GDScript::reload (res://broken.gd:4)\n";
    const binary = writeFakeGodot(root, `echo '${stderr}' 1>&2\nexit 1`);
    const report = await validateScript(root, "res://broken.gd", { binary });
    expect(report.ok).toBe(false);
    expect(report.findings[0]).toMatchObject({ file: "res://broken.gd", line: 4 });
  });

  it("passes --check-only -s <res path> under --headless --path", async () => {
    const { validateScript } = await import("../../src/tools/validate.js");
    fs.writeFileSync(path.join(root, "good.gd"), "extends Node\n");
    const binary = writeFakeGodot(
      root,
      'echo "$*" | grep -q -- --headless && echo "$*" | grep -q -- "--check-only" && echo "$*" | grep -q -- "-s res://good.gd" && exit 0 || exit 9'
    );
    const report = await validateScript(root, "res://good.gd", { binary });
    expect(report.ok).toBe(true);
  });

  it("rejects a script path that escapes the project", async () => {
    const { validateScript } = await import("../../src/tools/validate.js");
    const binary = writeFakeGodot(root, "exit 0");
    await expect(validateScript(root, "../outside.gd", { binary })).rejects.toMatchObject({
      code: "PATH_OUTSIDE_PROJECT",
    });
  });
});

describe("checkShaders", () => {
  it("reports zero checked as success on a project with no shaders", async () => {
    const { checkShaders } = await import("../../src/tools/validate.js");
    const binary = writeFakeGodot(root, 'echo "MCP_SHADER_TOTAL: 0"\nexit 0');
    const report = await checkShaders(root, { binary });
    expect(report.ok).toBe(true);
    expect(report.checked).toEqual([]);
  });

  it("invokes the runtime helper via --script under --headless --path", async () => {
    const { checkShaders } = await import("../../src/tools/validate.js");
    const binary = writeFakeGodot(
      root,
      'echo "$*" | grep -q -- --headless && echo "$*" | grep -q -- "--script" && echo "$*" | grep -q -- "check_shaders.gd" && echo "MCP_SHADER_TOTAL: 0" && exit 0 || exit 9'
    );
    const report = await checkShaders(root, { binary });
    expect(report.ok).toBe(true);
  });

  it("reports a broken shader with a correlated file and line, marker and error both on stderr", async () => {
    const { checkShaders } = await import("../../src/tools/validate.js");
    // Mirrors the real helper script's actual output shape post-fix-round-1: MCP_SHADER_CHECK
    // now prints via printerr(), so both the marker and the error it precedes land on stderr,
    // in that order, in the same stream.
    const stderrScript =
      "MCP_SHADER_CHECK: res://ok.gdshader\n" +
      "MCP_SHADER_CHECK: res://bad.gdshader\n" +
      "SHADER ERROR: Expected \\',\\' or \\')\\' after argument.\n" +
      "          at: (null) (:3)";
    const binary = writeFakeGodot(root, `printf '%b' "${stderrScript}" 1>&2\nexit 0`);
    const report = await checkShaders(root, { binary });
    expect(report.ok).toBe(false);
    expect(report.checked).toEqual(["res://ok.gdshader", "res://bad.gdshader"]);
    expect(report.findings[0]).toMatchObject({ file: "res://bad.gdshader", line: 3 });
  });

  it("attributes two broken shaders each to their own file, good-then-bad-then-bad", async () => {
    const { checkShaders } = await import("../../src/tools/validate.js");
    const stderrScript =
      "MCP_SHADER_CHECK: res://good.gdshader\n" +
      "MCP_SHADER_CHECK: res://bad1.gdshader\n" +
      "SHADER ERROR: Expected token.\n" +
      "          at: (null) (:5)\n" +
      "MCP_SHADER_CHECK: res://bad2.gdshader\n" +
      "SHADER ERROR: Unexpected identifier.\n" +
      "          at: (null) (:9)";
    const binary = writeFakeGodot(root, `printf '%b' "${stderrScript}" 1>&2\nexit 0`);
    const report = await checkShaders(root, { binary });
    expect(report.ok).toBe(false);
    expect(report.findings).toHaveLength(2);
    expect(report.findings[0]).toMatchObject({ file: "res://bad1.gdshader", line: 5 });
    expect(report.findings[1]).toMatchObject({ file: "res://bad2.gdshader", line: 9 });
  });
});
