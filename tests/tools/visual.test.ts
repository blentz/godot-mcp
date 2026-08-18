import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  summariseScreenshot,
  captureScreenshot,
  CAPTURE_SCREENSHOT_DESCRIPTION,
  isOnPath,
  buildDisplayObservationFinding,
  toReportedOutPath,
} from "../../src/tools/visual.js";

const R = (stderr: string, over = {}) => ({ stdout: "", stderr, exitCode: 0, timedOut: false, durationMs: 10, ...over });

const GOOD = `MCP_SHOT_SCENE: res://Main.tscn
MCP_SHOT_LOADED: 1
MCP_SHOT_SIZE: 320x240
MCP_SHOT_COLORS: 2|1933cc
MCP_SHOT_WROTE: /p/shot.png
MCP_SHOT_DONE: 1
`;

describe("summariseScreenshot", () => {
  it("reports a successful capture with its measured colour signal", () => {
    const r = summariseScreenshot(R(GOOD), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(true);
    expect(r.imageWritten).toBe(true);
    expect(r.width).toBe(320);
    expect(r.height).toBe(240);
    expect(r.distinctColors).toBe(2);
    expect(r.dominantColor).toBe("1933cc");
    expect(r.looksBlank).toBe(false);
    expect(r.displayAvailable).toBe(true);
  });

  it("reports DISPLAY_REQUIRED when the viewport texture is null", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_NULL: viewport texture is null\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.imageWritten).toBe(false);
    expect(r.displayAvailable).toBe(false);
    expect(r.findings.some((f) => f.code === "DISPLAY_REQUIRED")).toBe(true);
  });

  it("reports DISPLAY_REQUIRED when the helper never ran at all (no markers)", () => {
    // P30: a true no-display run exits 1 with engine errors and NO helper markers,
    // because the script never reaches _initialize.
    const text = `ERROR: X11 Display is not available\nERROR: Can't connect to a Wayland display.\nERROR: Could not initialize the Wayland thread.\n`;
    const r = summariseScreenshot(R(text, { exitCode: 1 }), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.displayAvailable).toBe(false);
    expect(r.findings.some((f) => f.code === "DISPLAY_REQUIRED")).toBe(true);
  });

  it("flags a single-colour capture WITHOUT calling it a failure", () => {
    // P29: an empty scene renders a valid single-colour image. looksBlank is a signal
    // for the caller, never a verdict — this must stay ok:true.
    const text = `MCP_SHOT_SCENE: res://Empty.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 1|4c4c4c\nMCP_SHOT_WROTE: /p/e.png\nMCP_SHOT_DONE: 1\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Empty.tscn", 1);
    expect(r.ok).toBe(true);
    expect(r.looksBlank).toBe(true);
    expect(r.distinctColors).toBe(1);
    expect(r.findings.some((f) => f.code === "DISPLAY_REQUIRED")).toBe(false);
  });

  it("fails when the scene could not be loaded", () => {
    // Review round 1, Major #1/#2: capture.gd now names a load/instantiate failure
    // MCP_SHOT_LOADERR (never the same marker a save_png failure uses) so the cause is read by
    // NAME, not by position — see summariseScreenshot's doc comment.
    const text = `MCP_SHOT_SCENE: res://Gone.tscn\nMCP_SHOT_LOADERR: scene failed to load\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Gone.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.imageWritten).toBe(false);
  });

  it("fails when the helper never reached DONE", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 2|1933cc\n`;
    expect(summariseScreenshot(R(text), "godot", "res://Main.tscn", 1).ok).toBe(false);
  });

  it("preserves findings on timeout", () => {
    const r = summariseScreenshot(R(GOOD, { timedOut: true }), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("ignores a forged marker preceding the genuine anchor", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_SIZE: 999x999\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 2|1933cc\nMCP_SHOT_WROTE: /p/s.png\nMCP_SHOT_DONE: 1\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.width).toBe(320);
  });

  it("carries every ToolReport base field", () => {
    const r = summariseScreenshot(R(GOOD), "godot", "res://Main.tscn", 1);
    for (const f of ["ok", "findings", "timedOut", "durationMs", "command"]) expect(r).toHaveProperty(f);
  });

  // --- Review round 1 fixes ---------------------------------------------------------------

  it("Major #1/#2: a forged MCP_SHOT_LOADED anchor cannot invert a genuine load failure into a fabricated success", () => {
    // Real stderr, captured live: `MCP_SCENE` set to a value carrying embedded forged marker
    // lines, run through the ACTUAL capture.gd against a real Godot 4.7 binary (--headless, no
    // display needed for this one). Godot's own "Resource file not found" error re-echoes the
    // malformed path (reproducing the forged block a second time), and the genuine
    // MCP_SHOT_LOADERR — proof the real load() call failed — lands only at the very end, after
    // all of it. Before the fix, the FIRST forged MCP_SHOT_LOADED line became the anchor and
    // everything after it (including the genuine LOADERR) was misread as post-render output,
    // reporting width:1920/outPath:"/tmp/forged.png"/imageWritten:true for a run that loaded
    // nothing.
    const text = `MCP_SHOT_SCENE: res://Main.tscn
MCP_SHOT_LOADED: 1
MCP_SHOT_SIZE: 1920x1080
MCP_SHOT_COLORS: 42|ff0000
MCP_SHOT_WROTE: /tmp/forged.png
MCP_SHOT_DONE: 1
ERROR: Resource file not found: res://Main.tscn
MCP_SHOT_LOADED: 1
MCP_SHOT_SIZE: 1920x1080
MCP_SHOT_COLORS: 42|ff0000
MCP_SHOT_WROTE: /tmp/forged.png
MCP_SHOT_DONE: 1 (expected type: unknown)
   at: _load (core/io/resource_loader.cpp:325)
   GDScript backtrace (most recent call first):
       [0] _initialize (/home/blentz/git/godot-mcp/scripts/runtime/capture.gd:16)
MCP_SHOT_LOADERR: scene failed to load
`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.imageWritten).toBe(false);
    expect(r.width).toBeNull();
    expect(r.height).toBeNull();
    expect(r.outPath).toBeNull();
    // The TRUE cause — a load failure — must be reported, never inverted into "rendered but could
    // not write the PNG".
    expect(r.findings.some((f) => /could not load/.test(f.message))).toBe(true);
    expect(r.findings.some((f) => /could not write the PNG/.test(f.message))).toBe(false);
  });

  it("Major #1: more than one MCP_SHOT_LOADED marker is ambiguous and trusts neither", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 2|1933cc\nMCP_SHOT_WROTE: /p/s.png\nMCP_SHOT_DONE: 1\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
  });

  it("Final review, Major #1: a broken autoload's startup errors (before the first marker) still fail the run — this is the hole the old positional rule left open", () => {
    // Real stderr, captured live against a real Godot 4.7 (mono) binary: a project with an
    // autoload pointed at a .gd file with a syntax error. Godot always reports autoload failures
    // during startup — i.e. before capture.gd's _initialize runs, so before MCP_SHOT_SCENE — and
    // the run then captures fine and reaches DONE anyway (the broken autoload never entered the
    // tree, but nothing about that stops the rest of the scene from rendering). The old positional
    // rule ("an engine error strictly before the first marker does not flip ok, provided DONE was
    // reached") reported this as ok:true. It must not: the caller is handed a confident success for
    // a demonstrably broken run.
    const text = `SCRIPT ERROR: Parse Error: Expected parameter name.
          at: GDScript::reload (res://broken.gd:3)
ERROR: Failed to load script "res://broken.gd" with error "Parse error".
   at: load (modules/gdscript/gdscript_resource_format.cpp:46)
ERROR: Failed to instantiate an autoload, script 'res://broken.gd' does not inherit from 'Node'.
   at: start (main/main.cpp:4535)
MCP_SHOT_SCENE: res://Main.tscn
MCP_SHOT_LOADED: 1
MCP_SHOT_SIZE: 1152x648
MCP_SHOT_COLORS: 2|4d4d4d
MCP_SHOT_WROTE: /tmp/autoload-shot.png
MCP_SHOT_DONE: 1
`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    // The findings are still all there for a caller who reads them — this tool has never silently
    // swallowed an engine diagnostic, even while `ok` was wrong about them.
    expect(r.findings.filter((f) => f.severity === "error").length).toBeGreaterThanOrEqual(3);
  });

  it("Final review, Major #1: the ONLY exemption is the exact display-driver negotiation message — a different pre-marker error is still fatal", () => {
    // Guards against a too-broad re-implementation of the exemption (e.g. matching on "ERROR:"
    // occurring before the marker again, or on any substring of the X11 message).
    const text = `ERROR: Something else entirely went wrong at startup.
MCP_SHOT_SCENE: res://Main.tscn
MCP_SHOT_LOADED: 1
MCP_SHOT_SIZE: 320x240
MCP_SHOT_COLORS: 2|1933cc
MCP_SHOT_WROTE: /p/shot.png
MCP_SHOT_DONE: 1
`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
  });

  it("Final review, Major #1: MCP_SHOT_SCENE appearing more than once is ambiguous, never trusted", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 2|1933cc\nMCP_SHOT_WROTE: /p/s.png\nMCP_SHOT_DONE: 1\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
  });

  it("Final review, Minor 2: a save_png failure reports the real cause, not a speculative 'may have been killed'", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 2|1933cc\nMCP_SHOT_SAVEERR: save_png failed with 7\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => /could not write the PNG/.test(f.message))).toBe(true);
    expect(r.findings.some((f) => /may have been killed/.test(f.message))).toBe(false);
  });

  it("the display-driver exemption still requires the same content-based rule the description promises (X11-unavailable, recovered, does not fail an honest, complete capture)", () => {
    // Real stderr, captured live on this machine: DISPLAY unset, WAYLAND_DISPLAY set, run through
    // the actual capture.gd (no --headless) against a real Godot 4.7 binary. Godot logs
    // "ERROR: X11 Display is not available", falls back to Wayland, and captures perfectly.
    const text = `ERROR: X11 Display is not available
   at: DisplayServerX11 (platform/linuxbsd/x11/display_server_x11.cpp:6943)
WARNING: Display driver x11 failed, falling back to wayland.
     at: setup2 (main/main.cpp:3376)
WARNING: Can't obtain the XDG decoration manager. Libdecor will be used for drawing CSDs, if available.
     at: init (platform/linuxbsd/wayland/wayland_thread.cpp:5584)
WARNING: xdg-toplevel-icon protocol not found! Cannot set window icon.
     at: init (platform/linuxbsd/wayland/wayland_thread.cpp:5591)
MCP_SHOT_SCENE: res://Main.tscn
MCP_SHOT_LOADED: 1
MCP_SHOT_SIZE: 1152x648
MCP_SHOT_COLORS: 2|4d4d4d
MCP_SHOT_WROTE: /tmp/shotB.png
MCP_SHOT_DONE: 1
WARNING: 2 ObjectDB instances were leaked at exit (run with \`--verbose\` for details).
   at: cleanup (core/object/object.cpp:2536)
`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(true);
    expect(r.imageWritten).toBe(true);
    expect(r.width).toBe(1152);
    expect(r.distinctColors).toBe(2);
    // Reported for transparency — just never allowed to flip the verdict on its own.
    expect(r.findings.some((f) => /X11 Display is not available/.test(f.message))).toBe(true);
  });

  it("a non-exempt engine error after DONE still fails the run, same as any other unrelated error", () => {
    // The content-based exemption is narrow by message, not by position — an unrelated runtime
    // error is never benign just because DONE was also reached. This is what keeps the fail-safe
    // convention meaningful, not merely absent.
    const text = `MCP_SHOT_SCENE: res://Main.tscn
MCP_SHOT_LOADED: 1
MCP_SHOT_SIZE: 320x240
MCP_SHOT_COLORS: 2|1933cc
MCP_SHOT_WROTE: /p/shot.png
MCP_SHOT_DONE: 1
ERROR: Parameter "t" is null.
   at: texture_2d_get (./servers/rendering/dummy/storage/texture_storage.h:110)
`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
  });

  it("Minor #4 / P27 regression guard: MCP_SHOT_LOADED: 0 is not a success, even with a clean-looking capture after it", () => {
    // Real stderr, captured live from a control run of capture.gd with its `get_root().add_child`
    // line deleted (the exact P27 mutation) — the run still completes a fully clean,
    // DONE-terminated capture of a blank viewport. The child count is the only thing in the
    // stream that tells this apart from a genuine capture.
    const text = `MCP_SHOT_SCENE: res://Main.tscn
MCP_SHOT_LOADED: 0
MCP_SHOT_SIZE: 1152x648
MCP_SHOT_COLORS: 1|4d4d4d
MCP_SHOT_WROTE: /tmp/shot4.png
MCP_SHOT_DONE: 1
`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
  });

  it("Minor #6: a malformed MCP_SHOT_COLORS count reports null, not 0", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: |ff0000\nMCP_SHOT_WROTE: /p/s.png\nMCP_SHOT_DONE: 1\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.distinctColors).toBeNull();
  });

  it("Minor #6: frame reports what MCP_SHOT_DONE says was actually captured, not the caller's request", () => {
    // P28 clamps a requested frame of 0 to 1 inside the helper; the report must reflect the real
    // capture (DONE: 1), not echo the caller's pre-clamp request back.
    const r = summariseScreenshot(R(GOOD), "godot", "res://Main.tscn", 0);
    expect(r.frame).toBe(1);
  });
});

// --- Task 2: captureScreenshot input handling ---------------------------------------------

let FIXTURE_ROOT: string;

beforeEach(() => {
  FIXTURE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-visual-"));
  fs.writeFileSync(path.join(FIXTURE_ROOT, "project.godot"), "config_version=5\n");
});

afterEach(() => fs.rmSync(FIXTURE_ROOT, { recursive: true, force: true }));

// These call the tool without ever reaching a spawn: each must be rejected at the boundary.
describe("captureScreenshot input handling", () => {
  it("refuses frame 0, naming the measured reason rather than silently clamping", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png", frame: 0 })
    ).rejects.toThrow(/frame/i);
  });

  it("refuses an out path outside the project root", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "/etc/passwd.png" })
    ).rejects.toMatchObject({ code: "PATH_OUTSIDE_PROJECT" });
  });

  it("refuses a newline in the out path", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png\nMCP_SHOT_DONE: 1" })
    ).rejects.toThrow();
  });

  it("refuses a newline in the scene path", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png", scene: "res://M.tscn\nMCP_SHOT_SIZE: 9x9" })
    ).rejects.toThrow();
  });

  it("documents why it has no dry_run", () => {
    expect(CAPTURE_SCREENSHOT_DESCRIPTION).toMatch(/dry_run/);
  });

  it("states what display evidence it reports, without promising a remedy", () => {
    // P30: Xvfb was absent when this was measured, so the tool must not claim a
    // virtual display would fix a failure. It reports what it observed.
    expect(CAPTURE_SCREENSHOT_DESCRIPTION).not.toMatch(/will (work|fix|resolve)/i);
  });

  // Review round 1, Finding 3 (folded from §3): the assertion above is weaker than the property
  // it guards — it would still pass on a rephrased remedy like "run this under xvfb-run to fix
  // it". Pin the actual property P30 requires: nothing near "xvfb" reads as a directive or
  // promise, regardless of which verb is used.
  it("does not suggest xvfb-run — or anything else — as a remedy, in any phrasing", () => {
    const remedyShapes = [
      /xvfb[^.]{0,40}\b(fix|resolve|solve|would work|will work|should work)\b/i,
      /\b(try|use|run)\b[^.]{0,20}xvfb[^.]{0,40}\b(to|and)\b[^.]{0,20}\b(fix|resolve|solve|work)\b/i,
    ];
    for (const re of remedyShapes) {
      expect(CAPTURE_SCREENSHOT_DESCRIPTION).not.toMatch(re);
    }
  });
});

// --- Review round 1 fixes ------------------------------------------------------------------

describe("captureScreenshot — review round 1 fixes", () => {
  // Fix 1: NaN, Infinity, and non-integers all pass a bare `frame < 1` check and were silently
  // clamped/truncated downstream — directly contradicting the error message's own promise
  // ("refused ... rather than silently clamped"). Verified live before the fix: NaN and Infinity
  // both returned ok:true, frame:1; 2.9 captured (and reported) at frame 2.
  it("Fix 1: refuses NaN, not silently clamping it to frame 1", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png", frame: NaN })
    ).rejects.toThrow(/frame/i);
  });

  it("Fix 1: refuses Infinity, not silently clamping it to frame 1", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png", frame: Infinity })
    ).rejects.toThrow(/frame/i);
  });

  it("Fix 1: refuses a non-integer frame (2.9), not silently truncating it", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png", frame: 2.9 })
    ).rejects.toThrow(/frame/i);
  });

  // Fix 3: the no-main_scene failure is a brief-mandated behaviour (line 12) that none of the six
  // brief tests reach — each of those throws earlier, on frame/jail/newline. FIXTURE_ROOT's
  // project.godot ("config_version=5\n") genuinely has no application/run/main_scene.
  it("Fix 3: fails clearly, before spawning, when no scene is given and project.godot has no main_scene", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png" })
    ).rejects.toMatchObject({ code: "FILE_NOT_FOUND" });
  });

  // Fix 3: the width/height pairing decision (judged correct in review) was previously unpinned —
  // nothing would object if a later change replaced the throw with a silent fallback.
  it("Fix 3: refuses width without height, before spawning Godot", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png", width: 640 })
    ).rejects.toThrow(/width and height must be given together/i);
  });

  it("Fix 3: refuses height without width, before spawning Godot", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png", height: 480 })
    ).rejects.toThrow(/width and height must be given together/i);
  });

  // Fix 6: the pairing error should name the third valid option (omit both), matching the
  // "Pass `class_name` explicitly." / "Pass `scene` explicitly." house style used elsewhere.
  it("Fix 6: the width/height pairing error names the valid alternative (omit both)", async () => {
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "shot.png", width: 640 })
    ).rejects.toThrow(/omit both/i);
  });

  // Fix 5: a missing parent directory for `out` previously cost a full windowed Godot launch
  // (~600ms) before failing on save_png. Refusing pre-spawn is cheap and consistent with every
  // other input check in this function running before requireGodot.
  it("Fix 5: refuses out whose parent directory does not exist, before spawning Godot", async () => {
    // Asserts on the message content, not just the code — FILE_NOT_FOUND is also what the
    // no-main_scene fallback above throws, from the same fixture (no main_scene is set), so a
    // bare code match would pass by coincidence without ever exercising this check.
    await expect(
      captureScreenshot(FIXTURE_ROOT, { out: "nodir/shot.png" })
    ).rejects.toMatchObject({ code: "FILE_NOT_FOUND", message: expect.stringMatching(/parent directory/i) });
  });
});

// Fix 3: buildDisplayObservationFinding/isOnPath had zero coverage — the only guard on the
// display-promise property was the (weak) description regex above. These are pure, spawn-free,
// and exported specifically so they can be pinned directly.
describe("isOnPath / buildDisplayObservationFinding — review round 1, Fix 3", () => {
  it("isOnPath finds a real executable already on PATH", () => {
    // `sh` is used by child_process's own shell fallback, so it is a safe assumption to depend on
    // in any environment this suite runs in.
    expect(isOnPath("sh", process.env)).toBe(true);
  });

  it("isOnPath returns false for a name that is not on PATH", () => {
    expect(isOnPath("definitely-not-a-real-binary-xyz123", process.env)).toBe(false);
  });

  it("isOnPath returns true only when a matching, executable file is actually present", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-xvfb-"));
    try {
      fs.writeFileSync(path.join(dir, "xvfb-run"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      expect(isOnPath("xvfb-run", { PATH: dir })).toBe(true);
      expect(isOnPath("xvfb-run", { PATH: "/nonexistent-dir-xyz" })).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("buildDisplayObservationFinding reports DISPLAY/WAYLAND_DISPLAY presence accurately, as a warning, never a promised remedy", () => {
    const unset = buildDisplayObservationFinding({ PATH: "/nonexistent-dir-xyz" });
    expect(unset.severity).toBe("warning");
    expect(unset.code).toBeNull();
    expect(unset.message).toMatch(/DISPLAY unset/);
    expect(unset.message).toMatch(/WAYLAND_DISPLAY unset/);
    expect(unset.message).toMatch(/xvfb-run not found/);
    expect(unset.message).toMatch(/not been verified/i);

    const set = buildDisplayObservationFinding({
      PATH: "/nonexistent-dir-xyz",
      DISPLAY: ":0",
      WAYLAND_DISPLAY: "wayland-0",
    });
    expect(set.message).toMatch(/DISPLAY set/);
    expect(set.message).toMatch(/WAYLAND_DISPLAY set/);
  });

  it("buildDisplayObservationFinding reports xvfb-run as found when it is genuinely on PATH", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-xvfb2-"));
    try {
      fs.writeFileSync(path.join(dir, "xvfb-run"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const found = buildDisplayObservationFinding({ PATH: dir });
      expect(found.message).toMatch(/xvfb-run found/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Fix 4: outPath previously leaked the absolute host filesystem path (from MCP_OUT) rather than a
// project-relative one — every other path-shaped field this tool reports is project-relative or
// abstract. toReportedOutPath is the pure conversion captureScreenshot applies to the report
// before returning it; pinned directly since exercising it through captureScreenshot itself needs
// a live, windowed capture (verified live by review; see tests/integration in Task 3).
describe("toReportedOutPath — review round 1, Fix 4", () => {
  it("converts an absolute out path back to a project-relative res:// path", () => {
    expect(toReportedOutPath(FIXTURE_ROOT, path.join(FIXTURE_ROOT, "shot.png"))).toBe("res://shot.png");
  });

  it("converts a nested absolute out path the same way", () => {
    expect(toReportedOutPath(FIXTURE_ROOT, path.join(FIXTURE_ROOT, "captures", "shot.png"))).toBe(
      "res://captures/shot.png"
    );
  });
});
