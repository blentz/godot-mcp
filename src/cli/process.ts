import { spawn } from "node:child_process";
import { GodotMcpError } from "../core/errors.js";

export interface RunResult {
  stdout: string;
  stderr: string;
  /** null when the process was killed by a signal rather than exiting. */
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
}

export interface ProcessHandle {
  pid: number | null;
  kill(): void;
  readonly running: boolean;
  output(): { stdout: string; stderr: string };
}

const DEFAULT_TIMEOUT_MS = 120_000;

export async function runProcess(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<RunResult> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout?.on("data", (d) => (stdout += String(d)));
    child.stderr?.on("data", (d) => (stderr += String(d)));

    child.on("error", (e) => {
      clearTimeout(timer);
      reject(
        new GodotMcpError(
          "FILE_NOT_FOUND",
          `Could not run "${cmd}": ${e instanceof Error ? e.message : String(e)}`
        )
      );
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code, timedOut, durationMs: Date.now() - started });
    });
  });
}

export function startProcess(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv }
): ProcessHandle {
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env });
  let stdout = "";
  let stderr = "";
  let running = true;

  child.stdout?.on("data", (d) => (stdout += String(d)));
  child.stderr?.on("data", (d) => (stderr += String(d)));
  child.on("close", () => (running = false));
  child.on("error", () => (running = false));

  return {
    pid: child.pid ?? null,
    kill: () => {
      if (running) child.kill("SIGKILL");
    },
    get running() {
      return running;
    },
    output: () => ({ stdout, stderr }),
  };
}
