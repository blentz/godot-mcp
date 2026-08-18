import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { summariseRun } from "../../src/tools/run.js";

const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, "../fixtures/output", n), "utf8");

describe("summariseRun", () => {
  it("reports FAILURE when scripts failed to instantiate, even though Godot exited 0", () => {
    const r = summariseRun({
      stdout: "", stderr: fx("godot-autoload-failure.txt"), exitCode: 0, timedOut: false, durationMs: 2000,
    });
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("reports success on a clean run", () => {
    const r = summariseRun({
      stdout: "", stderr: "Godot Engine v4.7.stable.mono.official - https://godotengine.org\n",
      exitCode: 0, timedOut: false, durationMs: 2000,
    });
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
  });

  it("reports failure on a non-zero exit even with no parseable findings", () => {
    const r = summariseRun({ stdout: "", stderr: "", exitCode: 1, timedOut: false, durationMs: 100 });
    expect(r.ok).toBe(false);
  });

  it("surfaces a C# exception from a run", () => {
    const r = summariseRun({
      stdout: "", stderr: fx("csharp-runtime-exception.txt"), exitCode: 0, timedOut: false, durationMs: 500,
    });
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => f.source === "csharp" && f.line === 16)).toBe(true);
  });

  // P16 trap: Godot prints "Error: Can't run project: no main scene defined in the project." to
  // STDOUT, not stderr (docs/capability-matrix.md P16). An implementation that only parses
  // result.stderr passes every test above (all of which route their fixture through `stderr:`
  // alone) yet still reports this run as clean, because it never looks at stdout. This test uses
  // `stdout:` with `stderr` empty specifically to make that omission fail loudly.
  it("reports failure with findings when the only error is on stdout, not stderr (P16)", () => {
    const r = summariseRun({
      stdout: fx("godot-cannot-run.txt"), stderr: "", exitCode: 1, timedOut: false, durationMs: 150,
    });
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
    expect(r.findings.some((f) => /no main scene/.test(f.message))).toBe(true);
  });

  it("reports a timeout as failure and says so, rather than as an empty success", () => {
    const r = summariseRun({ stdout: "", stderr: "", exitCode: null, timedOut: true, durationMs: 120000 });
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(true);
  });
});

/**
 * Integration tests against a fake "godot" binary — a shell script that answers --version like a
 * real Godot build and, for a run, echoes the args it received (so tests can assert --headless
 * presence/absence) plus controlled stdout/stderr, then either exits immediately or sleeps until
 * killed. This exercises the module-level single-slot registry (run/stop/debug-output) without
 * requiring a real Godot install.
 *
 * Each test resets the module registry via vi.resetModules() + a fresh dynamic import, so tests
 * are independent of execution order rather than relying on a shared module-level singleton.
 */
async function freshRunModule() {
  vi.resetModules();
  return import("../../src/tools/run.js");
}

function writeFakeGodot(dir: string, body: string): string {
  const p = path.join(dir, "fake-godot.sh");
  fs.writeFileSync(
    p,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "4.7.0.stable"
  exit 0
fi
echo "ARGS:$*"
${body}
`
  );
  fs.chmodSync(p, 0o755);
  return p;
}

let root: string;
let originalDisplay: string | undefined;
let originalWayland: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-run-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  originalDisplay = process.env.DISPLAY;
  originalWayland = process.env.WAYLAND_DISPLAY;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  if (originalDisplay === undefined) delete process.env.DISPLAY;
  else process.env.DISPLAY = originalDisplay;
  if (originalWayland === undefined) delete process.env.WAYLAND_DISPLAY;
  else process.env.WAYLAND_DISPLAY = originalWayland;
});

describe("runProject / stopProject / getDebugOutput", () => {
  it("stopProject on nothing running returns an honest result, not an error", async () => {
    const { stopProject } = await freshRunModule();
    const r = stopProject();
    expect(r.stopped).toBe(false);
    expect(r.pid).toBe(null);
  });

  it("getDebugOutput before anything has run reports nothing running, no error", async () => {
    const { getDebugOutput } = await freshRunModule();
    const r = getDebugOutput();
    expect(r.running).toBe(false);
    expect(r.findings).toEqual([]);
  });

  it("with frames set, runs to completion via runProcess and returns a RunReport", async () => {
    const { runProject } = await freshRunModule();
    const binary = writeFakeGodot(root, "exit 0");
    const outcome = await runProject(root, { frames: 30, binary });
    expect(outcome.mode).toBe("completed");
    if (outcome.mode !== "completed") throw new Error("unreachable");
    expect(outcome.report.ok).toBe(true);
  });

  it("maps frames to --quit-after and stays headless by default", async () => {
    const { runProject } = await freshRunModule();
    // The fake binary itself asserts on its received args: exits 0 only if both --headless and
    // --quit-after 30 are present, exits 9 otherwise. A wrong arg mapping surfaces as exitCode 9.
    const binary = writeFakeGodot(
      root,
      'echo "$*" | grep -q -- --headless && echo "$*" | grep -q -- "--quit-after 30" && exit 0 || exit 9'
    );
    const outcome = await runProject(root, { frames: 30, binary });
    if (outcome.mode !== "completed") throw new Error("unreachable");
    expect(outcome.report.exitCode).toBe(0);
  });

  it("windowed:true drops --headless from the args", async () => {
    const { runProject } = await freshRunModule();
    // Exits 0 only if --headless is ABSENT from the received args; exits 9 otherwise.
    const binary = writeFakeGodot(
      root,
      'echo "$*" | grep -q -- --headless && exit 9 || exit 0'
    );
    const outcome = await runProject(root, { frames: 5, windowed: true, binary });
    if (outcome.mode !== "completed") throw new Error("unreachable");
    expect(outcome.report.exitCode).toBe(0);
  });

  it("without frames, starts a background process and returns its pid", async () => {
    const { runProject, stopProject } = await freshRunModule();
    const binary = writeFakeGodot(root, "exec sleep 30");
    const outcome = await runProject(root, { binary });
    expect(outcome.mode).toBe("background");
    if (outcome.mode !== "background") throw new Error("unreachable");
    expect(typeof outcome.pid === "number" || outcome.pid === null).toBe(true);
    stopProject();
  });

  it("get_debug_output reports findings from a running background process", async () => {
    const { runProject, getDebugOutput, stopProject } = await freshRunModule();
    const binary = writeFakeGodot(
      root,
      `echo "ERROR: Failed to instantiate an autoload, script res://X.cs does not inherit from Node." 1>&2\nexec sleep 30`
    );
    await runProject(root, { binary });
    await new Promise((r) => setTimeout(r, 400));
    const debug = getDebugOutput();
    expect(debug.running).toBe(true);
    expect(debug.findings.length).toBeGreaterThan(0);
    stopProject();
  });

  it("a second run_project while one is running fails with ALREADY_EXISTS naming the pid", async () => {
    const { runProject, stopProject } = await freshRunModule();
    const binary = writeFakeGodot(root, "exec sleep 30");
    const first = await runProject(root, { binary });
    if (first.mode !== "background") throw new Error("unreachable");

    await expect(runProject(root, { binary })).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
    try {
      await runProject(root, { binary });
    } catch (e) {
      expect(String((e as Error).message)).toContain(String(first.pid));
    }
    stopProject();
  });

  it("stopProject stops a running background process", async () => {
    const { runProject, stopProject, getDebugOutput } = await freshRunModule();
    const binary = writeFakeGodot(root, "exec sleep 30");
    await runProject(root, { binary });
    await new Promise((r) => setTimeout(r, 300));
    const stopped = stopProject();
    expect(stopped.stopped).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect(getDebugOutput().running).toBe(false);
  });

  it("windowed run fails with DISPLAY_REQUIRED when no display is available", async () => {
    delete process.env.DISPLAY;
    delete process.env.WAYLAND_DISPLAY;
    const { runProject } = await freshRunModule();
    const binary = writeFakeGodot(root, "exit 0");
    await expect(runProject(root, { frames: 10, windowed: true, binary })).rejects.toMatchObject({
      code: "DISPLAY_REQUIRED",
    });
  });
});
