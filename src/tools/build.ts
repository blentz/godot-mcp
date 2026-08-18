import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import { parseBothStreams, parseMsbuildDiagnostics, type Finding } from "../cli/parse.js";
import { requireDotnet } from "../cli/dotnet.js";
import { requireGodot, godotArgs, findSolutionOrProject } from "../cli/godot.js";
import { requireMonoForCsharp } from "../core/capability.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export interface BuildReport {
  ok: boolean;
  findings: Finding[];
  durationMs: number;
  command: string;
  timedOut?: boolean;
  message?: string;
}

/**
 * MSBuild diagnostics from BOTH streams. Measured today on .NET 10.0.110 (capability matrix P22):
 * `dotnet build` writes compile diagnostics to stdout and nothing at all to stderr, so this is
 * belt-and-braces rather than a live fix — but host-level failures (`MSB1009: Project file does
 * not exist`, a missing SDK) DO go to stderr, and "the one stream we read happened to carry
 * everything we tested with" is precisely the unaudited assumption P16 punished.
 */
function parseMsbuildBothStreams(result: RunResult): Finding[] {
  return [...parseMsbuildDiagnostics(result.stdout), ...parseMsbuildDiagnostics(result.stderr)];
}

/**
 * Pure function that decides if a `dotnet build` was successful based on exit code and parsed
 * diagnostics. The governing principle: an exit code never decides the verdict on its own. If
 * diagnostics were printed (findings have errors), the build FAILED regardless of exit code. If
 * timeout, FAILED — but the diagnostics already printed are kept, not discarded.
 */
export function summariseBuild(result: RunResult, command: string): BuildReport {
  // Diagnostics printed before the kill are real diagnostics. runProcess faithfully returns the
  // output collected up to the timeout, so discarding it would throw away the only explanation
  // the caller is going to get for a build that was cut short.
  const findings = parseMsbuildBothStreams(result);

  if (result.timedOut) {
    return {
      ok: false,
      findings,
      durationMs: result.durationMs,
      command,
      timedOut: true,
      message: `Build timed out after ${result.durationMs}ms`,
    };
  }

  // Check if there are any error findings
  const hasErrors = findings.some((f) => f.severity === "error");

  // Decide verdict: if there are errors in findings, it's a failure regardless of exit code
  const ok = !hasErrors && result.exitCode === 0;

  return {
    ok,
    findings,
    durationMs: result.durationMs,
    command,
  };
}

/**
 * `godot --build-solutions` is NOT an MSBuild run whose diagnostics happen to reach us. It is the
 * editor invoking its own build callback, and what it prints when that callback fails is Godot
 * engine output on STDERR:
 *
 *     ERROR: An EditorPlugin build callback failed.
 *        at: call_build (editor/editor_node.cpp:7679)
 *     ERROR: Command line option --build-solutions was passed, but the build callback failed. Aborting.
 *        at: iteration (main/main.cpp:5187)
 *
 * (Measured against the real 4.7 mono binary on a project with a deliberate CS0029.) Routing this
 * through summariseBuild parsed MSBuild diagnostics from stdout only, so `findings` was
 * structurally always `[]` and `ok` collapsed to `exitCode === 0` — the exact "an exit code never
 * decides the verdict on its own" rule this module is built to enforce, violated by the tool that
 * enforces it. So: parse Godot's own output, from both streams (P16).
 */
export function summariseArtifactBuild(result: RunResult, command: string): BuildReport {
  const findings = parseBothStreams(result);

  if (result.timedOut) {
    return {
      ok: false,
      findings,
      durationMs: result.durationMs,
      command,
      timedOut: true,
      message: `Build timed out after ${result.durationMs}ms`,
    };
  }

  const hasErrors = findings.some((f) => f.severity === "error");
  return {
    ok: !hasErrors && result.exitCode === 0,
    findings,
    durationMs: result.durationMs,
    command,
  };
}

export async function buildCsharp(
  projectRoot: string,
  opts: { timeoutMs?: number } = {}
): Promise<BuildReport> {
  const timeoutMs = opts.timeoutMs ?? 300_000;

  // Ensure dotnet is available
  await requireDotnet();

  // Find the solution or project file
  const solutionOrProject = await findSolutionOrProject(projectRoot);

  // Run dotnet build
  const command = `dotnet build`;
  const result = await runProcess("dotnet", ["build", solutionOrProject], {
    cwd: projectRoot,
    timeoutMs,
  });

  return summariseBuild(result, command);
}

export async function buildGodotArtifacts(
  projectRoot: string,
  opts: { timeoutMs?: number; binary?: string } = {}
): Promise<BuildReport> {
  const timeoutMs = opts.timeoutMs ?? 300_000;

  // Ensure Godot is available
  const { binary, env } = await requireGodot(projectRoot, opts.binary);

  // A NON-.NET Godot does not fail on `--build-solutions`; it ignores the flag, starts the editor,
  // and exits 0 with nothing on either stream. Measured against a stock 4.7.1 non-mono build on the
  // very project whose C# the mono build had just refused to compile: exit 0, empty stderr — which
  // this tool would then have reported as `ok:true, findings:[]`. That is the same lie as reading
  // the wrong stream, arrived at from a different direction, so it is refused up front rather than
  // reported as a clean build.
  requireMonoForCsharp(env);

  // `--quit` is not optional here. `--build-solutions` implies `--editor`, and on a project that
  // builds cleanly the editor then simply stays open: measured against the real 4.7 mono binary,
  // `--build-solutions` alone was still running at a 25s cap (exit 124) while
  // `--build-solutions --quit` exited 0 immediately. Without it, a healthy project burns the whole
  // (default five-minute) timeout and is reported as a failure. Recorded as capability matrix P21.
  const command = `${binary} --headless --build-solutions --quit`;
  const args = godotArgs(projectRoot, ["--build-solutions", "--quit"]);
  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs,
  });

  return summariseArtifactBuild(result, command);
}

export function registerBuildTools(server: McpServer): void {
  server.registerTool(
    "build_csharp",
    {
      description:
        "Build a C# Godot project using `dotnet build`, parsing compiler diagnostics and returning structured error/warning findings with file, line, column, and error code. Stops the build immediately on the first error.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot and a .sln or .csproj."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the build to complete; default 300000 (5 minutes). Reporting timeout as a build failure is guaranteed."
        ),
      },
    },
    async ({ project, timeout_ms }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await buildCsharp(root, { timeoutMs: timeout_ms });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "build_godot_artifacts",
    {
      description:
        "Build a Godot project's native C# artifacts using `godot --headless --build-solutions --quit` " +
        "(`--quit` is required: `--build-solutions` implies `--editor` and otherwise never " +
        "terminates — capability matrix P21). Reports Godot's own engine-level diagnostics, parsed " +
        "from both stdout and stderr — on a failed build that is `ERROR: An EditorPlugin build " +
        "callback failed.` and `ERROR: … the build callback failed. Aborting.`, both on stderr. It " +
        "does NOT report per-file compiler diagnostics: Godot prints none here. For structured " +
        "diagnostics with file, line, column, and error code, use `build_csharp` instead.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the build to complete; default 300000 (5 minutes). Reporting timeout as a build failure is guaranteed."
        ),
        binary: z.string().optional().describe(
          "Godot binary path; overrides discovery. Must be a .NET (mono) build — a non-.NET Godot " +
            "ignores `--build-solutions` and exits 0, and is refused with NOT_MONO_BINARY rather " +
            "than reported as a clean build."
        ),
      },
    },
    async ({ project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await buildGodotArtifacts(root, { timeoutMs: timeout_ms, binary });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
