import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import { parseGodotOutput, type Finding } from "../cli/parse.js";
import { requireGodot, godotArgs } from "../cli/godot.js";
import { languageForPath } from "../scripts/templates.js";
import { resolveInProject } from "../core/paths.js";
import { existsInProject } from "../scene/io.js";
import { GodotMcpError } from "../core/errors.js";
import { buildCsharp } from "./build.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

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

  const findings = [...parseGodotOutput(result.stdout), ...parseGodotOutput(result.stderr)];
  const hasErrors = findings.some((f) => f.severity === "error");
  const verdictOk = !result.timedOut && result.exitCode === 0 && !hasErrors;
  return { ok: verdictOk, findings };
}

export interface ShaderCheckReport {
  ok: boolean;
  checked: string[];
  findings: Finding[];
}

const SHADER_MARKER_RE = /^MCP_SHADER_CHECK: (.+)$/;
const SHADER_HEADLINE_RE = /^SHADER ERROR: /;

function collectMarkers(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(SHADER_MARKER_RE);
    if (m) out.push(m[1]);
  }
  return out;
}

/**
 * Walk stderr's lines in their real, on-disk order — the one order this function can actually
 * trust — tracking the most recently printed `MCP_SHADER_CHECK:` marker, and record which marker
 * most recently preceded each `SHADER ERROR:` headline, in the order those headlines appear.
 *
 * This is only sound because check_shaders.gd prints its marker via `printerr()`, landing it on
 * the SAME stream as the error it precedes. Fix round 1 of this tool tried to correlate a marker
 * printed on stdout against an error on stderr — two independently-buffered strings with no
 * shared timestamp — and that is not an approximation problem, it's an impossible one: verified
 * against real Godot, "good shader then bad shader" attributed the error to the GOOD one. Putting
 * both lines on one stream turns "which marker most recently preceded this error" from a guess
 * into a plain linear scan.
 */
function correlateWithinStderr(stderr: string): Array<string | null> {
  const attributions: Array<string | null> = [];
  let lastMarker: string | null = null;
  for (const line of stderr.split("\n")) {
    const markerMatch = line.match(SHADER_MARKER_RE);
    if (markerMatch) {
      lastMarker = markerMatch[1];
      continue;
    }
    if (SHADER_HEADLINE_RE.test(line)) {
      attributions.push(lastMarker);
    }
  }
  return attributions;
}

/**
 * Pure, testable summary of a check_shaders.gd run.
 *
 * P16: the helper's `MCP_SHADER_CHECK: <path>` markers and the engine's `SHADER ERROR:`
 * diagnostics both land on stderr (see correlateWithinStderr for why that placement matters);
 * `checked` is still collected from both streams so a marker printed to stdout — as an older
 * build of the helper script did, and as the still-supported test fixture below exercises —
 * is not silently dropped.
 *
 * P17: a headless shader error omits the file entirely — `at: (null) (:3)` — so parseGodotOutput
 * hands back `file: null` for it. Left alone, a report of "line 3, no file" is nearly useless on
 * a project with thirty shaders, so a null-file shader finding is attributed to the marker that
 * most recently preceded it within stderr.
 */
export function summariseShaderCheck(result: RunResult): ShaderCheckReport {
  const checked = [...collectMarkers(result.stdout), ...collectMarkers(result.stderr)];
  const attributions = correlateWithinStderr(result.stderr);

  const rawFindings = [...parseGodotOutput(result.stdout), ...parseGodotOutput(result.stderr)];
  let shaderIdx = 0;
  const findings = rawFindings.map((f) => {
    if (f.source !== "shader") return f;
    const idx = shaderIdx++;
    if (f.file !== null) return f;
    return { ...f, file: attributions[idx] ?? null };
  });

  const hasErrors = findings.some((f) => f.severity === "error");
  return { ok: !result.timedOut && !hasErrors, checked, findings };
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
  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 120_000,
  });
  return summariseShaderCheck(result);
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
