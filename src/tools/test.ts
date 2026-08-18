import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult } from "../cli/process.js";
import { runProcess } from "../cli/process.js";
import { parseDotnetTestOutput, parseMsbuildDiagnostics, type TestResults } from "../cli/parse.js";
import { requireDotnet } from "../cli/dotnet.js";
import { findSolutionOrProject } from "../cli/godot.js";
import { ok, fail, requireProjectRoot } from "./shared.js";
import { baseReport, type ToolReport } from "./report.js";

export interface TestReport extends ToolReport {
  ranTests: boolean;
  results: TestResults | null;
  /** `findings` here means what it means on every other report — build/MSBuild diagnostics when
   * `ranTests` is false, empty when `ranTests` is true (test failures live in `results` instead).
   * `ranTests` is what actually distinguishes "the build failed before tests ran" from "tests ran
   * and some failed"; the old name `buildFindings` added nothing that distinction didn't already
   * say, so it was dropped in favour of the name every other report uses. Present for the same
   * reason `BuildReport.timedOut` is: without `timedOut`, `{ok:false, ranTests:false,
   * results:null, findings:[]}` is byte-identical for "we waited five minutes and gave up" and
   * "the build failed and nothing parsed" — two situations calling for completely different next
   * actions. */
}

/**
 * `dotnet test` output from BOTH streams. Same reasoning as build.ts (capability matrix P22):
 * measured on .NET 10.0.110 the diagnostics all arrive on stdout, but host-level failures reach
 * stderr, and reading one stream because it carried everything in testing is the assumption P16
 * punished.
 */
function bothStreams(result: RunResult): string {
  return result.stderr === "" ? result.stdout : `${result.stdout}\n${result.stderr}`;
}

/**
 * Pure function that decides if a test run was successful based on exit code and parsed output.
 * Distinguishes between three outcomes:
 * 1. Timed out: nothing is known — `timedOut` says so rather than leaving it indistinguishable
 *    from a build failure that parsed nothing.
 * 2. Build failed: parseDotnetTestOutput returns null, MSBuild diagnostics present, ranTests = false
 * 3. Tests failed: parseDotnetTestOutput returns TestResults with failed > 0, ranTests = true
 */
export function summariseTestRun(result: RunResult, command: string): TestReport {
  const text = bothStreams(result);

  if (result.timedOut) {
    return {
      // Whatever MSBuild had already printed before the kill is real; keep it, for the same
      // reason summariseBuild does.
      ...baseReport(result, command, parseMsbuildDiagnostics(text), false),
      ranTests: false,
      results: null,
    };
  }

  // Try to parse test output
  const testResults = parseDotnetTestOutput(text);

  // If we got test results, tests ran
  if (testResults !== null) {
    const ok = testResults.failed === 0 && result.exitCode === 0;
    return {
      ...baseReport(result, command, [], ok),
      ranTests: true,
      results: testResults,
    };
  }

  // If no test results, the build must have failed — parse MSBuild diagnostics
  const findings = parseMsbuildDiagnostics(text);

  return {
    ...baseReport(result, command, findings, false),
    ranTests: false,
    results: null,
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
