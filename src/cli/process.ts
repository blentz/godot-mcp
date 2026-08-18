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
  /** Exit code once the child has terminated, null while it is still running OR when it was ended
   * by a signal rather than exiting on its own. Recorded here because without it a caller
   * inspecting a finished background run has no way to tell a clean exit from a SIGKILL — which is
   * exactly how get_debug_output came to report a process it had just killed as a successful run. */
  readonly exitCode: number | null;
  /** The signal that terminated the child (e.g. "SIGKILL"), or null if it exited normally or is
   * still running. Together with exitCode this is the whole terminal status. */
  readonly signal: NodeJS.Signals | null;
}

const DEFAULT_TIMEOUT_MS = 120_000;

/** After `exit` fires, how long to keep collecting any stdio data that is still in flight before
 * resolving, so a fast writer racing the event loop isn't truncated. Not a wait for `close` — just
 * a short grace window on top of `exit`, which is what actually indicates process termination.
 * What makes any fixed value here safe is pipe backpressure, not the number itself: a child cannot
 * outrun the reader, so whatever is unread when the window starts is bounded by roughly one pipe
 * buffer (64KB on Linux), which drains in microseconds — this window is not something to "tune"
 * for a slower or faster writer. */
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

/**
 * Every process group this module has spawned and not yet reaped.
 *
 * `detached: true` was introduced so a timeout could kill a whole group; what it ALSO changed —
 * and what went unaudited — is that the child no longer shares the server's process group, so a
 * Ctrl-C in the terminal running the server no longer reaches it. Before, the terminal's SIGINT
 * went to the whole foreground group and took Godot with it; after, Godot survives its parent as
 * an orphan. Nothing in src/ handled SIGINT or SIGTERM, so there was no other backstop. This
 * registry plus the hooks below restore the property that killing the server kills what it started.
 */
/* The registry is keyed off globalThis rather than module scope on purpose: what it protects is a
 * property of the PROCESS ("nothing this process started outlives it"), and a module-scoped copy
 * would be duplicated by every fresh module graph — which is not merely theoretical, it is what
 * the run.test.ts suite does with vi.resetModules() on every case, and each duplicate would attach
 * its own signal listeners while tracking only its own children. */
const REGISTRY = Symbol.for("godot-mcp.process.liveGroups");
const HOOKS = Symbol.for("godot-mcp.process.hooksInstalled");
type Registry = { [REGISTRY]?: Set<number>; [HOOKS]?: boolean };
const g = globalThis as Registry;

const liveGroups: Set<number> = (g[REGISTRY] ??= new Set<number>());

function forget(pid: number | undefined): void {
  if (pid !== undefined) liveGroups.delete(pid);
}

function remember(pid: number | undefined): void {
  if (pid !== undefined) liveGroups.add(pid);
}

/** SIGKILLs every process group this module still has outstanding. Safe to call repeatedly and
 * safe to call from a signal or `exit` handler: `process.kill` is synchronous. Exported so a host
 * embedding this server can drain it deliberately, and so tests can assert on it. */
export function killAllTrackedProcesses(): void {
  for (const pid of [...liveGroups]) {
    liveGroups.delete(pid);
    killProcessGroup(pid);
  }
}

/**
 * Installs the shutdown hooks, once. Called lazily from the spawn helpers rather than at import
 * time so merely importing this module never changes a host program's signal semantics.
 *
 * The signal handlers kill the tracked groups and then re-raise the original signal at self after
 * removing themselves, rather than calling process.exit with a made-up code: that keeps Node's
 * default termination semantics (correct wait status for whoever is watching the server) intact
 * instead of replacing them.
 */
function installShutdownHooks(): void {
  if (g[HOOKS] === true) return;
  g[HOOKS] = true;

  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const sig of signals) {
    const handler = (): void => {
      killAllTrackedProcesses();
      process.removeListener(sig, handler);
      process.kill(process.pid, sig);
    };
    process.on(sig, handler);
  }

  // Covers the paths no signal reaches: an unhandled rejection, an explicit process.exit, or the
  // event loop simply emptying while a detached background run is still live.
  process.on("exit", killAllTrackedProcesses);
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
    installShutdownHooks();
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, detached: true });
    remember(child.pid);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    /** The one place this function ends a run. Group-kill, not child-kill, and on EVERY terminal
     * path rather than only the timeout: `detached` put the child in its own group precisely so
     * the group could be reaped, but reaping it only on timeout meant a grandchild that outlives
     * its parent leaked forever on the ordinary success path. Verified before this change:
     * `( sleep 3; echo LATE ) & echo EARLY; exit 0` resolved with "EARLY\n" and left the sleeper
     * running with no one left to kill it. */
    const reap = (): void => {
      forget(child.pid);
      if (child.pid !== undefined) killProcessGroup(child.pid);
      else child.kill("SIGKILL");
    };

    const timer = setTimeout(() => {
      timedOut = true;
      reap();
    }, timeoutMs);

    // Tracks whether the stdio pipes themselves are still open, independent of whether the child
    // process has exited: a grandchild holding them (e.g. Godot execing zenity) keeps them open
    // past `exit`, which is exactly the case the grace window exists for.
    let stdoutOpen = child.stdout != null;
    let stderrOpen = child.stderr != null;
    let awaitingGrace = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let exitCode: number | null = null;

    /** Resolves the normal (non-timeout) exit path. Reaps first so property 2 — nothing from this
     * group survives past resolution — holds on every route into this function, including the
     * early-resolve route below where nothing was demonstrably still in flight. */
    const finishNormal = (): void => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      reap();
      resolve({ stdout, stderr, exitCode, timedOut, durationMs: Date.now() - started });
    };

    // If both stdio pipes close on their own before the grace window elapses, there is nothing
    // left in flight for the window to catch — resolve immediately rather than paying the fixed
    // 200ms on a fast, ordinary exit.
    const maybeFinishEarly = (): void => {
      if (awaitingGrace && !stdoutOpen && !stderrOpen) finishNormal();
    };

    child.stdout?.on("data", (d) => (stdout += String(d)));
    child.stderr?.on("data", (d) => (stderr += String(d)));
    child.stdout?.on("close", () => {
      stdoutOpen = false;
      maybeFinishEarly();
    });
    child.stderr?.on("close", () => {
      stderrOpen = false;
      maybeFinishEarly();
    });

    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reap();
      reject(
        new GodotMcpError(
          "FILE_NOT_FOUND",
          `Could not run "${cmd}": ${e instanceof Error ? e.message : String(e)}`
        )
      );
    });

    // Resolve on `exit`, not `close`. `exit` fires as soon as the child process itself has
    // terminated; `close` additionally waits for every inherited stdio stream to close, which a
    // surviving grandchild (still holding those pipes open) can prevent indefinitely.
    //
    // TIMEOUT path: the group was already killed synchronously by the timer above — killing
    // immediately is the whole point of a timeout, and waiting politely for a hung process would
    // defeat it. This `exit` is just the child actually dying in response to that kill, so the
    // shape below (grace, then resolve) only covers whatever had already landed before the kill.
    //
    // NORMAL path: reversed on purpose from a synchronous reap. The grace window is what exists to
    // let a fast grandchild writer land its output — so it must run BEFORE the group-kill, not
    // after. Start the window (or resolve immediately if the pipes are already closed and there is
    // nothing left to wait for), collect whatever arrives, and only reap once it elapses.
    child.on("exit", (code) => {
      if (settled) return;
      clearTimeout(timer);

      if (timedOut) {
        settled = true;
        reap();
        setTimeout(() => {
          resolve({ stdout, stderr, exitCode: code, timedOut, durationMs: Date.now() - started });
        }, STDIO_GRACE_MS);
        return;
      }

      exitCode = code;
      awaitingGrace = true;
      graceTimer = setTimeout(finishNormal, STDIO_GRACE_MS);
      maybeFinishEarly();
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
  installShutdownHooks();
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, detached: true });
  remember(child.pid);
  let stdout = "";
  let stderr = "";
  let running = true;
  let exitCode: number | null = null;
  let signal: NodeJS.Signals | null = null;

  child.stdout?.on("data", (d) => (stdout += String(d)));
  child.stderr?.on("data", (d) => (stderr += String(d)));
  // `exit`, not `close`, for the same reason as runProcess: a surviving grandchild holding the
  // inherited stdio pipes open would otherwise keep `running` stuck at true forever. The terminal
  // status is recorded here rather than discarded — a handle that knows only "not running" cannot
  // tell its caller whether the run finished or was killed.
  child.on("exit", (code, sig) => {
    running = false;
    exitCode = code;
    signal = sig;
    forget(child.pid);
  });
  child.on("error", () => {
    running = false;
    forget(child.pid);
  });

  return {
    pid: child.pid ?? null,
    kill: () => {
      if (!running) return;
      forget(child.pid);
      if (child.pid !== undefined) killProcessGroup(child.pid);
      else child.kill("SIGKILL");
    },
    get running() {
      return running;
    },
    get exitCode() {
      return exitCode;
    },
    get signal() {
      return signal;
    },
    output: () => ({ stdout, stderr }),
  };
}
