import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import { parseBothStreams, type Finding } from "../cli/parse.js";
import { requireGodot, godotArgs } from "../cli/godot.js";
import { collectMarkers } from "../cli/markers.js";
import { languageForPath } from "../scripts/templates.js";
import { existsInProject } from "../scene/io.js";
import { GodotMcpError } from "../core/errors.js";
import { ok, fail, requireProjectRoot } from "./shared.js";
import { baseReport, type ToolReport } from "./report.js";

/**
 * Absolute path to the runtime helper GDScript, resolved relative to THIS module rather than
 * process.cwd() — same reasoning as CHECK_SHADERS_SCRIPT in validate.ts: both `src/tools/csharp.ts`
 * and its compiled `dist/tools/csharp.js` sit two directories below the repo root, so the same
 * "../../scripts/runtime/…" climb finds the file whether tests run against source or the
 * published build runs against dist.
 */
const SCRIPT_INFO_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "runtime",
  "script_info.gd"
);

/** Same resolution reasoning as SCRIPT_INFO_SCRIPT above: resolved relative to this module so the
 * "../../scripts/runtime/…" climb finds the file from both `src/` and compiled `dist/`. */
const PROPERTY_CHECK_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "runtime",
  "property_check.gd"
);

/**
 * Review round 1, Major #3: `node` and `property` are echoed straight into property_check.gd's
 * marker stream via `printerr()`. A newline in either value fabricates extra lines in that stream
 * that look like real markers — verified live: `MCP_PROP` containing
 * `"zzz\nMCP_CHECK_FOUND: class|5|Vector2\nMCP_CHECK_DONE: 1"` forged a confident false
 * `exists: true`. Rejected here, at the tool boundary, as the first of two independent defenses —
 * see summarisePropertyCheck's handling of more than one MCP_CHECK_FOUND marker for the second.
 */
const NO_NEWLINE_RE = /^[^\r\n]*$/;

/**
 * Final review, Minor #8: `ScriptInfoOptions` and `PropertyCheckOptions` were byte-identical
 * duplicates — same two fields, same doc comment on `binary`, 260 lines apart. Neither is
 * referenced outside this file, so collapsing them is a pure rename with no external impact.
 */
export interface CsharpToolOptions {
  timeoutMs?: number;
  /** Godot binary path; overrides discovery. */
  binary?: string;
}

export interface ScriptMember {
  name: string;
  type: string;
  typeId: number;
  hint: number;
}

export interface ScriptInfoReport extends ToolReport {
  scriptPath: string;
  language: "csharp" | "gdscript";
  baseType: string | null;
  /** Every property `get_script_property_list()` returns, not only `@export`-marked ones —
   * `ScriptMember` carries no usage flags a caller could use to tell the difference (review
   * Finding 7). */
  properties: ScriptMember[];
  signals: string[];
  methodCount: number;
  /**
   * True whenever introspection could actually establish trustworthy results. Kept on the report
   * under this name even for `language: "gdscript"`, which has no separate "assembly" build step
   * at all — for GDScript this is trivially true, since there is nothing that could be unbuilt.
   * For `"csharp"` it reflects whether Godot's introspection actually saw a compiled type (a
   * non-empty base type) rather than the empty-but-successful result an unbuilt C# assembly
   * produces silently (P24): `load()` on a `.cs` script with no built assembly succeeds and hands
   * back a script whose base type, properties, signals, and methods are ALL empty, with nothing
   * thrown or logged — indistinguishable at face value from a script that genuinely exports
   * nothing.
   */
  assemblyBuilt: boolean;
}

/**
 * Capability matrix P26 (measured): Godot only ever loads the **Debug** build of a C# assembly.
 * A project built with `dotnet build -c Release` and no matching Debug build reports this exact
 * same empty result — a real, present, loadable-by-.NET `.dll` on disk that Godot still cannot
 * use. `build_csharp` (bare `dotnet build`, no `-c` flag) and `build_godot_artifacts`
 * (`--build-solutions`, per P26) both build Debug, so naming them is the actual remedy, not a
 * guess — a user who just watched a Release build succeed has no way to know Godot disagrees
 * unless the message says so.
 */
function buildAssemblyNotBuiltFinding(scriptPath: string): Finding {
  return {
    severity: "error",
    source: "csharp",
    message:
      `C# assembly not built for ${scriptPath}: Godot only loads the Debug build of a C# assembly ` +
      `(capability matrix P26) — a Release-only build reports this exact same empty result even ` +
      `though its .dll exists on disk. Run build_csharp or build_godot_artifacts (both build ` +
      `Debug) so a Debug assembly exists, then retry.`,
    file: scriptPath,
    line: null,
    column: null,
    code: "ASSEMBLY_NOT_BUILT",
  };
}

function buildNotLoadedFinding(scriptPath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `${scriptPath} could not be loaded by Godot (load() returned null).`,
    file: scriptPath,
    line: null,
    column: null,
    code: null,
  };
}

/**
 * Fix #1 (review Finding 1, Major): the helper's very first statement is `printerr("MCP_INFO_PATH:
 * …")`, printed to prove `_initialize()` ran at all — the absence of that marker means Godot never
 * reached the script (failed to start, crashed opening the project, MCP_SCRIPT_PATH never
 * propagated), which is a materially different cause from `load()` actually returning null. Do not
 * claim the latter when only the former is known.
 */
function buildHelperDidNotRunFinding(scriptPath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `script_info.gd produced no evidence it ran for ${scriptPath}: no MCP_INFO_PATH marker (the ` +
      `helper's first line) was seen. Godot may have failed to start, crashed before reaching the ` +
      `script, or MCP_SCRIPT_PATH was never propagated to the process. This is NOT the same as ` +
      `load() returning null — that cause has not been established.`,
    file: scriptPath,
    line: null,
    column: null,
    code: null,
  };
}

/** Fix #1, the other half: the helper started (MCP_INFO_PATH was printed) but never printed
 * MCP_INFO_LOADED at all — killed or crashed while calling load(), so whether load() would have
 * succeeded is likewise not established. */
function buildHelperIncompleteBeforeLoadFinding(scriptPath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `script_info.gd started for ${scriptPath} (MCP_INFO_PATH was printed) but never printed ` +
      `MCP_INFO_LOADED — it may have crashed or been killed while calling load(). Whether load() ` +
      `would have succeeded has not been established.`,
    file: scriptPath,
    line: null,
    column: null,
    code: null,
  };
}

/** Fix #6 (review Finding 6, Minor): an empty base type on a script that DID load means
 * introspection produced nothing useful, regardless of language — the C#-only ASSEMBLY_NOT_BUILT
 * finding does not apply to GDScript (which has no assembly to be unbuilt), but the underlying
 * "nothing was actually established" fact still deserves a finding rather than a silent ok:true. */
function buildEmptyIntrospectionFinding(scriptPath: string): Finding {
  return {
    severity: "error",
    source: "gdscript",
    message:
      `${scriptPath} loaded but reported an empty base type, with no properties, signals, or ` +
      `methods — introspection produced nothing useful. This is not a normal result for a ` +
      `successfully loaded script and must not be read as "this script has no exports".`,
    file: scriptPath,
    line: null,
    column: null,
    code: null,
  };
}

/** Fix #4 (review Finding 4, Minor): a timeout must always explain itself with a finding, the same
 * way src/tools/build.ts and src/tools/test.ts do — `timedOut: true` with an empty `findings`
 * array left the failure unexplained even when every other marker had already arrived. */
function buildTimeoutFinding(scriptPath: string, durationMs: number): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `csharp_script_info timed out after ${durationMs}ms introspecting ${scriptPath}.`,
    file: scriptPath,
    line: null,
    column: null,
    code: null,
  };
}

function buildIncompleteFinding(scriptPath: string): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `script_info.gd never reached its MCP_INFO_DONE marker for ${scriptPath} — the run may have ` +
      `been killed before finishing, so any members collected so far are partial, not complete.`,
    file: scriptPath,
    line: null,
    column: null,
    code: null,
  };
}

/** Final review, Major #2: `script` is echoed straight into script_info.gd's marker stream via
 * `printerr("MCP_INFO_PATH: ", path)`, the same injection vector `property_check.gd` had for
 * `node`/`property`. Verified live: a script path containing newlines forged
 * `MCP_INFO_LOADED: true`, `MCP_INFO_BASE: FAKEBASE`, `MCP_INFO_PROP: Forged|3|0|float`, and
 * `MCP_INFO_METHODS: 99`, and summariseScriptInfo trusted `loadedMarker[0]`/`baseMarker[0]`/
 * `methodsMarker[0]` — the first of several markers — reporting the forged result as `ok: true`.
 * Rejecting newlines in `script` at the zod boundary is the first defense; this is the second,
 * independent one, mirroring `buildCheckAmbiguousFinding` on the other tool: more than one of
 * these single-value markers is never legitimate, so ambiguity itself is treated as a failure
 * rather than trusting index 0. */
function buildInfoAmbiguousFinding(scriptPath: string, markerName: string, count: number): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `script_info.gd printed ${count} ${markerName} markers for ${scriptPath} — expected exactly ` +
      `one. This may indicate a forged marker line (e.g. a newline in the script path) rather than ` +
      `a genuine result, so no verdict can be trusted.`,
    file: scriptPath,
    line: null,
    column: null,
    code: null,
  };
}

/** Parses one `MCP_INFO_PROP:` marker value, formatted by script_info.gd as
 * `name|typeId|hint|typeString`, into a ScriptMember.
 *
 * Phase 4b final review, recorded convention (see docs/capability-matrix.md's "Design
 * consequences" #5): this pipe-split parser is safe ONLY because `name` here is
 * `d.get("name")` from `scr.get_script_property_list()` (script_info.gd line ~18/30) — the
 * SCRIPT's own SOURCE-DECLARED member list (its `@export var` names and its one class-name
 * category header), each of which is a GDScript identifier and therefore syntactically
 * incapable of containing `|` (GDScript's own lexer forbids `|` in an identifier). It is NOT
 * an instance's `get_property_list()` (which can include dynamically-added properties — via
 * `set()`/`set_meta()`, or a Dictionary-backed export — whose names Godot does NOT restrict to
 * identifier syntax) and must never be repointed at one without re-deriving this safety
 * argument from scratch: switching the source to any API that can report a caller/game-supplied
 * or dynamic name breaks this invariant exactly the way replay.gd's `MCP_RP_EVENT`/`MCP_RP_STATE`
 * broke before their Critical #1/#2 fix (this file's `type` field is likewise a ClassDB/Variant
 * type name, not free-form data, for the same reason). */
function parseProperty(raw: string): ScriptMember {
  const [name = "", typeId = "0", hint = "0", type = ""] = raw.split("|");
  return { name, type, typeId: Number(typeId) || 0, hint: Number(hint) || 0 };
}

/**
 * Pure, testable summary of a script_info.gd run.
 *
 * The governing rule (P24): a `.cs` script with no built assembly loads successfully and reports
 * an empty base type with nothing else to show — which at face value is indistinguishable from a
 * script that genuinely has no exports. So `ok`/`assemblyBuilt` are never inferred from "were any
 * members found" — only from positive evidence: the base type marker itself. An empty base type
 * on a script that DID load is reported as ASSEMBLY_NOT_BUILT for C# (fix #6: as a language-neutral
 * "introspection produced nothing" finding for GDScript, which has no assembly to be unbuilt), not
 * as "no exports".
 *
 * Every claimed cause rests on positive evidence, never on absence (fix #1): "the helper never ran
 * at all" (no MCP_INFO_PATH), "the helper started but never reached load()'s outcome" (PATH but no
 * LOADED), and "load() genuinely returned null" (LOADED: false) are kept as three distinct
 * findings, because collapsing the first two into the third asserts a cause — `load()` was even
 * called — that a silent or crashed run never established.
 *
 * Markers are read from stderr only (script_info.gd emits every one via printerr(), per Phase 2's
 * one-stream rule for marker/diagnostic correlation), and the run is trusted complete only when
 * MCP_INFO_DONE was actually seen — a helper killed mid-run must not be read as "this script has
 * fewer members than it actually does". A timeout always gets its own explicit finding (fix #4),
 * even when every marker up to MCP_INFO_DONE had already arrived.
 */
export function summariseScriptInfo(result: RunResult, command: string, scriptPath: string): ScriptInfoReport {
  const language = languageForPath(scriptPath);
  const findings: Finding[] = [];

  // Final review, Major #3: every other Tier B tool (validate.ts, build.ts) parses Godot's own
  // ERROR:/WARNING: diagnostics via parseBothStreams; this summariser parsed only its own MCP_*
  // markers and discarded everything else. Measured cost: a real GDScript syntax error printed a
  // real parse error with a line number to stderr, and the caller got `line: null` and a message
  // about base types instead. Collected unconditionally, ahead of every marker-based branch, so
  // no engine diagnostic is ever silently dropped regardless of which branch below is taken.
  const engineFindings = parseBothStreams(result);
  findings.push(...engineFindings);
  const hasEngineErrors = engineFindings.some((f) => f.severity === "error");

  const helperRan = collectMarkers(result.stderr, "MCP_INFO_PATH:").length > 0;
  const loadedMarker = collectMarkers(result.stderr, "MCP_INFO_LOADED:");
  const loaded = loadedMarker[0] === "true";

  let baseType: string | null = null;
  let properties: ScriptMember[] = [];
  let signals: string[] = [];
  let methodCount = 0;
  // Trivially true for GDScript in every branch below (see the field's doc comment): none of
  // "the helper never ran", "load() outcome unknown", or "load() returned null" is an "unbuilt
  // assembly" question when there is no assembly to begin with.
  let assemblyBuilt = language === "gdscript";
  let done = false;
  // Major #2: true the moment any single-value marker (LOADED/BASE/METHODS) was seen more than
  // once — positive evidence of a forged marker line, never trusted enough to compute a verdict
  // from, regardless of what the (untrustworthy) first value happened to say.
  let ambiguous = false;

  if (!helperRan) {
    findings.push(buildHelperDidNotRunFinding(scriptPath));
  } else if (loadedMarker.length > 1) {
    ambiguous = true;
    findings.push(buildInfoAmbiguousFinding(scriptPath, "MCP_INFO_LOADED", loadedMarker.length));
  } else if (!loaded) {
    findings.push(
      loadedMarker.length > 0
        ? buildNotLoadedFinding(scriptPath) // LOADED: false was actually printed — genuine.
        : buildHelperIncompleteBeforeLoadFinding(scriptPath) // PATH printed, LOADED never was.
    );
  } else {
    // Final review round 2, Minor: a newline-injected `script` value is echoed by the VERY FIRST
    // printerr() call (MCP_INFO_PATH), before load() is ever attempted — so any forged marker
    // line from that vector can only ever land BEFORE the genuine MCP_INFO_LOADED line (printed
    // only after load() returns). The ambiguity guard above catches a forged SCALAR marker
    // (LOADED/BASE/METHODS) duplicated ahead of the real one, but a forged LIST marker
    // (PROP/SIGNAL) cannot be flagged by count alone — a real script legitimately has 0..N of
    // each. Reproduced live: a path injecting only MCP_INFO_PROP/MCP_INFO_SIGNAL (no LOADED
    // forgery, so the scalar guard above never triggers) merged a fabricated property and signal
    // into the real, empty lists and reported ok:true. Fixed by attribution, not counting: every
    // marker below is read only from the text at or after the one confirmed-unambiguous
    // MCP_INFO_LOADED line — the parser never trusts a marker it cannot place after a genuine
    // load(), matching the review's "should not silently merge markers it cannot attribute".
    const loadedLineMatch = /^MCP_INFO_LOADED:.*$/m.exec(result.stderr);
    const trusted = loadedLineMatch ? result.stderr.slice(loadedLineMatch.index) : result.stderr;

    // A marker is present the moment scr != null (script_info.gd always prints it right after a
    // successful load), so its value — possibly the empty string — is authoritative here.
    const baseMarker = collectMarkers(trusted, "MCP_INFO_BASE:");
    const methodsMarkerAll = collectMarkers(trusted, "MCP_INFO_METHODS:");

    if (baseMarker.length > 1 || methodsMarkerAll.length > 1) {
      ambiguous = true;
      findings.push(
        buildInfoAmbiguousFinding(
          scriptPath,
          baseMarker.length > 1 ? "MCP_INFO_BASE" : "MCP_INFO_METHODS",
          Math.max(baseMarker.length, methodsMarkerAll.length)
        )
      );
    } else {
      baseType = baseMarker.length > 0 ? baseMarker[0] : null;
      properties = collectMarkers(trusted, "MCP_INFO_PROP:").map(parseProperty);
      signals = collectMarkers(trusted, "MCP_INFO_SIGNAL:");
      methodCount = methodsMarkerAll.length > 0 ? Number(methodsMarkerAll[0]) || 0 : 0;
      done = collectMarkers(trusted, "MCP_INFO_DONE:").length > 0;

      // For C#, an empty base type on a script that DID load is exactly the P24 signature of an
      // unbuilt assembly. For GDScript this stays trivially true per the ruling — the field means
      // "no build step could have failed here", not "introspection found something".
      assemblyBuilt = language === "gdscript" ? true : baseType !== "" && baseType !== null;

      // Fix #6: an empty base type means nothing useful was established, regardless of language —
      // that is this task's whole thesis, not a C#-only concern. The finding's wording differs
      // (ASSEMBLY_NOT_BUILT only makes sense where an assembly exists to be unbuilt).
      if (baseType === "") {
        findings.push(
          language === "csharp" ? buildAssemblyNotBuiltFinding(scriptPath) : buildEmptyIntrospectionFinding(scriptPath)
        );
      }
      if (!done) {
        findings.push(buildIncompleteFinding(scriptPath));
      }
    }
  }

  // Fix #4: explains itself even when every other marker (including MCP_INFO_DONE) had already
  // landed before Godot hung on shutdown — timedOut must never be the only signal of failure.
  if (result.timedOut) {
    findings.push(buildTimeoutFinding(scriptPath, result.durationMs));
  }

  const verdictOk =
    !result.timedOut &&
    helperRan &&
    !ambiguous &&
    loaded &&
    done &&
    baseType !== "" &&
    baseType !== null &&
    !hasEngineErrors;

  return {
    ...baseReport(result, command, findings, verdictOk),
    scriptPath,
    language,
    baseType,
    properties,
    signals,
    methodCount,
    assemblyBuilt,
  };
}


/**
 * Ask Godot what a script exposes: its base type, script properties, signals, and method count.
 *
 * A `.cs` script is refused up front with NOT_MONO_BINARY if the resolved binary is not a .NET
 * build (capability matrix: C# operations cannot work with a non-mono Godot at all) — that is a
 * distinct, actionable failure from a script that merely has no exports, and must not be allowed
 * to masquerade as one by actually attempting the run. This check is local to `.cs` scripts and
 * fires on `!env.isMono` alone (fix #5, review Finding 5): the shared `requireMonoForCsharp` in
 * `src/core/capability.ts` gates on `env.hasCsproj && !env.isMono`, so a `.cs` file dropped into an
 * otherwise GDScript-only project (no `.csproj` yet) slipped past it and fell through to whatever
 * ran next — worth a narrower, tool-local check here rather than widening that shared guard, which
 * has other callers and is out of scope for this fix.
 *
 * There is deliberately no filesystem short-circuit here. An earlier version of this function used
 * `detectAssembly` (which only ever inspects `.godot/mono/temp/bin/Debug`) to skip spawning Godot
 * for a `.cs` script it believed had no built assembly (review Finding 2, Major; controller ruling:
 * delete the short-circuit, always spawn). The `-c Release`-only case that originally motivated
 * that ruling turned out NOT to be a counterexample: P26 (capability matrix, measured) establishes
 * that Godot itself only ever loads the Debug build, so a Release-only project genuinely does
 * report the empty result — `detectAssembly` happened to land on the right verdict there, but only
 * because `bin/Debug` is the one directory it happens to check, not because it understands Godot's
 * loading rule. The ruling stands regardless: `detectAssembly` is a filesystem heuristic
 * re-deriving a rule Godot itself enforces, and asking Godot directly is strictly more accurate
 * than re-implementing that rule from outside it — a stale `.dll` left over in `bin/Debug`, or a
 * build output redirected via a custom `BaseOutputPath` `detectAssembly` never looks at, are the
 * kinds of divergence a duplicated heuristic cannot see coming. The live run through
 * `summariseScriptInfo` is authoritative and must never be suppressed by a filesystem check
 * standing in for it.
 */
export async function getScriptInfo(
  projectRoot: string,
  scriptPath: string,
  opts: CsharpToolOptions = {}
): Promise<ScriptInfoReport> {
  if (!(await existsInProject(projectRoot, scriptPath))) {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such script: ${scriptPath}.`);
  }
  const resPath = scriptPath.startsWith("res://") ? scriptPath : `res://${scriptPath.replace(/^\/+/, "")}`;
  const language = languageForPath(scriptPath);

  const { binary, env } = await requireGodot(projectRoot, opts.binary);
  if (language === "csharp" && !env.isMono) {
    throw new GodotMcpError(
      "NOT_MONO_BINARY",
      `Cannot introspect a C# script (${resPath}) with ${env.binaryPath ?? "the resolved binary"}, ` +
        `which reports "${env.version ?? "unknown"}" — not a .NET (mono) build. Point GODOT_PATH ` +
        `at a "Godot … (.NET)" build.`
    );
  }

  const args = godotArgs(projectRoot, ["--script", SCRIPT_INFO_SCRIPT]);
  const command = `${binary} ${args.join(" ")}`;

  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 60_000,
    env: { ...process.env, MCP_SCRIPT_PATH: resPath },
  });
  return summariseScriptInfo(result, command, resPath);
}

// ---------------------------------------------------------------------------------------------
// validate_node_property
// ---------------------------------------------------------------------------------------------

export interface PropertyCheckReport extends ToolReport {
  node: string;
  effectiveType: string | null;
  property: string;
  exists: boolean;
  source: "script" | "class" | "none";
  propertyType: string | null;
  /** Final review, Minor #7: `parseFound` used to discard the Variant type id that
   * property_check.gd already goes to the trouble of printing (`source|typeId|typeString`) —
   * `ScriptMember` on the sibling tool carries the equivalent `typeId` alongside `type`. `null`
   * when `source` is `"none"`, matching `propertyType`. */
  propertyTypeId: number | null;
  suggestions: string[];
}

/** The helper (property_check.gd) never ran, or ran and printed nothing at all: MCP_CHECK_NODE
 * is its very first line, printed unconditionally before anything that could fail — the same
 * "first marker proves _initialize() was reached" reasoning script_info.gd uses. */
function buildCheckHelperDidNotRunFinding(node: string, property: string, scenePath: string | null): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `property_check.gd produced no evidence it ran while checking "${property}" on node "${node}": ` +
      `no MCP_CHECK_NODE marker (the helper's first line) was seen. Godot may have failed to start ` +
      `or crashed before reaching the script.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** The helper reached a definite stop before it could even ask about the property: the scene
 * failed to load, or the named node is not in it. This is deliberately a DIFFERENT outcome from
 * "the property does not exist" — collapsing the two would send a caller hunting for a typo in
 * the wrong name.
 *
 * Review round 1, Minor #5: a scene-load failure gets PARSE_FAILED, not FILE_NOT_FOUND —
 * checkNodeProperty already proved the file exists via existsInProject before ever spawning
 * Godot, so reaching this branch means the file is present but unloadable. FILE_NOT_FOUND would
 * send a caller looking for a missing file that is right there. */
function buildCheckErrorFinding(node: string, message: string, scenePath: string | null): Finding {
  const isMissingNode = message === "no such node";
  return {
    severity: "error",
    source: "godot",
    message: isMissingNode
      ? `No node at "${node}": property_check.gd could not find it in the instantiated scene.`
      : `property_check.gd could not check node "${node}": ${message}.`,
    file: scenePath,
    line: null,
    column: null,
    code: isMissingNode ? "NODE_NOT_FOUND" : "PARSE_FAILED",
  };
}

/**
 * Final review, CRITICAL. `node.get_script()` returns null SILENTLY when a node's script failed
 * to instantiate — measured live: an unbuilt C# assembly makes Godot print "ERROR: Cannot
 * instantiate C# script because the associated class could not be found." to stderr, and
 * `checkNodeProperty` then fell through to ClassDB alone and reported `ok: true, exists: false,
 * source: "none"` for `Speed`, a real `[Export] float` — a confidently wrong answer to the exact
 * question this tool exists to answer, for the normal state of a freshly cloned C# project.
 *
 * property_check.gd now detects this directly (PackedScene.get_state(), not English error-text
 * matching — see its own doc comment) and prints `MCP_CHECK_SCRIPT_UNLOADED: <declared path>`
 * instead of falling through to the not-found path. For a `.cs` script this is exactly P24's
 * unbuilt-assembly signature, so it reuses `buildAssemblyNotBuiltFinding` verbatim — the SAME
 * finding `csharp_script_info` already produces on the same project, per the review's explicit
 * "matching what csharp_script_info already does" requirement, rather than inventing a new
 * message (or a twelfth error code) for the same underlying cause. A non-`.cs` script reaching
 * this state is a rarer, different failure (e.g. a GDScript parse error at scene-instantiation
 * time); PARSE_FAILED matches Minor #5's convention for "the file is present but unusable".
 */
function buildCheckScriptUnloadedFinding(node: string, property: string, declaredScriptPath: string): Finding {
  if (languageForPath(declaredScriptPath) === "csharp") {
    return buildAssemblyNotBuiltFinding(declaredScriptPath);
  }
  return {
    severity: "error",
    source: "godot",
    message:
      `The scene declares ${declaredScriptPath} on node "${node}", but it did not load, so ` +
      `checking "${property}" against it is not possible — whether the property exists has not ` +
      `been established.`,
    file: declaredScriptPath,
    line: null,
    column: null,
    code: "PARSE_FAILED",
  };
}

/** Review round 1, Major #3: a newline injected into `property` or `node` can fabricate extra
 * marker lines in the helper's stderr stream (the zod schema rejects control characters at the
 * tool boundary too, but that must not be the only defense — this parser has been bitten before
 * by trusting the first of several markers). More than one MCP_CHECK_FOUND is never legitimate:
 * the helper prints exactly one, once, on every real path. Rather than trust `foundMarker[0]`
 * (which a forged, earlier-printed marker would win), treat ambiguity itself as a failure. */
function buildCheckAmbiguousFinding(node: string, property: string, count: number, scenePath: string | null): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `property_check.gd printed ${count} MCP_CHECK_FOUND markers while checking "${property}" ` +
      `on node "${node}" — expected exactly one. This may indicate a forged marker line (e.g. a ` +
      `newline in an input value) rather than a genuine result, so no verdict can be trusted.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** The helper started and found the node, but never reached MCP_CHECK_DONE — killed or crashed
 * mid-run. Whatever partial evidence arrived must not be read as a completed answer. */
function buildCheckIncompleteFinding(node: string, property: string, scenePath: string | null): Finding {
  return {
    severity: "error",
    source: "godot",
    message:
      `property_check.gd never reached its MCP_CHECK_DONE marker while checking "${property}" on ` +
      `node "${node}" — the run may have been killed before finishing, so whether the property ` +
      `exists has not been established.`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** A timeout must always explain itself with a finding (Task 1's rule, applied here too), even
 * when every marker up to MCP_CHECK_DONE had already landed before Godot hung on shutdown. */
function buildCheckTimeoutFinding(node: string, property: string, durationMs: number, scenePath: string | null): Finding {
  return {
    severity: "error",
    source: "godot",
    message: `validate_node_property timed out after ${durationMs}ms checking "${property}" on node "${node}".`,
    file: scenePath,
    line: null,
    column: null,
    code: null,
  };
}

/** Parses one MCP_CHECK_FOUND marker value, formatted by property_check.gd as
 * `source|typeId|typeString`, where source is "script", "class", or "none". */
function parseFound(raw: string): { source: "script" | "class" | "none"; propertyType: string | null; propertyTypeId: number | null } {
  const [rawSource = "none", typeIdRaw = "", typeName = ""] = raw.split("|");
  const source: "script" | "class" | "none" =
    rawSource === "script" || rawSource === "class" ? rawSource : "none";
  return {
    source,
    propertyType: source === "none" ? null : typeName || null,
    propertyTypeId: source === "none" ? null : Number(typeIdRaw) || 0,
  };
}

/**
 * Pure, testable summary of a property_check.gd run.
 *
 * The governing distinction (per the task): "this node does not exist" and "this property does
 * not exist on this node" are DIFFERENT answers. A node that could not be found is a failed run
 * (`ok: false`) — reporting it as "property absent" would send a caller hunting for a typo in the
 * wrong name. A property that genuinely does not exist on a node that WAS found is a successful
 * answer (`ok: true`, `exists: false`), not a failure — the question was answered. Final review,
 * CRITICAL adds a THIRD state, distinct from both: the scene declares a script for this node that
 * did not load (see buildCheckScriptUnloadedFinding) — introspection could not read the script
 * that would define the property, so the honest answer is "cannot tell", reported as `ok: false`,
 * never as `exists: false`.
 *
 * As with summariseScriptInfo, every claimed cause rests on positive evidence: the helper never
 * running at all (no MCP_CHECK_NODE), a definite stop before the property question could even be
 * asked (MCP_CHECK_SCRIPT_UNLOADED, or MCP_CHECK_ERROR — scene failed to load, or no such node),
 * and an incomplete run (no MCP_CHECK_DONE) are kept as distinct findings. Markers are read from
 * stderr only, per Phase 2's one-stream rule, and a timeout always gets its own explicit finding —
 * findings already collected before a timeout are preserved, never discarded. Final review, Major
 * #3: Godot's own ERROR:/WARNING: diagnostics (parseBothStreams) are collected unconditionally
 * too, the same convention validate.ts and build.ts already follow — this is what makes the
 * CRITICAL fix's evidence (the "Cannot instantiate C# script" engine error) visible at all, even
 * though the specific ASSEMBLY_NOT_BUILT finding above is keyed off the more robust
 * MCP_CHECK_SCRIPT_UNLOADED marker rather than off this English error text.
 */
export function summarisePropertyCheck(
  result: RunResult,
  command: string,
  node: string,
  property: string
): PropertyCheckReport {
  const findings: Finding[] = [];

  // Major #3: collected unconditionally, ahead of every marker-based branch below, so an engine
  // diagnostic (e.g. an unrelated script error elsewhere in the scene) is never silently dropped.
  const engineFindings = parseBothStreams(result);
  findings.push(...engineFindings);
  const hasEngineErrors = engineFindings.some((f) => f.severity === "error");

  // Minor #6: echoed by property_check.gd as its very first line (ahead of MCP_CHECK_NODE), so
  // every finding below can carry a real `file`, matching script_info's `file: scriptPath`
  // convention. Optional (defaults to null) rather than gating `helperRan` — see the doc comment
  // on that constant for why MCP_CHECK_NODE, not this, stays the "did the helper run" proof.
  const sceneMarker = collectMarkers(result.stderr, "MCP_CHECK_SCENE:");
  const scenePath = sceneMarker.length > 0 ? sceneMarker[0] : null;

  const helperRan = collectMarkers(result.stderr, "MCP_CHECK_NODE:").length > 0;
  const scriptUnloadedMarker = collectMarkers(result.stderr, "MCP_CHECK_SCRIPT_UNLOADED:");
  const errorMarker = collectMarkers(result.stderr, "MCP_CHECK_ERROR:");
  const typeMarker = collectMarkers(result.stderr, "MCP_CHECK_TYPE:");
  const effectiveType = typeMarker.length > 0 ? typeMarker[0] : null;
  const foundMarker = collectMarkers(result.stderr, "MCP_CHECK_FOUND:");
  const suggestions = collectMarkers(result.stderr, "MCP_CHECK_NEAR:");
  const done = collectMarkers(result.stderr, "MCP_CHECK_DONE:").length > 0;

  let source: "script" | "class" | "none" = "none";
  let propertyType: string | null = null;
  let propertyTypeId: number | null = null;
  let exists = false;

  if (!helperRan) {
    findings.push(buildCheckHelperDidNotRunFinding(node, property, scenePath));
  } else if (scriptUnloadedMarker.length > 0) {
    // CRITICAL: never fall through to the found/not-found logic below — the script that would
    // define this property could not be read at all.
    findings.push(buildCheckScriptUnloadedFinding(node, property, scriptUnloadedMarker[0]));
  } else if (errorMarker.length > 0) {
    findings.push(buildCheckErrorFinding(node, errorMarker[0], scenePath));
  } else if (!done || foundMarker.length === 0) {
    // Either DONE was never reached, or (should not normally happen, but is not trusted blindly)
    // DONE arrived without the helper ever printing its FOUND verdict — both are "incomplete",
    // not "property absent".
    findings.push(buildCheckIncompleteFinding(node, property, scenePath));
  } else if (foundMarker.length > 1) {
    // Review round 1, Major #3: never trust foundMarker[0] when more than one was seen — see
    // buildCheckAmbiguousFinding's doc comment.
    findings.push(buildCheckAmbiguousFinding(node, property, foundMarker.length, scenePath));
  } else {
    const parsed = parseFound(foundMarker[0]);
    source = parsed.source;
    propertyType = parsed.propertyType;
    propertyTypeId = parsed.propertyTypeId;
    exists = source !== "none";
  }

  // A timeout always explains itself, even if every marker including MCP_CHECK_DONE had already
  // arrived before Godot hung on shutdown — timedOut must never be the only signal of failure.
  if (result.timedOut) {
    findings.push(buildCheckTimeoutFinding(node, property, result.durationMs, scenePath));
  }

  const verdictOk =
    !result.timedOut &&
    helperRan &&
    scriptUnloadedMarker.length === 0 &&
    errorMarker.length === 0 &&
    done &&
    foundMarker.length === 1 &&
    !hasEngineErrors;

  return {
    ...baseReport(result, command, findings, verdictOk),
    node,
    effectiveType,
    property,
    exists,
    source,
    propertyType,
    propertyTypeId,
    suggestions,
  };
}

/**
 * Ask Godot whether `property` actually exists on `node` in `scene` — checked against both the
 * node's attached script and the class it extends (ClassDB, inherited included), run headless
 * through a small helper script that instantiates the scene for real.
 *
 * There is deliberately no gate here comparable to getScriptInfo's NOT_MONO_BINARY check: this
 * tool never loads a `.cs` script directly, only the scene and whatever script is already
 * attached to the target node, so it works against any Godot binary that can run the project.
 */
export async function checkNodeProperty(
  projectRoot: string,
  scene: string,
  node: string,
  property: string,
  opts: CsharpToolOptions = {}
): Promise<PropertyCheckReport> {
  if (!(await existsInProject(projectRoot, scene))) {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such scene: ${scene}.`);
  }
  const resPath = scene.startsWith("res://") ? scene : `res://${scene.replace(/^\/+/, "")}`;

  const { binary } = await requireGodot(projectRoot, opts.binary);
  const args = godotArgs(projectRoot, ["--script", PROPERTY_CHECK_SCRIPT]);
  const command = `${binary} ${args.join(" ")}`;

  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 60_000,
    env: { ...process.env, MCP_SCENE: resPath, MCP_NODE: node, MCP_PROP: property },
  });
  return summarisePropertyCheck(result, command, node, property);
}

/** Exported as a constant so its wording is directly testable rather than only reachable through
 * a live MCP client. */
export const VALIDATE_NODE_PROPERTY_DESCRIPTION =
  "Check whether a property actually exists on a node — against both its attached script and the " +
    "class it extends (inherited properties included) — by instantiating the scene headlessly in " +
    "Godot. Answers two DIFFERENT questions distinctly: a node that cannot be found is a failed " +
    "run (ok: false), never reported as the property being absent; a property that genuinely does " +
    "not exist on a node that WAS found is a successful answer (ok: true, exists: false), not a " +
    "failure. When the property is absent, `suggestions` lists near-name matches (e.g. a " +
    '"positon" typo suggesting "position") scored by string similarity, case-insensitively, so a ' +
    'lowercase guess like "speed" still matches a PascalCase C# export "Speed". Fail-safe: an ' +
    "unrelated engine error printed anywhere during the run also sets ok: false, even when every " +
    "other field above is populated and correct — check `findings` for why before trusting ok " +
    "alone.";

/** Exported as a constant so its wording is directly testable rather than only reachable through
 * a live MCP client. */
export const CSHARP_SCRIPT_INFO_DESCRIPTION =
  "Ask Godot what a script exposes: its base type, script properties (name, type, typeId, hint — " +
    "every property get_script_property_list() returns, not only @export-marked ones), signals, " +
    "and method count — via load() plus the script introspection APIs, run headless through a " +
    "small helper script. A `.cs` script on a non-mono Godot binary is refused with " +
    "NOT_MONO_BINARY. With no built C# assembly, load() on a `.cs` script succeeds but reports an " +
    "empty base type and empty everything else, indistinguishable at face value from a script " +
    "with genuinely no exports (P24) — this tool detects that case and reports it as an " +
    "ASSEMBLY_NOT_BUILT finding (ok: false, assemblyBuilt: false) rather than as an empty script. " +
    "Fail-safe: an unrelated engine error printed anywhere during the run also sets ok: false, " +
    "even when baseType/properties/signals/methodCount are all populated and correct — check " +
    "`findings` for why before trusting ok alone.";

export function registerCsharpTools(server: McpServer): void {
  server.registerTool(
    "csharp_script_info",
    {
      description: CSHARP_SCRIPT_INFO_DESCRIPTION,
      inputSchema: {
        // Final review, Major #2: echoed into script_info.gd's marker stream the same way
        // node/property are on the sibling tool; rejected here as the first of two independent
        // defenses (see buildInfoAmbiguousFinding for the second).
        script: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").describe(
          'Script path to introspect, e.g. "res://nodes/Player.gd" or "res://nodes/Player.cs".'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for introspection to complete; default 60000. Reporting " +
            "timeout as a failed run is guaranteed."
        ),
        binary: z.string().optional().describe(
          "Godot binary path; overrides discovery. Must be a .NET (mono) build to introspect a " +
            "`.cs` script — a non-mono binary is refused with NOT_MONO_BINARY."
        ),
      },
    },
    async ({ script, project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await getScriptInfo(root, script, { timeoutMs: timeout_ms, binary });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "validate_node_property",
    {
      description: VALIDATE_NODE_PROPERTY_DESCRIPTION,
      inputSchema: {
        // Now echoed into property_check.gd's marker stream too (MCP_CHECK_SCENE, Minor #6), so
        // it gets the same newline defense node/property already have.
        scene: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").describe(
          'Scene path, e.g. "res://scenes/Floor.tscn".'
        ),
        node: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").describe(
          'Node path within the scene, e.g. "Walls/Brick"; "." is the scene root.'
        ),
        property: z.string().regex(NO_NEWLINE_RE, "must not contain a newline or carriage return").describe(
          'Property name to check, e.g. "position", "visible", "Speed".'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the check to complete; default 60000. Reporting timeout " +
            "as a failed run is guaranteed."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ scene, node, property, project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await checkNodeProperty(root, scene, node, property, { timeoutMs: timeout_ms, binary });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
