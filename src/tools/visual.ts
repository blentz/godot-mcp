import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runProcess, type RunResult } from "../cli/process.js";
import { parseBothStreams, type Finding } from "../cli/parse.js";
import { collectMarkers } from "../cli/markers.js";
import { requireGodot } from "../cli/godot.js";
import { resolveInProject, toResPath } from "../core/paths.js";
import { GodotMcpError } from "../core/errors.js";
import { getProjectSettings } from "./project-config.js";
import { unquote } from "../scene/model.js";
import { existsInProject } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";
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
 *   genuinely instantiated — not merely that *some* frame was captured, and (review round 1, Minor
 *   #4) not merely that the marker was PRINTED: the child count it carries must be >= 1. A live
 *   control run with `add_child` deleted prints `MCP_SHOT_LOADED: 0` and otherwise completes a
 *   fully clean, DONE-terminated capture — the count is the only thing in that stream that tells
 *   the two apart, so it is now a load-bearing check, not a discarded value.
 * - P29 (the distinction that matters most): a null viewport texture (MCP_SHOT_NULL) is the ONLY
 *   reliable proof rendering failed. A legitimately empty scene with a working display renders a
 *   perfectly valid single-colour image, so `looksBlank` — derived from `distinctColors === 1` — is
 *   reported for the caller to judge and must NEVER by itself flip `ok` to false.
 * - P30: a true no-display run exits 1 with engine errors and emits NO helper markers at all,
 *   because the script never reaches `_initialize`. That total absence (no MCP_SHOT_SCENE, the
 *   helper's first, unconditional line) is itself the detection signal for DISPLAY_REQUIRED — there
 *   is nothing else to go on when the helper never started.
 *
 * Review round 1, Major #1/#2: an EARLIER version of this file anchored on the first
 * `MCP_SHOT_LOADED` line and trusted everything after it, on the theory that `scene_path` (the one
 * value here a caller controls, echoed verbatim into MCP_SHOT_SCENE, the very first line) could only
 * forge markers BEFORE a genuine LOADED. That reasoning does not hold when the load ITSELF fails:
 * there is then no genuine LOADED line at all, so a forged one becomes the anchor, and everything
 * after it — including a later, genuine `MCP_SHOT_LOADERR: scene failed to load` — gets misread as
 * post-render output. Live-reproduced: a forged `scene_path` value produced `width: 1920,
 * outPath: "/tmp/forged.png", imageWritten: true` for a run that loaded nothing. Fixed two ways,
 * not one:
 *   1. capture.gd now gives a load/instantiate failure its own marker NAME (MCP_SHOT_LOADERR),
 *      never reusing the name a later save_png failure uses (MCP_SHOT_SAVEERR). A marker's identity,
 *      not its position, is what tells cause apart from effect — `MCP_SHOT_LOADERR` anywhere in the
 *      stream is checked FIRST and is authoritative regardless of what forged "success" markers
 *      precede or follow it (and live testing confirms a corrupted `scene_path` — which is exactly
 *      what carries any forged content — also corrupts the real `load()` call, so this marker is
 *      never merely theoretical evidence: it is always genuinely printed on this attack path).
 *   2. More than one `MCP_SHOT_LOADED` occurrence is treated as ambiguous and fails outright
 *      (mirrors `summariseScriptInfo`'s `buildInfoAmbiguousFinding` in csharp.ts) — ported here as a
 *      second, independent defense rather than relying on (1) alone.
 *
 * Review round 1, Major #3 (SUPERSEDED — see "Final review, Major #1" below): a benign, RECOVERED
 * display-driver error (`ERROR: X11 Display is not available` immediately followed by a successful
 * Wayland fallback) used to flip `ok` to false even though the capture that followed was genuine
 * and complete. The original fix made this POSITIONAL: any engine error strictly before the first
 * helper marker (MCP_SHOT_SCENE) was treated as non-fatal startup diagnostics whenever the run
 * still reached MCP_SHOT_DONE. That generalised from exactly one measured case to a whole class,
 * and the generalisation was wrong.
 *
 * Final review, Major #1: reproduced live, twice, against a real Godot binary and display — a
 * project with a broken autoload prints three genuine `severity:"error"` engine findings BEFORE
 * `MCP_SHOT_SCENE` (Godot reports autoload failures during startup, which is always before
 * `_initialize` runs), then captures fine and reaches DONE anyway. The old positional rule reported
 * `ok:true` for that run — the autoload never entered the tree, so whatever it would have
 * contributed to the scene is silently missing from the screenshot, and the caller is handed a
 * confident success for a demonstrably broken run. Every project-level startup failure Godot has
 * occupies that same pre-marker position, so the positional rule exempted precisely the errors that
 * matter most.
 *
 * Replaced with a narrow, CONTENT-based exemption: the fatal-error check now runs against the
 * already-built `engineFindings` array (never a second, independent parse of the raw stream — the
 * two could otherwise silently drift apart) and exempts ONLY a finding whose message is exactly the
 * display-driver negotiation error (`X11 Display is not available`), and only when the run went on
 * to reach MCP_SHOT_DONE. Every other engine error is fatal regardless of where in the stream it
 * appears. This is safe in the direction that matters: a true no-display run reaches DONE for
 * neither this nor any other reason (P30 — zero helper markers at all when there is really no
 * display), so the exemption can never mask a real display failure; and narrowing from "before the
 * marker" to "this one specific message" moves the tool's failure mode from false-positive (calling
 * a broken run good) to false-negative (calling a good run bad only in the exotic case of a second,
 * distinct benign pre-marker error this exemption does not cover) — the correct direction to err for
 * a tool whose entire purpose is not lying about success.
 *
 * `MCP_SHOT_SCENE` — the one marker the positional rule depended on and the anchor everything else
 * is read relative to — gets the same multiplicity guard every other marker already has (`LOADED`,
 * `SIZE`, `COLORS`, `WROTE`, `DONE`): more than one occurrence is ambiguous and fails outright,
 * rather than trusting the first `.exec` match.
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
  /** The frame actually captured, taken from MCP_SHOT_DONE (capture.gd's own post-P28-clamp count)
   * — review round 1, Minor #6: NOT an echo of the caller's request. A `frame: 0` request is clamped
   * to 1 by the helper (P28), so echoing the request back would report `frame: 0` for an image that
   * was actually captured at frame 1. Falls back to the clamped request only when DONE was never
   * seen, i.e. no capture is known to have completed at all. */
  frame: number;
  imageWritten: boolean;
  /**
   * Sampled every 8th pixel on both axes by capture.gd — 1-in-64 of the image, not exhaustive
   * (review round 1, Minor #5). A caller should read this as a sampled estimate: an image with a
   * small amount of content (a thin UI line, a lone sprite) can legitimately land entirely between
   * sample points and report as a single colour.
   */
  distinctColors: number | null;
  /** Sampled the same way as `distinctColors` — see that field's doc comment. */
  dominantColor: string | null;
  /** Signal only, per P29 — a single distinct colour is exactly what a legitimately empty scene
   * with a working display renders. Never used to compute `ok`. */
  looksBlank: boolean;
  displayAvailable: boolean;
}

/**
 * Final review, Major #1: the ONLY engine error message exempted from flipping `ok`, and only when
 * the run also reached MCP_SHOT_DONE — see `summariseScreenshot`'s doc comment for why this replaced
 * the earlier positional rule (it exempted every pre-marker engine error, including genuinely fatal
 * startup failures like a broken autoload) and why a narrow, exact, content-based match is the safe
 * shape for this exemption: matched by string equality against `Finding.message` — never a substring
 * or case-insensitive match — precisely so it stays as narrow as the one case it is measured against.
 */
const DISPLAY_NEGOTIATION_ERROR_MESSAGE = "X11 Display is not available";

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

/** Review round 1, Major #1/#2: the TRUE cause of a load/instantiate failure, read from the
 * genuinely-named MCP_SHOT_LOADERR marker — never inferred from a later marker's position, which is
 * exactly the vector that let a forged anchor invert this into "rendered but could not write the
 * PNG" (Major #2's live reproduction). */
function buildLoadFailedFinding(scenePath: string, loadErrMessage: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `capture.gd could not load ${scenePath}: ${loadErrMessage}.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** The helper started (MCP_SHOT_SCENE was printed) but reached neither MCP_SHOT_LOADED nor
 * MCP_SHOT_LOADERR — crashed for some other reason before either outcome was established. */
function buildCrashedBeforeLoadFinding(scenePath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `capture.gd started for ${scenePath} (MCP_SHOT_SCENE was printed) but never printed ` +
      `MCP_SHOT_LOADED or MCP_SHOT_LOADERR — it may have crashed before either outcome was ` +
      `established. Whether the scene would have loaded has not been established.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** Review round 1, Minor #4: MCP_SHOT_LOADED was printed, but its own child-count value is < 1 —
 * the P27 signature (the scene never actually entered the tree) surviving as far as this marker
 * despite being genuinely printed. Live-reproduced: a control run with `add_child` deleted prints
 * `MCP_SHOT_LOADED: 0` and otherwise completes a fully clean, DONE-terminated capture of a blank
 * viewport. Treated as a full failure, not a partial success — none of the render data that follows
 * in the stream is trustworthy scene content when the scene was never in the tree to begin with. */
function buildP27RegressionFinding(scenePath: string, childCount: number): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `capture.gd printed MCP_SHOT_LOADED: ${childCount} for ${scenePath} — the scene was not ` +
      `actually added to the tree (P27's exact regression signature: get_root() has no children). ` +
      `Any capture that follows in this stream is of a blank viewport, not the scene's real content.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** Review round 1, Major #1: more than one occurrence of a marker that should appear exactly once
 * is never legitimate — positive evidence of a forged marker line rather than a genuine result.
 * Ported from csharp.ts's buildInfoAmbiguousFinding/buildCheckAmbiguousFinding: treat ambiguity
 * itself as a failure rather than trusting index 0. */
function buildAmbiguousFinding(scenePath: string, markerName: string, count: number): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `capture.gd printed ${count} ${markerName} markers for ${scenePath} — expected exactly one. ` +
      `This may indicate a forged marker line rather than a genuine result, so no verdict can be ` +
      `trusted.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** Read only from the trusted (post-anchor) region: `save_png` returning a non-OK error after a
 * real render — distinct BY NAME (MCP_SHOT_SAVEERR, never MCP_SHOT_LOADERR) from a load failure,
 * since rendering demonstrably worked here and only the write to disk failed. */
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

/** Parses one MCP_SHOT_COLORS marker value, formatted by capture.gd as `count|dominantHex`.
 * Review round 1, Minor #6: `Number("")` is `0` and passes `Number.isFinite`, so a malformed count
 * (e.g. an empty one) used to silently read as "zero distinct colours" rather than "unknown" —
 * validated against `/^\d+$/` instead, so anything that is not genuinely a non-negative integer
 * comes back `null`. */
function parseColors(raw: string): { distinctColors: number | null; dominantColor: string | null } {
  const [countRaw, dominant] = raw.split("|");
  const distinctColors = countRaw !== undefined && /^\d+$/.test(countRaw) ? Number(countRaw) : null;
  return {
    distinctColors,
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
  // never be silently dropped just because capture.gd's own markers looked clean. This is the
  // complete, unfiltered set; `hasFatalEngineErrors` below (Final review, Major #1) is always a
  // FILTER over this same array, never a second, independent parse, so the reported set and the
  // fatal set cannot drift apart.
  const engineFindings = parseBothStreams(result);
  findings.push(...engineFindings);

  // Final review, Major #1: MCP_SHOT_SCENE now gets the same multiplicity guard every other marker
  // has — see this function's doc comment for why the positional rule that used to depend on it
  // (unguarded) is gone.
  const sceneMarker = collectMarkers(result.stderr, "MCP_SHOT_SCENE:");
  const helperRan = sceneMarker.length > 0;

  let width: number | null = null;
  let height: number | null = null;
  let distinctColors: number | null = null;
  let dominantColor: string | null = null;
  let outPath: string | null = null;
  let imageWritten = false;
  let done = false;
  let capturedFrame: number | null = null;
  let displayAvailable = true;

  if (!helperRan) {
    // P30: total absence of markers is the detection signal — the helper never reached
    // _initialize, which is what an unavailable display looks like.
    displayAvailable = false;
    findings.push(buildDisplayRequiredFinding(scenePath, "no-markers"));
  } else if (sceneMarker.length > 1) {
    // Final review, Major #1: MCP_SHOT_SCENE's own multiplicity guard — see this function's doc
    // comment.
    findings.push(buildAmbiguousFinding(scenePath, "MCP_SHOT_SCENE", sceneMarker.length));
  } else {
    // Major #1/#2: MCP_SHOT_LOADERR is checked by NAME, across the full stream, before anything
    // anchored on MCP_SHOT_LOADED's position is trusted — this is what stays correct even when a
    // forged LOADED line exists and there is no genuine one to compare it against.
    const loadErrMarker = collectMarkers(result.stderr, "MCP_SHOT_LOADERR:");
    const loadedMarker = collectMarkers(result.stderr, "MCP_SHOT_LOADED:");

    if (loadErrMarker.length > 0) {
      findings.push(buildLoadFailedFinding(scenePath, loadErrMarker[0]));
    } else if (loadedMarker.length > 1) {
      // Major #1's ported second defense: ambiguity itself is a failure, regardless of what either
      // value says.
      findings.push(buildAmbiguousFinding(scenePath, "MCP_SHOT_LOADED", loadedMarker.length));
    } else if (loadedMarker.length === 0) {
      findings.push(buildCrashedBeforeLoadFinding(scenePath));
    } else {
      const childCount = Number(loadedMarker[0]);
      if (!(Number.isFinite(childCount) && childCount >= 1)) {
        // Minor #4 / P27 regression guard: LOADED was printed, but the tree it describes is empty.
        findings.push(buildP27RegressionFinding(scenePath, Number.isFinite(childCount) ? childCount : 0));
      } else {
        // Exactly one genuine, non-regressed MCP_SHOT_LOADED — safe to anchor on its line and trust
        // everything from here on as this run's own render output, not forged content that could
        // only ever have landed earlier (inside the single MCP_SHOT_SCENE echo of scene_path).
        const loadedLineMatch = /^MCP_SHOT_LOADED:.*$/m.exec(result.stderr) as RegExpExecArray;
        const trusted = result.stderr.slice(loadedLineMatch.index);

        const nullMarker = collectMarkers(trusted, "MCP_SHOT_NULL:");
        if (nullMarker.length > 0) {
          // P29: the only reliable proof of a rendering failure.
          displayAvailable = false;
          findings.push(buildDisplayRequiredFinding(scenePath, "null-texture"));
        } else {
          const sizeMarker = collectMarkers(trusted, "MCP_SHOT_SIZE:");
          const colorsMarker = collectMarkers(trusted, "MCP_SHOT_COLORS:");
          const wroteMarker = collectMarkers(trusted, "MCP_SHOT_WROTE:");
          const doneMarker = collectMarkers(trusted, "MCP_SHOT_DONE:");

          if (sizeMarker.length > 1 || colorsMarker.length > 1 || wroteMarker.length > 1 || doneMarker.length > 1) {
            let name: string;
            let count: number;
            if (sizeMarker.length > 1) {
              name = "MCP_SHOT_SIZE";
              count = sizeMarker.length;
            } else if (colorsMarker.length > 1) {
              name = "MCP_SHOT_COLORS";
              count = colorsMarker.length;
            } else if (wroteMarker.length > 1) {
              name = "MCP_SHOT_WROTE";
              count = wroteMarker.length;
            } else {
              name = "MCP_SHOT_DONE";
              count = doneMarker.length;
            }
            findings.push(buildAmbiguousFinding(scenePath, name, count));
          } else {
            if (sizeMarker.length > 0) ({ width, height } = parseSize(sizeMarker[0]));
            if (colorsMarker.length > 0) ({ distinctColors, dominantColor } = parseColors(colorsMarker[0]));
            imageWritten = wroteMarker.length > 0;
            outPath = wroteMarker.length > 0 ? wroteMarker[0] : null;
            done = doneMarker.length > 0;
            if (done) {
              const n = Number(doneMarker[0]);
              capturedFrame = Number.isFinite(n) ? n : null;
            }

            // A post-anchor MCP_SHOT_SAVEERR is capture.gd's save_png-failed path — rendering
            // succeeded but the write to disk did not. Distinct BY NAME from a load failure.
            //
            // Final review, Minor 2: SAVEERR and "never reached DONE" are the SAME event here —
            // capture.gd returns immediately after printing SAVEERR, by design, so DONE is never
            // going to follow it. Reporting both used to pair the real cause with a speculative
            // "may have been killed before finishing" on every single save failure. Never speculate
            // when the cause is already known: buildIncompleteFinding only fires when DONE is
            // missing for some OTHER, genuinely unexplained reason.
            const saveErrMarker = collectMarkers(trusted, "MCP_SHOT_SAVEERR:");
            if (saveErrMarker.length > 0) {
              findings.push(buildSaveFailedFinding(scenePath, outPath, saveErrMarker[0]));
            } else if (!done) {
              findings.push(buildIncompleteFinding(scenePath));
            }
          }
        }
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

  // Final review, Major #1: a FILTER over the already-built `engineFindings` array — never a second,
  // independent parse (the drift the review flagged: two parses of the same text can silently
  // diverge from each other and from what `findings` actually reports). Content-based, not
  // positional: the ONLY exemption is a finding whose message is exactly the display-driver
  // negotiation error, and only when the run went on to reach MCP_SHOT_DONE (a true no-display run
  // never does, per P30, so this can never mask one). Every other engine error is fatal regardless
  // of where in the stream it appeared — including every flavour of Godot's own startup diagnostics
  // (a broken autoload, a missing autoload script, …), which is exactly the class the old positional
  // rule wrongly exempted.
  const hasFatalEngineErrors = engineFindings.some(
    (f) => f.severity === "error" && !(done && f.message === DISPLAY_NEGOTIATION_ERROR_MESSAGE)
  );

  const verdictOk =
    !result.timedOut &&
    helperRan &&
    displayAvailable &&
    done &&
    imageWritten &&
    !hasFatalEngineErrors;

  return {
    ...baseReport(result, command, findings, verdictOk),
    scenePath,
    outPath,
    width,
    height,
    frame: capturedFrame ?? Math.max(1, frame),
    imageWritten,
    distinctColors,
    dominantColor,
    looksBlank,
    displayAvailable,
  };
}

// ---------------------------------------------------------------------------------------------
// capture_screenshot
// ---------------------------------------------------------------------------------------------

/**
 * Absolute path to the runtime helper GDScript, resolved relative to THIS module rather than
 * process.cwd() — same reasoning as SCRIPT_INFO_SCRIPT/PROPERTY_CHECK_SCRIPT in csharp.ts: both
 * `src/tools/visual.ts` and its compiled `dist/tools/visual.js` sit two directories below the
 * repo root, so the same "../../scripts/runtime/…" climb finds the file whether tests run
 * against source or the published build runs against dist.
 */
const CAPTURE_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "runtime",
  "capture.gd"
);

/**
 * `scene` and `out` are both echoed into capture.gd's marker stream (MCP_SHOT_SCENE, MCP_SHOT_WROTE)
 * via env vars — a newline in either fabricates extra lines that look like real markers, the same
 * injection vector csharp.ts's NO_NEWLINE_RE guards against. Task 1's parser hardened against a
 * forged marker's CONTENT (anchoring on genuine markers by name, never trusting index 0 blindly);
 * this is the separate defense at the boundary that stops the injection from being attempted at
 * all, and per this project's history of the same defect shipping fixed-at-one-site four times
 * already, it is enforced here in the plain function too, not only in the zod schema below.
 */
const NO_NEWLINE_RE = /^[^\r\n]*$/;

/** Whether an executable named `name` exists anywhere on PATH. Used only to report observed
 * evidence (never to decide behaviour) when a capture fails for display reasons. Exported (review
 * round 1, Fix 3) so it is directly, spawn-freely testable — see tests/tools/visual.test.ts. */
export function isOnPath(name: string, env: NodeJS.ProcessEnv): boolean {
  const dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile() && (st.mode & 0o111) !== 0) return true;
    } catch {
      // Not in this directory — keep looking.
    }
  }
  return false;
}

/**
 * P30: Xvfb was measured ABSENT on the machine this capability matrix was probed from, so whether
 * a virtual display would resolve a DISPLAY_REQUIRED failure is unverified. This finding reports
 * only what was actually detected in THIS run's environment — DISPLAY, WAYLAND_DISPLAY, and
 * whether xvfb-run is on PATH — and deliberately never asserts that any of it would fix anything.
 * Exported (review round 1, Fix 3) so it is directly, spawn-freely testable.
 */
export function buildDisplayObservationFinding(env: NodeJS.ProcessEnv): Finding {
  const hasDisplay = Boolean(env.DISPLAY);
  const hasWayland = Boolean(env.WAYLAND_DISPLAY);
  const hasXvfbRun = isOnPath("xvfb-run", env);
  return {
    severity: "warning",
    source: "godot",
    message:
      `Display environment observed for this run: DISPLAY ${hasDisplay ? "set" : "unset"}, ` +
      `WAYLAND_DISPLAY ${hasWayland ? "set" : "unset"}, xvfb-run ${hasXvfbRun ? "found" : "not found"} ` +
      `on PATH. This states what was detected only — whether a virtual display would resolve this ` +
      `failure has not been verified (capability matrix P30 measured Xvfb absent on the machine ` +
      `this was probed from).`,
    file: null,
    line: null,
    column: null,
    code: null,
  };
}

/**
 * Review round 1, Fix 4: `report.outPath` (from `summariseScreenshot`'s parsing of MCP_SHOT_WROTE)
 * is the absolute filesystem path capture.gd actually wrote — exactly what `resolveInProject`
 * produced for `MCP_OUT`. Every other path-shaped field this tool reports (`scenePath`, the `out`
 * schema field itself) is project-relative or `res://`-abstract, so leaking the absolute host path
 * here is both inconsistent and mildly information-disclosing over MCP. `toResPath` already exists
 * in core/paths.ts for exactly this conversion. Kept as its own function (review round 1, Fix 4)
 * so it is testable in isolation — captureScreenshot's own use of it needs a live, windowed
 * capture to exercise end-to-end, which the reviewer verified live.
 */
export function toReportedOutPath(projectRoot: string, absOutPath: string): string {
  return toResPath(projectRoot, absOutPath);
}

export interface CaptureOptions {
  scene?: string;
  out: string;
  width?: number;
  height?: number;
  frame?: number;
  binary?: string;
  timeoutMs?: number;
}

/**
 * Capture a screenshot of a scene through capture.gd, run windowed (never `--headless` — see
 * CAPTURE_SCREENSHOT_DESCRIPTION for why there is no headless path for this).
 *
 * Every input is validated here, in the plain function, not only in the zod schema at
 * registration time — this function is directly reachable from a caller that never goes through
 * `registerVisualTools`' schema (this is exactly how it is exercised in tests/tools/visual.test.ts),
 * so the schema alone is not a complete boundary.
 */
export async function captureScreenshot(
  projectRoot: string,
  opts: CaptureOptions
): Promise<ScreenshotReport> {
  const frame = opts.frame ?? 1;
  // Review round 1, Fix 1: a bare `frame < 1` lets NaN, Infinity, and non-integers all through —
  // `NaN < 1` and `Infinity < 1` are both false, and neither is an integer. Verified live before
  // this fix: NaN and Infinity both returned ok:true, frame:1 (silently clamped downstream by
  // capture.gd's own int()/P28 clamp), and 2.9 was silently captured at frame 2 — directly
  // contradicting this function's own claim, below, that the value is "refused ... rather than
  // silently clamped".
  if (!Number.isInteger(frame) || frame < 1) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `frame must be a positive integer >= 1 (got ${frame}). Measured (capability matrix P28): ` +
        `frame 0 always captures solid black even when everything else about the run is correct, ` +
        `so it is refused here rather than silently clamped — capture.gd clamps it too, as defence ` +
        `in depth. Non-integer and non-finite values (NaN, Infinity, 2.9, …) are refused for the ` +
        `same reason: each would otherwise pass a bare "< 1" check and be silently truncated or ` +
        `clamped downstream instead of refused.`
    );
  }

  if (!NO_NEWLINE_RE.test(opts.out)) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `out must not contain a newline or carriage return: it is echoed into capture.gd's marker ` +
        `stream via MCP_OUT, and a newline there can forge extra marker lines.`
    );
  }
  if (opts.scene !== undefined && !NO_NEWLINE_RE.test(opts.scene)) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `scene must not contain a newline or carriage return: it is echoed into capture.gd's marker ` +
        `stream via MCP_SCENE, and a newline there can forge extra marker lines.`
    );
  }
  if ((opts.width === undefined) !== (opts.height === undefined)) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `width and height must be given together, or not at all (got width=${opts.width}, ` +
        `height=${opts.height}). Omit both to use the project's configured viewport size.`
    );
  }

  // Path jail first: `out` must resolve inside the project root before anything else is attempted.
  const outAbs = resolveInProject(projectRoot, opts.out);

  // Review round 1, Fix 5: checked here, before requireGodot/scene resolution, rather than left
  // for capture.gd's own save_png to discover. Verified live before this fix: a missing parent
  // directory cost a full ~600ms windowed Godot launch (render succeeded, then save_png failed
  // with error 7) before reporting the same failure this check now reports immediately. The
  // reporting was already honest either way — this only saves the spawn.
  const outDir = path.dirname(outAbs);
  if (!fs.existsSync(outDir)) {
    throw new GodotMcpError(
      "FILE_NOT_FOUND",
      `Cannot write to ${outAbs}: its parent directory ${outDir} does not exist. Create it first, ` +
        `or choose an existing directory for \`out\`.`
    );
  }

  let resScene: string;
  if (opts.scene !== undefined) {
    resScene = opts.scene.startsWith("res://") ? opts.scene : `res://${opts.scene.replace(/^\/+/, "")}`;
  } else {
    // No explicit scene: fall back to project.godot's own default, per getProjectSettings /
    // unquote (see src/tools/projects.ts's describeProject for the same lookup). Fail clearly,
    // the same way a missing project.godot does, rather than capturing something arbitrary.
    const settings = await getProjectSettings(projectRoot);
    const mainScene = unquote(settings["application/run/main_scene"]);
    if (!mainScene) {
      throw new GodotMcpError(
        "FILE_NOT_FOUND",
        `No scene was given, and project.godot under ${projectRoot} has no ` +
          `application/run/main_scene set. Pass \`scene\` explicitly.`
      );
    }
    resScene = mainScene;
  }

  if (!(await existsInProject(projectRoot, resScene))) {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such scene: ${resScene}.`);
  }

  const { binary } = await requireGodot(projectRoot, opts.binary);

  const extra: string[] = [];
  if (opts.width !== undefined && opts.height !== undefined) {
    extra.push("--resolution", `${opts.width}x${opts.height}`);
  }
  // Deliberately NOT godotArgs() (which always prepends --headless): this run must be windowed.
  // If the caller's resolved binary or flags force headless anyway, that surfaces downstream as a
  // null viewport texture and DISPLAY_REQUIRED (P29) — summariseScreenshot's own detection, not
  // duplicated here.
  const args = ["--path", projectRoot, ...extra, "--script", CAPTURE_SCRIPT];
  const command = `${binary} ${args.join(" ")}`;

  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 60_000,
    env: { ...process.env, MCP_FRAME: String(frame), MCP_SCENE: resScene, MCP_OUT: outAbs },
  });

  const report = summariseScreenshot(result, command, resScene, frame);

  // Review round 1, Fix 4: report a project-relative path, matching every other path-shaped field
  // this tool reports — see toReportedOutPath's doc comment. `report.outPath` at this point is
  // exactly what was passed as MCP_OUT (an absolute path from resolveInProject), so this always
  // succeeds by construction.
  if (report.outPath !== null) {
    report.outPath = toReportedOutPath(projectRoot, report.outPath);
  }

  // Display-state reporting: append what was actually observed, never a promise that it would
  // help — see buildDisplayObservationFinding's doc comment (P30). Additive only: summariseScreenshot
  // already decided `ok`/`displayAvailable` on its own evidence, and this never changes either.
  if (!report.displayAvailable) {
    report.findings.push(buildDisplayObservationFinding(process.env));
  }

  return report;
}

/** Exported as a constant so its wording is directly testable rather than only reachable through
 * a live MCP client. */
export const CAPTURE_SCREENSHOT_DESCRIPTION =
  "Capture a screenshot of a scene: runs it windowed (never `--headless` — there is no headless " +
    "rendering path for this) through a small runtime helper, waits `frame` frames, then reads " +
    "back the viewport texture and writes it to `out` as a PNG. `frame` must be >= 1: measured " +
    "(capability matrix P28), frame 0 always captures solid black even when everything else about " +
    "the run is correct, so 0 is refused rather than silently clamped. `out` is resolved through " +
    "the project path jail and must be inside the project root; `scene` defaults to project.godot's " +
    "application/run/main_scene when omitted, and the call fails clearly if neither is available " +
    "rather than capturing something arbitrary. This tool takes no `dry_run`: the spec defines " +
    "dry_run as returning a unified diff, which is meaningless for a PNG, and this tool produces an " +
    "artifact rather than editing a project source file. When a capture fails for display reasons, " +
    "the report states only what was actually observed in the environment — whether DISPLAY and " +
    "WAYLAND_DISPLAY are set, and whether xvfb-run is on PATH — as evidence, not a remedy: whether " +
    "a virtual display would resolve the failure has not been verified on the environment this was " +
    "measured from. Fail-safe, with one narrow, measured exception: an unrelated engine error " +
    "printed anywhere during the run also sets ok: false, EXCEPT a display-driver negotiation error " +
    "(\"X11 Display is not available\") that the run recovered from on its own (e.g. falling back " +
    "to Wayland) and still completed — check `findings` for why before trusting ok alone.";

export function registerVisualTools(server: McpServer): void {
  server.registerTool(
    "capture_screenshot",
    {
      description: CAPTURE_SCREENSHOT_DESCRIPTION,
      inputSchema: {
        out: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").describe(
          'Output PNG path inside the project, e.g. "captures/shot.png" or "res://captures/shot.png". ' +
            "Resolved through the project path jail; must land inside the project root."
        ),
        scene: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").optional().describe(
          'Scene to capture, e.g. "res://scenes/Main.tscn". Defaults to application/run/main_scene ' +
            "from project.godot; fails clearly if neither is available."
        ),
        frame: z.number().int().min(1, "frame must be >= 1: frame 0 always captures solid black (P28), so it is refused rather than silently clamped").optional().describe(
          "Frame to capture, counted from scene load; default 1. Must be >= 1 — 0 is refused, not " +
            "clamped, because it always captures solid black (measured, P28)."
        ),
        width: z.number().int().min(1).optional().describe(
          "Viewport width override, passed via --resolution. Must be given together with `height`."
        ),
        height: z.number().int().min(1).optional().describe(
          "Viewport height override, passed via --resolution. Must be given together with `width`."
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the capture to complete; default 60000. Reporting " +
            "timeout as a failed run is guaranteed."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ out, scene, frame, width, height, project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await captureScreenshot(root, {
          out,
          scene,
          frame,
          width,
          height,
          timeoutMs: timeout_ms,
          binary,
        });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
