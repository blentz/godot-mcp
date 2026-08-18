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
    });
    expect(out.checked).toEqual(["res://a.gdshader", "res://b.gdshader"]);
    expect(out.ok).toBe(false);
    expect(out.findings[0]).toMatchObject({ file: "res://b.gdshader", line: 4 });
  });

  it("reports ok when a project has no shaders at all, and says so", () => {
    const out = summariseShaderCheck({
      stdout: "MCP_SHADER_TOTAL: 0\n", stderr: "", exitCode: 0, timedOut: false, durationMs: 200,
    });
    expect(out.ok).toBe(true);
    expect(out.checked).toEqual([]);
  });

  // Correlation trap: P17 says headless shader errors omit the file entirely
  // (`at: (null) (:3)`), so parseGodotOutput hands back `file: null` here — unlike the fixture
  // above, which used an explicit path and needed no correlation at all. Two shaders are
  // checked; only the SECOND fails. A naive "finding[0] maps to checked[0]" implementation
  // would misattribute the error to the FIRST (clean) shader. It must land on the second.
  it("attributes a headless (file-less) shader error to the shader that actually caused it, not the first one checked", () => {
    const out = summariseShaderCheck({
      stdout: "MCP_SHADER_CHECK: res://good.gdshader\nMCP_SHADER_CHECK: res://broken.gdshader\nMCP_SHADER_TOTAL: 2\n",
      stderr: "SHADER ERROR: Expected ',' or ')' after argument.\n          at: (null) (:4)\n",
      exitCode: 0, timedOut: false, durationMs: 500,
    });
    expect(out.ok).toBe(false);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ file: "res://broken.gdshader", line: 4 });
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

  it("reports a broken shader with a correlated file and line", async () => {
    const { checkShaders } = await import("../../src/tools/validate.js");
    const stdout = "MCP_SHADER_CHECK: res://ok.gdshader\nMCP_SHADER_CHECK: res://bad.gdshader\nMCP_SHADER_TOTAL: 2";
    const stderr = "SHADER ERROR: Expected \\',\\' or \\')\\' after argument.\n          at: (null) (:3)";
    const binary = writeFakeGodot(root, `echo "${stdout}"\necho "${stderr}" 1>&2\nexit 0`);
    const report = await checkShaders(root, { binary });
    expect(report.ok).toBe(false);
    expect(report.checked).toEqual(["res://ok.gdshader", "res://bad.gdshader"]);
    expect(report.findings[0]).toMatchObject({ file: "res://bad.gdshader", line: 3 });
  });
});
