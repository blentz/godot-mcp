import type { RunResult } from "../cli/process.js";
import { parseBothStreams, type Finding } from "../cli/parse.js";
import { collectMarkers } from "../cli/markers.js";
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
 *   paths. `MCP_RP_EVENT`'s fourth field (`delivered` iff the event was actually fed) is what lets
 *   this summariser tell a caller their action never reached the tree at all, rather than silently
 *   reporting a partial replay as complete.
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
 * Marker anchoring follows the same convention as visual.ts/csharp.ts: `MCP_RP_SCENE` (the
 * helper's first, unconditional line) and `MCP_RP_LOADED` each get a multiplicity guard (more than
 * one occurrence is ambiguous — positive evidence of a forged marker line, never trusted enough to
 * compute a verdict from), and once a single genuine `MCP_RP_LOADED` line is established, every
 * event/state/frame/done marker is read only from the text AT OR AFTER that line — a forged marker
 * planted earlier in the stream (e.g. via a caller-controlled value echoed into an earlier marker)
 * can never be attributed to this run's real result.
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
  property: string;
  /** P33: whether the property genuinely exists on the node (`name in target`), kept distinct from
   * whether `value` merely reads as null. */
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

/** A `dump` node path that `get_node_or_null()` could not resolve — distinct BY MARKER VALUE
 * (`property` reads the sentinel `<no_node>`) from a property that genuinely does not exist on a
 * node that WAS found. Collapsing the two would send a caller hunting for a typo in the wrong
 * name — matching validate_node_property's node-vs-property distinction on the sibling tool. */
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

/** Parses one MCP_RP_EVENT marker value, formatted by replay.gd as
 * `frame|action|pressed|status`, where status is "delivered", "no_such_action", or
 * "action_has_no_events". */
function parseEvent(raw: string): { event: ReplayEvent; status: string } {
  const [frameRaw = "", action = "", pressedRaw = "", status = ""] = raw.split("|");
  return {
    event: {
      frame: Number(frameRaw) || 0,
      action,
      pressed: pressedRaw === "true",
      delivered: status === "delivered",
    },
    status,
  };
}

/** Parses one MCP_RP_STATE marker value, formatted by replay.gd as
 * `node|property|present|value|type`. P33: `value`/`type` are only meaningful when `present` is
 * `true` — the helper always prints them empty otherwise, and this parser never invents a value
 * from an empty field, reporting `null` for both instead. */
function parseState(raw: string): StateEntry {
  const [node = "", property = "", presentRaw = "", valueRaw = "", typeRaw = ""] = raw.split("|");
  const present = presentRaw === "true";
  return {
    node,
    property,
    present,
    value: present ? valueRaw : null,
    type: present ? typeRaw : null,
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

    if (loadErrMarker.length > 0) {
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

          events = collectMarkers(trusted, "MCP_RP_EVENT:").map((raw) => {
            const { event, status } = parseEvent(raw);
            if (!event.delivered) {
              hasUndeliveredEvent = true;
              findings.push(buildUndeliveredEventFinding(scenePath, event, status));
            }
            return event;
          });

          state = collectMarkers(trusted, "MCP_RP_STATE:").map((raw) => {
            const entry = parseState(raw);
            // The <no_node> sentinel (see replay.gd's _dump_state) is replay.gd's own marker for
            // "this dump target could not be resolved" — distinct from an absent property, which
            // reports a real, existing node with present:false instead.
            if (!entry.present && entry.property === "<no_node>") {
              hasMissingNode = true;
              findings.push(buildNodeNotFoundFinding(scenePath, entry.node));
            }
            return entry;
          });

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
    !hasEngineErrors;

  return {
    ...baseReport(result, command, findings, verdictOk),
    scenePath,
    framesRun,
    events,
    state,
  };
}
