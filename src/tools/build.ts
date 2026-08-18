import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import { parseMsbuildDiagnostics, type Finding } from "../cli/parse.js";
import { requireDotnet } from "../cli/dotnet.js";
import { requireGodot, godotArgs, findSolutionOrProject } from "../cli/godot.js";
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
 * Pure function that decides if a build was successful based on exit code and parsed diagnostics.
 * The governing principle: an exit code never decides the verdict on its own. If diagnostics were
 * printed (findings have errors), the build FAILED regardless of exit code. If timeout, FAILED.
 */
export function summariseBuild(result: RunResult, command: string): BuildReport {
  if (result.timedOut) {
    return {
      ok: false,
      findings: [],
      durationMs: result.durationMs,
      command,
      timedOut: true,
      message: `Build timed out after ${result.durationMs}ms`,
    };
  }

  // Parse MSBuild diagnostics from stdout
  const findings = parseMsbuildDiagnostics(result.stdout);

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
  opts: { timeoutMs?: number } = {}
): Promise<BuildReport> {
  const timeoutMs = opts.timeoutMs ?? 300_000;

  // Ensure Godot is available
  const { binary } = await requireGodot(projectRoot);

  // Run Godot with --build-solutions
  const command = `${binary} --build-solutions`;
  const args = godotArgs(projectRoot, ["--build-solutions"]);
  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs,
  });

  return summariseBuild(result, command);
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
        "Build a Godot project's native C# artifacts using `godot --build-solutions`. This does NOT report compiler diagnostics — it only reports whether Godot's build callback succeeded or failed. To get structured diagnostics with file, line, and error code, use `build_csharp` instead.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the build to complete; default 300000 (5 minutes). Reporting timeout as a build failure is guaranteed."
        ),
      },
    },
    async ({ project, timeout_ms }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await buildGodotArtifacts(root, { timeoutMs: timeout_ms });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
