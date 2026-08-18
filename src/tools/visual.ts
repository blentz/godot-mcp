import type { RunResult } from "../cli/process.js";
import { parseBothStreams, type Finding } from "../cli/parse.js";
import { collectMarkers } from "../cli/markers.js";
import { baseReport, type ToolReport } from "./report.js";

/**
 * Pure, testable summary of a scripts/runtime/capture.gd run.
 *
 * Three measured facts govern this summariser, all from the capability matrix probed before this
 * task was planned:
 *
 * - P27 (the central trap): a `-s script.gd` run replaces Godot's main loop, so without explicitly
 *   loading the scene and `add_child`-ing it, `get_root()` has no children and capture STILL
 *   succeeds — correctly-sized, non-null image, clean PNG, exit 0, solid black at frame 0 / solid
 *   `4c4c4c` after. Every available signal reads as success. capture.gd's MCP_SHOT_LOADED marker
 *   (printed only after a real `add_child`) is what this summariser treats as proof the scene was
 *   genuinely instantiated, not merely that *some* frame was captured.
 * - P29 (the distinction that matters most): a null viewport texture (MCP_SHOT_NULL) is the ONLY
 *   reliable proof rendering failed. A legitimately empty scene with a working display renders a
 *   perfectly valid single-colour image, so `looksBlank` — derived from `distinctColors === 1` — is
 *   reported for the caller to judge and must NEVER by itself flip `ok` to false.
 * - P30: a true no-display run exits 1 with engine errors and emits NO helper markers at all,
 *   because the script never reaches `_initialize`. That total absence (no MCP_SHOT_SCENE, the
 *   helper's first, unconditional line) is itself the detection signal for DISPLAY_REQUIRED — there
 *   is nothing else to go on when the helper never started.
 *
 * Marker anchoring: `scene_path` (echoed verbatim into MCP_SHOT_SCENE, the very first line) is the
 * one value in this stream a caller controls, so any forged marker line it could inject can only
 * ever land BEFORE the genuine MCP_SHOT_LOADED line — printed only after a real `add_child`, whose
 * value (a child count) is never attacker-controlled. Same reasoning `summariseScriptInfo` in
 * csharp.ts uses for MCP_INFO_LOADED. Every marker that can only legitimately appear after loading
 * succeeded (SIZE/COLORS/NULL/WROTE/DONE, and a save_png failure ERROR) is read only from the text
 * at or after that anchor line, never from the full stream.
 *
 * Markers are read from stderr only (capture.gd emits every one via printerr(), per Phase 2's
 * one-stream rule for marker/diagnostic correlation), and the run is trusted complete only when
 * MCP_SHOT_DONE was actually seen. A timeout always gets its own explicit finding, and every finding
 * collected before it fired is preserved, never discarded.
 */
export interface ScreenshotReport extends ToolReport {
  scenePath: string;
  outPath: string | null;
  width: number | null;
  height: number | null;
  frame: number;
  imageWritten: boolean;
  distinctColors: number | null;
  dominantColor: string | null;
  /** Signal only, per P29 — a single distinct colour is exactly what a legitimately empty scene
   * with a working display renders. Never used to compute `ok`. */
  looksBlank: boolean;
  displayAvailable: boolean;
}

/** P30/P29: the only two positive-evidence routes to DISPLAY_REQUIRED — the helper never started
 * at all (no display to run the main loop against), or it started, loaded the scene, and then hit a
 * null viewport texture when it actually tried to render. */
function buildDisplayRequiredFinding(scenePath: string, reason: "no-markers" | "null-texture"): Finding {
  const message =
    reason === "no-markers"
      ? `capture.gd produced no evidence it ran for ${scenePath}: no MCP_SHOT_SCENE marker (the ` +
        `helper's first, unconditional line) was seen. Per the measured capability matrix (P30), a ` +
        `true no-display run exits with engine errors and never reaches _initialize at all — that ` +
        `total absence of markers is itself the detection signal.`
      : `capture.gd loaded ${scenePath} but the viewport texture came back null when it tried to ` +
        `render (MCP_SHOT_NULL). Per the measured capability matrix (P29), this is the one reliable ` +
        `proof rendering failed — a legitimately empty scene still renders a valid single-colour ` +
        `image, so only a null texture, never a colour signal, is trusted as failure.`;
  return {
    severity: "error",
    source: "godot",
    message,
    file: scenePath,
    line: null,
    column: null,
    code: "DISPLAY_REQUIRED",
  };
}

/** The helper started (MCP_SHOT_SCENE was printed) but never reached MCP_SHOT_LOADED — either
 * `load()` or `instantiate()` failed (capture.gd prints MCP_SHOT_ERROR and returns before ever
 * calling `add_child`), or it crashed for some other reason before getting there. Both are kept
 * distinct from "no display" (buildDisplayRequiredFinding's "no-markers" case): the helper
 * demonstrably ran here, so nothing about this points at the renderer or display. */
function buildSceneNotLoadedFinding(scenePath: string, errorMarker: string | null): Finding {
  const message =
    errorMarker !== null
      ? `capture.gd could not load ${scenePath}: ${errorMarker}.`
      : `capture.gd started for ${scenePath} (MCP_SHOT_SCENE was printed) but never printed ` +
        `MCP_SHOT_LOADED — it may have crashed before finishing add_child(). Whether the scene ` +
        `would have loaded has not been established.`;
  return {
    severity: "error",
    source: "godot",
    message,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** Read from the trusted (post-anchor) region only: `save_png` returning a non-OK error after a
 * real render — a distinct failure from a null texture, since rendering demonstrably worked and
 * only the write to disk failed. */
function buildSaveFailedFinding(scenePath: string, outPath: string | null, errorMarker: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `capture.gd rendered ${scenePath} but could not write the PNG: ${errorMarker}.`,
    file: outPath ?? scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** The helper reached a real render (MCP_SHOT_SIZE/MCP_SHOT_COLORS were seen) but never printed
 * MCP_SHOT_DONE — killed or crashed before finishing, so whatever partial evidence arrived (e.g. an
 * MCP_SHOT_WROTE that did land) must not be read as a completed, trustworthy capture. */
function buildIncompleteFinding(scenePath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `capture.gd never reached its MCP_SHOT_DONE marker for ${scenePath} — the run may have been ` +
      `killed before finishing, so any captured image is not confirmed complete.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** A timeout must always explain itself with a finding, even when every other marker (including
 * MCP_SHOT_DONE) had already landed before Godot hung on shutdown — matching the rule every other
 * Tier B summariser in this codebase follows (see csharp.ts's buildTimeoutFinding). */
function buildTimeoutFinding(scenePath: string, durationMs: number): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `capture_screenshot timed out after ${durationMs}ms capturing ${scenePath}.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** Parses one MCP_SHOT_SIZE marker value, formatted by capture.gd as `WxH`. */
function parseSize(raw: string): { width: number | null; height: number | null } {
  const m = /^(\d+)x(\d+)$/.exec(raw);
  if (!m) return { width: null, height: null };
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** Parses one MCP_SHOT_COLORS marker value, formatted by capture.gd as `count|dominantHex`. */
function parseColors(raw: string): { distinctColors: number | null; dominantColor: string | null } {
  const [countRaw, dominant] = raw.split("|");
  const count = Number(countRaw);
  return {
    distinctColors: Number.isFinite(count) ? count : null,
    dominantColor: dominant && dominant.length > 0 ? dominant : null,
  };
}

export function summariseScreenshot(
  result: RunResult,
  command: string,
  scenePath: string,
  frame: number
): ScreenshotReport {
  const findings: Finding[] = [];

  // Every other Tier B tool parses Godot's own ERROR:/WARNING: diagnostics unconditionally, ahead
  // of any marker-based branch — an unrelated engine error printed anywhere during the run must
  // never be silently dropped just because capture.gd's own markers looked clean.
  const engineFindings = parseBothStreams(result);
  findings.push(...engineFindings);
  const hasEngineErrors = engineFindings.some((f) => f.severity === "error");

  const helperRan = collectMarkers(result.stderr, "MCP_SHOT_SCENE:").length > 0;

  // Anchor: the genuine MCP_SHOT_LOADED line, printed only after a real add_child() with a value
  // (a child count) that is never attacker-controlled. A forged marker injected via `scene_path`
  // can only land BEFORE this line, so everything read below is sliced from here onward — the same
  // defense summariseScriptInfo uses for MCP_INFO_LOADED.
  const loadedLineMatch = /^MCP_SHOT_LOADED:.*$/m.exec(result.stderr);
  const loaded = loadedLineMatch !== null;
  const trusted = loadedLineMatch ? result.stderr.slice(loadedLineMatch.index) : "";

  let width: number | null = null;
  let height: number | null = null;
  let distinctColors: number | null = null;
  let dominantColor: string | null = null;
  let outPath: string | null = null;
  let imageWritten = false;
  let done = false;
  let displayAvailable = true;

  if (!helperRan) {
    // P30: total absence of markers is the detection signal — the helper never reached
    // _initialize, which is what an unavailable display looks like.
    displayAvailable = false;
    findings.push(buildDisplayRequiredFinding(scenePath, "no-markers"));
  } else if (!loaded) {
    // Helper started but load()/instantiate() failed (or it crashed before add_child). This is NOT
    // a display problem — the helper demonstrably ran — so displayAvailable is left at its default.
    const errorMarker = collectMarkers(result.stderr, "MCP_SHOT_ERROR:");
    findings.push(buildSceneNotLoadedFinding(scenePath, errorMarker[0] ?? null));
  } else {
    const nullMarker = collectMarkers(trusted, "MCP_SHOT_NULL:");
    if (nullMarker.length > 0) {
      // P29: the only reliable proof of a rendering failure.
      displayAvailable = false;
      findings.push(buildDisplayRequiredFinding(scenePath, "null-texture"));
    } else {
      const sizeMarker = collectMarkers(trusted, "MCP_SHOT_SIZE:");
      if (sizeMarker.length > 0) {
        ({ width, height } = parseSize(sizeMarker[0]));
      }
      const colorsMarker = collectMarkers(trusted, "MCP_SHOT_COLORS:");
      if (colorsMarker.length > 0) {
        ({ distinctColors, dominantColor } = parseColors(colorsMarker[0]));
      }
      const wroteMarker = collectMarkers(trusted, "MCP_SHOT_WROTE:");
      imageWritten = wroteMarker.length > 0;
      outPath = wroteMarker.length > 0 ? wroteMarker[0] : null;
      done = collectMarkers(trusted, "MCP_SHOT_DONE:").length > 0;

      // A post-anchor MCP_SHOT_ERROR is capture.gd's save_png-failed path — rendering succeeded but
      // the write to disk did not. Distinct from the pre-anchor load/instantiate failure above.
      const saveErrorMarker = collectMarkers(trusted, "MCP_SHOT_ERROR:");
      if (saveErrorMarker.length > 0) {
        findings.push(buildSaveFailedFinding(scenePath, outPath, saveErrorMarker[0]));
      }
      if (!done) {
        findings.push(buildIncompleteFinding(scenePath));
      }
    }
  }

  // A timeout always explains itself, even if every marker including MCP_SHOT_DONE had already
  // arrived before Godot hung on shutdown — timedOut must never be the only signal of failure, and
  // findings collected above are never discarded.
  if (result.timedOut) {
    findings.push(buildTimeoutFinding(scenePath, result.durationMs));
  }

  // P29, restated as code: looksBlank (a single distinct colour) is a signal for the caller, never
  // part of this computation — a legitimately empty scene with a working display renders exactly
  // this, and must still be ok:true.
  const looksBlank = distinctColors === 1;

  const verdictOk =
    !result.timedOut &&
    helperRan &&
    loaded &&
    displayAvailable &&
    done &&
    imageWritten &&
    !hasEngineErrors;

  return {
    ...baseReport(result, command, findings, verdictOk),
    scenePath,
    outPath,
    width,
    height,
    frame,
    imageWritten,
    distinctColors,
    dominantColor,
    looksBlank,
    displayAvailable,
  };
}
