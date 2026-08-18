import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult, ProcessHandle } from "../cli/process.js";
import { runProcess, startProcess } from "../cli/process.js";
import { parseGodotOutput, type Finding } from "../cli/parse.js";
import { requireGodot, godotArgs } from "../cli/godot.js";
import { GodotMcpError } from "../core/errors.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export interface RunReport {
  ok: boolean;
  findings: Finding[];
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
}

/**
 * Pure function that decides if a run succeeded. Capability matrix P15 is the governing finding:
 * a project whose autoloads and main-scene scripts ALL fail to instantiate still exits 0, while an
 * empty project with nothing to run exits 1. The exit code conflates "nothing to do" with "failed"
 * and reports catastrophic script failure as success — so it is corroboration only, never the
 * decision. `ok` is decided from parsed findings.
 *
 * P16 is the second governing finding: Godot splits its errors across BOTH streams.
 * `Error: Can't run project: no main scene defined in the project.` is printed to stdout, while
 * `ERROR: Failed to instantiate an autoload …`, `SCRIPT ERROR:` and `SHADER ERROR:` go to stderr.
 * Parsing only one stream reports a project that never started as a clean run, so both streams are
 * parsed and their findings merged.
 */
export function summariseRun(result: RunResult): RunReport {
  if (result.timedOut) {
    return { ok: false, findings: [], exitCode: result.exitCode, timedOut: true, durationMs: result.durationMs };
  }

  const findings = [...parseGodotOutput(result.stdout), ...parseGodotOutput(result.stderr)];
  const hasErrors = findings.some((f) => f.severity === "error");
  const ok = !hasErrors && result.exitCode === 0;

  return { ok, findings, exitCode: result.exitCode, timedOut: false, durationMs: result.durationMs };
}

export interface RunProjectOptions {
  /** Mapped to `--quit-after <frames>`. When set, the run is synchronous (runProcess) and this
   * function returns once Godot exits. When omitted, the run is a background process
   * (startProcess) and this function returns immediately with the pid. */
  frames?: number;
  /** Default false. When true, `--headless` is dropped — the run needs a real display. */
  windowed?: boolean;
  /** Only meaningful with `frames` set; ignored for a background run, which has no completion to
   * time out on and is instead ended by stop_project. */
  timeoutMs?: number;
  /** Godot binary path; overrides discovery. */
  binary?: string;
}

export type RunProjectOutcome =
  | { mode: "completed"; report: RunReport }
  | { mode: "background"; pid: number | null };

export interface StopResult {
  stopped: boolean;
  pid: number | null;
  message: string;
}

export interface DebugOutput {
  running: boolean;
  pid: number | null;
  /** null when nothing has run yet, or a background run is still in progress and no verdict is
   * final yet. Errors seen so far are still surfaced via `findings` while running. */
  ok: boolean | null;
  findings: Finding[];
  stdout: string;
  stderr: string;
}

type LastRun =
  | { kind: "background"; handle: ProcessHandle }
  | { kind: "foreground"; result: RunResult; report: RunReport };

/** Module-level single-slot registry: the one project run stop_project and get_debug_output can
 * reach. Only one project runs at a time (enforced in runProject below). */
let last: LastRun | null = null;

function isBackgroundRunning(): boolean {
  return last?.kind === "background" && last.handle.running;
}

export async function runProject(projectRoot: string, opts: RunProjectOptions = {}): Promise<RunProjectOutcome> {
  if (isBackgroundRunning()) {
    const pid = (last as { kind: "background"; handle: ProcessHandle }).handle.pid;
    throw new GodotMcpError(
      "ALREADY_EXISTS",
      `A project is already running (pid ${pid ?? "unknown"}). Call stop_project before starting another — ` +
        `only one project can run at a time.`
    );
  }

  const windowed = opts.windowed ?? false;
  const { binary, env } = await requireGodot(projectRoot, opts.binary);

  // Per capability matrix P1/P2, there is no headless rendering path. A windowed run without a
  // display cannot draw anything, so refuse rather than launching something that will not work.
  if (windowed && !env.displayAvailable) {
    throw new GodotMcpError(
      "DISPLAY_REQUIRED",
      "windowed run requested but no display is available (DISPLAY/WAYLAND_DISPLAY unset). " +
        "There is no headless rendering path — run without `windowed`, or from an environment with a display."
    );
  }

  const extra: string[] = [];
  if (opts.frames !== undefined) extra.push("--quit-after", String(opts.frames));
  const args = windowed ? ["--path", projectRoot, ...extra] : godotArgs(projectRoot, extra);

  if (opts.frames !== undefined) {
    const timeoutMs = opts.timeoutMs ?? 120_000;
    const result = await runProcess(binary, args, { cwd: projectRoot, timeoutMs });
    const report = summariseRun(result);
    last = { kind: "foreground", result, report };
    return { mode: "completed", report };
  }

  const handle = startProcess(binary, args, { cwd: projectRoot });
  last = { kind: "background", handle };
  return { mode: "background", pid: handle.pid };
}

/** Stopping something already stopped is not a failure — this always resolves, never throws. */
export function stopProject(): StopResult {
  if (!isBackgroundRunning()) {
    return { stopped: false, pid: null, message: "No project is currently running." };
  }
  const handle = (last as { kind: "background"; handle: ProcessHandle }).handle;
  const pid = handle.pid;
  handle.kill();
  return { stopped: true, pid, message: `Stopped running project (pid ${pid ?? "unknown"}).` };
}

/** Parses whatever the running or last-finished process has emitted so far, from both streams. */
export function getDebugOutput(): DebugOutput {
  if (last === null) {
    return { running: false, pid: null, ok: null, findings: [], stdout: "", stderr: "" };
  }

  if (last.kind === "foreground") {
    return {
      running: false,
      pid: null,
      ok: last.report.ok,
      findings: last.report.findings,
      stdout: last.result.stdout,
      stderr: last.result.stderr,
    };
  }

  const { stdout, stderr } = last.handle.output();
  const findings = [...parseGodotOutput(stdout), ...parseGodotOutput(stderr)];
  const hasErrors = findings.some((f) => f.severity === "error");
  const running = last.handle.running;

  return {
    running,
    pid: last.handle.pid,
    // While still running, no verdict is final yet — surface findings seen so far without
    // asserting success. Once it has exited, the same exit-code-is-corroboration-only rule as
    // summariseRun applies, but the exit code itself isn't available from a ProcessHandle, so the
    // verdict here rests on findings alone.
    ok: running ? null : !hasErrors,
    findings,
    stdout,
    stderr,
  };
}

export function registerRunTools(server: McpServer): void {
  server.registerTool(
    "run_project",
    {
      description:
        "Run a Godot project. With `frames` set, maps to `--quit-after <frames>` and runs to " +
        "completion, returning a structured report — the CI smoke-run pattern. Without `frames`, " +
        "starts the project as a background process and returns its pid immediately; use " +
        "get_debug_output to poll it and stop_project to end it. Only one project can run at a " +
        "time. The exit code is not trusted as a success signal (capability matrix P15) — success " +
        "is decided from parsed stdout+stderr findings.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        frames: z.number().int().min(1).optional().describe(
          "Run for this many frames then quit, via `--quit-after <frames>`. When set, this call " +
            "blocks until Godot exits and returns a RunReport. When omitted, the project runs in " +
            "the background instead and this call returns immediately with its pid."
        ),
        windowed: z.boolean().default(false).describe(
          "When true, drop `--headless` and run with a real window. Requires a display " +
            "(DISPLAY or WAYLAND_DISPLAY) — there is no headless rendering path — and fails with " +
            "DISPLAY_REQUIRED if none is available. Default false (headless)."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for completion; only applies when `frames` is set. " +
            "Default 120000 (2 minutes). Reporting timeout as a failed run is guaranteed."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ project, frames, windowed, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const outcome = await runProject(root, { frames, windowed, timeoutMs: timeout_ms, binary });
        return ok(outcome);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "stop_project",
    {
      description:
        "Stop the project started by run_project's background mode, if one is running. Stopping " +
        "something already stopped is not an error — reports honestly that nothing was running.",
      inputSchema: {},
    },
    async () => {
      try {
        return ok(stopProject());
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "get_debug_output",
    {
      description:
        "Report parsed diagnostics from the running or last-finished run_project process, reading " +
        "both stdout and stderr (capability matrix P16 — Godot errors split across both streams; " +
        "`Error: Can't run project…` prints to stdout while autoload/script/shader errors print to " +
        "stderr). `ok` is null while a background run is still in progress and no verdict is final.",
      inputSchema: {},
    },
    async () => {
      try {
        return ok(getDebugOutput());
      } catch (e) {
        return fail(e);
      }
    }
  );
}
