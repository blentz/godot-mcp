import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import type { Finding } from "../cli/parse.js";
import { requireGodot, godotArgs } from "../cli/godot.js";
import { collectMarkers } from "../cli/markers.js";
import { detectAssembly, requireMonoForCsharp } from "../core/capability.js";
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

function buildAssemblyNotBuiltFinding(scriptPath: string): Finding {
  return {
    severity: "error",
    source: "csharp",
    message:
      `C# assembly not built for ${scriptPath}: Godot's introspection succeeded but reported an ` +
      `empty base type, properties, signals, and methods — the exact shape a script with no ` +
      `built assembly produces, indistinguishable at face value from one that genuinely exports ` +
      `nothing. Run build_csharp (or build_godot_artifacts) first, then retry.`,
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
 * on a script that DID load is reported as ASSEMBLY_NOT_BUILT, not as "no exports".
 *
 * Markers are read from stderr only (script_info.gd emits every one via printerr(), per Phase 2's
 * one-stream rule for marker/diagnostic correlation), and the run is trusted complete only when
 * MCP_INFO_DONE was actually seen — a helper killed mid-run must not be read as "this script has
 * fewer members than it actually does".
 */
export function summariseScriptInfo(result: RunResult, command: string, scriptPath: string): ScriptInfoReport {
  const language = languageForPath(scriptPath);
  const loaded = collectMarkers(result.stderr, "MCP_INFO_LOADED:")[0] === "true";
  const baseMarker = collectMarkers(result.stderr, "MCP_INFO_BASE:");
  const done = collectMarkers(result.stderr, "MCP_INFO_DONE:").length > 0;
  const methodsMarker = collectMarkers(result.stderr, "MCP_INFO_METHODS:")[0];

  const findings: Finding[] = [];

  if (!loaded) {
    findings.push(buildNotLoadedFinding(scriptPath));
    return {
      ...baseReport(result, command, findings, false),
      scriptPath,
      language,
      baseType: null,
      properties: [],
      signals: [],
      methodCount: 0,
      // Trivially true for GDScript even here (see the field's doc comment): a load failure is
      // not an "unbuilt assembly" question at all when there is no assembly to begin with.
      assemblyBuilt: language === "gdscript",
    };
  }

  // A marker is present the moment scr != null (script_info.gd always prints it right after a
  // successful load), so its value — possibly the empty string — is authoritative here; the
  // fallback null only covers the structurally-impossible case of a stream with LOADED: true but
  // no BASE marker at all.
  const baseType = baseMarker.length > 0 ? baseMarker[0] : null;
  const properties = collectMarkers(result.stderr, "MCP_INFO_PROP:").map(parseProperty);
  const signals = collectMarkers(result.stderr, "MCP_INFO_SIGNAL:");
  const methodCount = methodsMarker !== undefined ? Number(methodsMarker) || 0 : 0;

  // GDScript has no separate "assembly" build step, so this is trivially true (see the field's
  // doc comment on ScriptInfoReport). For C#, an empty base type on a script that DID load is
  // exactly the P24 signature of an unbuilt assembly.
  const assemblyBuilt = language === "gdscript" ? true : baseType !== "" && baseType !== null;
  if (language === "csharp" && baseType === "") {
    findings.push(buildAssemblyNotBuiltFinding(scriptPath));
  }
  if (!done) {
    findings.push(buildIncompleteFinding(scriptPath));
  }

  const verdictOk = !result.timedOut && done && assemblyBuilt;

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
 * Ask Godot what a script exposes: its base type, exported properties, signals, and method count.
 *
 * A `.cs` script is refused up front with NOT_MONO_BINARY if the resolved binary is not a .NET
 * build (capability matrix: C# operations cannot work with a non-mono Godot at all) — that is a
 * distinct, actionable failure from a script that merely has no exports, and must not be allowed
 * to masquerade as one by actually attempting the run.
 *
 * For a `.cs` script whose assembly is known — from the filesystem, via `detectAssembly` — not to
 * be built yet, this skips spawning Godot entirely: a live run could only ever reproduce the exact
 * empty-base-type result (P24) that this constructs directly, so there is nothing a spawn would
 * add except latency.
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
  if (language === "csharp") {
    requireMonoForCsharp(env);
  }

  const args = godotArgs(projectRoot, ["--script", SCRIPT_INFO_SCRIPT]);
  const command = `${binary} ${args.join(" ")}`;

  if (language === "csharp" && !detectAssembly(projectRoot)) {
    return {
      ...baseReport({ stdout: "", stderr: "", exitCode: 0, timedOut: false, durationMs: 0 }, command, [
        buildAssemblyNotBuiltFinding(resPath),
      ], false),
      scriptPath: resPath,
      language,
      baseType: "",
      properties: [],
      signals: [],
      methodCount: 0,
      assemblyBuilt: false,
    };
  }

  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 60_000,
    env: { ...process.env, MCP_SCRIPT_PATH: resPath },
  });
  return summariseScriptInfo(result, command, resPath);
}

export function registerCsharpTools(server: McpServer): void {
  server.registerTool(
    "csharp_script_info",
    {
      description:
        "Ask Godot what a script exposes: its base type, exported properties (name, type, typeId, " +
          "hint), signals, and method count — via load() plus the script introspection APIs, run " +
          "headless through a small helper script. A `.cs` script on a non-mono Godot binary is " +
          "refused with NOT_MONO_BINARY. With no built C# assembly, load() on a `.cs` script " +
          "succeeds but reports an empty base type and empty everything else, indistinguishable " +
          "at face value from a script with genuinely no exports (P24) — this tool detects that " +
          "case and reports it as an ASSEMBLY_NOT_BUILT finding (ok: false, assemblyBuilt: false) " +
          "rather than as an empty script.",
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
