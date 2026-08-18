import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import { parseBothStreams, parseGodotOutput, type Finding } from "../cli/parse.js";
import { requireGodot, godotArgs } from "../cli/godot.js";
import { languageForPath } from "../scripts/templates.js";
import { resolveInProject } from "../core/paths.js";
import { existsInProject } from "../scene/io.js";
import { GodotMcpError } from "../core/errors.js";
import { buildCsharp } from "./build.js";
import { ok, fail, requireProjectRoot } from "./shared.js";
import { baseReport, type ToolReport } from "./report.js";

/**
 * Absolute path to the runtime helper GDScript, resolved relative to THIS module rather than
 * process.cwd(). `src/tools/validate.ts` and its compiled `dist/tools/validate.js` are both two
 * directories below the repo root, so the same "../../scripts/runtime/…" relative climb finds
 * the file whether tests run against source or the published build runs against dist.
 */
const CHECK_SHADERS_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "runtime",
  "check_shaders.gd"
);

/** Keeps only findings whose `file` is exactly the given absolute path. Pure and exported so the
 * C# delegation path in validateScript — "validating C# means compiling the whole project, then
 * narrowing to the one file that was asked about" — is testable without a toolchain. */
export function filterFindingsForFile(findings: Finding[], absPath: string): Finding[] {
  return findings.filter((f) => f.file === absPath);
}

export interface ValidateScriptOptions {
  timeoutMs?: number;
  /** Godot binary path; overrides discovery. Ignored for `.cs` scripts, which delegate to
   * buildCsharp / dotnet instead. */
  binary?: string;
}

/**
 * Validate a single script without running the game.
 *
 * GDScript: `--check-only -s <res-path>` (capability matrix P11b). The exit code is a reliable
 * pass/fail verdict — 1 for a parse error, 0 for a valid file — but it carries no location, so
 * both the exit code AND the parsed stderr diagnostic are used, the same corroboration-only rule
 * summariseRun and summariseBuild follow: no single signal is trusted alone.
 *
 * C#: there is no "validate without compiling" for C# — validating it means compiling it — so
 * this delegates to buildCsharp (which runs `dotnet build`, not `--build-solutions`; see P10)
 * and narrows the resulting findings down to just this file with filterFindingsForFile.
 */
export async function validateScript(
  projectRoot: string,
  scriptPath: string,
  opts: ValidateScriptOptions = {}
): Promise<{ ok: boolean; findings: Finding[] }> {
  if (!(await existsInProject(projectRoot, scriptPath))) {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such script: ${scriptPath}.`);
  }
  const absPath = resolveInProject(projectRoot, scriptPath);

  if (languageForPath(scriptPath) === "csharp") {
    const build = await buildCsharp(projectRoot, { timeoutMs: opts.timeoutMs });
    const findings = filterFindingsForFile(build.findings, absPath);
    // A timeout means the build never finished, so nothing about this file was actually
    // confirmed — reporting ok merely because no per-file diagnostic had been printed yet would
    // be the same "silence looks like success" mistake summariseBuild refuses to make.
    const timedOutFailure = build.timedOut ? true : false;
    return { ok: !timedOutFailure && !findings.some((f) => f.severity === "error"), findings };
  }

  const resPath = scriptPath.startsWith("res://") ? scriptPath : `res://${scriptPath.replace(/^\/+/, "")}`;
  const { binary } = await requireGodot(projectRoot, opts.binary);
  const args = godotArgs(projectRoot, ["--check-only", "-s", resPath]);
  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 60_000,
  });

  const findings = parseBothStreams(result);
  const hasErrors = findings.some((f) => f.severity === "error");
  const verdictOk = !result.timedOut && result.exitCode === 0 && !hasErrors;
  return { ok: verdictOk, findings };
}

export interface ShaderCheckReport extends ToolReport {
  checked: string[];
}

const SHADER_MARKER_RE = /^MCP_SHADER_CHECK: (.+)$/;

function collectMarkers(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(SHADER_MARKER_RE);
    if (m) out.push(m[1]);
  }
  return out;
}

/**
 * Parse stderr in a SINGLE pass that produces findings already attributed, rather than producing
 * two parallel lists and joining them by position afterwards.
 *
 * That positional join is what this function exists to make impossible. The previous shape built
 * `rawFindings` from stdout+stderr but `attributions` from stderr alone, then zipped them on the
 * running index of shader findings — so a single shader finding arriving on stdout would consume
 * `attributions[0]` and shift every later attribution by one, silently re-creating the exact
 * misattribution Task 7 fixed ("good shader then bad shader" blamed the GOOD one). It could not
 * fire in practice only because Godot happens to print `SHADER ERROR:` to stderr; a latent bug
 * whose absence rests on a happenstance of the engine is not fixed, only asleep.
 *
 * The pass walks stderr's lines in their real, on-disk order — the one order this function can
 * actually trust — tracking the most recently printed `MCP_SHADER_CHECK:` marker, and hands each
 * marker's own slice of lines to parseGodotOutput. That is sound only because check_shaders.gd
 * prints its marker via `printerr()`, landing it on the SAME stream as the error it precedes;
 * correlating a stdout marker against a stderr error is not an approximation problem but an
 * impossible one (two independently-buffered strings, no shared timestamp).
 *
 * P17: a headless shader error omits the file entirely — `at: (null) (:3)` — so parseGodotOutput
 * hands back `file: null` for it. Left alone, a report of "line 3, no file" is nearly useless on a
 * project with thirty shaders, so a null-file shader finding takes its marker's path as its file.
 */
function parseAttributedStderr(stderr: string): Finding[] {
  const findings: Finding[] = [];
  let marker: string | null = null;
  let buffer: string[] = [];

  const flush = (): void => {
    if (buffer.length === 0) return;
    for (const f of parseGodotOutput(buffer.join("\n"))) {
      findings.push(f.source === "shader" && f.file === null ? { ...f, file: marker } : f);
    }
    buffer = [];
  };

  for (const line of stderr.split("\n")) {
    const markerMatch = line.match(SHADER_MARKER_RE);
    if (markerMatch) {
      flush();
      marker = markerMatch[1];
      continue;
    }
    buffer.push(line);
  }
  flush();

  return findings;
}

/**
 * Pure, testable summary of a check_shaders.gd run.
 *
 * P16: the helper's `MCP_SHADER_CHECK: <path>` markers and the engine's `SHADER ERROR:`
 * diagnostics both land on stderr (see parseAttributedStderr for why that placement matters);
 * `checked` is still collected from both streams so a marker printed to stdout — as an older
 * build of the helper script did, and as the still-supported test fixture below exercises —
 * is not silently dropped. Findings from stdout are parsed too (P16 again: a stdout-only Godot
 * error such as `Error: Can't run project…` must not vanish), but are never attributed to a
 * marker, because cross-stream ordering carries no information.
 */
export function summariseShaderCheck(result: RunResult, command: string): ShaderCheckReport {
  const checked = [...collectMarkers(result.stdout), ...collectMarkers(result.stderr)];
  const findings = [...parseGodotOutput(result.stdout), ...parseAttributedStderr(result.stderr)];

  const hasErrors = findings.some((f) => f.severity === "error");
  return { ...baseReport(result, command, findings, !result.timedOut && !hasErrors), checked };
}

export interface CheckShadersOptions {
  timeoutMs?: number;
  /** Godot binary path; overrides discovery. */
  binary?: string;
}

/**
 * Load every `.gdshader` in the project and assign it to a ShaderMaterial via a small helper
 * script run through `--script` — loading alone does not compile a shader, assignment does.
 * Runs headless by design: per P6, shader compilation errors surface even under the dummy
 * renderer, which is exactly why this belongs in this tier rather than the display-dependent one.
 */
export async function checkShaders(
  projectRoot: string,
  opts: CheckShadersOptions = {}
): Promise<ShaderCheckReport> {
  const { binary } = await requireGodot(projectRoot, opts.binary);
  const args = godotArgs(projectRoot, ["--script", CHECK_SHADERS_SCRIPT]);
  const command = `${binary} ${args.join(" ")}`;
  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 120_000,
  });
  return summariseShaderCheck(result, command);
}

export function registerValidateTools(server: McpServer): void {
  server.registerTool(
    "validate_script",
    {
      description:
        "Validate a single script without running the game. GDScript uses `--check-only -s`, whose " +
          "exit code is a reliable pass/fail fast path (capability matrix P11b) though the error " +
          "location still comes from parsed stderr. A `.cs` script has no non-compiling validation " +
          "path, so it delegates to `build_csharp` and narrows the findings to just this file.",
      inputSchema: {
        script: z.string().describe(
          'Script path to validate, e.g. "res://nodes/Player.gd" or "res://nodes/Player.cs".'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for validation to complete; default 60000 for GDScript, " +
            "300000 for a C# build. Reporting timeout as a failed validation is guaranteed."
        ),
        binary: z.string().optional().describe(
          "Godot binary path; overrides discovery. Ignored when validating a `.cs` script."
        ),
      },
    },
    async ({ script, project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await validateScript(root, script, { timeoutMs: timeout_ms, binary });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "check_shaders",
    {
      description:
        "Check every `.gdshader` in the project compiles, without running the game. Loading a " +
          "shader is not enough to compile it, so a helper script assigns each one to a " +
          "ShaderMaterial to force compilation (capability matrix P6 — shader errors surface even " +
          "headless). A project with no shaders at all is reported as a success with zero checked, " +
          "not as a failure.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the check to complete; default 120000 (2 minutes). " +
            "Reporting timeout as a failed check is guaranteed."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await checkShaders(root, { timeoutMs: timeout_ms, binary });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
