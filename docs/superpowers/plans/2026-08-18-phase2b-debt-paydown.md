# Phase 2b — Debt Paydown

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close every debt Phase 2 recorded, so nothing is carried forward except what a plan owns.

**Architecture:** No new capability and no behaviour change beyond making result shapes consistent. Two tasks: unify the eight tool report shapes behind one base, and de-duplicate two helpers that were copied instead of shared.

**Tech Stack:** TypeScript, Node ≥20, vitest.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`
**Debt source:** `docs/superpowers/2026-08-18-phase2-decision-record.md`

## Global Constraints

- Node ≥20. TypeScript strict. ESM with `.js` extensions on relative imports.
- **Both pre-existing gates stay green and unmodified:** `tests/scene/roundtrip.test.ts` and `tests/scene/mutate-gate.test.ts`.
- `npm test` runs `tsc --noEmit` first across `tsconfig.json` and `tsconfig.test.json`; both must be clean.
- Error codes are fixed at eleven. Do not add a twelfth.
- **No tool changes what it decides**, only how it shapes what it reports. `ok` must be computed from exactly the same evidence before and after.
- Every tool input field keeps its `.describe()`.
- TDD: failing test first, captured failure output, then implement.

## Debts closed by this plan

| Debt | Task |
|---|---|
| `TestReport` names its findings `buildFindings`, alone among eight reports | 1 |
| `StopResult` has no `ok`, so it cannot be handled like any other result | 1 |
| `ShaderCheckReport` lacks `timedOut` and `durationMs` | 1 |
| `validateScript`'s return lacks `timedOut` and `durationMs` | 1 |
| `command` appears on two of eight reports | 1 |
| `collectMarkers` exists twice with different signatures and implementations | 2 |
| `res://` normalisation is inlined in two tool files beside a `core/paths.ts` that owns path logic | 2 |
| **accepted, not a debt** — group-kill relies on POSIX process groups, consistent with the codebase's existing Unix-only assumptions | — |
| **accepted, not a debt** — the 200ms stdio grace window; its comment now explains that backpressure, not the constant, is what makes it safe | — |
| **accepted, not a debt** — the integration fixture pins `Godot.NET.Sdk/4.7.0`, deliberately coupled to the 4.7 binary the whole file is gated on, and commented as such | — |

---

## Task 1: One report shape

**Files:**
- Modify: `src/tools/build.ts`, `src/tools/test.ts`, `src/tools/run.ts`, `src/tools/validate.ts`, `src/tools/resources-cli.ts`
- Create: `src/tools/report.ts`
- Test: the matching files under `tests/tools/`, plus `tests/integration/tier-b.test.ts` if it asserts on any renamed field

**Interfaces:**
- Produces, in `src/tools/report.ts`:
  - `interface ToolReport { ok: boolean; findings: Finding[]; timedOut: boolean; durationMs: number; command: string }`
  - `function baseReport(result: RunResult, command: string, findings: Finding[], ok: boolean): ToolReport`

Eight reports currently carry overlapping but inconsistent fields, so a caller cannot write one handler. `TestReport` calls its findings `buildFindings`; `StopResult` has no `ok` at all; `ShaderCheckReport` and `validateScript` report neither timing nor whether they timed out; `command` appears on two of eight.

Every report extends `ToolReport` and adds only what is genuinely specific to it — `RunReport.exitCode`, `TestReport.ranTests` and `.results`, `UidReport.created` and `.stillMissing`, `MeshLibraryReport.outputPath` and `.items`, `DebugOutput.running`/`.pid`/`.stdout`/`.stderr`/`.signal`/`.truncated`, `ShaderCheckReport.checked`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/tools/report-shape.test.ts
import { describe, it, expect } from "vitest";
import { summariseBuild } from "../../src/tools/build.js";
import { summariseTestRun } from "../../src/tools/test.js";
import { summariseRun } from "../../src/tools/run.js";
import { summariseShaderCheck } from "../../src/tools/validate.js";

const RESULT = { stdout: "", stderr: "", exitCode: 0, timedOut: false, durationMs: 42 };
const BASE_FIELDS = ["ok", "findings", "timedOut", "durationMs", "command"] as const;

describe("every tool report carries the same base fields", () => {
  const reports: Array<[string, Record<string, unknown>]> = [
    ["summariseBuild", summariseBuild(RESULT, "dotnet build") as unknown as Record<string, unknown>],
    ["summariseTestRun", summariseTestRun(RESULT, "dotnet test") as unknown as Record<string, unknown>],
    ["summariseRun", summariseRun(RESULT, "godot") as unknown as Record<string, unknown>],
    ["summariseShaderCheck", summariseShaderCheck(RESULT, "godot -s check_shaders.gd") as unknown as Record<string, unknown>],
  ];

  for (const [name, report] of reports) {
    it(`${name} has every base field`, () => {
      for (const f of BASE_FIELDS) expect(report, `${name} is missing ${f}`).toHaveProperty(f);
    });

    it(`${name} calls its findings "findings"`, () => {
      expect(report).toHaveProperty("findings");
      expect(report).not.toHaveProperty("buildFindings");
    });
  }
});
```

Note that `summariseShaderCheck` and `summariseRun` gain a `command` parameter here; that is part of the change.

- [ ] **Step 2: Run and watch it fail**

Run: `npx vitest run tests/tools/report-shape.test.ts`
Expected: FAIL — missing `command` on several, missing `timedOut`/`durationMs` on the shader report, and `buildFindings` present on the test report.

- [ ] **Step 3: Implement**

Add `src/tools/report.ts`, make each report extend `ToolReport`, and thread `command` through the summarisers that lack it. Rename `TestReport.buildFindings` to `findings` — the field means the same thing every other report means by it, and `ranTests` already distinguishes "the build failed" from "tests failed", so nothing is lost by the rename.

Give `StopResult` an `ok`. Stopping something that was not running is a successful no-op, not a failure — `ok: true` with the existing `message` explaining it. Give `DebugOutput` `timedOut` and `durationMs` where they are knowable, and document why any base field is not meaningful for it rather than omitting it silently.

**The verdicts must not change.** `ok` is computed from exactly the same evidence as before for every tool: findings, the exit code as corroboration only, timeouts, and each tool's own positive evidence. If any existing test's expected `ok` changes, stop — that is a behaviour change, not a shape change, and it means something was computed wrong. Report it rather than adjusting the test.

- [ ] **Step 4: Full suite both ways**

Run: `npm test`, then with `GODOT_TEST_BINARY` set. Both green, both gates unmodified.

- [ ] **Step 5: Commit**

```bash
git add src/tools tests
git commit -m "refactor(tools): one report shape across all twelve tools"
```

---

## Task 2: De-duplicate the copied helpers

**Files:**
- Modify: `src/tools/validate.ts`, `src/tools/resources-cli.ts`, `src/core/paths.ts`
- Create: `src/cli/markers.ts`
- Test: `tests/cli/markers.test.ts`, `tests/core/paths.test.ts`

**Interfaces:**
- Produces, in `src/cli/markers.ts`: `function collectMarkers(text: string, prefix: string): string[]`
- Produces, in `src/core/paths.ts`: `function toResPathFromAbsolute(projectRoot: string, absPath: string): string` if that is not already what `toResPath` does — check before adding, and reuse rather than duplicate

`collectMarkers` exists twice with different signatures and different implementations — a line scan in `validate.ts:99` and a `/gm` regex in `resources-cli.ts:151`. Two implementations of one idea will drift, and the marker protocol is load-bearing: it is how shader findings get attributed to files at all.

`res://` normalisation is inlined in both tool files, beside a `src/core/paths.ts` whose entire job is path logic.

- [ ] **Step 1: Write the failing test**

```ts
// tests/cli/markers.test.ts
import { describe, it, expect } from "vitest";
import { collectMarkers } from "../../src/cli/markers.js";

describe("collectMarkers", () => {
  it("collects markers in document order", () => {
    const text = `MCP_X: one\nnoise\nMCP_X: two\n`;
    expect(collectMarkers(text, "MCP_X:")).toEqual(["one", "two"]);
  });

  it("ignores a marker that is not at line start", () => {
    expect(collectMarkers(`prefix MCP_X: sneaky\n`, "MCP_X:")).toEqual([]);
  });

  it("trims surrounding whitespace from the value", () => {
    expect(collectMarkers(`MCP_X:    padded   \n`, "MCP_X:")).toEqual(["padded"]);
  });

  it("returns an empty array when the text has none", () => {
    expect(collectMarkers("nothing here\n", "MCP_X:")).toEqual([]);
  });

  it("handles CRLF line endings", () => {
    expect(collectMarkers(`MCP_X: one\r\nMCP_X: two\r\n`, "MCP_X:")).toEqual(["one", "two"]);
  });
});
```

- [ ] **Step 2: Run and watch it fail; Step 3: Implement**

Replace both copies with the shared helper. The two existing implementations may differ in edge behaviour — line-anchoring, trimming, CRLF — so before deleting either, check which behaviour each caller actually depends on and make the shared version satisfy both. If they genuinely conflict, that is a finding worth reporting, not something to paper over with a flag.

Move the `res://` normalisation into `src/core/paths.ts` and call it from both tool files.

- [ ] **Step 4: Verify attribution still works against the real binary**

The shader marker protocol is what attributes findings to files. Run `check_shaders` against a project with a good shader followed by a broken one, and confirm the finding still names the BROKEN file — that ordering is the one that previously misattributed.

- [ ] **Step 5: Full suite and commit**

```bash
npm test
git add src tests
git commit -m "refactor: share collectMarkers and res:// normalisation instead of copying them"
```

---

## Done criteria

- `npm test` green with and without `GODOT_TEST_BINARY`; `tsc --noEmit` clean on both tsconfigs.
- Both pre-existing gates unmodified.
- Every row in the debt table above is either closed by a task or marked **accepted**.
- No tool's `ok` verdict changed — shapes moved, decisions did not.
- The Phase 2 decision record is updated to say nothing in it is outstanding.

---

## Task 3: `summariseRun` discards findings on timeout

**Added 2026-08-18, found while verifying Task 1.**

Phase 2's fix wave (item 8) established that a timeout branch must keep the findings parsed from output the process produced before it was killed — `runProcess` faithfully returns that output, and throwing it away loses the only diagnostic the run produced. That item named `summariseBuild` and `summariseTestRun`. It did not name `summariseRun`, which has the same defect and still has it.

Measured after Task 1:

```
summariseRun({ stderr: "ERROR: Failed to instantiate an autoload, script X.\n   at: start (main/main.cpp:1)\n",
               exitCode: null, timedOut: true, durationMs: 5000 }, "godot")
  → ok: false, timedOut: true, findings: 0        ← the autoload error is parseable and was dropped
```

This matters more here than it did for the build tools. Capability-matrix P20 records that Godot can spawn a GUI dialog that outlives it, so a timed-out `run_project` is a real scenario rather than a corner case — and the errors Godot printed before the kill are exactly what the user needs.

**Files:**
- Modify: `src/tools/run.ts`
- Test: `tests/tools/run.test.ts`

**Interfaces:** unchanged.

- [ ] **Step 1: Write the failing test**

```ts
it("keeps findings parsed from output produced before a timeout", () => {
  const r = summariseRun(
    {
      stdout: "",
      stderr: "ERROR: Failed to instantiate an autoload, script 'res://a.gd' does not inherit from 'Node'.\n   at: start (main/main.cpp:4535)\n",
      exitCode: null,
      timedOut: true,
      durationMs: 5000,
    },
    "godot --headless"
  );
  expect(r.timedOut).toBe(true);
  expect(r.ok).toBe(false);
  expect(r.findings.length).toBeGreaterThan(0);
  expect(r.findings[0].message).toContain("Failed to instantiate an autoload");
});

it("still reports ok:false for a timeout that produced no parseable output", () => {
  const r = summariseRun(
    { stdout: "", stderr: "", exitCode: null, timedOut: true, durationMs: 5000 },
    "godot --headless"
  );
  expect(r).toMatchObject({ ok: false, timedOut: true });
  expect(r.findings).toEqual([]);
});
```

- [ ] **Step 2: Run and watch the first fail**

Run: `npx vitest run tests/tools/run.test.ts`
Expected: FAIL — `findings.length` is 0.

- [ ] **Step 3: Implement**

Parse both streams on the timeout path exactly as on the normal path, and keep the findings. `ok` stays false for a timeout regardless of what was parsed — a run that had to be killed did not succeed, whatever it printed first.

- [ ] **Step 4: Check the same defect nowhere else survives**

Grep every `summarise*` and every tool that handles `timedOut` for a branch that returns an empty findings array. `summariseBuild` and `summariseTestRun` were fixed in Phase 2; confirm they still keep findings, and report any other site with the same shape rather than fixing only the one named here.

- [ ] **Step 5: Full suite and commit**

```bash
npm test
git add src/tools/run.ts tests/tools/run.test.ts
git commit -m "fix(run): keep findings parsed before a timeout, as the other summarisers do"
```
