# Phase 4 — Visual capture

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One tool, `capture_screenshot`, that renders a scene to a PNG and never returns a blank frame while claiming success.

**Architecture:** Tier D — requires a real display. A helper GDScript run under a windowed Godot loads the scene explicitly, advances a measured number of frames, captures the viewport texture, and emits `MCP_*` markers on stderr that a pure parser turns into a structured report. Display availability is determined by the run's own outcome, not by inspecting environment variables.

**Tech Stack:** TypeScript, Node ≥20, vitest, GDScript helper.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`
**Measured ground:** `docs/capability-matrix.md`, rows P1, P2, P27, P28, P29, P30.

## Global Constraints

- Node ≥20. TypeScript strict. ESM with `.js` extensions on relative imports.
- **Both pre-existing gates stay green and byte-unmodified:** `tests/scene/roundtrip.test.ts`, `tests/scene/mutate-gate.test.ts`.
- `npm test` runs `tsc --noEmit` across both tsconfigs; both must be clean.
- **Error codes are fixed at eleven.** `DISPLAY_REQUIRED` already exists and is the one this phase needs. Do not add a twelfth.
- Every tool input field carries a `.describe()`; existing tests enumerate all tools and assert the full list by name.
- The report extends `ToolReport` from `src/tools/report.ts`.
- Markers are emitted via `printerr()` (stderr) only, never `print()`.
- **Every convention Phase 3 paid for applies here, without exception:**
  - Use `parseBothStreams` so Godot's own diagnostics reach `findings` — its absence is what made Phase 3's Critical silent.
  - Reject newlines in every path-like input at the zod boundary, AND anchor marker parsing so a forged marker preceding the genuine anchor cannot be attributed.
  - A `DONE` marker is required before reporting success.
  - Findings are PRESERVED on timeout, never discarded.
  - No verdict is decided by an exit code alone.
- Path jail: the output path is resolved and required to be inside the project root.
- TDD: failing test first, captured failure output, then implement.

## The four measurements this phase is built on

**P27 — the central trap, and it is not hypothetical.** `-s script.gd` replaces the main loop, so `get_root()` has no children and the main scene is never instantiated. Capturing then produces a non-null image of the correct size, a PNG that writes cleanly, and exit 0 — solid black at frame 0, solid `4c4c4c` after. Every available signal reads as success. The helper MUST explicitly `load()` the scene and `add_child(packed.instantiate())`.

**P28 — frame 0 is always blank.** Even with a working display and the scene correctly loaded, the first `_process` tick captures solid black. Content appears from frame 1 and is stable at 1, 2 and 5. `frame` must be rejected below 1.

**P29 — a null image is the only reliable proof of render failure.** Under `--headless`, `get_root().get_texture()` is null and the engine logs `ERROR: Parameter "t" is null.`. But a legitimately EMPTY scene with a working display renders a perfectly valid single-colour image. **A single distinct colour therefore does not prove failure.** Colour analysis is reported as a signal for the caller to judge; it must never by itself produce `ok: false`.

**P30 — `DISPLAY` is not a display detector.** Unsetting `DISPLAY` did not fail; Godot logged `X11 Display is not available` and fell back to Wayland successfully. Only removing `DISPLAY`, `WAYLAND_DISPLAY` and `XDG_RUNTIME_DIR` together produced a true failure: exit 1, `Can't connect to a Wayland display`, no markers at all, no PNG. Detection keys on the run's outcome. **`Xvfb` is absent on the machine where this was measured, so whether a virtual display resolves the failure is UNVERIFIED — the tool reports what it detects and must not promise a remedy nobody tested.**

## File Structure

| File | Responsibility |
|---|---|
| `scripts/runtime/capture.gd` | Loads the scene, advances frames, captures the viewport, emits `MCP_SHOT_*` markers |
| `src/tools/visual.ts` | `capture_screenshot`, its pure summariser, and display-state reporting |

---

## Task 1: `capture.gd` and the pure summariser

**Files:**
- Create: `scripts/runtime/capture.gd`, `src/tools/visual.ts`
- Test: `tests/tools/visual.test.ts`

**Interfaces:**
- Produces:
  - `interface ScreenshotReport extends ToolReport { scenePath: string; outPath: string | null; width: number | null; height: number | null; frame: number; imageWritten: boolean; distinctColors: number | null; dominantColor: string | null; looksBlank: boolean; displayAvailable: boolean }`
  - `function summariseScreenshot(result: RunResult, command: string, scenePath: string, frame: number): ScreenshotReport`

- [ ] **Step 1: Write the helper**

```gdscript
extends SceneTree

# Markers on stderr via printerr() so they interleave with Godot's own errors in one stream
# and correlate in a single pass — the conclusion Phase 2 reached after a cross-stream join
# misattributed an error to the wrong file.
var _target := 1
var _n := 0
var _ready := false

func _initialize() -> void:
	_target = int(OS.get_environment("MCP_FRAME"))
	if _target < 1:
		_target = 1  # P28: frame 0 always captures solid black
	var scene_path := OS.get_environment("MCP_SCENE")
	printerr("MCP_SHOT_SCENE: ", scene_path)
	var packed = load(scene_path)
	if packed == null:
		printerr("MCP_SHOT_ERROR: scene failed to load")
		return
	var inst = packed.instantiate()
	if inst == null:
		printerr("MCP_SHOT_ERROR: scene failed to instantiate")
		return
	# P27: THE trap. A SceneTree script replaces the main loop, so without this the root has no
	# children and every capture is a correctly-sized, non-null, cleanly-written blank PNG with
	# exit 0. Measured: solid black at frame 0, solid 4c4c4c after. Do not remove this.
	get_root().add_child(inst)
	_ready = true
	printerr("MCP_SHOT_LOADED: ", get_root().get_child_count())

func _process(_delta: float) -> bool:
	if not _ready:
		return true
	if _n < _target:
		_n += 1
		return false
	var tex := get_root().get_texture()
	if tex == null:
		# P29: this is the reliable proof the renderer was unavailable.
		printerr("MCP_SHOT_NULL: viewport texture is null")
		return true
	var img := tex.get_image()
	if img == null:
		printerr("MCP_SHOT_NULL: image is null")
		return true
	printerr("MCP_SHOT_SIZE: ", img.get_width(), "x", img.get_height())
	var counts := {}
	for y in range(0, img.get_height(), 8):
		for x in range(0, img.get_width(), 8):
			var c := img.get_pixel(x, y).to_html(false)
			counts[c] = counts.get(c, 0) + 1
	var dominant := ""
	var best := 0
	for c in counts:
		if counts[c] > best:
			best = counts[c]
			dominant = c
	printerr("MCP_SHOT_COLORS: ", counts.size(), "|", dominant)
	var out := OS.get_environment("MCP_OUT")
	var err := img.save_png(out)
	if err != OK:
		printerr("MCP_SHOT_ERROR: save_png failed with ", err)
		return true
	printerr("MCP_SHOT_WROTE: ", out)
	printerr("MCP_SHOT_DONE: ", _n)
	return true
```

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { summariseScreenshot } from "../../src/tools/visual.js";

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
    const text = `MCP_SHOT_SCENE: res://Gone.tscn\nMCP_SHOT_ERROR: scene failed to load\n`;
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
});
```

- [ ] **Step 3: Run and watch fail; Step 4: Implement; Step 5: Full suite; Step 6: Commit**

```bash
git add scripts/runtime/capture.gd src/tools/visual.ts tests/tools/visual.test.ts
git commit -m "feat(tools): capture_screenshot helper and summariser"
```

---

## Task 2: The tool, display state, and the path jail

**Files:**
- Modify: `src/tools/visual.ts`, `src/server.ts`
- Test: `tests/tools/visual.test.ts`, `tests/server.test.ts`

**Interfaces:**
- Produces: `function captureScreenshot(projectRoot: string, opts: CaptureOptions): Promise<ScreenshotReport>`
  where `CaptureOptions = { scene?: string; out: string; width?: number; height?: number; frame?: number; binary?: string; timeoutMs?: number }`

Registration details:
- `scene` optional — defaults to `run/main_scene` from `project.godot`. If neither is available, fail with `PROJECT_NOT_FOUND`-style clarity rather than capturing something arbitrary.
- `frame` — integer, **minimum 1**, default 1. Reject 0 at the zod boundary with a message naming P28, not a silent clamp. The helper clamps too, as defence in depth.
- `out` — required, resolved through the existing path jail, must be inside the project root. Reject newlines.
- `width`/`height` — optional overrides passed via `--resolution`.
- The run is windowed. Never pass `--headless`; if the caller's configured binary or flags force headless, that surfaces as a null texture and `DISPLAY_REQUIRED` (P29).

**No `dry_run`.** The spec requires it of mutating tools and defines it as returning a unified diff. A diff of a PNG is meaningless, and this tool does not edit project sources — it produces an artifact. Document that reasoning in the tool description rather than adding an option that cannot behave as specified.

**Display state reporting.** When the capture fails for display reasons, the report must state what was actually detected and must NOT assert that a virtual display would fix it. Report the presence or absence of `DISPLAY` and `WAYLAND_DISPLAY`, and whether `xvfb-run` is on `PATH`. P30 records that Xvfb was unavailable when this was measured, so no claim that it resolves the failure has been verified. Phrase it as observation, not remedy.

Existing APIs to reuse, verified present:
- `resolveInProject(projectRoot, p)` from `src/core/paths.ts` — resolves and throws `PATH_OUTSIDE_PROJECT` for anything outside the root. It already handles the `res://` prefix and rejects an empty path. Do not write a second jail.
- `getProjectSettings(projectRoot)` (see `src/tools/projects.ts`) — `settings["application/run/main_scene"]`, passed through `unquote`, is the default scene.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { captureScreenshot, CAPTURE_SCREENSHOT_DESCRIPTION } from "../../src/tools/visual.js";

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
```

`FIXTURE_ROOT` is a temp project created as the sibling test files do — follow the existing pattern in `tests/tools/` rather than inventing one.

- [ ] **Step 2: Run and watch fail; Step 3: Implement; Step 4: Full suite; Step 5: Commit**

```bash
git add src/tools/visual.ts src/server.ts tests/tools/visual.test.ts tests/server.test.ts
git commit -m "feat(tools): capture_screenshot with display detection and path jail"
```

---

## Task 3: Integration against the real binary and a real display

**Files:**
- Modify: `tests/integration/tier-b.test.ts` (or a new `tier-d.test.ts` if that reads better — say which and why in your report)

These cases need BOTH a Godot binary AND a working display. Gate them so they SKIP cleanly when either is missing; a test that fails because CI has no display is noise that trains people to ignore red.

- [ ] **Step 1: Write the gated tests**

1. Capture a scene with known content at frame 1: PNG exists and is non-empty, `distinctColors` ≥ 2, `looksBlank` false. Build the fixture with a `ColorRect` background and a differently-coloured `ColorRect` box, as the probe did.
2. **The P27 regression, the most valuable test here.** Assert the capture contains the scene's actual colours — not merely that a file was written. Measured on a 320x240 fixture sampled every 8px: blue `1933cc` at 975 of 1200 samples, orange `ff9900` at 225, and 225/1200 = 18.75% matches the box's true area. If the scene is ever silently not loaded again, this is what catches it; a file-exists assertion would not.
3. Capturing at `frame: 0` is refused.
4. An empty scene captures successfully with `looksBlank: true` and `ok: true` — the P29 distinction, proving a blank-looking result is not treated as a failure.
5. `out` outside the project root is refused.

The fixture, measured — build it exactly like this so the colour assertions hold:

```
[gd_scene load_steps=1 format=3 uid="uid://bshotmain01"]

[node name="Main" type="Node2D"]

[node name="Bg" type="ColorRect" parent="."]
offset_right = 320.0
offset_bottom = 240.0
color = Color(0.1, 0.2, 0.8, 1)

[node name="Box" type="ColorRect" parent="."]
offset_left = 100.0
offset_top = 60.0
offset_right = 220.0
offset_bottom = 180.0
color = Color(1, 0.6, 0, 1)
```

with `project.godot` setting `run/main_scene="res://Main.tscn"` and a 320x240 viewport.

Sketch for the load-bearing case — the P27 regression:

```ts
it(
  "P27 regression: the capture contains the scene's actual colours, not a blank clear-colour frame",
  async () => {
    const r = await captureScreenshot(root, { out: "shot.png", frame: 1, binary: GODOT });
    expect(r.ok).toBe(true);
    expect(r.imageWritten).toBe(true);
    expect(fs.statSync(path.join(root, "shot.png")).size).toBeGreaterThan(0);
    // Measured: 2 distinct colours, dominant 1933cc (the blue background).
    // A file-exists assertion would pass even if the scene were never loaded —
    // that is exactly the failure P27 records, so assert on CONTENT.
    expect(r.distinctColors).toBe(2);
    expect(r.dominantColor).toBe("1933cc");
    expect(r.looksBlank).toBe(false);
  },
  120_000
);
```

- [ ] **Step 2: Run both ways and paste both** — `npm test` (cases skip) and the gated run with a display present.
- [ ] **Step 3: Commit**

```bash
git add tests/integration/
git commit -m "test: real-display coverage for capture_screenshot"
```

---

## Done criteria

- `npm test` green; gated run green with a real binary and display.
- `tsc --noEmit` clean on both tsconfigs; both pre-existing gates byte-unmodified.
- 44 tools registered, every input field described.
- A capture that did not render reports `DISPLAY_REQUIRED`; it never returns a blank PNG as success.
- A legitimately blank scene is reported `ok: true` with `looksBlank: true` — the two are distinct.
- The tool states what display state it observed and promises no remedy that was never measured.
- No new standing items; anything found and deliberately not fixed is recorded with its reason.
