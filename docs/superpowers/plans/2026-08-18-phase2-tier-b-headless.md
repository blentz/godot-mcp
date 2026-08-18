# Phase 2 — Tier B (Headless CLI) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Twelve tools that build, test, run, and inspect a Godot project by spawning `godot` and `dotnet`, turning their output into structured findings instead of log walls.

**Architecture:** One process substrate (`src/cli/process.ts`) spawns and captures; one PURE parser module (`src/cli/parse.ts`) turns captured text into findings and is tested entirely from recorded fixture output, so parser tests need no Godot and no .NET installed. Tools are thin handlers over those two, following the Tier A pattern already established in `src/tools/`. Integration tests that genuinely need a toolchain are gated on its presence and skip cleanly without it.

**Tech Stack:** TypeScript, Node ≥20, `node:child_process`, vitest.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`
**Measured ground:** `docs/capability-matrix.md` — every parser fixture below is real captured output, not invented.

## Global Constraints

- Node ≥20. TypeScript strict. ESM with `.js` extensions on relative imports.
- **Both existing gates stay green and unmodified:** the 14-file byte-exact corpus (`tests/scene/roundtrip.test.ts`) and the mutate gate (`tests/scene/mutate-gate.test.ts`).
- `npm test` runs `tsc --noEmit` first across `tsconfig.json` and `tsconfig.test.json`; both must report zero errors.
- **Error codes are fixed at eleven:** `NOT_MONO_BINARY`, `DISPLAY_REQUIRED`, `ASSEMBLY_NOT_BUILT`, `TIER_UNAVAILABLE`, `PATH_OUTSIDE_PROJECT`, `PROJECT_NOT_FOUND`, `NODE_NOT_FOUND`, `PARSE_FAILED`, `BUILD_FAILED`, `ALREADY_EXISTS`, `FILE_NOT_FOUND`. Do not add a twelfth.
- **`src/cli/parse.ts` is PURE**: string in, findings out. No filesystem, no child processes, no imports from `src/core/` except `GodotMcpError`.
- **No silent degradation.** Every tool that cannot deliver returns an error envelope with a `code`.
- **Every tool input field carries a `.describe()`** — enforced by the existing test in `tests/server.test.ts`, which will fail otherwise.
- Never spawn a process without a timeout. A hung Godot must not hang the server.
- TDD: failing test first, captured failure output, then implement.

## The finding that shapes this phase

`docs/capability-matrix.md` P15, measured: **a Godot project whose autoloads and main-scene scripts all fail to instantiate still exits 0**, while an empty project with nothing to run exits 1. The exit code conflates "nothing to do" with "failed" and reports catastrophic failure as success.

So: **no tool in this phase may report success on the strength of an exit code alone.** `run_project` and `get_debug_output` decide from parsed stderr. The exit code is one input among several, never the verdict.

## A deliberate choice about how much code this plan contains

Tasks 1 and 2 carry full implementations, because the process substrate and the parsers are where a wrong
guess is expensive and hard to spot. Tasks 4 through 8 specify **complete test code and exact interfaces**
but leave the implementation to the implementer.

That is deliberate, and it is evidence-based rather than a shortcut. Across the previous three phases, the
implementation code written into plans by hand was itself the source of six defects — a lossy heading
re-render, a `trailing`/`after` ordering inversion, a strict-mode narrowing error, an off-by-one block index
repeated three times, an unguarded `readdirSync`, and an insertion policy that was simply wrong for one of
the two file formats. In every case the implementer found the defect while working from the tests. Precise
tests plus precise interfaces have a better track record here than hand-written implementation bodies.

Where a fact is measured rather than derivable — an output format, an exit-code behaviour, a required
argument — it appears verbatim, because that is the class of thing an implementer cannot work out from
first principles.

## File Structure

| File | Responsibility |
|---|---|
| `src/cli/process.ts` | Spawn, capture stdout/stderr separately, enforce a timeout, kill a tree. No parsing. |
| `src/cli/parse.ts` | **Pure.** Godot engine errors, GDScript parse errors, shader errors, C# stack traces, MSBuild diagnostics, xunit results. |
| `src/cli/godot.ts` | Godot argument construction and the small set of Godot invocations. |
| `src/cli/dotnet.ts` | `dotnet build` / `dotnet test` invocation. |
| `src/docs/index.ts` | doctool XML + `GodotSharp.xml` → a cached, queryable class index. |
| `src/tools/build.ts` | `build_csharp`, `build_godot_artifacts` |
| `src/tools/test.ts` | `run_tests` |
| `src/tools/run.ts` | `run_project`, `stop_project`, `get_debug_output` |
| `src/tools/validate.ts` | `validate_script`, `check_shaders` |
| `src/tools/docs.ts` | `godot_class_doc`, `search_classes` |
| `src/tools/resources-cli.ts` | `update_project_uids`, `export_mesh_library` |
| `tests/fixtures/output/` | Recorded real output, the parsers' test corpus |

---

## Task 1: Process substrate

**Files:**
- Create: `src/cli/process.ts`
- Test: `tests/cli/process.test.ts`

**Interfaces:**
- Consumes: `GodotMcpError` from `src/core/errors.js`
- Produces:
  - `interface RunResult { stdout: string; stderr: string; exitCode: number | null; timedOut: boolean; durationMs: number }`
  - `async function runProcess(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv }): Promise<RunResult>`
  - `function startProcess(cmd: string, args: string[], opts): ProcessHandle` and `interface ProcessHandle { pid: number | null; kill(): void; readonly running: boolean; output(): { stdout: string; stderr: string } }`

`runProcess` is for things that finish. `startProcess` is for `run_project`, which must keep running while other tools are called.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run and watch it fail**

Run: `npx vitest run tests/cli/process.test.ts`
Expected: FAIL — cannot resolve `../../src/cli/process.js`

- [ ] **Step 3: Implement**

```ts
// src/cli/process.ts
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
```

- [ ] **Step 4: Run tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/cli/process.ts tests/cli/process.test.ts
git commit -m "feat(cli): process substrate with timeouts and background handles"
```

---

## Task 2: Output parsers

**Files:**
- Create: `src/cli/parse.ts`, `tests/fixtures/output/*.txt`
- Test: `tests/cli/parse.test.ts`

**Interfaces:**
- Consumes: nothing (pure module)
- Produces:
  - `interface Finding { severity: "error" | "warning"; source: "godot" | "gdscript" | "shader" | "csharp" | "msbuild"; message: string; file: string | null; line: number | null; column: number | null; code: string | null }`
  - `function parseGodotOutput(stderr: string): Finding[]`
  - `function parseMsbuildDiagnostics(text: string): Finding[]`
  - `interface TestResults { passed: number; failed: number; skipped: number; total: number; durationMs: number | null; failures: Array<{ test: string; message: string; file: string | null; line: number | null }> }`
  - `function parseDotnetTestOutput(text: string): TestResults | null` — null when no test summary is present, which means the run never got as far as testing

**Every fixture below is real captured output**, recorded during capability probing. Do not paraphrase them; a parser tuned to invented text is worthless.

- [ ] **Step 1: Write the fixtures**

`tests/fixtures/output/gdscript-parse-error.txt`:
```
Godot Engine v4.7.stable.mono.official.5b4e0cb0f - https://godotengine.org

SCRIPT ERROR: Parse Error: Expected expression as the function argument.
          at: GDScript::reload (res://broken.gd:4)
ERROR: Failed to load script "res://broken.gd" with error "Parse error".
   at: load (modules/gdscript/gdscript_resource_format.cpp:46)
```

`tests/fixtures/output/shader-error.txt`:
```
--res://bad.gdshader--
    2 | 
    3 | void fragment() {
E   4->  COLOR = vec4(1.0, 0.0, 0.0 1.0);
    5 |  UNDEFINED_IDENT = 3;
    6 | }
SHADER ERROR: Expected ',' or ')' after argument.
          at: (null) (res://bad.gdshader:4)
ERROR: Shader compilation failed.
   at: set_code (servers/rendering/renderer_rd/renderer_canvas_render_rd.cpp:1589)
```

`tests/fixtures/output/csharp-runtime-exception.txt`:
```
ERROR: System.InvalidOperationException: probe-boom
   at ProbeThrow._Ready() in /home/u/game/nodes/ProbeThrow.cs:line 16
   at Godot.Node.InvokeGodotClassMethod(godot_string_name& method, NativeVariantPtrArgs args, godot_variant& ret) in /root/godot/modules/mono/glue/GodotSharp/GodotSharp/Generated/GodotObjects/Node.cs:line 2660
   at: void Godot.NativeInterop.ExceptionUtils.LogException(System.Exception) (/root/godot/modules/mono/glue/GodotSharp/GodotSharp/Core/NativeInterop/ExceptionUtils.cs:113)
```

`tests/fixtures/output/godot-autoload-failure.txt`:
```
Godot Engine v4.7.stable.mono.official.5b4e0cb0f - https://godotengine.org

ERROR: Failed to instantiate an autoload, script 'res://autoload/TuningStore.cs' does not inherit from 'Node'.
   at: start (main/main.cpp:4535)
ERROR: Cannot instantiate C# script because the associated class could not be found. Script: 'res://nodes/MainMenuNode.cs'. Make sure the script exists and contains a class definition with a name that matches the filename of the script exactly (it's case-sensitive).
   at: can_instantiate (modules/mono/csharp_script.cpp:2358)
```

`tests/fixtures/output/msbuild-errors.txt`:
```
  Determining projects to restore...
  All projects are up-to-date for restore.
/home/u/game/nodes/ProbeThrow.cs(7,17): error CS0029: Cannot implicitly convert type 'string' to 'int' [/home/u/game/Pyro3.csproj]
/home/u/game/nodes/ProbeThrow.cs(8,9): error CS0103: The name 'UndefinedThing' does not exist in the current context [/home/u/game/Pyro3.csproj]

Build FAILED.

    0 Warning(s)
    2 Error(s)

Time Elapsed 00:00:00.92
```

`tests/fixtures/output/dotnet-test-passed.txt`:
```
  Determining projects to restore...
  Pyro3.Tests -> /home/u/game/tests/bin/Debug/net10.0/Pyro3.Tests.dll
Test run for /home/u/game/tests/bin/Debug/net10.0/Pyro3.Tests.dll (.NETCoreApp,Version=v10.0)
A total of 1 test files matched the specified pattern.

Passed!  - Failed:     0, Passed:    46, Skipped:     0, Total:    46, Duration: 652 ms - Pyro3.Tests.dll (net10.0)
```

`tests/fixtures/output/dotnet-test-failed.txt`:
```
[xUnit.net 00:00:00.20]     MapGenTests.Always_solvable_across_shapes_levels_seeds [FAIL]
  Failed MapGenTests.Always_solvable_across_shapes_levels_seeds [9 ms]
  Error Message:
   Rectangle L1 seed 1 unsolvable
  Stack Trace:
     at MapGenTests.Always_solvable_across_shapes_levels_seeds() in /home/u/game/tests/MapGenTests.cs:line 17
   at System.Reflection.MethodBaseInvoker.InterpretedInvoke_Method(Object obj, IntPtr* args)

Failed!  - Failed:     1, Passed:    45, Skipped:     0, Total:    46, Duration: 95 ms - Pyro3.Tests.dll (net10.0)
```

- [ ] **Step 2: Write the failing tests**

```ts
// tests/cli/parse.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseGodotOutput, parseMsbuildDiagnostics, parseDotnetTestOutput } from "../../src/cli/parse.js";

const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, "../fixtures/output", n), "utf8");

describe("parseGodotOutput", () => {
  it("extracts a GDScript parse error with its file and line", () => {
    const [f] = parseGodotOutput(fx("gdscript-parse-error.txt"));
    expect(f).toMatchObject({
      severity: "error",
      source: "gdscript",
      file: "res://broken.gd",
      line: 4,
    });
    expect(f.message).toContain("Expected expression as the function argument");
  });

  it("extracts a shader error with its file and line", () => {
    const findings = parseGodotOutput(fx("shader-error.txt"));
    const shader = findings.find((f) => f.source === "shader")!;
    expect(shader).toMatchObject({ file: "res://bad.gdshader", line: 4 });
    expect(shader.message).toContain("Expected ',' or ')' after argument");
  });

  it("extracts a C# exception with the throwing frame's file and line", () => {
    const findings = parseGodotOutput(fx("csharp-runtime-exception.txt"));
    const cs = findings.find((f) => f.source === "csharp")!;
    expect(cs.message).toContain("System.InvalidOperationException: probe-boom");
    expect(cs.file).toBe("/home/u/game/nodes/ProbeThrow.cs");
    expect(cs.line).toBe(16);
  });

  it("attributes the FIRST user frame, not a Godot-internal one", () => {
    const cs = parseGodotOutput(fx("csharp-runtime-exception.txt")).find((f) => f.source === "csharp")!;
    expect(cs.file).not.toContain("/root/godot/modules");
  });

  it("extracts engine errors that carry no file at all", () => {
    const findings = parseGodotOutput(fx("godot-autoload-failure.txt"));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({ severity: "error", source: "godot", file: null, line: null });
    expect(findings[0].message).toContain("Failed to instantiate an autoload");
  });

  it("returns no findings for clean output", () => {
    expect(parseGodotOutput("Godot Engine v4.7.stable.mono.official - https://godotengine.org\n")).toEqual([]);
  });
});

describe("parseMsbuildDiagnostics", () => {
  it("extracts every diagnostic with file, line, column and code", () => {
    const findings = parseMsbuildDiagnostics(fx("msbuild-errors.txt"));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({
      severity: "error",
      source: "msbuild",
      file: "/home/u/game/nodes/ProbeThrow.cs",
      line: 7,
      column: 17,
      code: "CS0029",
    });
    expect(findings[1].code).toBe("CS0103");
  });

  it("does not double-count the repeated summary block", () => {
    const doubled = fx("msbuild-errors.txt") + "\n" + fx("msbuild-errors.txt");
    expect(parseMsbuildDiagnostics(doubled)).toHaveLength(2);
  });

  it("returns nothing for a clean build", () => {
    expect(parseMsbuildDiagnostics("  Determining projects to restore...\nBuild succeeded.\n")).toEqual([]);
  });
});

describe("parseDotnetTestOutput", () => {
  it("reads counts from a passing run", () => {
    expect(parseDotnetTestOutput(fx("dotnet-test-passed.txt"))).toMatchObject({
      passed: 46, failed: 0, skipped: 0, total: 46, durationMs: 652,
    });
  });

  it("reads counts and per-test detail from a failing run", () => {
    const r = parseDotnetTestOutput(fx("dotnet-test-failed.txt"))!;
    expect(r).toMatchObject({ passed: 45, failed: 1, total: 46 });
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatchObject({
      test: "MapGenTests.Always_solvable_across_shapes_levels_seeds",
      file: "/home/u/game/tests/MapGenTests.cs",
      line: 17,
    });
    expect(r.failures[0].message).toContain("Rectangle L1 seed 1 unsolvable");
  });

  it("returns null when the run never reached testing", () => {
    expect(parseDotnetTestOutput(fx("msbuild-errors.txt"))).toBe(null);
  });
});
```

- [ ] **Step 3: Run and watch fail**

Run: `npx vitest run tests/cli/parse.test.ts`
Expected: FAIL — cannot resolve `../../src/cli/parse.js`

- [ ] **Step 4: Implement**

Write `src/cli/parse.ts` against those fixtures. Notes that will otherwise cost debugging time:

- Godot's `at:` continuation line carries the location for the error above it — `at: GDScript::reload (res://broken.gd:4)`. Engine errors instead carry a C++ source location (`main/main.cpp:4535`), which is Godot's own source, NOT the user's, and must be discarded rather than reported as a file.
- The shader block's `at: (null) (res://bad.gdshader:4)` has a literal `(null)` where a function name would be.
- A C# exception's first frame is the user's; later frames are inside `/root/godot/modules/...`. Attribute the first frame whose path is not inside the Godot source tree.
- MSBuild prints its diagnostics twice — once inline, once in the summary. Deduplicate on file+line+column+code.
- `parseDotnetTestOutput` returns null when no `Passed!`/`Failed!` summary line exists, which distinguishes "the build failed" from "zero tests ran".

- [ ] **Step 5: Run tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/cli/parse.ts tests/cli/parse.test.ts tests/fixtures/output
git commit -m "feat(cli): pure parsers for Godot, MSBuild and xunit output"
```

---

## Task 3: Environment resolution for Tier B

**Files:**
- Create: `src/cli/godot.ts`, `src/cli/dotnet.ts`
- Test: `tests/cli/godot.test.ts`

**Interfaces:**
- Consumes: `runProcess` (Task 1); `describeEnvironment`, `requireMonoForCsharp`, `Environment` from `src/core/capability.js`; `GodotMcpError`
- Produces:
  - `async function requireGodot(projectRoot: string, explicitBinary?: string): Promise<{ binary: string; env: Environment }>` — throws `TIER_UNAVAILABLE` when no binary can be resolved
  - `function godotArgs(projectRoot: string, extra: string[]): string[]` — always `["--headless", "--path", projectRoot, ...extra]`
  - `async function requireDotnet(): Promise<string>` — throws `TIER_UNAVAILABLE` when `dotnet` is not on PATH
  - `async function findSolutionOrProject(projectRoot: string): Promise<string>` — the `.sln` if present, else the single `.csproj`; throws `FILE_NOT_FOUND` when neither exists, `ALREADY_EXISTS` never

Every Tier B tool starts by resolving its toolchain, and must fail with a code that says which piece is missing rather than a raw spawn error.

- [ ] **Step 1: Write the failing test**

```ts
// tests/cli/godot.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { godotArgs, requireGodot, findSolutionOrProject } from "../../src/cli/godot.js";
import { GodotMcpError } from "../../src/core/errors.js";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cli-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("godotArgs", () => {
  it("always runs headless and scopes to the project", () => {
    expect(godotArgs("/p", ["--quit-after", "60"])).toEqual([
      "--headless", "--path", "/p", "--quit-after", "60",
    ]);
  });
});

describe("requireGodot", () => {
  it("throws TIER_UNAVAILABLE when no binary can be found", async () => {
    await expect(
      requireGodot(root, "/definitely/not/a/godot/binary")
    ).rejects.toMatchObject({ code: "TIER_UNAVAILABLE" });
  });
});

describe("findSolutionOrProject", () => {
  it("prefers a .sln", async () => {
    fs.writeFileSync(path.join(root, "Game.sln"), "");
    fs.writeFileSync(path.join(root, "Game.csproj"), "<Project/>");
    expect(await findSolutionOrProject(root)).toBe(path.join(root, "Game.sln"));
  });

  it("falls back to a lone .csproj", async () => {
    fs.writeFileSync(path.join(root, "Game.csproj"), "<Project/>");
    expect(await findSolutionOrProject(root)).toBe(path.join(root, "Game.csproj"));
  });

  it("throws FILE_NOT_FOUND when the project has no C# at all", async () => {
    await expect(findSolutionOrProject(root)).rejects.toMatchObject({ code: "FILE_NOT_FOUND" });
  });
});
```

- [ ] **Step 2: Run and watch fail**

Run: `npx vitest run tests/cli/godot.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement**

`requireGodot` calls `describeEnvironment`; if `binaryPath` is null or its `version` is null (which, per capability matrix P15/P9, means the binary is absent or is not Godot) it throws `TIER_UNAVAILABLE` with a message naming `GODOT_PATH` as the fix. `requireDotnet` runs `dotnet --version` through `runProcess` with a short timeout and throws `TIER_UNAVAILABLE` on failure. `findSolutionOrProject` reads the project root directory only — no recursive walk.

- [ ] **Step 4: Run tests, then commit**

```bash
npm test
git add src/cli tests/cli/godot.test.ts
git commit -m "feat(cli): toolchain resolution with actionable TIER_UNAVAILABLE failures"
```

---

## Task 4: build_csharp and build_godot_artifacts

**Files:**
- Create: `src/tools/build.ts`
- Modify: `src/server.ts`
- Test: `tests/tools/build.test.ts`

**Interfaces:**
- Consumes: `runProcess` (T1), `parseMsbuildDiagnostics` (T2), `requireDotnet`/`requireGodot`/`findSolutionOrProject`/`godotArgs` (T3), `requireProjectRoot`/`ok`/`fail` from `src/tools/shared.js`
- Produces: `async function buildCsharp(projectRoot: string, opts): Promise<BuildReport>` where `interface BuildReport { ok: boolean; findings: Finding[]; durationMs: number; command: string }`

Per capability matrix P10: `--build-solutions` discards compiler diagnostics, reporting only that a build callback failed. `dotnet build` on the same source yields file, line, column and error code. **`build_csharp` therefore uses `dotnet build`.** `build_godot_artifacts` keeps `--build-solutions` for the case where Godot's own artifacts are wanted, and its description states plainly that it does not report diagnostics and that `build_csharp` is the tool for that.

- [ ] **Step 1: Write the failing test**

```ts
// tests/tools/build.test.ts — parser-level, no toolchain needed
import { describe, it, expect } from "vitest";
import { summariseBuild } from "../../src/tools/build.js";

describe("summariseBuild", () => {
  it("reports failure with structured findings when the compiler errored", () => {
    const r = summariseBuild({
      stdout: `/game/N.cs(7,17): error CS0029: Cannot implicitly convert type 'string' to 'int' [/game/G.csproj]\n\nBuild FAILED.\n`,
      stderr: "", exitCode: 1, timedOut: false, durationMs: 900,
    }, "dotnet build /game/G.csproj");
    expect(r.ok).toBe(false);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ code: "CS0029", line: 7, column: 17 });
  });

  it("reports success with no findings on a clean build", () => {
    const r = summariseBuild({
      stdout: "Build succeeded.\n", stderr: "", exitCode: 0, timedOut: false, durationMs: 400,
    }, "dotnet build");
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
  });

  it("reports a timeout as failure and says so, rather than as an empty success", () => {
    const r = summariseBuild(
      { stdout: "", stderr: "", exitCode: null, timedOut: true, durationMs: 120000 }, "dotnet build"
    );
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/timed out/i);
  });

  it("does not report success merely because the exit code was 0 while errors were printed", () => {
    const r = summariseBuild({
      stdout: `/game/N.cs(1,1): error CS0103: The name 'X' does not exist [/game/G.csproj]\n`,
      stderr: "", exitCode: 0, timedOut: false, durationMs: 100,
    }, "dotnet build");
    expect(r.ok).toBe(false);
  });
});
```

That last case encodes the phase's governing finding: an exit code never decides the verdict on its own.

- [ ] **Step 2: Run and watch fail; Step 3: Implement; Step 4: Run tests**

`summariseBuild(result: RunResult, command: string): BuildReport` is pure and exported for testing. `buildCsharp` composes `requireDotnet` → `findSolutionOrProject` → `runProcess` → `summariseBuild`. Register `build_csharp` and `build_godot_artifacts`, both with a `project` field and a `timeout_ms` field, every field `.describe()`d.

- [ ] **Step 5: Commit**

```bash
git add src/tools/build.ts src/server.ts tests/tools/build.test.ts
git commit -m "feat(tools): build_csharp with structured diagnostics, build_godot_artifacts for artifacts"
```

---

## Task 5: run_tests

**Files:**
- Create: `src/tools/test.ts`
- Modify: `src/server.ts`
- Test: `tests/tools/test.test.ts`

**Interfaces:**
- Consumes: `runProcess` (T1), `parseDotnetTestOutput` + `parseMsbuildDiagnostics` (T2), `requireDotnet`/`findSolutionOrProject` (T3)
- Produces: `function summariseTestRun(result: RunResult, command: string): TestReport` where `interface TestReport { ok: boolean; ranTests: boolean; results: TestResults | null; buildFindings: Finding[]; durationMs: number; command: string }`

Per capability matrix P13/P14, a `dotnet test` invocation fails in two distinguishable ways: it may fail to build (MSBuild diagnostics, no test summary) or it may build and have tests fail (xunit blocks plus a summary). Reporting a compile error as "0 tests passed" would be true and useless, so `ranTests` distinguishes them.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { summariseTestRun } from "../../src/tools/test.js";

const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, "../fixtures/output", n), "utf8");

describe("summariseTestRun", () => {
  it("reports a passing run", () => {
    const r = summariseTestRun(
      { stdout: fx("dotnet-test-passed.txt"), stderr: "", exitCode: 0, timedOut: false, durationMs: 900 }, "dotnet test"
    );
    expect(r).toMatchObject({ ok: true, ranTests: true });
    expect(r.results).toMatchObject({ passed: 46, failed: 0 });
  });

  it("reports failing tests with their locations", () => {
    const r = summariseTestRun(
      { stdout: fx("dotnet-test-failed.txt"), stderr: "", exitCode: 1, timedOut: false, durationMs: 900 }, "dotnet test"
    );
    expect(r).toMatchObject({ ok: false, ranTests: true });
    expect(r.results!.failures[0].line).toBe(17);
  });

  it("distinguishes a build failure from zero tests passing", () => {
    const r = summariseTestRun(
      { stdout: fx("msbuild-errors.txt"), stderr: "", exitCode: 1, timedOut: false, durationMs: 900 }, "dotnet test"
    );
    expect(r.ok).toBe(false);
    expect(r.ranTests).toBe(false);
    expect(r.results).toBe(null);
    expect(r.buildFindings).toHaveLength(2);
  });
});
```

- [ ] **Steps 2-4: fail, implement, pass.** `run_tests` takes an optional `filter` passed through as `--filter`, and a `timeout_ms`. All fields `.describe()`d.

- [ ] **Step 5: Commit**

```bash
git add src/tools/test.ts src/server.ts tests/tools/test.test.ts
git commit -m "feat(tools): run_tests distinguishing build failure from test failure"
```

---

## Task 6: run_project, stop_project, get_debug_output

**Files:**
- Create: `src/tools/run.ts`
- Modify: `src/server.ts`
- Test: `tests/tools/run.test.ts`

**Interfaces:**
- Consumes: `startProcess`/`ProcessHandle`/`runProcess` (T1), `parseGodotOutput` (T2), `requireGodot`/`godotArgs` (T3)
- Produces:
  - `function summariseRun(result: RunResult): RunReport` where `interface RunReport { ok: boolean; findings: Finding[]; exitCode: number | null; timedOut: boolean; durationMs: number }`
  - a module-level single-slot registry so `stop_project` and `get_debug_output` can reach a running instance

**This task carries the phase's governing finding.** Capability matrix P15: a project whose autoloads and main-scene scripts all fail to instantiate exits **0**; an empty project with nothing to run exits **1**. `summariseRun` must therefore decide `ok` from parsed findings, treating the exit code as corroboration only.

Only one project runs at a time. A second `run_project` while one is running fails with `ALREADY_EXISTS` naming the running pid, rather than silently orphaning the first.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { summariseRun } from "../../src/tools/run.js";

const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, "../fixtures/output", n), "utf8");

describe("summariseRun", () => {
  it("reports FAILURE when scripts failed to instantiate, even though Godot exited 0", () => {
    const r = summariseRun({
      stdout: "", stderr: fx("godot-autoload-failure.txt"), exitCode: 0, timedOut: false, durationMs: 2000,
    });
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("reports success on a clean run", () => {
    const r = summariseRun({
      stdout: "", stderr: "Godot Engine v4.7.stable.mono.official - https://godotengine.org\n",
      exitCode: 0, timedOut: false, durationMs: 2000,
    });
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
  });

  it("reports failure on a non-zero exit even with no parseable findings", () => {
    const r = summariseRun({ stdout: "", stderr: "", exitCode: 1, timedOut: false, durationMs: 100 });
    expect(r.ok).toBe(false);
  });

  it("surfaces a C# exception from a run", () => {
    const r = summariseRun({
      stdout: "", stderr: fx("csharp-runtime-exception.txt"), exitCode: 0, timedOut: false, durationMs: 500,
    });
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => f.source === "csharp" && f.line === 16)).toBe(true);
  });
});
```

- [ ] **Steps 2-4: fail, implement, pass.**

`run_project` takes `frames` (mapped to `--quit-after`, the pattern the spec's own project uses for CI smoke runs), `windowed` (default false; when true, drop `--headless`), and `timeout_ms`. With `frames` set it runs to completion via `runProcess` and returns a `RunReport`. Without `frames` it starts a background process via `startProcess` and returns the pid, leaving `stop_project` and `get_debug_output` to manage it. `get_debug_output` parses whatever the running or last-finished process has emitted so far. `stop_project` on nothing running returns a `TIER_UNAVAILABLE`-free, honest result saying nothing was running rather than erroring.

- [ ] **Step 5: Commit**

```bash
git add src/tools/run.ts src/server.ts tests/tools/run.test.ts
git commit -m "feat(tools): run/stop/debug-output deciding success from stderr, not exit code"
```

---

## Task 7: validate_script and check_shaders

**Files:**
- Create: `src/tools/validate.ts`, `scripts/runtime/check_shaders.gd`
- Modify: `src/server.ts`
- Test: `tests/tools/validate.test.ts`

**Interfaces:**
- Consumes: `runProcess` (T1), `parseGodotOutput` (T2), `requireGodot`/`godotArgs` (T3), `languageForPath` from `src/scripts/templates.js`, `buildCsharp` (T4)
- Produces:
  - `async function validateScript(projectRoot, scriptPath, opts): Promise<{ ok: boolean; findings: Finding[] }>`
  - `interface ShaderCheckReport { ok: boolean; checked: string[]; findings: Finding[] }`
  - `function summariseShaderCheck(result: RunResult): ShaderCheckReport` — pure, exported for testing
  - `function filterFindingsForFile(findings: Finding[], absPath: string): Finding[]`

Per capability matrix P11b, `--check-only -s <script>` exits **1** for a parse error and **0** for a valid file, with the diagnostic on stderr. That makes the exit code a usable fast path for GDScript — but the location only exists in stderr, so both are used. For a `.cs` file, validation means compiling, so `validate_script` delegates to `build_csharp` and filters findings to that file.

Per P6, shader errors surface headless, which is why `check_shaders` belongs in this tier rather than the display-dependent one. It runs a small GDScript through `--script` that loads every `.gdshader` in the project and assigns each to a `ShaderMaterial`, which is what forces compilation.

- [ ] **Step 1: Write `scripts/runtime/check_shaders.gd`**

```gdscript
extends SceneTree

# Loading a shader is not enough to compile it — assigning it to a ShaderMaterial is.
# Compilation errors then arrive on stderr in the form parseGodotOutput understands.
func _initialize() -> void:
	var found := 0
	for p in _all_shaders("res://"):
		found += 1
		print("MCP_SHADER_CHECK: ", p)
		var sh: Shader = load(p)
		if sh == null:
			printerr("SHADER ERROR: could not load shader")
			printerr("          at: (null) (", p, ":1)")
			continue
		var m := ShaderMaterial.new()
		m.shader = sh
	print("MCP_SHADER_TOTAL: ", found)
	quit()


func _all_shaders(dir_path: String) -> Array:
	var out := []
	var d := DirAccess.open(dir_path)
	if d == null:
		return out
	d.list_dir_begin()
	var name := d.get_next()
	while name != "":
		if name.begins_with("."):
			name = d.get_next()
			continue
		var full := dir_path.path_join(name)
		if d.current_is_dir():
			out.append_array(_all_shaders(full))
		elif name.ends_with(".gdshader"):
			out.append(full)
		name = d.get_next()
	d.list_dir_end()
	return out
```

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { summariseShaderCheck, filterFindingsForFile } from "../../src/tools/validate.js";

describe("summariseShaderCheck", () => {
  it("reports the shaders it checked and the errors found", () => {
    const out = summariseShaderCheck({
      stdout: "MCP_SHADER_CHECK: res://a.gdshader\nMCP_SHADER_CHECK: res://b.gdshader\nMCP_SHADER_TOTAL: 2\n",
      stderr: `SHADER ERROR: Expected ',' or ')' after argument.\n          at: (null) (res://b.gdshader:4)\n`,
      exitCode: 0, timedOut: false, durationMs: 500,
    });
    expect(out.checked).toEqual(["res://a.gdshader", "res://b.gdshader"]);
    expect(out.ok).toBe(false);
    expect(out.findings[0]).toMatchObject({ file: "res://b.gdshader", line: 4 });
  });

  it("reports ok when a project has no shaders at all, and says so", () => {
    const out = summariseShaderCheck({
      stdout: "MCP_SHADER_TOTAL: 0\n", stderr: "", exitCode: 0, timedOut: false, durationMs: 200,
    });
    expect(out.ok).toBe(true);
    expect(out.checked).toEqual([]);
  });
});

describe("filterFindingsForFile", () => {
  it("keeps only findings for the requested script", () => {
    const findings = [
      { severity: "error", source: "msbuild", file: "/g/A.cs", line: 1, column: 1, code: "CS0103", message: "x" },
      { severity: "error", source: "msbuild", file: "/g/B.cs", line: 2, column: 1, code: "CS0029", message: "y" },
    ] as const;
    expect(filterFindingsForFile([...findings], "/g/B.cs")).toHaveLength(1);
  });
});
```

- [ ] **Steps 3-5: fail, implement, pass, commit.**

```bash
git add src/tools/validate.ts scripts/runtime/check_shaders.gd src/server.ts tests/tools/validate.test.ts
git commit -m "feat(tools): validate_script and headless check_shaders"
```

---

## Task 8: godot_class_doc, search_classes, update_project_uids, export_mesh_library

**Files:**
- Create: `src/docs/index.ts`, `src/tools/docs.ts`, `src/tools/resources-cli.ts`
- Modify: `src/server.ts`
- Test: `tests/docs/index.test.ts`, `tests/tools/docs.test.ts`

**Interfaces:**
- Consumes: `runProcess` (T1), `requireGodot`/`godotArgs` (T3)
- Produces:
  - `interface ClassDoc { name: string; inherits: string | null; brief: string; methods: Array<{ name: string; returns: string; params: Array<{ name: string; type: string }>; description: string }>; properties: Array<{ name: string; type: string; description: string }>; signals: Array<{ name: string; description: string }> }`
  - `function parseDoctoolXml(xml: string): ClassDoc`
  - `async function buildDocsIndex(binary: string, cacheDir: string): Promise<{ dir: string; classCount: number }>`
  - `async function lookupClass(cacheDir: string, name: string): Promise<ClassDoc | null>`

Per capability matrix P5, `--headless --doctool <dir> --no-docbase` exits 0 and emits 1037 class XML files; per P5b, `GodotSharp/Api/Release/GodotSharp.xml` carries exact PascalCase C# signatures, which is why the C# view uses it rather than transforming doctool's snake_case names by rule.

The index is generated once per binary version into a cache directory keyed by the version string, since regenerating 1037 files on every lookup would be absurd.

- [ ] **Step 1: Write the failing test with a real XML sample**

```ts
// tests/docs/index.test.ts
import { describe, it, expect } from "vitest";
import { parseDoctoolXml } from "../../src/docs/index.js";

// Trimmed from real `--doctool` output for Node2D.
const NODE2D_XML = `<?xml version="1.0" encoding="UTF-8" ?>
<class name="Node2D" inherits="CanvasItem" api_type="core">
  <brief_description>A 2D game object, inherited by all 2D-related nodes.</brief_description>
  <methods>
    <method name="apply_scale">
      <return type="void" />
      <param index="0" name="ratio" type="Vector2" />
      <description>Multiplies the current scale by the ratio vector.</description>
    </method>
    <method name="get_angle_to" qualifiers="const">
      <return type="float" />
      <param index="0" name="point" type="Vector2" />
      <description>Returns the angle between the node and the point in radians.</description>
    </method>
  </methods>
  <members>
    <member name="position" type="Vector2" default="Vector2(0, 0)">Position, relative to the parent node.</member>
  </members>
  <signals>
    <signal name="dummy_signal"><description>Not real, present to pin signal parsing.</description></signal>
  </signals>
</class>`;

describe("parseDoctoolXml", () => {
  it("reads the class name and what it inherits", () => {
    const d = parseDoctoolXml(NODE2D_XML);
    expect(d.name).toBe("Node2D");
    expect(d.inherits).toBe("CanvasItem");
    expect(d.brief).toContain("2D game object");
  });

  it("reads methods with return types and parameters", () => {
    const d = parseDoctoolXml(NODE2D_XML);
    const m = d.methods.find((x) => x.name === "get_angle_to")!;
    expect(m.returns).toBe("float");
    expect(m.params).toEqual([{ name: "point", type: "Vector2" }]);
    expect(m.description).toContain("angle between");
  });

  it("reads properties and signals", () => {
    const d = parseDoctoolXml(NODE2D_XML);
    expect(d.properties.find((p) => p.name === "position")!.type).toBe("Vector2");
    expect(d.signals.map((s) => s.name)).toEqual(["dummy_signal"]);
  });

  it("does not crash on a class with no methods, members or signals", () => {
    const d = parseDoctoolXml(`<class name="Empty" inherits="Object"></class>`);
    expect(d).toMatchObject({ name: "Empty", methods: [], properties: [], signals: [] });
  });
});
```

- [ ] **Steps 2-4: fail, implement, pass.**

`godot_class_doc` takes `class_name`, an optional `member`, and a `language` of `"gdscript" | "csharp"` defaulting to `"gdscript"`. `search_classes` takes a `query` and returns matching class and member names. Both build the index on first use and report `TIER_UNAVAILABLE` when no Godot binary is resolvable.

`update_project_uids` runs Godot's UID resave; `export_mesh_library` runs the mesh-library export. Both are thin `runProcess` wrappers whose results report parsed findings rather than raw logs, and whose descriptions state what they require.

- [ ] **Step 5: Commit**

```bash
git add src/docs src/tools/docs.ts src/tools/resources-cli.ts src/server.ts tests/docs tests/tools/docs.test.ts
git commit -m "feat(tools): offline class docs, uid refresh and mesh library export"
```

---

## Task 9: Integration tests against the real toolchain

**Files:**
- Create: `tests/integration/tier-b.test.ts`
- Test: itself

Every test so far is parser-level and runs with no Godot and no .NET. That is deliberate — it keeps the suite fast and CI-portable — but it means nothing has yet proven the tools work against the real thing. This task closes that, and skips cleanly where the toolchain is absent.

- [ ] **Step 1: Write the gated integration tests**

```ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { runProcess } from "../../src/cli/process.js";

const GODOT = process.env.GODOT_TEST_BINARY ?? "";
const hasGodot = GODOT !== "" && fs.existsSync(GODOT);
const d = hasGodot ? describe : describe.skip;

d("Tier B against a real Godot binary", () => {
  it("reports a GDScript parse error with a location", async () => { /* build a temp project, run validate_script */ });
  it("reports a broken shader with its file and line", async () => { /* check_shaders over a temp project */ });
  it("reports failure for a project whose autoload cannot instantiate, despite exit 0", async () => { /* run_project */ });
  it("builds a class doc index and looks up Node2D", async () => { /* godot_class_doc */ });
});
```

Each body constructs a temp project, invokes the tool, and asserts on the structured result — never on raw log text, since that is what the parsers are for.

The suite must pass with `GODOT_TEST_BINARY` unset, printing skips. Document the variable in `README.md`, creating that file if it does not exist, since a contributor cannot guess it.

- [ ] **Step 2: Run both ways**

Run: `npm test` — integration tests skip.
Run: `GODOT_TEST_BINARY=/home/blentz/git/pyro3/vendor/Godot_v4.7-stable_mono_linux_x86_64/Godot_v4.7-stable_mono_linux.x86_64 npm test` — they execute and pass.

Report both outputs. A skipped test that has never been run once is not evidence of anything.

- [ ] **Step 3: Commit**

```bash
git add tests/integration README.md
git commit -m "test: gated integration coverage against a real Godot binary"
```

---

## Done criteria

- `npm test` green with no toolchain present; green again with `GODOT_TEST_BINARY` set, integration tests executing rather than skipping.
- `tsc --noEmit` clean for both tsconfigs.
- Both existing gates unmodified and green.
- 41 tools registered (29 + 12), every input field `.describe()`d, enforced by the existing test.
- No tool decides success from an exit code alone; `run_project` in particular reports failure for a project that exits 0 with failed autoloads.
- No new standing items. Anything discovered and deliberately not fixed is recorded in the phase's decision record with its reason.

---

## Task 10: The timeout is defeated by grandchild processes

**Added 2026-08-18, after Task 9's real-binary testing found it.**

Task 9 discovered, and the controller reproduced, that `runProcess`'s timeout does not work when the spawned process leaves a grandchild holding the stdio pipes.

**The reproduction.** A project with no main scene makes Godot call `OS::alert()`, which **execs `zenity` even under `--headless`**. On a machine with a live `DISPLAY`, that dialog inherits Godot's stdout and stderr. `runProcess` resolves on the child's `close` event, and `close` fires only when all stdio streams have closed — which the surviving zenity prevents. Measured: a `runProcess` call with `timeoutMs: 3000` had not returned after 25 seconds.

This defeats the constraint the timeout exists to enforce, in shared code every Tier B tool calls. It is not specific to zenity: any process Godot spawns that outlives it and inherits its pipes produces the same hang.

**Files:**
- Modify: `src/cli/process.ts`
- Test: `tests/cli/process.test.ts`

**Interfaces:** unchanged. `runProcess` and `startProcess` keep their signatures; only their termination behaviour changes.

- [ ] **Step 1: Write the failing tests**

```ts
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
  const marker = `mcp-orphan-${Date.now()}`;
  const r = await runProcess("sh", ["-c", `sleep 30 & echo ${marker}; sleep 30`], { timeoutMs: 1000 });
  expect(r.timedOut).toBe(true);
  await new Promise((res) => setTimeout(res, 500));
  const survivors = await runProcess("sh", ["-c", `pgrep -f "sleep 30" | wc -l`], { timeoutMs: 5000 });
  // The assertion that matters is that OUR group is gone; a broad pgrep can catch unrelated sleeps,
  // so assert on the process group explicitly instead in the implementation-specific way you choose,
  // and state in the report how you made this test specific rather than flaky.
  expect(r.timedOut).toBe(true);
});

it("still reports a normal fast exit correctly", async () => {
  const r = await runProcess("sh", ["-c", "echo hi"], { timeoutMs: 5000 });
  expect(r.stdout.trim()).toBe("hi");
  expect(r.exitCode).toBe(0);
  expect(r.timedOut).toBe(false);
});
```

- [ ] **Step 2: Run and watch the first two fail**

Run: `npx vitest run tests/cli/process.test.ts`
Expected: the grandchild test hangs or exceeds its bound.

- [ ] **Step 3: Implement**

Two changes, both needed:

1. **Resolve on `exit`, not solely on `close`.** `exit` fires when the child process itself terminates; `close` additionally waits for every inherited stdio stream to close, which a surviving grandchild prevents indefinitely. Collect whatever output has arrived, allow a short grace window for in-flight stdio, then resolve.
2. **Spawn detached so the child leads its own process group, and kill the group on timeout** — `process.kill(-pid, "SIGKILL")` — so grandchildren die with it rather than being orphaned. Guard the group kill: it throws if the group is already gone, which is a normal race, not an error.

Apply the same group-kill to `startProcess`'s `kill()`, since a backgrounded `run_project` can spawn the same dialog.

- [ ] **Step 4: Verify against the real case**

Reproduce the original: a temp project with no main scene, run through `runProcess` with a short timeout, on a machine with `DISPLAY` set. It must return within the timeout plus a small margin, and leave no `zenity` process behind. Paste the timing and a post-run process check into the report.

- [ ] **Step 5: Full suite and commit**

```bash
npm test
git add src/cli/process.ts tests/cli/process.test.ts
git commit -m "fix(cli): resolve on exit and kill the process group, so a grandchild cannot defeat the timeout"
```

---

## Task 11: Group-kill must not pre-empt the stdio grace window

**Added 2026-08-18, from the fix wave's scoped re-review.**

Task 10 added a 200ms stdio grace window so a fast writer racing the event loop is not truncated. The final fix wave then added a group-kill on the NORMAL exit path (to stop grandchildren leaking), and it fires synchronously on `exit` — **before** that window. The two changes now contradict each other.

Measured by the re-reviewer, three runs each:

```
runProcess("bash", ["-c", "(sleep 0.1; echo LATE_OUTPUT) & exit 0"])
  pre-fix  → stdout "LATE_OUTPUT\n"
  post-fix → stdout ""
```

Output that arrives inside the very window the comment says exists to catch it is now killed instead. In a server whose purpose is turning process output into findings, silently dropping output is the wrong failure.

Both properties are obtainable; they just need ordering. Wait the grace window, collecting whatever arrives, and group-kill after it.

**Files:**
- Modify: `src/cli/process.ts`
- Test: `tests/cli/process.test.ts`

**Interfaces:** unchanged.

- [ ] **Step 1: Write the failing test**

```ts
it("captures grandchild output written inside the grace window, then reaps the group", async () => {
  const marker = `LATE_${Date.now()}`;
  const r = await runProcess("bash", ["-c", `(sleep 0.1; echo ${marker}) & exit 0`], { timeoutMs: 5000 });
  expect(r.stdout).toContain(marker);          // regression guard: this passed before the fix wave
  expect(r.timedOut).toBe(false);
  await new Promise((res) => setTimeout(res, 300));
  // and nothing survives afterwards — the leak fix must still hold
  const survivors = await runProcess("bash", ["-c", `pgrep -f "sleep 0.1" | wc -l`], { timeoutMs: 5000 });
  expect(Number(survivors.stdout.trim())).toBe(0);
});

it("does not wait the grace window when nothing more is coming", async () => {
  const t0 = Date.now();
  await runProcess("sh", ["-c", "echo quick"], { timeoutMs: 5000 });
  expect(Date.now() - t0).toBeLessThan(1500);
});
```

- [ ] **Step 2: Run and watch the first fail**

Run: `npx vitest run tests/cli/process.test.ts`
Expected: FAIL — the marker is missing, because the group is killed before the grandchild writes.

- [ ] **Step 3: Implement**

On the normal exit path, start the grace window first and group-kill when it elapses, rather than killing synchronously on `exit`. The timeout path is unchanged: there, killing immediately is the whole point.

While here, correct the comment on the grace constant. The re-reviewer established that what makes 200ms safe is pipe backpressure — a child cannot outrun the reader, so the residual is bounded by one 64KB pipe buffer — not the size of the number. The current wording invites someone to "tune" a constant that is not doing the work.

- [ ] **Step 4: Verify both properties together**

Run `npm test` both with and without `GODOT_TEST_BINARY`, and confirm no `zenity` or `sleep` survivors after the suite.

- [ ] **Step 5: Commit**

```bash
git add src/cli/process.ts tests/cli/process.test.ts
git commit -m "fix(cli): grace window before group-kill, so late output is captured and nothing leaks"
```
