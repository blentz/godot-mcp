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
    }, "godot");
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("reports success on a clean run", () => {
    const r = summariseRun({
      stdout: "", stderr: "Godot Engine v4.7.stable.mono.official - https://godotengine.org\n",
      exitCode: 0, timedOut: false, durationMs: 2000,
    }, "godot");
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
  });

  it("reports failure on a non-zero exit even with no parseable findings", () => {
    const r = summariseRun({ stdout: "", stderr: "", exitCode: 1, timedOut: false, durationMs: 100 }, "godot");
    expect(r.ok).toBe(false);
  });

  it("surfaces a C# exception from a run", () => {
    const r = summariseRun({
      stdout: "", stderr: fx("csharp-runtime-exception.txt"), exitCode: 0, timedOut: false, durationMs: 500,
    }, "godot");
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
    }, "godot");
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
    expect(r.findings.some((f) => /no main scene/.test(f.message))).toBe(true);
  });

  it("reports a timeout as failure and says so, rather than as an empty success", () => {
    const r = summariseRun({ stdout: "", stderr: "", exitCode: null, timedOut: true, durationMs: 120000 }, "godot");
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(true);
  });

  it("keeps findings parsed from output produced before a timeout", () => {
    const r = summariseRun(
      {
        stdout: "",
        stderr: "ERROR: Failed to instantiate an autoload, script 'res://a.gd' does not inherit from 'Node'.\n   at: start (main/main.cpp:4535)\n",
        exitCode: null,
        timedOut: true,
        durationMs: 5000,
      },
      "godot --headless"
    );
    expect(r.timedOut).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
    expect(r.findings[0].message).toContain("Failed to instantiate an autoload");
  });

  it("still reports ok:false for a timeout that produced no parseable output", () => {
    const r = summariseRun(
      { stdout: "", stderr: "", exitCode: null, timedOut: true, durationMs: 5000 },
      "godot --headless"
    );
    expect(r).toMatchObject({ ok: false, timedOut: true });
    expect(r.findings).toEqual([]);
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

  // Measured against a real Godot binary: after stop_project SIGKILLed a background run,
  // get_debug_output returned running:false ok:true findings:0 — it reported a process the caller
  // had just killed as a successful run. The root cause was ProcessHandle carrying no terminal
  // status at all, so the verdict rested on findings alone.
  it("does not report a killed background run as a successful one", async () => {
    const { runProject, stopProject, getDebugOutput } = await freshRunModule();
    const binary = writeFakeGodot(root, "exec sleep 30");
    await runProject(root, { binary });
    await new Promise((r) => setTimeout(r, 300));
    stopProject();
    await new Promise((r) => setTimeout(r, 400));

    const debug = getDebugOutput();
    expect(debug.running).toBe(false);
    expect(debug.ok).toBe(false);
    expect(debug.exitCode).toBe(null);
    expect(debug.signal).toBe("SIGKILL");
    expect(debug.message).toMatch(/terminated by SIGKILL/);
  });

  it("reports a background run that exited cleanly on its own as a success", async () => {
    const { runProject, getDebugOutput } = await freshRunModule();
    const binary = writeFakeGodot(root, "exit 0");
    await runProject(root, { binary });
    await new Promise((r) => setTimeout(r, 400));

    const debug = getDebugOutput();
    expect(debug.running).toBe(false);
    expect(debug.exitCode).toBe(0);
    expect(debug.signal).toBe(null);
    expect(debug.ok).toBe(true);
  });

  it("reports a background run that exited non-zero as a failure", async () => {
    const { runProject, getDebugOutput } = await freshRunModule();
    const binary = writeFakeGodot(root, "exit 4");
    await runProject(root, { binary });
    await new Promise((r) => setTimeout(r, 400));

    const debug = getDebugOutput();
    expect(debug.exitCode).toBe(4);
    expect(debug.ok).toBe(false);
  });

  // A background game running for minutes emits megabytes; handing all of it back drops the lot
  // into the model's context.
  it("caps raw output at max_bytes, keeping the TAIL and saying it truncated", async () => {
    const { runProject, getDebugOutput, stopProject } = await freshRunModule();
    // 3000 lines of "xxxx", then a distinctive last line, then hold the process open.
    const binary = writeFakeGodot(root, 'for i in $(seq 1 3000); do echo xxxxxxxxxx; done; echo LAST_LINE_MARKER; exec sleep 30');
    await runProject(root, { binary });
    await new Promise((r) => setTimeout(r, 600));

    const capped = getDebugOutput({ maxBytes: 2048 });
    expect(capped.truncated).toBe(true);
    expect(Buffer.byteLength(capped.stdout, "utf8")).toBeLessThanOrEqual(2048);
    // The TAIL, not the head: what just happened is what matters when debugging.
    expect(capped.stdout).toContain("LAST_LINE_MARKER");
    expect(capped.message).toMatch(/truncated/i);

    const uncapped = getDebugOutput({ maxBytes: 10_000_000 });
    expect(uncapped.truncated).toBe(false);
    expect(uncapped.message).toBe(null);
    expect(Buffer.byteLength(uncapped.stdout, "utf8")).toBeGreaterThan(2048);

    stopProject();
  });

  it("parses findings from the COMPLETE output even when the returned transcript is truncated", async () => {
    const { runProject, getDebugOutput, stopProject } = await freshRunModule();
    // The error is printed FIRST and then buried under padding, so a parser fed only the tail
    // would miss it entirely.
    const binary = writeFakeGodot(
      root,
      'echo "ERROR: Failed to instantiate an autoload, script is not a tool script." 1>&2; for i in $(seq 1 3000); do echo xxxxxxxxxx 1>&2; done; exec sleep 30'
    );
    await runProject(root, { binary });
    await new Promise((r) => setTimeout(r, 600));

    const debug = getDebugOutput({ maxBytes: 1024 });
    expect(debug.truncated).toBe(true);
    expect(debug.stderr).not.toContain("Failed to instantiate an autoload");
    expect(debug.findings.some((f) => /Failed to instantiate an autoload/.test(f.message))).toBe(true);

    stopProject();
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
