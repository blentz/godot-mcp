/**
 * Tier D integration coverage for `capture_screenshot` — the one tool in this codebase that needs
 * BOTH a real Godot binary AND a real, working display. Every other integration case in
 * tests/integration/tier-b.test.ts runs `--headless`; this file is deliberately separate because
 * its gating requirement is a strict superset of Tier B's (see the plan doc,
 * docs/superpowers/plans/2026-08-18-phase4-visual-capture.md, which names this "Tier D" by
 * architecture, not just by file convention) — folding it into tier-b.test.ts would either weaken
 * that file's existing "only needs a binary" gate for everyone else in it, or silently start
 * skipping unrelated Tier B cases whenever only a display (not dotnet) is missing. A distinct file
 * keeps each gate legible and scoped to exactly what it protects.
 *
 * Gating: `GODOT_TEST_BINARY` (unset, or pointing at a path that doesn't exist) skips the whole
 * block, same convention as tier-b.test.ts. On top of that, this file also requires evidence of a
 * working display — `DISPLAY` or `WAYLAND_DISPLAY` set in the environment — before it even
 * attempts a windowed launch.
 *
 * That second gate is deliberately cheap and approximate, NOT the same thing as the tool's own
 * `displayAvailable` detection (P30: capture.gd's summariser keys on the run's actual outcome —
 * marker presence and a null-texture check — specifically because `DISPLAY` alone is not a
 * reliable detector; unsetting it alone did not fail on the machine P30 was measured on, since
 * Godot fell back to Wayland). Those are two different jobs: the tool's own detection decides
 * PASS/FAIL for a run that was attempted; this env check only decides whether to ATTEMPT a run at
 * all. A CI container with neither `DISPLAY` nor `WAYLAND_DISPLAY` set has no display server for
 * Godot to open a window against by any route, so skipping cleanly here — rather than burning a
 * ~60s+ windowed-launch timeout only to report the already-well-covered DISPLAY_REQUIRED path
 * again — is the noise-reduction property this task asked for. If `DISPLAY`/`WAYLAND_DISPLAY` ARE
 * set but a display is not actually reachable (e.g. a stale value in a broken session), these
 * tests will genuinely fail rather than skip — which is correct: that is a real environment
 * problem, not the "no display in CI" case this gate exists to keep quiet.
 *
 * The fixture (built once, in `beforeAll`, and reused read-only across every case below) is
 * measured, not illustrative: a 320x240 `ColorRect` background plus a smaller, differently
 * coloured `ColorRect` box, sampled every 8th pixel by capture.gd exactly as
 * docs/capability-matrix.md's P27 row records — blue `1933cc` at 975 of 1200 samples, orange
 * `ff9900` at 225, and 225/1200 = 18.75% matches the box's true area. No test here mutates the
 * fixture project itself (each capture writes to its own `out` filename), so every case is
 * self-sufficient under `-t`, under `--sequence.shuffle`, and run alone.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { captureScreenshot } from "../../src/tools/visual.js";

const GODOT = process.env.GODOT_TEST_BINARY ?? "";
const hasGodot = GODOT !== "" && fs.existsSync(GODOT);
const hasDisplayEnv = Boolean(process.env.DISPLAY) || Boolean(process.env.WAYLAND_DISPLAY);
const d = hasGodot && hasDisplayEnv ? describe : describe.skip;

if (!hasGodot) {
  // eslint-disable-next-line no-console
  console.log(
    "[tier-d integration] GODOT_TEST_BINARY not set (or does not exist) — skipping. Set it to a " +
      "real Godot 4.7+ binary AND run with a real DISPLAY/WAYLAND_DISPLAY to exercise this file; " +
      "see README.md."
  );
} else if (!hasDisplayEnv) {
  // eslint-disable-next-line no-console
  console.log(
    "[tier-d integration] Neither DISPLAY nor WAYLAND_DISPLAY is set — skipping. capture_screenshot " +
      "runs windowed, never --headless, so this file needs a real display in addition to " +
      "GODOT_TEST_BINARY."
  );
}

const MAIN_TSCN = `[gd_scene load_steps=1 format=3 uid="uid://bshotmain01"]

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
`;

const EMPTY_TSCN = `[gd_scene load_steps=1 format=3 uid="uid://bshotempty01"]

[node name="Empty" type="Node2D"]
`;

d("Tier D — capture_screenshot against a real Godot binary and a real display", () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-it-tier-d-"));
    fs.writeFileSync(
      path.join(root, "project.godot"),
      `config_version=5\n\n[application]\n\nconfig/name="tier-d-shot"\nrun/main_scene="res://Main.tscn"\n\n` +
        `[display]\n\nwindow/size/viewport_width=320\nwindow/size/viewport_height=240\n`
    );
    fs.writeFileSync(path.join(root, "Main.tscn"), MAIN_TSCN);
    fs.writeFileSync(path.join(root, "Empty.tscn"), EMPTY_TSCN);
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it(
    "captures the fixture scene at frame 1: ok:true, PNG exists and is non-empty",
    async () => {
      const r = await captureScreenshot(root, {
        scene: "res://Main.tscn",
        out: "shot-basic.png",
        frame: 1,
        binary: GODOT,
        timeoutMs: 120_000,
      });
      expect(r.ok).toBe(true);
      expect(r.imageWritten).toBe(true);
      const abs = path.join(root, "shot-basic.png");
      expect(fs.existsSync(abs)).toBe(true);
      expect(fs.statSync(abs).size).toBeGreaterThan(0);
    },
    120_000
  );

  it(
    "P27 regression: the capture contains the scene's actual colours, not a blank clear-colour frame",
    async () => {
      const r = await captureScreenshot(root, {
        scene: "res://Main.tscn",
        out: "shot-p27.png",
        frame: 1,
        binary: GODOT,
        timeoutMs: 120_000,
      });
      expect(r.ok).toBe(true);
      expect(r.imageWritten).toBe(true);
      expect(fs.statSync(path.join(root, "shot-p27.png")).size).toBeGreaterThan(0);
      // Measured (docs/capability-matrix.md, P27; sampled every 8th pixel on a 320x240 image):
      // blue 1933cc at 975 of 1200 samples, orange ff9900 at 225 — 2 distinct colours, blue
      // dominant. A file-exists assertion alone would pass even if the scene were NEVER loaded
      // (P27's exact failure mode: a SceneTree script with no add_child still writes a correctly
      // sized, non-null PNG) — so this asserts on CONTENT, which is what actually catches it.
      expect(r.distinctColors).toBe(2);
      expect(r.dominantColor).toBe("1933cc");
      expect(r.looksBlank).toBe(false);
      expect(r.width).toBe(320);
      expect(r.height).toBe(240);
      // The frame reported is the frame actually captured (from MCP_SHOT_DONE), not merely an
      // echo of the request.
      expect(r.frame).toBe(1);
      // Project-relative, never the absolute host path capture.gd actually wrote to.
      expect(r.outPath).toBe("res://shot-p27.png");
    },
    120_000
  );

  it(
    "P29: a legitimately empty scene captures successfully with looksBlank:true and ok:true — contrast against the coloured fixture above",
    async () => {
      const r = await captureScreenshot(root, {
        scene: "res://Empty.tscn",
        out: "shot-empty.png",
        frame: 1,
        binary: GODOT,
        timeoutMs: 120_000,
      });
      // The P29 distinction this test exists to pin: a blank-looking result is still ok:true, not
      // treated as a capture failure.
      expect(r.ok).toBe(true);
      expect(r.imageWritten).toBe(true);
      expect(r.distinctColors).toBe(1);
      expect(r.dominantColor).toBe("4c4c4c");
      expect(r.looksBlank).toBe(true);
      // Contrast against the P27 case: a genuinely blank scene must never be mistaken, by its
      // shape alone, for the two-colour fixture — and vice versa.
      expect(r.distinctColors).not.toBe(2);
      expect(r.dominantColor).not.toBe("1933cc");
    },
    120_000
  );

  it(
    "frame:0 is refused end to end against the live path, not silently captured as solid black",
    async () => {
      const before = fs.existsSync(path.join(root, "shot-frame0.png"));
      expect(before).toBe(false);
      await expect(
        captureScreenshot(root, {
          scene: "res://Main.tscn",
          out: "shot-frame0.png",
          frame: 0,
          binary: GODOT,
          timeoutMs: 120_000,
        })
      ).rejects.toMatchObject({ code: "PARSE_FAILED" });
      // Refused before any spawn — P28's solid-black frame 0 must never reach disk.
      expect(fs.existsSync(path.join(root, "shot-frame0.png"))).toBe(false);
    },
    120_000
  );

  it(
    "out outside the project root is refused end to end against the live path",
    async () => {
      await expect(
        captureScreenshot(root, {
          scene: "res://Main.tscn",
          out: "/etc/passwd.png",
          binary: GODOT,
          timeoutMs: 120_000,
        })
      ).rejects.toMatchObject({ code: "PATH_OUTSIDE_PROJECT" });
    },
    120_000
  );
});
