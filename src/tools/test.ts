import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import { parseDotnetTestOutput, parseMsbuildDiagnostics, type Finding, type TestResults } from "../cli/parse.js";
import { requireDotnet } from "../cli/dotnet.js";
import { findSolutionOrProject } from "../cli/godot.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export interface TestReport {
  ok: boolean;
  ranTests: boolean;
  results: TestResults | null;
  buildFindings: Finding[];
  durationMs: number;
  command: string;
}

/**
 * Pure function that decides if a test run was successful based on exit code and parsed output.
 * Distinguishes between two failure modes:
 * 1. Build failed: parseDotnetTestOutput returns null, MSBuild diagnostics present, ranTests = false
 * 2. Tests failed: parseDotnetTestOutput returns TestResults with failed > 0, ranTests = true
 */
export function summariseTestRun(result: RunResult, command: string): TestReport {
  if (result.timedOut) {
    return {
      ok: false,
      ranTests: false,
      results: null,
      buildFindings: [],
      durationMs: result.durationMs,
      command,
    };
  }

  // Try to parse test output
  const testResults = parseDotnetTestOutput(result.stdout);

  // If we got test results, tests ran
  if (testResults !== null) {
    const ok = testResults.failed === 0 && result.exitCode === 0;
    return {
      ok,
      ranTests: true,
      results: testResults,
      buildFindings: [],
      durationMs: result.durationMs,
      command,
    };
  }

  // If no test results, the build must have failed — parse MSBuild diagnostics
  const buildFindings = parseMsbuildDiagnostics(result.stdout);

  return {
    ok: false,
    ranTests: false,
    results: null,
    buildFindings,
    durationMs: result.durationMs,
    command,
  };
}

export async function runTests(
  projectRoot: string,
  opts: { timeoutMs?: number; filter?: string } = {}
): Promise<TestReport> {
  const timeoutMs = opts.timeoutMs ?? 300_000;

  // Ensure dotnet is available
  await requireDotnet();

  // Find the solution or project file
  const solutionOrProject = await findSolutionOrProject(projectRoot);

  // Build the dotnet test command
  const args = ["test", solutionOrProject];
  if (opts.filter) {
    args.push("--filter", opts.filter);
  }

  const command = `dotnet test${opts.filter ? ` --filter "${opts.filter}"` : ""}`;
  const result = await runProcess("dotnet", args, {
    cwd: projectRoot,
    timeoutMs,
  });

  return summariseTestRun(result, command);
}

export function registerTestTools(server: McpServer): void {
  server.registerTool(
    "run_tests",
    {
      description:
        "Run tests in a C# Godot project using `dotnet test`. Distinguishes between build failures (compile errors, no test summary) and test failures (tests ran but some failed). Returns structured test results including pass/fail counts and failure details with file locations.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot and a .sln or .csproj."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for tests to complete; default 300000 (5 minutes). Reporting timeout as a test failure is guaranteed."
        ),
        filter: z.string().optional().describe(
          "Optional xUnit filter expression to run only matching tests, passed as `dotnet test --filter <filter>`. Example: `FullyQualifiedName~MyTest` runs tests whose name contains 'MyTest'."
        ),
      },
    },
    async ({ project, timeout_ms, filter }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await runTests(root, { timeoutMs: timeout_ms, filter });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
