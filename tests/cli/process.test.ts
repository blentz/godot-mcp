// tests/cli/process.test.ts
import { describe, it, expect } from "vitest";
import { runProcess, startProcess } from "../../src/cli/process.js";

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
});
