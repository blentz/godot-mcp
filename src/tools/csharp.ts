import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import type { Finding } from "../cli/parse.js";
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

/** Parses one `MCP_INFO_PROP:` marker value, formatted by script_info.gd as
 * `name|typeId|hint|typeString`, into a ScriptMember. */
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

  if (!helperRan) {
    findings.push(buildHelperDidNotRunFinding(scriptPath));
  } else if (!loaded) {
    findings.push(
      loadedMarker.length > 0
        ? buildNotLoadedFinding(scriptPath) // LOADED: false was actually printed — genuine.
        : buildHelperIncompleteBeforeLoadFinding(scriptPath) // PATH printed, LOADED never was.
    );
  } else {
    // A marker is present the moment scr != null (script_info.gd always prints it right after a
    // successful load), so its value — possibly the empty string — is authoritative here.
    const baseMarker = collectMarkers(result.stderr, "MCP_INFO_BASE:");
    baseType = baseMarker.length > 0 ? baseMarker[0] : null;
    properties = collectMarkers(result.stderr, "MCP_INFO_PROP:").map(parseProperty);
    signals = collectMarkers(result.stderr, "MCP_INFO_SIGNAL:");
    const methodsMarker = collectMarkers(result.stderr, "MCP_INFO_METHODS:")[0];
    methodCount = methodsMarker !== undefined ? Number(methodsMarker) || 0 : 0;
    done = collectMarkers(result.stderr, "MCP_INFO_DONE:").length > 0;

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

  // Fix #4: explains itself even when every other marker (including MCP_INFO_DONE) had already
  // landed before Godot hung on shutdown — timedOut must never be the only signal of failure.
  if (result.timedOut) {
    findings.push(buildTimeoutFinding(scriptPath, result.durationMs));
  }

  const verdictOk = !result.timedOut && helperRan && loaded && done && baseType !== "" && baseType !== null;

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

export interface ScriptInfoOptions {
  timeoutMs?: number;
  /** Godot binary path; overrides discovery. */
  binary?: string;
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
  opts: ScriptInfoOptions = {}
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
    "ASSEMBLY_NOT_BUILT finding (ok: false, assemblyBuilt: false) rather than as an empty script.";

export function registerCsharpTools(server: McpServer): void {
  server.registerTool(
    "csharp_script_info",
    {
      description: CSHARP_SCRIPT_INFO_DESCRIPTION,
      inputSchema: {
        script: z.string().describe(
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
}
