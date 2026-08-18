import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RunResult, ProcessHandle } from "../cli/process.js";
import { runProcess, startProcess } from "../cli/process.js";
import { parseBothStreams, type Finding } from "../cli/parse.js";
import { requireGodot, godotArgs } from "../cli/godot.js";
import { GodotMcpError } from "../core/errors.js";
import { ok, fail, requireProjectRoot } from "./shared.js";
import { baseReport, type ToolReport } from "./report.js";

export interface RunReport extends ToolReport {
  exitCode: number | null;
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
export function summariseRun(result: RunResult, command: string): RunReport {
  const findings = parseBothStreams(result);
  const hasErrors = findings.some((f) => f.severity === "error");

  // A timeout means the process was killed, so ok is always false regardless of what was parsed.
  // But we must keep the findings — Godot errors printed before the kill are exactly what the
  // user needs to debug (see capability matrix P20: Godot can spawn dialogs outliving the process).
  const ok = result.timedOut ? false : !hasErrors && result.exitCode === 0;

  return { ...baseReport(result, command, findings, ok), exitCode: result.exitCode };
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

/**
 * Stopping something already stopped is a successful no-op, not a failure — `ok` is unconditionally
 * true; `stopped` is what tells the caller whether there was actually anything to stop. Not a
 * `ToolReport`: there is no subprocess run here to attach findings, a duration, or a command line
 * to — this is a synchronous kill of something started by an earlier `run_project` call.
 */
export interface StopResult {
  ok: boolean;
  stopped: boolean;
  pid: number | null;
  message: string;
}

/**
 * Deliberately NOT a `ToolReport`, and not merely by the same oversight that produced the drift
 * `report.ts` fixes elsewhere:
 *
 * - `ok` is `boolean | null` rather than the plain `boolean` every ToolReport carries. `null` means
 *   a background run is still in progress and no verdict is final yet; collapsing that into `false`
 *   would assert "this failed" where the true state is "this hasn't finished". Errors seen so far
 *   are still surfaced via `findings` while running.
 * - There is no `command` field. `get_debug_output` reports on a process `run_project` started in a
 *   SEPARATE earlier call, not one this call itself issued — there is no single command line to
 *   attribute a polled snapshot to.
 */
export interface DebugOutput {
  running: boolean;
  pid: number | null;
  ok: boolean | null;
  findings: Finding[];
  stdout: string;
  stderr: string;
  /** Exit code of the finished run, or null while it is still running or if it was killed by a
   * signal. */
  exitCode: number | null;
  /** Signal that ended the run (e.g. "SIGKILL" after stop_project), or null. */
  signal: string | null;
  /** True when the run this snapshot reports on was itself ended by hitting its timeout, where
   * that is knowable: taken straight from the RunResult for a finished `frames`-bounded foreground
   * run; always false for a background run, which (per `RunProjectOptions.timeoutMs`) has no
   * completion to time out on and is ended by `stop_project` instead; false when nothing has run
   * yet. */
  timedOut: boolean;
  /** Milliseconds the underlying run took, where that is knowable: the real duration for a
   * finished `frames`-bounded foreground run: 0 when nothing has run yet, or while a background
   * run is still in progress or has exited without a tracked start time to measure from —
   * `get_debug_output` polls a snapshot of something started earlier, it is not itself the thing
   * being timed. */
  durationMs: number;
  /** True when `stdout`/`stderr` above are a TAIL of the real output rather than all of it.
   * `findings` are always parsed from the complete output, never from the truncated view. */
  truncated: boolean;
  /** Human-readable note when something about this report needs saying out loud — currently that
   * output was truncated, and that a run ended by a signal is not a successful run. Null when
   * there is nothing to add. */
  message: string | null;
}

/** Default cap, per stream, on the raw output get_debug_output returns. A background game left
 * running for minutes emits megabytes; handing all of it back drops the lot into the model's
 * context. */
export const DEFAULT_DEBUG_OUTPUT_MAX_BYTES = 32_768;

/**
 * Keeps the LAST `maxBytes` bytes, not the first: when a run is being debugged, what just happened
 * is the interesting part and the startup banner is not. Cuts on a UTF-8 character boundary
 * (Buffer, not String.slice) so a truncated multi-byte character cannot produce mojibake.
 */
export function tailBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return { text, truncated: false };
  // Walk forward off any UTF-8 continuation bytes (0b10xxxxxx) the cut landed in the middle of,
  // so the tail starts at a real character rather than a replacement glyph.
  let start = buf.byteLength - maxBytes;
  while (start < buf.byteLength && (buf[start] & 0b1100_0000) === 0b1000_0000) start++;
  return { text: buf.subarray(start).toString("utf8"), truncated: true };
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
  const command = `${binary} ${args.join(" ")}`;

  if (opts.frames !== undefined) {
    const timeoutMs = opts.timeoutMs ?? 120_000;
    const result = await runProcess(binary, args, { cwd: projectRoot, timeoutMs });
    const report = summariseRun(result, command);
    last = { kind: "foreground", result, report };
    return { mode: "completed", report };
  }

  const handle = startProcess(binary, args, { cwd: projectRoot });
  last = { kind: "background", handle };
  return { mode: "background", pid: handle.pid };
}

/** Stopping something already stopped is not a failure — this always resolves, never throws, and
 * `ok` is unconditionally true in both branches. */
export function stopProject(): StopResult {
  if (!isBackgroundRunning()) {
    return { ok: true, stopped: false, pid: null, message: "No project is currently running." };
  }
  const handle = (last as { kind: "background"; handle: ProcessHandle }).handle;
  const pid = handle.pid;
  handle.kill();
  return { ok: true, stopped: true, pid, message: `Stopped running project (pid ${pid ?? "unknown"}).` };
}

/**
 * Parses whatever the running or last-finished process has emitted so far, from both streams.
 *
 * `maxBytes` caps the RAW output returned, per stream, keeping the tail. `findings` are always
 * parsed from the complete output first, so capping the transcript never costs a diagnostic.
 */
export function getDebugOutput(opts: { maxBytes?: number } = {}): DebugOutput {
  const maxBytes = opts.maxBytes ?? DEFAULT_DEBUG_OUTPUT_MAX_BYTES;

  const shape = (
    base: Omit<DebugOutput, "stdout" | "stderr" | "truncated" | "message">,
    rawStdout: string,
    rawStderr: string,
    extraMessage: string | null
  ): DebugOutput => {
    const out = tailBytes(rawStdout, maxBytes);
    const err = tailBytes(rawStderr, maxBytes);
    const truncated = out.truncated || err.truncated;
    const notes: string[] = [];
    if (truncated) {
      notes.push(
        `Output was truncated to the last ${maxBytes} bytes per stream; the findings above were ` +
          `parsed from the complete output. Raise max_bytes to see more.`
      );
    }
    if (extraMessage !== null) notes.push(extraMessage);
    return {
      ...base,
      stdout: out.text,
      stderr: err.text,
      truncated,
      message: notes.length > 0 ? notes.join(" ") : null,
    };
  };

  if (last === null) {
    return shape(
      { running: false, pid: null, ok: null, findings: [], exitCode: null, signal: null, timedOut: false, durationMs: 0 },
      "",
      "",
      null
    );
  }

  if (last.kind === "foreground") {
    return shape(
      {
        running: false,
        pid: null,
        ok: last.report.ok,
        findings: last.report.findings,
        exitCode: last.report.exitCode,
        signal: null,
        timedOut: last.report.timedOut,
        durationMs: last.report.durationMs,
      },
      last.result.stdout,
      last.result.stderr,
      null
    );
  }

  const { stdout, stderr } = last.handle.output();
  const findings = parseBothStreams({ stdout, stderr });
  const hasErrors = findings.some((f) => f.severity === "error");
  const running = last.handle.running;
  const exitCode = running ? null : last.handle.exitCode;
  const signal = running ? null : last.handle.signal;

  // While still running, no verdict is final yet — surface findings seen so far without asserting
  // success. Once it has exited, the same exit-code-is-corroboration-only rule as summariseRun
  // applies: findings decide failure, and a clean exit is required to corroborate success. A run
  // that stop_project SIGKILLed has no exit code at all, and reporting it as a successful run —
  // which is exactly what this did while ProcessHandle discarded the terminal status — is a lie
  // about a process the caller itself just killed.
  const ok = running ? null : !hasErrors && exitCode === 0;

  // Background runs have no completion to time out on (RunProjectOptions.timeoutMs is documented
  // as ignored for one; they end via stop_project instead), so timedOut is always false here, and
  // there is no tracked start time to compute a duration from.
  return shape(
    { running, pid: last.handle.pid, ok, findings, exitCode, signal, timedOut: false, durationMs: 0 },
    stdout,
    stderr,
    signal !== null ? `The run did not exit on its own — it was terminated by ${signal}.` : null
  );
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
        "stderr). `ok` is null while a background run is still in progress and no verdict is final; " +
        "once finished it also requires a clean exit, so a run ended by stop_project (SIGKILL, " +
        "reported in `signal`) is never reported as a successful one. Raw output is capped and " +
        "returned as a TAIL — `truncated` and `message` say so when that happened, and findings are " +
        "always parsed from the complete output regardless.",
      inputSchema: {
        max_bytes: z.number().int().min(1024).max(10_000_000).optional().describe(
          `Maximum bytes of raw output to return per stream, keeping the most recent (tail); ` +
            `default ${DEFAULT_DEBUG_OUTPUT_MAX_BYTES}. A background game running for minutes ` +
            `emits megabytes, so this exists to keep it out of the context window; parsed findings ` +
            `are unaffected by it.`
        ),
      },
    },
    async ({ max_bytes }) => {
      try {
        return ok(getDebugOutput({ maxBytes: max_bytes }));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
