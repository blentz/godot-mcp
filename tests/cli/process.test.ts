// tests/cli/process.test.ts
import { describe, it, expect } from "vitest";
import { runProcess, startProcess, killAllTrackedProcesses } from "../../src/cli/process.js";

describe("runProcess", () => {
  it("captures stdout and stderr separately", async () => {
    const r = await runProcess("sh", ["-c", "echo out; echo err 1>&2"], { timeoutMs: 5000 });
    expect(r.stdout.trim()).toBe("out");
    expect(r.stderr.trim()).toBe("err");
    expect(r.exitCode).toBe(0);
    expect(r.timedOut).toBe(false);
  });

  it("reports a non-zero exit code without throwing", async () => {
    const r = await runProcess("sh", ["-c", "exit 3"], { timeoutMs: 5000 });
    expect(r.exitCode).toBe(3);
  });

  it("times out a hung process and reports it, rather than hanging", async () => {
    const r = await runProcess("sh", ["-c", "sleep 30"], { timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(5000);
  });

  it("keeps whatever output arrived before a timeout", async () => {
    const r = await runProcess("sh", ["-c", "echo early; sleep 30"], { timeoutMs: 400 });
    expect(r.timedOut).toBe(true);
    expect(r.stdout).toContain("early");
  });

  it("reports a command that does not exist as an error, not a silent empty result", async () => {
    await expect(runProcess("definitely-not-a-real-command-xyz", [], { timeoutMs: 5000 })).rejects.toThrow();
  });

  it("resolves at the timeout even when a grandchild still holds the pipes", async () => {
    // The child exits immediately, but leaves a background process holding stdout/stderr open.
    // `close` will never fire; `exit` will. This is the zenity case, reduced.
    const t0 = Date.now();
    const r = await runProcess("sh", ["-c", "sleep 30 & echo started; exit 0"], { timeoutMs: 1500 });
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(6000);
    expect(r.stdout).toContain("started");
  });

  it("kills the whole process group on timeout, leaving no survivor", async () => {
    // A broad `pgrep -f "sleep 30"` would catch unrelated sleeps on a busy machine, which would
    // make this flaky. Instead, both processes in the group are renamed (via bash's `exec -a`) to
    // a marker unique to this test run (timestamp + random suffix), so the post-run pgrep can only
    // match processes THIS test spawned — never a coincidental unrelated one.
    const marker = `mcp-orphan-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const r = await runProcess(
      "bash",
      ["-c", `(exec -a ${marker}-bg sleep 30) & exec -a ${marker}-fg sleep 30`],
      { timeoutMs: 1000 }
    );
    expect(r.timedOut).toBe(true);
    // Grace window for the kill signal to actually land before we check for survivors.
    await new Promise((res) => setTimeout(res, 500));
    // Anchored at the start of the command line: the renamed processes' cmdline literally BEGINS
    // with the marker (that's what `exec -a` sets argv[0] to), while the pgrep-invoking shell
    // below only mentions the marker later in its own `-c` script text — so the anchor excludes
    // that shell from matching itself and only counts genuine survivors.
    const survivors = await runProcess("sh", ["-c", `pgrep -f "^${marker}-" | wc -l`], { timeoutMs: 5000 });
    expect(survivors.stdout.trim()).toBe("0");
  });

  it("still reports a normal fast exit correctly", async () => {
    const r = await runProcess("sh", ["-c", "echo hi"], { timeoutMs: 5000 });
    expect(r.stdout.trim()).toBe("hi");
    expect(r.exitCode).toBe(0);
    expect(r.timedOut).toBe(false);
  });

  // The timeout path was the ONLY path that group-killed, so a grandchild that outlived its parent
  // on the ordinary success path leaked forever with nobody left holding its pgid. Measured before
  // the fix: this exact shape resolved with "EARLY\n" and left the background sleeper running.
  it("kills the whole process group on a normal exit too, not just on timeout", async () => {
    const marker = `mcp-orphan-ok-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const r = await runProcess(
      "bash",
      ["-c", `(exec -a ${marker}-bg sleep 30) & echo EARLY; exit 0`],
      { timeoutMs: 10_000 }
    );
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("EARLY");
    await new Promise((res) => setTimeout(res, 500));
    const survivors = await runProcess("sh", ["-c", `pgrep -f "^${marker}-" | wc -l`], { timeoutMs: 5000 });
    expect(survivors.stdout.trim()).toBe("0");
  });

  // Task 11 regression guard: the group-kill added for the previous test fired synchronously on
  // `exit`, before the STDIO_GRACE_MS window that exists specifically to let a fast writer race
  // the event loop. That killed grandchild output arriving inside the window it was meant to
  // catch. Measured pre-fix: this exact shape resolved with empty stdout, three runs running.
  //
  // Fix round 1: the original survivor check here was `pgrep -c -f "sleep 0.1"`. That is still a
  // pattern match, and it still self-matched — on at least one machine it counted 2, not 0.
  // `pgrep -f` matches against a process's full command line, and nothing stops that pattern
  // from also appearing in the checking command's own invocation (verbatim in the -c script text,
  // or via argv reconstruction quirks that differ across shells/platforms); there is no portable
  // way to search by pattern here that cannot, in principle, match itself. So this is no longer a
  // pattern search at all: the spawned script reports its own pid via `$$` (bash's pid for a
  // non-tail-callable multi-statement -c script, which is also the process group id, since
  // runProcess spawns detached with the child as group leader). `process.kill(-pgid, 0)` then asks
  // the kernel directly whether that exact process group still exists — no grepping, so nothing
  // for it to self-match — and throws ESRCH once every member has exited. This does not need
  // runProcess to expose a pid: the pid rides through stdout, which runProcess already returns.
  it("captures grandchild output written inside the grace window, then reaps the group", async () => {
    const marker = `LATE_${Date.now()}`;
    const r = await runProcess(
      "bash",
      ["-c", `echo GROUP_PID:$$; (sleep 0.1; echo ${marker}) & exit 0`],
      { timeoutMs: 5000 }
    );
    expect(r.stdout).toContain(marker); // regression guard: this passed before the fix wave
    expect(r.timedOut).toBe(false);

    const pidMatch = r.stdout.match(/GROUP_PID:(\d+)/);
    expect(pidMatch).not.toBeNull();
    const pgid = Number(pidMatch![1]);

    await new Promise((res) => setTimeout(res, 300));
    // and nothing survives afterwards — the leak fix must still hold.
    let groupAlive = true;
    try {
      process.kill(-pgid, 0);
    } catch (e) {
      groupAlive = !(e instanceof Error && "code" in e && (e as NodeJS.ErrnoException).code === "ESRCH");
    }
    expect(groupAlive).toBe(false);
  });

  it("does not wait the grace window when nothing more is coming", async () => {
    const t0 = Date.now();
    await runProcess("sh", ["-c", "echo quick"], { timeoutMs: 5000 });
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe("startProcess", () => {
  it("runs in the background and can be killed", async () => {
    const h = startProcess("sh", ["-c", "echo alive; sleep 30"], {});
    await new Promise((r) => setTimeout(r, 300));
    expect(h.running).toBe(true);
    expect(h.output().stdout).toContain("alive");
    h.kill();
    await new Promise((r) => setTimeout(r, 300));
    expect(h.running).toBe(false);
  });

  it("kill on an already-exited process is harmless", async () => {
    const h = startProcess("sh", ["-c", "exit 0"], {});
    await new Promise((r) => setTimeout(r, 300));
    expect(() => h.kill()).not.toThrow();
  });

  // A handle that knows only "not running" cannot tell its caller whether the process finished or
  // was killed — which is how get_debug_output came to report a SIGKILLed run as a success.
  it("records the exit code of a process that exited on its own", async () => {
    const h = startProcess("sh", ["-c", "exit 7"], {});
    await new Promise((r) => setTimeout(r, 300));
    expect(h.running).toBe(false);
    expect(h.exitCode).toBe(7);
    expect(h.signal).toBe(null);
  });

  it("records the signal, and no exit code, for a process that was killed", async () => {
    const h = startProcess("sh", ["-c", "sleep 30"], {});
    await new Promise((r) => setTimeout(r, 300));
    h.kill();
    await new Promise((r) => setTimeout(r, 400));
    expect(h.running).toBe(false);
    expect(h.exitCode).toBe(null);
    expect(h.signal).toBe("SIGKILL");
  });

  it("exposes exitCode/signal as null while the process is still running", async () => {
    const h = startProcess("sh", ["-c", "sleep 30"], {});
    await new Promise((r) => setTimeout(r, 300));
    expect(h.running).toBe(true);
    expect(h.exitCode).toBe(null);
    expect(h.signal).toBe(null);
    h.kill();
  });

  // `detached: true` took background children out of the server's process group, so a Ctrl-C in
  // the terminal no longer reached them and there was no SIGINT/SIGTERM handler anywhere in src/
  // to make up for it. killAllTrackedProcesses is what the shutdown hooks call.
  it("killAllTrackedProcesses reaps a live background group", async () => {
    const marker = `mcp-shutdown-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const h = startProcess("bash", ["-c", `exec -a ${marker}-fg sleep 30`], {});
    await new Promise((r) => setTimeout(r, 400));
    expect(h.running).toBe(true);
    killAllTrackedProcesses();
    await new Promise((r) => setTimeout(r, 500));
    expect(h.running).toBe(false);
    const survivors = await runProcess("sh", ["-c", `pgrep -f "^${marker}-" | wc -l`], { timeoutMs: 5000 });
    expect(survivors.stdout.trim()).toBe("0");
  });
});
