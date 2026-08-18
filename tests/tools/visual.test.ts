import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { summariseScreenshot, captureScreenshot, CAPTURE_SCREENSHOT_DESCRIPTION } from "../../src/tools/visual.js";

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

  it("Major #3: a recovered display-driver error (X11 unavailable, Wayland fallback succeeds) does not fail an honest, complete capture", () => {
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

  it("Major #3, the other direction: an engine error AFTER the first helper marker still fails the run", () => {
    // Same positional rule, opposite side: a runtime error is never benign just because DONE was
    // also reached — this is what keeps the fail-safe convention meaningful, not merely absent.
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
});
