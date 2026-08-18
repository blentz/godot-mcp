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

/** After `exit` fires, how long to keep collecting any stdio data that is still in flight before
 * resolving, so a fast writer racing the event loop isn't truncated. Not a wait for `close` — just
 * a short grace window on top of `exit`, which is what actually indicates process termination. */
const STDIO_GRACE_MS = 200;

/** Kills an entire process group started with `detached: true` (whose pgid equals its pid). Throws
 * if the group is already gone (ESRCH) — a normal race with the process exiting on its own, not an
 * error, so it is swallowed. */
function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Group already gone (ESRCH) or otherwise unkillable — nothing left to do.
  }
}

export async function runProcess(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<RunResult> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return new Promise<RunResult>((resolve, reject) => {
    // detached: true makes the child the leader of its own process group (pgid === pid), so a
    // grandchild it spawns (e.g. Godot execing zenity for OS::alert()) lives in that same group
    // and can be killed along with it via killProcessGroup, instead of surviving as an orphan that
    // holds the inherited stdio pipes open forever.
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killProcessGroup(child.pid);
      else child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout?.on("data", (d) => (stdout += String(d)));
    child.stderr?.on("data", (d) => (stderr += String(d)));

    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new GodotMcpError(
          "FILE_NOT_FOUND",
          `Could not run "${cmd}": ${e instanceof Error ? e.message : String(e)}`
        )
      );
    });

    // Resolve on `exit`, not `close`. `exit` fires as soon as the child process itself has
    // terminated; `close` additionally waits for every inherited stdio stream to close, which a
    // surviving grandchild (still holding those pipes open) can prevent indefinitely. A short
    // grace window after `exit` lets any stdio data still in flight land before we read it, so a
    // fast writer isn't truncated.
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      setTimeout(() => {
        resolve({ stdout, stderr, exitCode: code, timedOut, durationMs: Date.now() - started });
      }, STDIO_GRACE_MS);
    });
  });
}

export function startProcess(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv }
): ProcessHandle {
  // Same reasoning as runProcess: detached so the child leads its own process group and any
  // grandchild it spawns (e.g. a backgrounded run_project hitting the same OS::alert() -> zenity
  // path) can be reaped along with it on kill(), rather than surviving as an orphan.
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, detached: true });
  let stdout = "";
  let stderr = "";
  let running = true;

  child.stdout?.on("data", (d) => (stdout += String(d)));
  child.stderr?.on("data", (d) => (stderr += String(d)));
  // `exit`, not `close`, for the same reason as runProcess: a surviving grandchild holding the
  // inherited stdio pipes open would otherwise keep `running` stuck at true forever.
  child.on("exit", () => (running = false));
  child.on("error", () => (running = false));

  return {
    pid: child.pid ?? null,
    kill: () => {
      if (!running) return;
      if (child.pid !== undefined) killProcessGroup(child.pid);
      else child.kill("SIGKILL");
    },
    get running() {
      return running;
    },
    output: () => ({ stdout, stderr }),
  };
}
