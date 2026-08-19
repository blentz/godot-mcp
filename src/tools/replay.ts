import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runProcess, type RunResult } from "../cli/process.js";
import { parseBothStreams, type Finding } from "../cli/parse.js";
import { collectMarkers } from "../cli/markers.js";
import { godotArgs, requireGodot } from "../cli/godot.js";
import { getProjectSettings } from "./project-config.js";
import { unquote } from "../scene/model.js";
import { existsInProject } from "../scene/io.js";
import { GodotMcpError } from "../core/errors.js";
import { ok, fail, requireProjectRoot } from "./shared.js";
import { baseReport, type ToolReport } from "./report.js";

/**
 * Pure, testable summary of a scripts/runtime/replay.gd run.
 *
 * Three measured facts govern this summariser (capability matrix P27, P32-P34, probed before
 * Phase 4b was planned):
 *
 * - P32 (the reason replay.gd exists at all): `Input.action_press()` updates action state — a
 *   node polling `Input.is_action_pressed()` moves correctly — but NEVER calls `_input`, measured
 *   `input_calls: 0`. replay.gd instead synthesizes a real `InputEvent` from
 *   `InputMap.action_get_events(action)[0].duplicate()` and feeds it through
 *   `Input.parse_input_event()`, which drives both the polling AND the `_input`/`_unhandled_input`
 *   paths. `MCP_RP_EVENT`'s `status` field (`"delivered"` iff the event was actually fed) is what
 *   lets this summariser tell a caller their action never reached the tree at all, rather than
 *   silently reporting a partial replay as complete.
 * - P33 (null vs. absent): a property explicitly set to `null` and one never declared both read as
 *   `null` through `get()`/`var_to_str()` — only `name in target` tells them apart. `MCP_RP_STATE`
 *   carries that as an explicit `present` field, and this summariser NEVER infers presence from
 *   whether `value` looks null — collapsing the two would tell a caller who typo'd a property name
 *   that their property exists and is null, rather than that it does not exist. Also measured:
 *   `Vector2` serialises through `JSON.stringify` as the STRING `"(20.0, 0.0)"` — `value` is kept
 *   verbatim as that raw marker text, never re-parsed into a structured shape that does not exist.
 * - P34: a bare project already reports 91 built-in `ui_*` actions, so `InputMap.has_action(name)`
 *   succeeding proves nothing about the project the caller intended to test. Failing is still
 *   conclusive — `MCP_RP_EVENT`'s `no_such_action` status is trusted as a genuine failure.
 *
 * P27 (standing regression guard, same as capture.gd/csharp helpers): a `-s script.gd` run
 * replaces Godot's main loop, so without `add_child`-ing the instantiated scene the tree stays
 * empty and the run STILL produces plausible frame/state output. `MCP_RP_LOADED`'s own value (the
 * child count) is what tells a genuine mount apart from this regression — a run that prints
 * `MCP_RP_LOADED: 0` is treated as a full failure, not a partial success, exactly as
 * `summariseScreenshot`/`summariseScriptInfo` already do for their own LOADED markers.
 *
 * Review round 1, CRITICAL #1/#2 (fixed in the wire format, not the parser): `MCP_RP_EVENT` and
 * `MCP_RP_STATE` used to be hand-assembled as pipe-joined text (`frame|action|pressed|status`,
 * `node|property|present|value|type`). Two of those fields carry ARBITRARY data the caller does
 * not fully control the shape of — `value` is `JSON.stringify()` of a live game property (a
 * String, Dictionary, or Array can legitimately contain `"|"`: a save key, a dialogue line, a
 * tag), and `action`/`node` reach the helper from the caller's schedule/dump request (and Godot
 * itself does not forbid `"|"` in a real node NAME either). Reproduced live against the pre-fix
 * helper: a property `{"k|1": "v|2"}` silently TRUNCATED `value` and FABRICATED `type` out of
 * value fragments (`ok: true`, zero findings); a forged `action: "nope|true|delivered"` flipped
 * `delivered` to `true` for an action the helper had actually rejected as `no_such_action`,
 * inverting the one P32/P34 signal this tool exists to report; a forged `node` path additionally
 * suppressed the `NODE_NOT_FOUND` finding entirely. `NO_NEWLINE_RE` (csharp.ts's/visual.ts's
 * defence against a *newline* forging a whole new marker LINE) does not cover any of this: a pipe
 * is not a newline, and the corruption case (#1) is not an attack at all, just ordinary data.
 * Fixed by changing what the line CARRIES, not by validating it harder at a boundary that cannot
 * see game data: `MCP_RP_EVENT`/`MCP_RP_STATE` now each print ONE `JSON.stringify()`-encoded
 * object per line, with `action`/`node`/`value` as JSON STRING VALUES rather than spliced into a
 * delimited line — any `"|"`, quote, or newline inside them is escaped by the encoder, so there is
 * no byte sequence a caller-controlled value can contain that introduces a new key or a new line.
 * Re-verified live after the fix: the same pipe-bearing properties, the same forged `node`/
 * `action` strings, and a `node` value containing an embedded newline plus a forged marker line
 * all round-trip through `JSON.parse` exactly, with the newline appearing in the raw stderr bytes
 * as the two-character escape `\n`, never a real line break. The marker PREFIX (`MCP_RP_EVENT: `,
 * `MCP_RP_STATE: `) is unaffected, so anchoring and the multiplicity guards below are unchanged.
 *
 * Review round 1, MAJOR #3: replay.gd prints `MCP_RP_ERROR` when `MCP_SCHEDULE` is not a valid
 * JSON array (including the literal JSON `null`) — and used to `return` from `_initialize()`
 * immediately after, skipping the `MCP_DUMP` parse too — but this summariser never read that
 * marker at all. `_root_node` is still non-null in that case, so `_process` ran to completion and
 * printed `MCP_RP_FRAMES`/`MCP_RP_DONE` regardless: a run that replayed nothing and dumped nothing
 * reported `ok: true` with empty `events`/`state` and zero findings. `MCP_RP_ERROR` is now read
 * from the trusted (post-`MCP_RP_LOADED`) region — where replay.gd always prints it, since the
 * schedule/dump parse happens after the mount — and its presence is unconditionally fatal.
 *
 * Review round 1, MINOR #4 (fixed in replay.gd, not here): a schedule that is valid JSON but not
 * an array (an Object, a bare number, a bare string) used to reach `for entry in sched_json` and
 * die on an incidental `SCRIPT ERROR` rather than a deliberate one. replay.gd now checks
 * `typeof(sched_json) != TYPE_ARRAY` explicitly and reports it through the same `MCP_RP_ERROR`
 * channel Major #3 wired up, so this summariser needed no separate handling — one fix covers both.
 *
 * Review round 1, MINOR #5 (fixed in replay.gd, not here): a schedule entry whose `frame` is `<= 0`
 * can never fire (`_n` starts at 1) and used to be silently absorbed with zero trace in the marker
 * stream. replay.gd now also reports it via `MCP_RP_ERROR`, so it is fatal here for the same
 * reason Major #3 is — a schedule entry that cannot run is exactly as untrustworthy as a schedule
 * that could not be parsed at all. (Task 2's input boundary is still expected to reject this
 * before the helper is even spawned; this is defence in depth at the layer below it.)
 *
 * Marker anchoring follows the same convention as visual.ts/csharp.ts: `MCP_RP_SCENE` (the
 * helper's first, unconditional line), `MCP_RP_LOADED`, and (review round 1, MINOR #6 — brought up
 * to the same standard as every other scalar marker here) `MCP_RP_LOADERR` each get a multiplicity
 * guard (more than one occurrence is ambiguous — positive evidence of a forged marker line, never
 * trusted enough to compute a verdict from), and once a single genuine `MCP_RP_LOADED` line is
 * established, every event/state/frame/error/done marker is read only from the text AT OR AFTER
 * that line — a forged marker planted earlier in the stream (e.g. via a caller-controlled value
 * echoed into an earlier marker) can never be attributed to this run's real result.
 *
 * Markers are read from stderr only (replay.gd emits every one via `printerr()`, per Phase 2's
 * one-stream rule for marker/diagnostic correlation), and the run is trusted complete only when
 * `MCP_RP_DONE` was actually seen. A timeout always gets its own explicit finding, and every finding
 * collected before it fired is preserved, never discarded.
 */
export interface ReplayEvent {
  frame: number;
  action: string;
  pressed: boolean;
  delivered: boolean;
}

export interface StateEntry {
  node: string;
  /** Review round 2 (final phase review), Fix 3: whether `node` itself was resolved in the scene,
   * as a STRUCTURAL key separate from `property`. Before this field existed, an unresolved node
   * was reported by writing the sentinel string `"<no_node>"` INTO `property` — which collided
   * with a caller who genuinely wanted to dump a property actually named `<no_node>` (measured
   * live: it produced a false NODE_NOT_FOUND for a perfectly good node). Same reasoning as the
   * Task 1 Critical #1/#2 pipe-delimiter fix: control information must never live in a field that
   * also carries caller-supplied data. */
  nodeFound: boolean;
  /** The property name that was read, or `null` when `nodeFound` is `false` — there is no property
   * being read when the node itself could not be resolved. */
  property: string | null;
  /** P33: whether the property genuinely exists on the node (`name in target`), kept distinct from
   * whether `value` merely reads as null. Always `false` when `nodeFound` is `false`. */
  present: boolean;
  /** The raw `JSON.stringify()` text replay.gd printed, verbatim — e.g. a Vector2 comes through as
   * the STRING `"(20.0, 0.0)"`, not a structured object (P33). Always `null` when `present` is
   * `false`: there is no value to report for a property that does not exist. */
  value: string | null;
  /** `type_string(typeof(v))`, e.g. "Vector2", "int", "Nil". Always `null` when `present` is
   * `false`, matching `value`. */
  type: string | null;
}

export interface ReplayReport extends ToolReport {
  scenePath: string;
  framesRun: number;
  events: ReplayEvent[];
  state: StateEntry[];
}

/** replay.gd's very first line, printed unconditionally before load() is ever attempted — the same
 * "first marker proves _initialize() was reached" reasoning script_info.gd/capture.gd's own first
 * markers use. Its total absence means Godot never reached the script at all. */
function buildHelperDidNotRunFinding(scenePath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `replay.gd produced no evidence it ran for ${scenePath}: no MCP_RP_SCENE marker (the ` +
      `helper's first, unconditional line) was seen. Godot may have failed to start or crashed ` +
      `before reaching the script.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** More than one occurrence of a marker that should appear exactly once is never legitimate —
 * positive evidence of a forged marker line rather than a genuine result. Ported from
 * csharp.ts/visual.ts's identical guards: treat ambiguity itself as a failure rather than trusting
 * index 0. */
function buildAmbiguousFinding(scenePath: string, markerName: string, count: number): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `replay.gd printed ${count} ${markerName} markers for ${scenePath} — expected exactly one. ` +
      `This may indicate a forged marker line rather than a genuine result, so no verdict can be ` +
      `trusted.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** The TRUE cause of a load/instantiate failure, read from the genuinely-named MCP_RP_LOADERR
 * marker — never inferred from a later marker's position, matching capture.gd's MCP_SHOT_LOADERR
 * handling in visual.ts. */
function buildLoadFailedFinding(scenePath: string, loadErrMessage: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `replay.gd could not load ${scenePath}: ${loadErrMessage}.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** The helper started (MCP_RP_SCENE was printed) but reached neither MCP_RP_LOADED nor
 * MCP_RP_LOADERR — crashed for some other reason before either outcome was established. */
function buildCrashedBeforeLoadFinding(scenePath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `replay.gd started for ${scenePath} (MCP_RP_SCENE was printed) but never printed ` +
      `MCP_RP_LOADED or MCP_RP_LOADERR — it may have crashed before either outcome was ` +
      `established. Whether the scene would have loaded has not been established.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** P27's exact regression signature surviving as far as this marker: MCP_RP_LOADED was printed,
 * but its own child-count value is < 1 — the scene was never actually added to the tree. Treated
 * as a full failure, not a partial success — none of the event/state data that follows in the
 * stream is trustworthy scene content when the scene was never in the tree to begin with. */
function buildP27RegressionFinding(scenePath: string, childCount: number): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `replay.gd printed MCP_RP_LOADED: ${childCount} for ${scenePath} — the scene was not ` +
      `actually added to the tree (P27's exact regression signature: get_root() has no children). ` +
      `Any events or state that follow in this stream were not acting on real scene content.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** The helper reached a real mount (MCP_RP_LOADED was seen and valid) but never printed
 * MCP_RP_DONE — killed or crashed before finishing, so whatever partial event/state evidence
 * arrived must not be read as a completed, trustworthy replay. */
function buildIncompleteFinding(scenePath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `replay.gd never reached its MCP_RP_DONE marker for ${scenePath} — the run may have been ` +
      `killed before finishing, so any events or state captured so far are not confirmed complete.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** A timeout must always explain itself with a finding, even when every other marker (including
 * MCP_RP_DONE) had already landed before Godot hung on shutdown — matching every other Tier B
 * summariser in this codebase. */
function buildTimeoutFinding(scenePath: string, durationMs: number): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `replay_input timed out after ${durationMs}ms replaying ${scenePath}.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** P32: an action the schedule named could not actually be delivered — either it does not exist in
 * this project's InputMap at all (P34: failing IS conclusive, unlike has_action succeeding, which
 * proves nothing against the 91 built-in ui_* actions), or it exists but has no bound events to
 * synthesize from. Either way, the caller's schedule asked for something that could not happen, so
 * this is reported as a failure rather than silently omitted from `events`. */
function buildUndeliveredEventFinding(scenePath: string, ev: ReplayEvent, status: string): Finding {
  const reason =
    status === "no_such_action"
      ? `"${ev.action}" is not a defined action in this project's InputMap`
      : status === "action_has_no_events"
        ? `"${ev.action}" is defined but has no input events bound to synthesize from`
        : `replay.gd reported status "${status}"`;
  return {
    severity: "error",
    source: "godot",
    message:
      `Scheduled action "${ev.action}" at frame ${ev.frame} was not delivered: ${reason}. Per the ` +
      `measured capability matrix (P32/P34), this means neither Input.is_action_pressed() polling ` +
      `nor _input()/_unhandled_input() ever saw this event.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** A `dump` node path that `get_node_or_null()` could not resolve — distinct BY THE STRUCTURAL
 * `nodeFound` FIELD (review round 2, Fix 3 — previously the sentinel string `<no_node>` lived IN
 * `property`, which collided with a caller who genuinely wanted to dump a property actually named
 * `<no_node>`) from a property that genuinely does not exist on a node that WAS found. Collapsing
 * the two would send a caller hunting for a typo in the wrong name — matching
 * validate_node_property's node-vs-property distinction on the sibling tool. */
function buildNodeNotFoundFinding(scenePath: string, nodePath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `No node at "${nodePath}": replay.gd could not find it in the instantiated scene.`,
    file: scenePath,
    line: null,
    column: null,
    code: "NODE_NOT_FOUND",
  };
}

/** Review round 1, MAJOR #3/MINOR #4/MINOR #5: replay.gd's one catch-all "this run could not fully
 * honour the caller's schedule" signal — an invalid/non-array MCP_SCHEDULE, or an individual entry
 * whose frame could never fire. Whatever `events`/`state` this run did manage to collect is real
 * (they are still read from the trusted region), but never a COMPLETE answer to what the caller
 * asked for, so this is unconditionally fatal rather than merged silently into a clean result. */
function buildScheduleErrorFinding(scenePath: string, message: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `replay.gd reported a problem with the schedule for ${scenePath}: ${message}. Any events or ` +
      `state in this result are not a complete replay of what was requested.`,
    file: scenePath,
    line: null,
    column: null,
    code: "PARSE_FAILED",
  };
}

/** A MCP_RP_EVENT/MCP_RP_STATE line that does not decode as the JSON object replay.gd always
 * prints (Critical #1/#2's fix). Should never happen from a genuine run — this is a defence-in-
 * depth backstop, not a case any live test is expected to reach, but a parser must never crash or
 * silently drop data it cannot make sense of. */
function buildMalformedMarkerFinding(scenePath: string, markerName: string, raw: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `replay.gd printed a ${markerName} marker for ${scenePath} that did not decode as the ` +
      `expected JSON object: ${raw}. This should never happen from a genuine run; no verdict can ` +
      `be trusted from it.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** Parses one MCP_RP_EVENT marker value — a single JSON object,
 * `{"frame":n,"action":s,"pressed":b,"status":s}`, where `status` is `"delivered"`,
 * `"no_such_action"`, or `"action_has_no_events"` (Critical #1/#2's fix: no longer a pipe-joined
 * line, since `action` is arbitrary caller/project data that a delimiter cannot safely carry).
 * Returns `null` (never throws) for anything that doesn't decode as that exact shape. */
function parseEvent(raw: string): { event: ReplayEvent; status: string } | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof obj !== "object" || obj === null) return null;
  const o = obj as Record<string, unknown>;
  if (
    typeof o.frame !== "number" ||
    typeof o.action !== "string" ||
    typeof o.pressed !== "boolean" ||
    typeof o.status !== "string"
  ) {
    return null;
  }
  return {
    event: { frame: o.frame, action: o.action, pressed: o.pressed, delivered: o.status === "delivered" },
    status: o.status,
  };
}

/** Parses one MCP_RP_STATE marker value — a single JSON object,
 * `{"node":s,"node_found":b,"property":s|null,"present":b,"value":s|null,"type":s|null}` (Critical
 * #1/#2's fix: no longer a pipe-joined line, since `value` is `JSON.stringify()` of arbitrary game
 * data and `node`/`property` are caller/scene data, none of which a delimiter can safely carry).
 * Returns `null` (never throws) for anything that doesn't decode as that exact shape. P33:
 * `value`/`type` are only meaningful when `present` is `true` — replay.gd always prints them
 * `null` otherwise, and this parser never invents a value when they are absent from the object.
 * Review round 2, Fix 3: `node_found` is required (a genuine marker always carries it) and
 * `property` is nullable — replay.gd prints `property: null` exactly when `node_found` is `false`,
 * since there is no property being read when the node itself could not be resolved. */
function parseState(raw: string): StateEntry | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof obj !== "object" || obj === null) return null;
  const o = obj as Record<string, unknown>;
  if (
    typeof o.node !== "string" ||
    typeof o.node_found !== "boolean" ||
    !(o.property === null || typeof o.property === "string") ||
    typeof o.present !== "boolean" ||
    !(o.value === null || typeof o.value === "string") ||
    !(o.type === null || typeof o.type === "string")
  ) {
    return null;
  }
  return {
    node: o.node,
    nodeFound: o.node_found,
    property: o.property as string | null,
    present: o.present,
    value: o.value as string | null,
    type: o.type as string | null,
  };
}

export function summariseReplay(result: RunResult, command: string, scenePath: string): ReplayReport {
  const findings: Finding[] = [];

  // Every other Tier B tool parses Godot's own ERROR:/WARNING: diagnostics unconditionally, ahead
  // of any marker-based branch — an unrelated engine error printed anywhere during the run must
  // never be silently dropped just because replay.gd's own markers looked clean.
  const engineFindings = parseBothStreams(result);
  findings.push(...engineFindings);
  const hasEngineErrors = engineFindings.some((f) => f.severity === "error");

  const sceneMarker = collectMarkers(result.stderr, "MCP_RP_SCENE:");
  const helperRan = sceneMarker.length > 0;

  let framesRun = 0;
  let events: ReplayEvent[] = [];
  let state: StateEntry[] = [];
  let done = false;
  let loaded = false;
  let ambiguous = false;
  let hasUndeliveredEvent = false;
  let hasMissingNode = false;
  let hasScheduleError = false;
  let hasMalformedMarker = false;

  if (!helperRan) {
    findings.push(buildHelperDidNotRunFinding(scenePath));
  } else if (sceneMarker.length > 1) {
    ambiguous = true;
    findings.push(buildAmbiguousFinding(scenePath, "MCP_RP_SCENE", sceneMarker.length));
  } else {
    // MCP_RP_LOADERR is checked by NAME, across the full stream, before anything anchored on
    // MCP_RP_LOADED's position is trusted — this is what stays correct even when a forged LOADED
    // line exists and there is no genuine one to compare it against (visual.ts's Major #1/#2
    // reasoning, ported here).
    const loadErrMarker = collectMarkers(result.stderr, "MCP_RP_LOADERR:");
    const loadedMarker = collectMarkers(result.stderr, "MCP_RP_LOADED:");

    if (loadErrMarker.length > 1) {
      // Review round 1, MINOR #6: brought up to the same multiplicity-guard standard as every
      // other scalar marker here, rather than trusting loadErrMarker[0] unconditionally.
      ambiguous = true;
      findings.push(buildAmbiguousFinding(scenePath, "MCP_RP_LOADERR", loadErrMarker.length));
    } else if (loadErrMarker.length === 1) {
      findings.push(buildLoadFailedFinding(scenePath, loadErrMarker[0]));
    } else if (loadedMarker.length > 1) {
      ambiguous = true;
      findings.push(buildAmbiguousFinding(scenePath, "MCP_RP_LOADED", loadedMarker.length));
    } else if (loadedMarker.length === 0) {
      findings.push(buildCrashedBeforeLoadFinding(scenePath));
    } else {
      const childCount = Number(loadedMarker[0]);
      if (!(Number.isFinite(childCount) && childCount >= 1)) {
        // P27 regression guard: LOADED was printed, but the tree it describes is empty.
        findings.push(buildP27RegressionFinding(scenePath, Number.isFinite(childCount) ? childCount : 0));
      } else {
        loaded = true;
        // Exactly one genuine, non-regressed MCP_RP_LOADED — safe to anchor on its line and trust
        // everything from here on as this run's own event/state/frame output, never a forged
        // marker that could only ever have landed earlier in the stream.
        const loadedLineMatch = /^MCP_RP_LOADED:.*$/m.exec(result.stderr) as RegExpExecArray;
        const trusted = result.stderr.slice(loadedLineMatch.index);

        const framesMarker = collectMarkers(trusted, "MCP_RP_FRAMES:");
        const doneMarker = collectMarkers(trusted, "MCP_RP_DONE:");

        if (framesMarker.length > 1 || doneMarker.length > 1) {
          ambiguous = true;
          findings.push(
            buildAmbiguousFinding(
              scenePath,
              framesMarker.length > 1 ? "MCP_RP_FRAMES" : "MCP_RP_DONE",
              Math.max(framesMarker.length, doneMarker.length)
            )
          );
        } else {
          framesRun = framesMarker.length > 0 ? Number(framesMarker[0]) || 0 : 0;
          done = doneMarker.length > 0;

          // Review round 1, MAJOR #3/MINOR #4/MINOR #5: replay.gd's one catch-all "could not fully
          // honour the schedule" signal — read unconditionally, never gated behind anything else
          // in this branch, exactly like every other marker here.
          const scheduleErrorMarker = collectMarkers(trusted, "MCP_RP_ERROR:");
          hasScheduleError = scheduleErrorMarker.length > 0;
          for (const message of scheduleErrorMarker) {
            findings.push(buildScheduleErrorFinding(scenePath, message));
          }

          events = [];
          for (const raw of collectMarkers(trusted, "MCP_RP_EVENT:")) {
            const parsed = parseEvent(raw);
            if (parsed === null) {
              hasMalformedMarker = true;
              findings.push(buildMalformedMarkerFinding(scenePath, "MCP_RP_EVENT", raw));
              continue;
            }
            events.push(parsed.event);
            if (!parsed.event.delivered) {
              hasUndeliveredEvent = true;
              findings.push(buildUndeliveredEventFinding(scenePath, parsed.event, parsed.status));
            }
          }

          state = [];
          for (const raw of collectMarkers(trusted, "MCP_RP_STATE:")) {
            const entry = parseState(raw);
            if (entry === null) {
              hasMalformedMarker = true;
              findings.push(buildMalformedMarkerFinding(scenePath, "MCP_RP_STATE", raw));
              continue;
            }
            state.push(entry);
            // Review round 2, Fix 3: `nodeFound` is a structural field, out of band from
            // `property` — replay.gd's own marker for "this dump target could not be resolved",
            // distinct from an absent property (which reports a real, existing node with
            // present:false instead). No longer keyed off a sentinel VALUE in `property`, which
            // used to collide with a caller genuinely naming a property `<no_node>`.
            if (!entry.nodeFound) {
              hasMissingNode = true;
              findings.push(buildNodeNotFoundFinding(scenePath, entry.node));
            }
          }

          if (!done) {
            findings.push(buildIncompleteFinding(scenePath));
          }
        }
      }
    }
  }

  // A timeout always explains itself, even if every marker including MCP_RP_DONE had already
  // arrived before Godot hung on shutdown — timedOut must never be the only signal of failure, and
  // findings collected above are never discarded.
  if (result.timedOut) {
    findings.push(buildTimeoutFinding(scenePath, result.durationMs));
  }

  const verdictOk =
    !result.timedOut &&
    helperRan &&
    !ambiguous &&
    loaded &&
    done &&
    !hasUndeliveredEvent &&
    !hasMissingNode &&
    !hasScheduleError &&
    !hasMalformedMarker &&
    !hasEngineErrors;

  return {
    ...baseReport(result, command, findings, verdictOk),
    scenePath,
    framesRun,
    events,
    state,
  };
}

// ---------------------------------------------------------------------------------------------
// replay_input
// ---------------------------------------------------------------------------------------------

/**
 * Absolute path to the runtime helper GDScript, resolved relative to THIS module rather than
 * process.cwd() — same reasoning as CAPTURE_SCRIPT/SCRIPT_INFO_SCRIPT: both `src/tools/replay.ts`
 * and its compiled `dist/tools/replay.js` sit two directories below the repo root, so the same
 * "../../scripts/runtime/…" climb finds the file whether tests run against source or the
 * published build runs against dist.
 */
const REPLAY_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "runtime",
  "replay.gd"
);

/**
 * `scene`, schedule `action`, dump `node`, and dump `property` names all reach replay.gd through
 * environment variables and are echoed into its marker stream — a newline in any of them fabricates
 * an extra line that looks like a real marker, the same injection vector csharp.ts/visual.ts's
 * NO_NEWLINE_RE guards against. Unlike those tools, a literal "|" is deliberately NOT rejected here
 * (Task 1's Critical #1/#2 fix): the marker wire format is one JSON object per line, and Godot
 * itself permits "|" in a real node name, so rejecting it would wrongly refuse legitimate input.
 */
const NO_NEWLINE_RE = /^[^\r\n]*$/;

export interface ScheduleEntry {
  frame: number;
  action: string;
  pressed: boolean;
}

export interface DumpSpec {
  node: string;
  properties: string[];
}

export interface ReplayOptions {
  scene?: string;
  schedule: ScheduleEntry[];
  dump?: DumpSpec[];
  frames?: number;
  binary?: string;
  timeoutMs?: number;
}

/**
 * Replay a scripted input schedule against a scene through replay.gd, and optionally dump node
 * property state at the end of the run.
 *
 * Every input is validated here, in the plain function, not only in the zod schema at
 * registration time — this function is directly reachable from a caller that never goes through
 * `registerReplayTools`' schema, which is exactly how it is exercised in
 * tests/tools/replay.test.ts.
 *
 * Validation order matters: `schedule` must be a non-empty array before anything else is
 * inspected (an empty schedule is a caller mistake, not a no-op run — Math.max() over an empty
 * array is -Infinity, which would otherwise corrupt the `frames` default below). Each entry's
 * `frame` is checked with `!Number.isInteger(f) || f < 1`, never a bare `f < 1`: a bare check lets
 * NaN and Infinity through as "not less than 1", and silently truncates a fractional frame like 2.9
 * downstream instead of refusing it — the same defect Phase 4's capture_screenshot fixed for its
 * own `frame` parameter (see captureScreenshot's Fix 1). `frames` (the total run length) defaults
 * to one past the latest scheduled frame, and any scheduled frame beyond it is rejected outright —
 * a schedule entry that can never fire is a caller error worth naming, not a silent no-op.
 */
export async function replayInput(projectRoot: string, opts: ReplayOptions): Promise<ReplayReport> {
  if (!Array.isArray(opts.schedule) || opts.schedule.length === 0) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      "schedule must be a non-empty array of {frame, action, pressed} entries. An empty schedule " +
        "is a caller mistake, not a no-op run."
    );
  }

  for (const entry of opts.schedule) {
    if (!Number.isInteger(entry.frame) || entry.frame < 1) {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `schedule frame must be a positive integer >= 1 (got ${entry.frame}). Non-integer and ` +
          `non-finite values (NaN, Infinity, 2.9, …) are refused rather than silently truncated or ` +
          `clamped downstream.`
      );
    }
    // Review round 2 (final phase review), Fix 2: `NO_NEWLINE_RE.test()` coerces its argument via
    // `ToString`, so a non-string `action` (e.g. `123`) used to slide straight past this check as
    // "123" and reach replay.gd, which died on a raw `Nonexistent 'bool' constructor`-class GDScript
    // error — reported honestly (nothing was fabricated), but not as the clean PARSE_FAILED every
    // other malformed input in this function gets. Checked BEFORE the newline test, which is what
    // would otherwise silently coerce it.
    if (typeof entry.action !== "string") {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `schedule action must be a string naming an InputMap action; got ${JSON.stringify(entry.action)}.`
      );
    }
    if (!NO_NEWLINE_RE.test(entry.action)) {
      // Review round 1, Info 4: interpolating the raw string here means a `\r` is consumed when the
      // message is rendered (a terminal, a log line) — `"a\rb"` prints as `"ab"`, naming a value the
      // caller never sent. JSON.stringify() keeps `\r`/`\n` visible as their two-character escapes.
      throw new GodotMcpError(
        "PARSE_FAILED",
        `schedule action ${JSON.stringify(entry.action)} must not contain a newline or carriage ` +
          `return: it is echoed into replay.gd's marker stream, and a newline there can forge extra ` +
          `marker lines.`
      );
    }
    // Review round 2 (final phase review), Fix 1: `pressed` had NO type guard at all — omitting it
    // reached replay.gd's own `entry.get("pressed", true)`, which silently supplied a PRESS
    // (measured live: ok:true, delivered:true, zero findings, for a caller who never said what they
    // wanted delivered). A non-boolean explicit value (e.g. the string "false", or `0`) is the exact
    // sibling of Fix 2's `action` gap and dies the same raw-GDScript-error way. Both are closed by
    // one strict `typeof` check, which also catches the missing case (`typeof undefined !==
    // "boolean"`).
    if (typeof entry.pressed !== "boolean") {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `schedule entry for action ${JSON.stringify(entry.action)} must have a boolean \`pressed\`; ` +
          `got ${JSON.stringify(entry.pressed)}. Omitting it is not a safe default — replay.gd would ` +
          `otherwise silently supply a press.`
      );
    }
  }

  const maxScheduledFrame = Math.max(...opts.schedule.map((e) => e.frame));
  const frames = opts.frames ?? maxScheduledFrame + 1;
  if (!Number.isInteger(frames) || frames < 1) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `frames must be a positive integer >= 1 (got ${frames}).`
    );
  }
  // Review round 1, Major: `frames === maxScheduledFrame` used to slip past a bare `>` check, and
  // is just as broken as a scheduled frame beyond `frames` — replay.gd's `_process` emits the
  // frame's events and then, in that SAME iteration, calls `_dump_state()` before the engine has
  // actually delivered the synthesized InputEvent. Measured on the fixture project: `{frames:3,
  // schedule:[{frame:3}]}` reports `delivered:true` for the event AND `input_events:0` in the dump
  // — a silent wrong answer, not a caller mistake that gets named. `{frames:4, schedule:[{frame:3}]}`
  // (which is exactly what the default, max+1, already produces) reports `input_events:1`. So the
  // guard must reject `frames <= maxScheduledFrame`, not merely `frames < maxScheduledFrame`.
  if (maxScheduledFrame >= frames) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `schedule entry at frame ${maxScheduledFrame} would never have an observable effect: the run ` +
        `is only ${frames} frames long, and replay.gd dumps state in the SAME _process iteration ` +
        `that emits an action's events — an input delivered on the final frame is applied to the ` +
        `engine but the dump runs before its effect can appear (measured: frames equal to the last ` +
        `scheduled frame reports the event delivered while the corresponding state shows nothing ` +
        `happened). Raise \`frames\` to at least ${maxScheduledFrame + 1}, or lower the schedule entry.`
    );
  }

  // Review round 1, Minor 2: `opts.schedule` gets an `Array.isArray` guard above; `opts.dump` — its
  // sibling, and the other value in this same function that is iterated with `for` — did not, so a
  // malformed `dump` (a string, or an entry missing `properties`) fell straight through to a raw
  // `TypeError` from `replay.gd`'s own iteration logic rather than a `GodotMcpError`. Guarded the
  // same way, at the same point, for the same reason.
  if (opts.dump !== undefined && !Array.isArray(opts.dump)) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `dump must be an array of {node, properties} entries when given (got ${typeof opts.dump}).`
    );
  }
  const dump = opts.dump ?? [];
  for (const spec of dump) {
    // Review round 1, Minor 3: a `dump` entry with no `node` is not a shape defect zod alone can be
    // relied on to catch at this layer — `NO_NEWLINE_RE.test(undefined)` coerces to the string
    // "undefined" and passes, and replay.gd's own `spec.get("node", ".")` silently substitutes the
    // scene root. Measured: `dump: [{ properties: ["input_events"] }]` returned state for `.` with
    // `ok:true` — state for a node the caller never named. Rejected here instead.
    if (typeof spec.node !== "string") {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `Each dump entry must have a \`node\` (string) naming the node to read from; got ` +
          `${JSON.stringify(spec.node)}. Without it, replay.gd silently substitutes the scene root.`
      );
    }
    if (!NO_NEWLINE_RE.test(spec.node)) {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `dump node ${JSON.stringify(spec.node)} must not contain a newline or carriage return: it ` +
          `is echoed into replay.gd's marker stream, and a newline there can forge extra marker lines.`
      );
    }
    // Review round 1, Minor 2 (continued): `properties` itself needs the same array guard `dump`
    // just got — an entry missing it (or carrying a non-array) used to reach `for (const property of
    // spec.properties)` and throw `TypeError: spec.properties is not iterable`.
    if (!Array.isArray(spec.properties)) {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `dump entry for node ${JSON.stringify(spec.node)} must have a \`properties\` array (got ` +
          `${typeof spec.properties}).`
      );
    }
    // Review round 1, Info 5: an empty `properties` array used to run as a silent no-op, which sits
    // oddly beside this same function's own reasoning for rejecting an empty `schedule` — a caller
    // mistake worth naming, not a no-op run. Made consistent.
    if (spec.properties.length === 0) {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `dump entry for node ${JSON.stringify(spec.node)} has an empty \`properties\` array. An ` +
          `empty properties list is a caller mistake, not a no-op dump — omit the entry instead.`
      );
    }
    for (const property of spec.properties) {
      // Review round 2 (final phase review), Fix 1's "check for a third sibling": `property`, like
      // `schedule[].action` (Fix 2), is only ever run through `NO_NEWLINE_RE.test()`, which coerces
      // a non-string via ToString rather than rejecting it. Same class of gap, same fix.
      if (typeof property !== "string") {
        throw new GodotMcpError(
          "PARSE_FAILED",
          `dump property on node ${JSON.stringify(spec.node)} must be a string; got ` +
            `${JSON.stringify(property)}.`
        );
      }
      if (!NO_NEWLINE_RE.test(property)) {
        throw new GodotMcpError(
          "PARSE_FAILED",
          `dump property ${JSON.stringify(property)} on node ${JSON.stringify(spec.node)} must not ` +
            `contain a newline or carriage return: it is echoed into replay.gd's marker stream, and ` +
            `a newline there can forge extra marker lines.`
        );
      }
    }
  }

  // Review round 2 (final phase review): the same class of gap once more — `opts.scene` reaches
  // `.startsWith()` a few lines below, and without a `typeof` guard a non-string value used to
  // reach that call as a raw, uninformative `TypeError`, not a `GodotMcpError`.
  if (opts.scene !== undefined && typeof opts.scene !== "string") {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `scene must be a string naming a scene path; got ${JSON.stringify(opts.scene)}.`
    );
  }
  if (opts.scene !== undefined && !NO_NEWLINE_RE.test(opts.scene)) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `scene must not contain a newline or carriage return: it is echoed into replay.gd's marker ` +
        `stream via MCP_SCENE, and a newline there can forge extra marker lines.`
    );
  }

  let resScene: string;
  if (opts.scene !== undefined) {
    resScene = opts.scene.startsWith("res://") ? opts.scene : `res://${opts.scene.replace(/^\/+/, "")}`;
  } else {
    // No explicit scene: fall back to project.godot's own default, per getProjectSettings /
    // unquote (see captureScreenshot's identical fallback). Fail clearly, the same way a missing
    // project.godot does, rather than replaying something arbitrary.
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

  // `scene` must resolve inside the project — existsInProject applies resolveInProject's jail
  // internally (see scene/io.ts), so this both jails and confirms the file exists in one call,
  // matching captureScreenshot's identical use of it. No `out`-style jailed output path applies to
  // this tool (replay_input produces a report, not a file).
  if (!(await existsInProject(projectRoot, resScene))) {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such scene: ${resScene}.`);
  }

  const { binary } = await requireGodot(projectRoot, opts.binary);

  // --fixed-fps: measured (per this task's brief) byte-identical results with and without it, so
  // this costs nothing and removes timing as a variable across machines. Tier B — headless, via
  // godotArgs(), matching every other no-display helper in this codebase (csharp.ts, validate.ts).
  const args = godotArgs(projectRoot, ["--fixed-fps", "60", "--script", REPLAY_SCRIPT]);
  const command = `${binary} ${args.join(" ")}`;

  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 60_000,
    env: {
      ...process.env,
      MCP_SCENE: resScene,
      MCP_FRAMES: String(frames),
      MCP_SCHEDULE: JSON.stringify(opts.schedule),
      MCP_DUMP: JSON.stringify(dump),
    },
  });

  return summariseReplay(result, command, resScene);
}

/** Exported as a constant so its wording is directly testable rather than only reachable through
 * a live MCP client. */
export const REPLAY_INPUT_DESCRIPTION =
  "Replay a scripted input schedule against a scene through a small runtime headless helper, and " +
    "optionally dump node property state at the end of the run. `schedule` is a non-empty array of " +
    "{frame, action, pressed} entries — `frame` counts from scene load and must be >= 1, `action` " +
    "must be a defined InputMap action, and each event is synthesized as a real InputEvent so it " +
    "reaches both Input.is_action_pressed() polling AND _input()/_unhandled_input() (a bare " +
    "Input.action_press() would not). `frames` is the total run length and defaults to one past the " +
    "latest scheduled frame; a scheduled frame at or after `frames` is rejected — not only because " +
    "it would never fire, but because replay.gd dumps state in the SAME iteration an action's " +
    "events are emitted, so even the boundary frame's effect could never be observed in `dump`. " +
    "`dump` optionally reads back named properties from named nodes after the run completes, " +
    "distinguishing a property that genuinely does not exist from one whose value is null. `scene` " +
    "defaults to project.godot's application/run/main_scene when omitted, and must resolve inside " +
    "the project. Fail-safe: an undelivered scheduled action, a missing dump node, an unrecoverable " +
    "schedule error, or an unrelated engine error printed anywhere during the run all set ok: false " +
    "— check `findings` for why before trusting ok alone.";

export function registerReplayTools(server: McpServer): void {
  server.registerTool(
    "replay_input",
    {
      description: REPLAY_INPUT_DESCRIPTION,
      inputSchema: {
        schedule: z
          .array(
            z.object({
              frame: z.number().int().min(1, "frame must be >= 1").describe(
                "Frame to deliver this action on, counted from scene load. Must be an integer >= 1."
              ),
              action: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").describe(
                "InputMap action name to synthesize, e.g. \"ui_accept\" or a project-defined action."
              ),
              pressed: z.boolean().describe("Whether this delivers a press (true) or release (false) event."),
            })
          )
          .min(1, "schedule must be a non-empty array")
          .describe(
            "Non-empty array of {frame, action, pressed} entries to replay in order. An empty " +
              "schedule is refused as a caller mistake, not run as a no-op."
          ),
        dump: z
          .array(
            z.object({
              node: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").describe(
                'Node path relative to the scene root to read properties from, e.g. "." or "Player".'
              ),
              properties: z
                .array(z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return"))
                .describe("Property names to read from this node after the run completes."),
            })
          )
          .optional()
          .describe(
            "Optional list of nodes/properties to read back after the run completes. Distinguishes " +
              "a property that does not exist from one whose value is genuinely null."
          ),
        scene: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").optional().describe(
          'Scene to replay against, e.g. "res://scenes/Main.tscn". Defaults to ' +
            "application/run/main_scene from project.godot; fails clearly if neither is available."
        ),
        frames: z.number().int().min(1, "frames must be >= 1").optional().describe(
          "Total frames to run, counted from scene load; defaults to one past the latest scheduled " +
            "frame. A scheduled frame beyond this value is rejected rather than silently never firing."
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the replay to complete; default 60000. Reporting " +
            "timeout as a failed run is guaranteed."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ schedule, dump, scene, frames, project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await replayInput(root, {
          schedule,
          dump,
          scene,
          frames,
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
