/**
 * Integration coverage against a REAL Godot binary — every other test in this suite is
 * parser-level and runs with no Godot and no .NET installed (deliberate: it keeps the suite fast
 * and portable), which means nothing else here has ever proven the tools work against the real
 * thing. This file closes that gap.
 *
 * Gated on `GODOT_TEST_BINARY`: unset (or pointing at a path that doesn't exist), the whole block
 * is `describe.skip`, selected at module scope — `npm test` stays green and fast with no toolchain
 * present. Set to a real Godot 4.7+ binary, the block actually executes. A skipped test that has
 * never once been run is not evidence of anything, so both modes must be run and reported.
 *
 * The GDScript/shader/run/docs cases below need no .NET. The BUILD cases at the bottom of this
 * file do, and they exist because the original version of this file excluded both build tools on
 * the reasoning that "no dotnet-gated cases were needed" — which missed that
 * `build_godot_artifacts` is GODOT-gated, not dotnet-gated, and that exclusion is precisely what
 * let a tool that could never succeed ship. They carry their own additional `hasDotnet` gate.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateScript, checkShaders } from "../../src/tools/validate.js";
import { runProject } from "../../src/tools/run.js";
import { getClassDoc } from "../../src/tools/docs.js";
import { buildCsharp, buildGodotArtifacts } from "../../src/tools/build.js";
import { checkNodeProperty, getScriptInfo } from "../../src/tools/csharp.js";
import { replayInput } from "../../src/tools/replay.js";
import { setInputAction } from "../../src/tools/project-config.js";

const GODOT = process.env.GODOT_TEST_BINARY ?? "";
const hasGodot = GODOT !== "" && fs.existsSync(GODOT);
const d = hasGodot ? describe : describe.skip;

function dotnetPresent(): boolean {
  try {
    execFileSync("dotnet", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const hasDotnet = hasGodot && dotnetPresent();
const dnet = hasDotnet ? describe : describe.skip;

if (!hasGodot) {
  // eslint-disable-next-line no-console
  console.log(
    "[tier-b integration] GODOT_TEST_BINARY not set (or does not exist) — skipping. Set it to a " +
      "real Godot 4.7+ binary to run this block; see README.md."
  );
} else if (!hasDotnet) {
  // eslint-disable-next-line no-console
  console.log(
    "[tier-b integration] `dotnet` not on PATH — skipping the C# build cases only. The rest of " +
      "this file still runs against the real Godot binary."
  );
}

function freshProject(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `godot-mcp-it-${prefix}-`));
  return root;
}

/**
 * Discovered running this file against a real Godot binary on a machine with a live X/Wayland
 * DISPLAY: for a "can't run project" class of error (e.g. no main scene defined), Godot's
 * OS::alert() fallback unconditionally execs `zenity` to show a native GUI dialog — it does not
 * check whether a display is actually usable first. That dialog is a real subprocess which
 * inherits Godot's stdout/stderr pipe file descriptors.
 *
 * Task 9 worked around this here by hiding `zenity`/`kdialog`/`Xdialog` from PATH for the spawned
 * Godot process, so OS::alert() would fail its exec and fall back to a plain stdout print. Task 10
 * fixed the root cause in src/cli/process.ts: runProcess/startProcess now resolve on `exit` rather
 * than `close`, and spawn the child detached so a timeout kills the whole process group, not just
 * the immediate child — a zenity surviving Godot no longer blocks resolution, and no longer
 * survives Godot's own group-kill (verified directly against the real binary; see task-10-report.md).
 *
 * That fix is what makes the "autoload cannot instantiate" case below safe to run with the real
 * PATH: that scenario never reaches OS::alert() (a bad autoload just logs and the process exits
 * normally), so the workaround has been dropped from it — it now exercises the unmodified PATH.
 *
 * The "no main scene" case is different in kind, not just in speed: OS::alert() there blocks
 * Godot's main thread on the dialog INDEFINITELY (a --quit-after frame budget can't save it either,
 * since the main loop that would run those frames never starts). With a real DISPLAY and a real
 * zenity, this run therefore can only ever resolve via our own group-kill timeout — confirmed
 * directly (removing the workaround here made the test time out against the vitest per-test bound,
 * not against the fix: the process itself was still gone, no zenity/Godot survivor, once the
 * internal timeout fired). That is a genuinely different outcome (timedOut: true, no natural exit
 * code) than what this test exists to check — P16's stdout-parsing behavior of a NORMALLY
 * completing process — so the two are not comparable, and the workaround stays for this one case,
 * scoped narrowly to just this test, so it keeps testing what it was written to test. The
 * timeout-survival behavior itself is already covered directly: unit tests in
 * tests/cli/process.test.ts, and a real-binary reproduction of this exact zenity scenario recorded
 * in task-10-report.md.
 */
function pathWithoutDialogHelpers(): string {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const helpers = ["zenity", "kdialog", "Xdialog"];
  return dirs.filter((dir) => !helpers.some((h) => fs.existsSync(path.join(dir, h)))).join(path.delimiter);
}

async function withoutDialogHelpers<T>(fn: () => Promise<T>): Promise<T> {
  const original = process.env.PATH;
  process.env.PATH = pathWithoutDialogHelpers();
  try {
    return await fn();
  } finally {
    process.env.PATH = original;
  }
}

function writeProjectGodot(root: string, extra = ""): void {
  fs.writeFileSync(
    path.join(root, "project.godot"),
    `config_version=5\n\n[application]\n\nconfig/name="tier-b-${path.basename(root)}"\n${extra}`
  );
}

d("Tier B against a real Godot binary", () => {
  it(
    "validate_script reports a GDScript parse error with the file and line",
    async () => {
      const root = freshProject("validate-bad");
      writeProjectGodot(root);
      fs.writeFileSync(path.join(root, "broken.gd"), "func broke(:\n");

      const report = await validateScript(root, "res://broken.gd", { binary: GODOT, timeoutMs: 30_000 });

      expect(report.ok).toBe(false);
      expect(report.findings.length).toBeGreaterThan(0);
      const finding = report.findings.find((f) => f.file === "res://broken.gd");
      expect(finding).toBeDefined();
      expect(finding?.line).toBeGreaterThan(0);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "validate_script reports success for a valid GDScript file",
    async () => {
      const root = freshProject("validate-good");
      writeProjectGodot(root);
      fs.writeFileSync(path.join(root, "good.gd"), "extends Node\n\nfunc _ready() -> void:\n\tpass\n");

      const report = await validateScript(root, "res://good.gd", { binary: GODOT, timeoutMs: 30_000 });

      expect(report.ok).toBe(true);
      expect(report.findings).toEqual([]);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "check_shaders attributes a broken shader to its own file, ordered good-then-bad",
    async () => {
      // Named "a_good"/"b_broken" to document intent (good shader, then a broken one) — the exact
      // scenario that previously misattributed the error to the WORKING file (see progress.md,
      // Task 7 fix round 1). Godot's own directory-listing order is not alphabetical in practice
      // (verified: on this filesystem it visits b_broken before a_good), so `checked` below is
      // compared as a set rather than asserting a specific traversal order — the property under
      // test is attribution correctness, not which file Godot happens to enumerate first.
      const root = freshProject("shaders");
      writeProjectGodot(root);
      fs.writeFileSync(
        path.join(root, "a_good.gdshader"),
        "shader_type canvas_item;\n\nvoid fragment() {\n\tCOLOR = vec4(1.0, 0.0, 0.0, 1.0);\n}\n"
      );
      fs.writeFileSync(
        path.join(root, "b_broken.gdshader"),
        // Missing semicolon: a real parse error, not a warning.
        "shader_type canvas_item;\n\nvoid fragment() {\n\tCOLOR = vec4(1.0, 0.0, 0.0, 1.0)\n}\n"
      );

      const report = await checkShaders(root, { binary: GODOT, timeoutMs: 60_000 });

      expect(report.ok).toBe(false);
      expect([...report.checked].sort()).toEqual(["res://a_good.gdshader", "res://b_broken.gdshader"]);
      expect(report.findings.length).toBeGreaterThan(0);
      // Every attributed (non-null file) finding must point at the broken file — none may point
      // at the good one.
      const attributed = report.findings.filter((f) => f.file !== null);
      expect(attributed.length).toBeGreaterThan(0);
      for (const f of attributed) {
        expect(f.file).toBe("res://b_broken.gdshader");
      }

      fs.rmSync(root, { recursive: true, force: true });
    },
    60_000
  );

  it(
    "run_project reports failure for a project whose autoload cannot instantiate, despite Godot exiting 0 (P15)",
    async () => {
      const root = freshProject("autoload-fail");
      // A valid main scene, so the ONLY error this run can surface is the autoload failure —
      // isolating P15 from the separate "no main scene" case covered below.
      fs.writeFileSync(
        path.join(root, "Main.tscn"),
        '[gd_scene load_steps=1 format=3]\n\n[node name="Main" type="Node"]\n'
      );
      // Autoloads must extend Node (or a Node subclass) to be instantiable. A RefCounted script
      // is syntactically valid GDScript but fails autoload instantiation — exactly the
      // "catastrophic script failure reported as success by the exit code" case P15 documents.
      fs.writeFileSync(path.join(root, "bad_autoload.gd"), "extends RefCounted\n");
      writeProjectGodot(
        root,
        'run/main_scene="res://Main.tscn"\n\n[autoload]\n\nBad="*res://bad_autoload.gd"\n'
      );

      const outcome = await runProject(root, { frames: 5, binary: GODOT, timeoutMs: 60_000 });

      expect(outcome.mode).toBe("completed");
      if (outcome.mode !== "completed") throw new Error("unreachable");
      expect(outcome.report.exitCode).toBe(0);
      expect(outcome.report.ok).toBe(false);
      expect(outcome.report.findings.length).toBeGreaterThan(0);
      expect(
        outcome.report.findings.some((f) => /Failed to instantiate an autoload/.test(f.message))
      ).toBe(true);

      fs.rmSync(root, { recursive: true, force: true });
    },
    60_000
  );

  it(
    "run_project reports failure for a project with no main scene, from an error Godot prints to stdout (P16)",
    async () => {
      const root = freshProject("no-main-scene");
      // No `run/main_scene` set at all — nothing else in the project either, so the only possible
      // error is "no main scene defined", which Godot prints to STDOUT rather than stderr.
      writeProjectGodot(root);

      // See the module-level comment above pathWithoutDialogHelpers: this path uniquely hits
      // OS::alert() -> zenity, which blocks Godot's main thread indefinitely with a live DISPLAY,
      // so this test (which checks the stdout-parsing behavior of a NORMALLY completing process)
      // still needs zenity hidden from PATH to get that normal completion.
      const outcome = await withoutDialogHelpers(() =>
        runProject(root, { frames: 5, binary: GODOT, timeoutMs: 30_000 })
      );

      expect(outcome.mode).toBe("completed");
      if (outcome.mode !== "completed") throw new Error("unreachable");
      expect(outcome.report.timedOut).toBe(false);
      expect(outcome.report.ok).toBe(false);
      expect(outcome.report.findings.length).toBeGreaterThan(0);
      expect(outcome.report.findings.some((f) => /no main scene/.test(f.message))).toBe(true);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "godot_class_doc builds an index and returns Node2D with its real methods",
    async () => {
      const root = freshProject("docs-project");
      writeProjectGodot(root);
      // Points the cache at a throwaway temp dir so this test neither depends on nor pollutes a
      // developer's real ~/.cache (or wherever GODOT_MCP_DOCS_CACHE / the OS default points).
      const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-it-docs-cache-"));

      const doc = await getClassDoc(root, "Node2D", { binary: GODOT, cacheRoot, timeoutMs: 180_000 });

      expect("methods" in doc).toBe(true);
      if (!("methods" in doc)) throw new Error("unreachable");
      expect(doc.name).toBe("Node2D");
      expect(doc.inherits).toBe("CanvasItem");
      expect(doc.methods.length).toBeGreaterThan(0);
      // Real, documented Node2D methods — not fixture data, the actual doctool output.
      expect(doc.methods.some((m) => m.name === "apply_scale")).toBe(true);
      expect(doc.methods.some((m) => m.name === "get_angle_to")).toBe(true);

      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(cacheRoot, { recursive: true, force: true });
    },
    180_000
  );
});

/**
 * Task 2 review round 1: every finding in that review was found by running property_check.gd (and
 * script_info.gd) against a real Godot binary — none was caught by the parser-level fixture tests
 * in tests/tools/csharp.test.ts, which fixture the helper's stderr rather than executing it. These
 * cases close that gap by actually running the fixed helpers.
 */
function writeWidgetProject(root: string): void {
  writeProjectGodot(root);
  // `class_name Widget` gives the script its own type-0 PROPERTY_USAGE_CATEGORY header (the
  // original P23 case) alongside a real typed export and a real untyped ("loose") var — the
  // review's Major #2 case (usage PROPERTY_USAGE_SCRIPT_VARIABLE | PROPERTY_USAGE_NIL_IS_VARIANT,
  // also type 0, which `type == 0` alone could not distinguish from the header).
  fs.writeFileSync(
    path.join(root, "Widget.gd"),
    "extends Node2D\nclass_name Widget\n\n@export var tick_hz: float = 5.0\nvar loose_var\n"
  );
  fs.writeFileSync(
    path.join(root, "Main.tscn"),
    '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://Widget.gd" id="1"]\n\n' +
      '[node name="Root" type="Node2D"]\nscript = ExtResource("1")\n'
  );
}

d("Tier B — validate_node_property and csharp_script_info against a real Godot binary", () => {
  it(
    "CRITICAL regression: a ClassDB group header (Transform) on a Node2D is not a real property",
    async () => {
      const root = freshProject("prop-check-group-header");
      writeWidgetProject(root);

      // "Transform" is a PROPERTY_USAGE_GROUP (64) header Node2D's property list carries, not a
      // settable property — the same defect class as the type-0 script category header, just on
      // the ClassDB half of the two-source lookup. Before the usage-flag fix this answered
      // ok:true, exists:true, source:"class", propertyType:"Nil".
      const report = await checkNodeProperty(root, "res://Main.tscn", ".", "Transform", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(true);
      expect(report.exists).toBe(false);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "the same group-header rejection holds for Visibility, and both distinct from a genuine property",
    async () => {
      const root = freshProject("prop-check-group-header-2");
      writeWidgetProject(root);

      const visibility = await checkNodeProperty(root, "res://Main.tscn", ".", "Visibility", {
        binary: GODOT,
        timeoutMs: 30_000,
      });
      expect(visibility.exists).toBe(false);

      const real = await checkNodeProperty(root, "res://Main.tscn", ".", "position", {
        binary: GODOT,
        timeoutMs: 30_000,
      });
      expect(real.exists).toBe(true);
      expect(real.source).toBe("class");

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "MAJOR #2 regression: an untyped script var (loose_var) is reported as a real property, not absent",
    async () => {
      const root = freshProject("prop-check-loose-var");
      writeWidgetProject(root);

      // Before the usage-flag fix, `type == 0` discarded this alongside the header — a genuine,
      // settable Variant-typed member reported ok:true, exists:false.
      const report = await checkNodeProperty(root, "res://Main.tscn", ".", "loose_var", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(true);
      expect(report.exists).toBe(true);
      expect(report.source).toBe("script");

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "Task 1 regression: csharp_script_info also reports the untyped loose_var, not just the typed export",
    async () => {
      const root = freshProject("script-info-loose-var");
      writeWidgetProject(root);

      const report = await getScriptInfo(root, "res://Widget.gd", { binary: GODOT, timeoutMs: 30_000 });

      expect(report.ok).toBe(true);
      expect(report.properties.some((p) => p.name === "tick_hz")).toBe(true);
      expect(report.properties.some((p) => p.name === "loose_var")).toBe(true);
      // The class_name header itself must still not appear as a property.
      expect(report.properties.some((p) => p.name === "Widget")).toBe(false);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "MINOR #4: the instantiated scene root is freed, leaving no RID/ObjectDB leak warning on stderr",
    async () => {
      const root = freshProject("prop-check-no-leak");
      writeWidgetProject(root);

      // Verified before this fix existed: every invocation of the unfixed helper printed
      // "WARNING: 1 RID of type "CanvasItem" was leaked." and an ObjectDB warning to stderr.
      // checkNodeProperty's own report discards raw stderr in favor of parsed findings, so this
      // spawns property_check.gd the same way checkNodeProperty does, only to inspect the raw
      // stream directly.
      const scriptPath = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "..",
        "..",
        "scripts",
        "runtime",
        "property_check.gd"
      );
      const run = spawnSync(GODOT, ["--headless", "--path", root, "--script", scriptPath], {
        encoding: "utf8",
        env: {
          ...process.env,
          MCP_SCENE: "res://Main.tscn",
          MCP_NODE: ".",
          MCP_PROP: "position",
        },
        timeout: 30_000,
      });

      expect(run.stderr).toMatch(/MCP_CHECK_DONE: 1/);
      expect(run.stderr).not.toMatch(/leaked/i);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "MINOR #6: a near-typo of a ClassDB group header (Transform) no longer suggests the header itself",
    async () => {
      const root = freshProject("prop-check-header-suggestion");
      writeProjectGodot(root);
      fs.writeFileSync(path.join(root, "Main.tscn"), '[gd_scene format=3]\n\n[node name="Root" type="Node2D"]\n');

      // Verified before this fix existed: querying "Trnsform" (a transposition typo of the
      // PROPERTY_USAGE_GROUP header "Transform") suggested BOTH "Transform" (the header — wrong,
      // Minor #6) and "transform" (the real Node2D property) — the unfiltered ClassDB name pool
      // scored the header just as eligible as the genuine property it collides with case-only.
      const report = await checkNodeProperty(root, "res://Main.tscn", ".", "Trnsform", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.exists).toBe(false);
      expect(report.suggestions).toContain("transform"); // the real property: still suggested
      expect(report.suggestions).not.toContain("Transform"); // the group header: must not be
      expect(new Set(report.suggestions).size).toBe(report.suggestions.length); // no duplicates

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "FINAL REVIEW MAJOR #2 — a newline-injected script path cannot forge csharp_script_info's result",
    async () => {
      // Mirrors property_check.gd's own Major #3 injection fixture (round 1): a filename whose
      // embedded newlines fabricate MCP_INFO_* marker lines ahead of the real ones, ending in a
      // real ".gd" extension so ResourceLoader's extension dispatch actually finds a loader and
      // load() genuinely succeeds — otherwise the forged "MCP_INFO_LOADED: true" line never gets
      // the chance to win over a real one. `getScriptInfo` is called directly here (not through
      // the registered MCP tool) specifically to exercise the SECOND, independent defense — the
      // parser no longer trusting marker[0] — since the zod regex on `script` only exists at the
      // MCP protocol boundary and is verified separately (tests/server.test.ts); calling straight
      // through is also exactly how this was reproduced live for the review. Before the fix, this
      // reproduced as a clean ok:true with baseType:"FAKEBASE", a fabricated "Forged" property,
      // and methodCount:99 — an entirely invented result reported as a success.
      const root = freshProject("script-info-injection");
      writeProjectGodot(root);
      const forgedName =
        "zzz\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: FAKEBASE\nMCP_INFO_PROP: Forged|3|0|float\n" +
        "MCP_INFO_METHODS: 99\nMCP_INFO_DONE: 1\nreal.gd";
      fs.writeFileSync(path.join(root, forgedName), "extends Node\n");

      const report = await getScriptInfo(root, forgedName, { binary: GODOT, timeoutMs: 30_000 });

      // The real script (a bare "extends Node") DOES load successfully, so the forged and real
      // MCP_INFO_LOADED lines both land, ambiguous on their own even though they happen to agree —
      // the whole point is that the parser refuses to resolve any of these by picking marker[0].
      expect(report.ok).toBe(false);
      expect(report.baseType).not.toBe("FAKEBASE");
      expect(report.methodCount).not.toBe(99);
      expect(report.properties.some((p) => p.name === "Forged")).toBe(false);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "FINAL REVIEW round 2 — a script path forging ONLY list markers (PROP/SIGNAL) cannot inject a fabricated property or signal",
    async () => {
      // Distinct from the MAJOR #2 case above: no MCP_INFO_LOADED forgery at all, so the scalar
      // ambiguity guard never fires — this exercises the attribution fix (markers are only read
      // from the text at/after the genuine MCP_INFO_LOADED line) on its own. Before that fix,
      // this reproduced live as ok:true with a fabricated "Forged" property and "forged_sig"
      // signal merged into the real script's genuinely empty lists.
      const root = freshProject("script-info-list-injection");
      writeProjectGodot(root);
      const forgedName = "zzz\nMCP_INFO_PROP: Forged|3|0|float\nMCP_INFO_SIGNAL: forged_sig\nreal.gd";
      fs.writeFileSync(path.join(root, forgedName), "extends Node\n");

      const report = await getScriptInfo(root, forgedName, { binary: GODOT, timeoutMs: 30_000 });

      // The real script genuinely has no properties or signals, so ok:true here is truthful —
      // the point is that neither forged entry is present.
      expect(report.ok).toBe(true);
      expect(report.properties).toEqual([]);
      expect(report.signals).toEqual([]);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );
});

/**
 * Task 3: real-binary coverage for csharp_script_info and validate_node_property against an
 * actual BUILT C# assembly, plus the two gaps the phase exists to close — P24 (an unbuilt
 * assembly must never look like an empty-but-successful result) and its contrast case (a built
 * assembly with genuinely zero exports must NOT look like P24 either). The `Widget.cs`,
 * `project.godot`, and `Fx.csproj` fixture files below are copied verbatim from
 * task-3-fixture.md, and `Main.tscn` verbatim from task-3-property-expectations.md — both were
 * measured against the real mono binary before this file was written, so the assertions match
 * those measured values exactly, not a prediction of what Godot "should" do.
 *
 * Gated on `dnet` (both GODOT_TEST_BINARY and `dotnet` present), same as the build-tools block
 * below. `getScriptInfo` itself refuses a `.cs` script on a non-mono binary with NOT_MONO_BINARY,
 * so these cases fail loudly rather than silently if GODOT_TEST_BINARY is ever pointed at a
 * non-.NET build; the task's own instructions guarantee the pinned binary is a mono build.
 *
 * The assembly is built ONCE in beforeAll and reused across every case that needs it — cold C#
 * builds run 30-60s. `Plain.cs` (no fixture-file counterpart; a plain no-export class) lives in
 * the same project/csproj as `Widget.cs` specifically so the one build covers both, since the
 * "built assembly, zero exports" contrast case needs a *second* built script, not a second build.
 *
 * Review round 1 fix: the P24 case previously ran last and reused `.godot/mono`-deleted state
 * plus module-scope report variables another test had populated — order-dependent, and it crashed
 * outright under `vitest -t "P24"` and cascaded failures under `--sequence.shuffle.tests`. It is
 * now fully self-sufficient: it copies the built fixture to its own throwaway directory, deletes
 * `.godot/mono` only in that copy (leaving the shared `root` untouched for every other case), and
 * computes its own "built" comparison data locally rather than reading state another test left
 * behind. No test in this block depends on another having run first or in any particular order.
 */
function writeFxProject(root: string): void {
  fs.writeFileSync(
    path.join(root, "project.godot"),
    'config_version=5\n\n[application]\n\nconfig/name="Fx"\n\n[dotnet]\n\nproject/assembly_name="Fx"\n'
  );
  fs.writeFileSync(
    path.join(root, "Fx.csproj"),
    '<Project Sdk="Godot.NET.Sdk/4.7.0">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n' +
      "    <EnableDynamicLoading>true</EnableDynamicLoading>\n  </PropertyGroup>\n</Project>\n"
  );
  fs.writeFileSync(
    path.join(root, "Widget.cs"),
    "using Godot;\n\n" +
      "public partial class Widget : Node2D\n" +
      "{\n" +
      "    [Export] public float Speed { get; set; } = 1.0f;\n" +
      '    [Export(PropertyHint.Range, "0,10")] public int Count { get; set; } = 3;\n' +
      "    [Signal] public delegate void BoomEventHandler(int power);\n" +
      "    public void NotAnExport() { }\n" +
      "}\n"
  );
  // Not part of the measured fixture — a second, export-free class built into the SAME assembly
  // as Widget.cs, needed for the "built but zero exports" contrast case (item 3).
  fs.writeFileSync(
    path.join(root, "Plain.cs"),
    "using Godot;\n\npublic partial class Plain : Node\n{\n    public void DoNothing() { }\n}\n"
  );
  // From task-3-property-expectations.md, verbatim.
  fs.writeFileSync(
    path.join(root, "Main.tscn"),
    '[gd_scene load_steps=2 format=3 uid="uid://bfxmain001"]\n\n' +
      '[ext_resource type="Script" path="res://Widget.cs" id="1_widget"]\n\n' +
      '[node name="Main" type="Node2D"]\n' +
      'script = ExtResource("1_widget")\n\n' +
      '[node name="Child" type="Sprite2D" parent="."]\n'
  );
}

dnet("Tier B — csharp_script_info and validate_node_property against a BUILT C# assembly (Task 3)", () => {
  let root: string;

  beforeAll(async () => {
    root = freshProject("csharp-built");
    writeFxProject(root);
    const build = await buildCsharp(root, { timeoutMs: 180_000 });
    if (!build.ok) {
      throw new Error(
        `Task 3 fixture failed to build, cannot run dependent cases: ${JSON.stringify(build.findings)}`
      );
    }
  }, 180_000);

  afterAll(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it(
    "csharp_script_info on a built C# script reports its base type and both exports, with the measured type ids and hints",
    async () => {
      const report = await getScriptInfo(root, "res://Widget.cs", { binary: GODOT, timeoutMs: 60_000 });

      expect(report.ok).toBe(true);
      expect(report.assemblyBuilt).toBe(true);
      expect(report.findings).toEqual([]);
      // Measured (task-3-fixture.md): a C# script does not change get_class(); the root still
      // reports as its base type, Node2D, not "Widget".
      expect(report.baseType).toBe("Node2D");

      const speed = report.properties.find((p) => p.name === "Speed");
      expect(speed).toMatchObject({ typeId: 3, hint: 0, type: "float" });
      const count = report.properties.find((p) => p.name === "Count");
      expect(count).toMatchObject({ typeId: 2, hint: 1, type: "int" });

      // Godot strips the "EventHandler" suffix: the signal is named "Boom", not "BoomEventHandler".
      expect(report.signals).toContain("Boom");
      expect(report.signals).not.toContain("BoomEventHandler");
      // A plain method must not appear as a property.
      expect(report.properties.some((p) => p.name === "NotAnExport")).toBe(false);
    },
    60_000
  );

  it(
    "csharp_script_info on a built C# class with NO exports reports ok:true, assemblyBuilt:true, zero properties, NO findings — must stay distinct from ASSEMBLY_NOT_BUILT",
    async () => {
      const report = await getScriptInfo(root, "res://Plain.cs", { binary: GODOT, timeoutMs: 60_000 });

      expect(report.ok).toBe(true);
      expect(report.assemblyBuilt).toBe(true);
      expect(report.baseType).toBe("Node");
      expect(report.properties).toEqual([]);
      expect(report.findings).toEqual([]);
    },
    60_000
  );

  it(
    "validate_node_property finds the C#-scripted root's Speed export with source: script",
    async () => {
      const report = await checkNodeProperty(root, "res://Main.tscn", ".", "Speed", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(true);
      expect(report.exists).toBe(true);
      expect(report.source).toBe("script");
      expect(report.propertyType).toBe("float");
      expect(report.effectiveType).toBe("Node2D");
    },
    30_000
  );

  it(
    "validate_node_property finds visible, INHERITED from CanvasItem (not declared on Node2D itself), with source: class",
    async () => {
      const report = await checkNodeProperty(root, "res://Main.tscn", ".", "visible", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(true);
      expect(report.exists).toBe(true);
      expect(report.source).toBe("class");
      expect(report.propertyType).toBe("bool");
    },
    30_000
  );

  it(
    "validate_node_property resolves a non-root C# node (Child, a Sprite2D) and finds texture with source: class, type Object",
    async () => {
      const report = await checkNodeProperty(root, "res://Main.tscn", "Child", "texture", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(true);
      expect(report.exists).toBe(true);
      expect(report.source).toBe("class");
      expect(report.effectiveType).toBe("Sprite2D");
      // Measured (task-3-property-expectations.md): Variant type 24 (Object), not a
      // resource-specific type.
      expect(report.propertyType).toBe("Object");
    },
    30_000
  );

  it(
    "validate_node_property rejects Widget, the C# script's own type-0 category header, as not a real property — the exact defect class this phase's Critical was about, now pinned on the C# side too",
    async () => {
      const report = await checkNodeProperty(root, "res://Main.tscn", ".", "Widget", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(true);
      expect(report.exists).toBe(false);
    },
    30_000
  );

  it(
    "validate_node_property on a NONEXISTENT node fails with NODE_NOT_FOUND, and never reports the property as merely absent",
    async () => {
      const report = await checkNodeProperty(root, "res://Main.tscn", "NoSuchNode", "position", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(false);
      const finding = report.findings.find((f) => f.code === "NODE_NOT_FOUND");
      expect(finding).toBeDefined();
      // These are DIFFERENT answers — collapsing them sends a caller hunting for a typo in the
      // wrong name. exists/source must not silently answer "no" as if the node had been found.
      expect(report.exists).toBe(false);
      expect(report.source).toBe("none");
    },
    30_000
  );

  it(
    "validate_node_property suggests the right near-name for a transposition typo and for a case-only miss, suggests nothing for a bogus name, and still answers a real built-in (position) as source: class",
    async () => {
      const positon = await checkNodeProperty(root, "res://Main.tscn", ".", "positon", {
        binary: GODOT,
        timeoutMs: 30_000,
      });
      expect(positon.exists).toBe(false);
      expect(positon.suggestions).toContain("position");

      // The common C# case: a caller types the lowercase GDScript convention against a PascalCase
      // C# export.
      const speedLower = await checkNodeProperty(root, "res://Main.tscn", ".", "speed", {
        binary: GODOT,
        timeoutMs: 30_000,
      });
      expect(speedLower.exists).toBe(false);
      expect(speedLower.suggestions).toContain("Speed");

      // Measured (task-3-property-expectations.md): correctly suggests nothing.
      const bogus = await checkNodeProperty(root, "res://Main.tscn", ".", "totally_bogus", {
        binary: GODOT,
        timeoutMs: 30_000,
      });
      expect(bogus.exists).toBe(false);
      expect(bogus.suggestions).toEqual([]);

      const position = await checkNodeProperty(root, "res://Main.tscn", ".", "position", {
        binary: GODOT,
        timeoutMs: 30_000,
      });
      expect(position.exists).toBe(true);
      expect(position.source).toBe("class");
      expect(position.propertyType).toBe("Vector2");
    },
    30_000
  );

  it(
    "P24 — an unbuilt C# assembly reports ok:false, assemblyBuilt:false, ASSEMBLY_NOT_BUILT, never an empty-but-successful result. Self-sufficient: safe to run alone (`vitest -t P24`) or in any order",
    async () => {
      // Deliberately does not read state left behind by another test, and mutates a COPY of the
      // fixture rather than the shared `root` — this test must be safe standalone (`vitest -t
      // "P24"`) and under any test order/shuffle, not only when it happens to run after the other
      // cases in this block.
      const unbuiltRoot = freshProject("csharp-unbuilt");
      fs.cpSync(root, unbuiltRoot, { recursive: true });
      const monoDir = path.join(unbuiltRoot, ".godot", "mono");
      expect(fs.existsSync(monoDir)).toBe(true); // sanity: there is a real built assembly to remove
      fs.rmSync(monoDir, { recursive: true, force: true });

      const [unbuilt, builtWidget, builtPlainNoExports] = await Promise.all([
        getScriptInfo(unbuiltRoot, "res://Widget.cs", { binary: GODOT, timeoutMs: 60_000 }),
        // Computed locally, from the still-intact shared `root`, rather than borrowed from
        // another test's report — this is the "built" comparison data for the contrast below.
        getScriptInfo(root, "res://Widget.cs", { binary: GODOT, timeoutMs: 60_000 }),
        getScriptInfo(root, "res://Plain.cs", { binary: GODOT, timeoutMs: 60_000 }),
      ]);

      // Measured (task-3-fixture.md): MCP_INFO_LOADED: true, MCP_INFO_BASE: "" (empty) — load()
      // itself succeeds; only introspection comes back empty.
      expect(unbuilt.ok).toBe(false);
      expect(unbuilt.assemblyBuilt).toBe(false);
      const finding = unbuilt.findings.find((f) => f.code === "ASSEMBLY_NOT_BUILT");
      expect(finding).toBeDefined();
      expect(unbuilt.properties).toEqual([]);

      // The contrast this whole phase exists to prove: a genuinely unbuilt assembly must never
      // collapse into the same shape as either the same script WITH its assembly built, or a
      // different script that is built but has genuinely zero exports.
      expect(builtWidget.ok).toBe(true);
      expect(builtWidget.assemblyBuilt).toBe(true);
      expect(builtPlainNoExports.ok).toBe(true);
      expect(builtPlainNoExports.assemblyBuilt).toBe(true);

      fs.rmSync(unbuiltRoot, { recursive: true, force: true });
    },
    90_000
  );

  it(
    "FINAL REVIEW CRITICAL — validate_node_property on an unbuilt C# assembly reports ASSEMBLY_NOT_BUILT, ok:false, never exists:false. Self-sufficient: safe to run alone or in any order",
    async () => {
      // Same self-sufficiency discipline as the P24 test directly above: a fresh copy of the
      // fixture, mutated independently, so this is safe under `vitest -t` or a shuffled order.
      const unbuiltRoot = freshProject("prop-check-unbuilt");
      fs.cpSync(root, unbuiltRoot, { recursive: true });
      const monoDir = path.join(unbuiltRoot, ".godot", "mono");
      expect(fs.existsSync(monoDir)).toBe(true); // sanity: there is a real built assembly to remove
      fs.rmSync(monoDir, { recursive: true, force: true });

      // Before the fix: node.get_script() returns null silently (Godot prints "ERROR: Cannot
      // instantiate C# script because the associated class could not be found." to stderr, which
      // was parsed by nothing), property_check.gd falls through to ClassDB alone, and Speed — a
      // real [Export] float — is reported ok:true, exists:false, source:"none", findings:[]. A
      // caller acting on that would delete a working `Speed = 5` assignment as "invalid property".
      const unbuiltSpeed = await checkNodeProperty(unbuiltRoot, "res://Main.tscn", ".", "Speed", {
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(unbuiltSpeed.ok).toBe(false);
      expect(unbuiltSpeed.exists).toBe(false); // "cannot tell", never a confident "no"
      const finding = unbuiltSpeed.findings.find((f) => f.code === "ASSEMBLY_NOT_BUILT");
      expect(finding).toBeDefined();
      expect(finding?.message).toMatch(/\bDebug\b/); // P26: names the actual cause and remedy
      expect(finding?.message).toMatch(/build_csharp/);

      // The contrast that makes this evidence, not a fluke: the SAME check on the SAME property,
      // against the intact built fixture, still finds it — this is not a case where Speed was
      // ever going to be reported missing regardless of the assembly.
      const builtSpeed = await checkNodeProperty(root, "res://Main.tscn", ".", "Speed", {
        binary: GODOT,
        timeoutMs: 30_000,
      });
      expect(builtSpeed.ok).toBe(true);
      expect(builtSpeed.exists).toBe(true);
      expect(builtSpeed.source).toBe("script");

      fs.rmSync(unbuiltRoot, { recursive: true, force: true });
    },
    90_000
  );
});

/**
 * Real-binary coverage for the two build tools.
 *
 * `build_godot_artifacts` is the reason this block exists. Parser-level tests could never have
 * caught either of its defects, because both were about what the real engine does: it never
 * terminates without `--quit` (`--build-solutions` implies `--editor`), and what it prints on a
 * failed build is Godot's own `ERROR:` lines on stderr, not MSBuild diagnostics on stdout. Both
 * were found by running it, and neither by reading it.
 *
 * The C# fixture pins `Godot.NET.Sdk/4.7.0` to match the 4.7 binary this whole file is gated on.
 * A first run needs the SDK package available (cache or network); after that it is offline.
 */
function writeCsharpProject(root: string, name: string, source: string): void {
  fs.writeFileSync(
    path.join(root, "project.godot"),
    `config_version=5\n\n[application]\n\nconfig/name="${name}"\n\n[dotnet]\n\nproject/assembly_name="${name}"\n`
  );
  fs.writeFileSync(
    path.join(root, `${name}.csproj`),
    `<Project Sdk="Godot.NET.Sdk/4.7.0">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n    <EnableDynamicLoading>true</EnableDynamicLoading>\n  </PropertyGroup>\n</Project>\n`
  );
  fs.writeFileSync(path.join(root, "Probe.cs"), source);
}

const GOOD_CS = `using Godot;

public partial class Probe : Node
{
    public override void _Ready()
    {
        GD.Print("ok");
    }
}
`;

// CS0029: cannot implicitly convert string to int. A real compile error with a real location.
const BAD_CS = `using Godot;

public partial class Probe : Node
{
    public override void _Ready()
    {
        int x = "not an int";
    }
}
`;

dnet("Tier B build tools against a real Godot binary and a real dotnet", () => {
  it(
    "build_godot_artifacts finishes promptly and reports success on a project that builds cleanly",
    async () => {
      const root = freshProject("artifacts-good");
      writeCsharpProject(root, "artifactsgood", GOOD_CS);

      const report = await buildGodotArtifacts(root, { binary: GODOT, timeoutMs: 180_000 });

      expect(report.timedOut).toBeFalsy();
      expect(report.findings).toEqual([]);
      expect(report.ok).toBe(true);
      // The point of `--quit`. Without it this run does not terminate at all: measured against
      // this same binary, `--build-solutions` alone was still going at a 25s cap (exit 124) while
      // `--build-solutions --quit` exited 0 immediately (capability matrix P21). A generous bound
      // rather than a tight one — the assertion is "returns promptly", not "returns in N ms".
      expect(report.durationMs).toBeLessThan(120_000);

      fs.rmSync(root, { recursive: true, force: true });
    },
    180_000
  );

  it(
    "build_godot_artifacts reports the engine-level failure Godot prints to stderr, not an empty findings list",
    async () => {
      const root = freshProject("artifacts-bad");
      writeCsharpProject(root, "artifactsbad", BAD_CS);

      const report = await buildGodotArtifacts(root, { binary: GODOT, timeoutMs: 180_000 });

      expect(report.timedOut).toBeFalsy();
      expect(report.ok).toBe(false);
      // Routed through the MSBuild-from-stdout summariser this was structurally always `[]`, and
      // `ok` collapsed to `exitCode === 0` — the module's own "an exit code never decides the
      // verdict alone" rule, violated.
      expect(report.findings.length).toBeGreaterThan(0);
      expect(report.findings.some((f) => /build callback failed/i.test(f.message))).toBe(true);

      fs.rmSync(root, { recursive: true, force: true });
    },
    180_000
  );

  it(
    "build_csharp reports a real compiler diagnostic with file, line, column and code",
    async () => {
      const root = freshProject("csharp-bad");
      writeCsharpProject(root, "csharpbad", BAD_CS);

      const report = await buildCsharp(root, { timeoutMs: 180_000 });

      expect(report.timedOut).toBeFalsy();
      expect(report.ok).toBe(false);
      const cs0029 = report.findings.find((f) => f.code === "CS0029");
      expect(cs0029).toBeDefined();
      expect(cs0029?.severity).toBe("error");
      expect(cs0029?.file).toBe(path.join(root, "Probe.cs"));
      expect(cs0029?.line).toBe(7);
      expect(cs0029?.column).toBeGreaterThan(0);

      fs.rmSync(root, { recursive: true, force: true });
    },
    180_000
  );

  it(
    "build_csharp reports success with no findings on a project that compiles",
    async () => {
      const root = freshProject("csharp-good");
      writeCsharpProject(root, "csharpgood", GOOD_CS);

      const report = await buildCsharp(root, { timeoutMs: 180_000 });

      expect(report.timedOut).toBeFalsy();
      expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
      expect(report.ok).toBe(true);

      fs.rmSync(root, { recursive: true, force: true });
    },
    180_000
  );
});

/**
 * The non-.NET case, deliberately separate: it needs a Godot that is NOT a mono build, which the
 * gated GODOT_TEST_BINARY is required to be. `godot` on PATH is the usual stock distro build, so
 * this case runs only when one is present AND is genuinely non-.NET — otherwise it is skipped
 * rather than asserted on the wrong binary.
 */
function nonMonoGodotOnPath(): string | null {
  try {
    const out = execFileSync("godot", ["--version"], { encoding: "utf8" });
    if (/\.mono\./.test(out)) return null;
    if (!/^\d+\.\d+/m.test(out)) return null;
    return execFileSync("sh", ["-c", "command -v godot"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}
const NON_MONO = hasDotnet ? nonMonoGodotOnPath() : null;
const nonmono = NON_MONO !== null ? describe : describe.skip;

nonmono("build_godot_artifacts against a NON-.NET Godot", () => {
  it(
    "refuses with NOT_MONO_BINARY rather than reporting a clean build it never performed",
    async () => {
      const root = freshProject("artifacts-nonmono");
      writeCsharpProject(root, "artifactsnonmono", BAD_CS);

      // Measured: a stock 4.7.1 non-.NET build given `--build-solutions --quit` on this very
      // project ignores the flag, opens the editor, and exits 0 with an empty stderr — so a tool
      // that trusts the run would report `ok:true, findings:[]` for C# that does not compile.
      await expect(buildGodotArtifacts(root, { binary: NON_MONO!, timeoutMs: 180_000 })).rejects.toMatchObject({
        code: "NOT_MONO_BINARY",
      });

      fs.rmSync(root, { recursive: true, force: true });
    },
    180_000
  );
});

/**
 * Phase 4b Task 3: replay_input's live coverage. Tier B — headless, no display — per capability
 * matrix row P31 (headless input replay works and is deterministic). tests/tools/replay.test.ts
 * already covers the pure summariser and the input boundary exhaustively (frame integrality, the
 * `frames <= maxScheduledFrame` rejection, dump shape guards, newline/CR rejection, JSON marker
 * parsing, forged-marker rejection); this file's job is only the live path — proving replay.gd
 * genuinely does what the summariser assumes when run against a real binary.
 *
 * Fixture: `move_right` bound to physical_keycode 68 (KEY_D, ASCII 'D'), and a Player.gd attached
 * to the scene root (Node2D, so `dump: [{node: "."}]` reads its own properties directly) that
 * counts `_input` calls (`input_events`), counts frames the action is held (`action_frames`), and
 * moves `position.x += 10` per held frame. Each test builds its own fresh project via
 * `freshProject`/`writeReplayFixture` so none of these cases share mutable state or depend on run
 * order (Phase 3's lesson: a shared-fixture test that isn't self-sufficient crashed under `-t`
 * and cascaded under `--sequence.shuffle`).
 *
 * The `[input]` section below is deliberately NOT the `{"class": "InputEventKey", ...}` dict
 * layout `setInputAction` (src/tools/project-config.ts) writes and tests/tools/project-config.test.ts
 * pins character-for-character. Probed live for this task: that dict layout — reproduced both by
 * hand and via `setInputAction` itself, and even copied verbatim from the real fixture
 * tests/fixtures/scenes/project.godot.txt — loads (`InputMap.has_action` is true) but
 * `InputMap.action_get_events()` comes back EMPTY, so replay.gd reports every scheduled event as
 * `action_has_no_events` and nothing in this file could ever pass. Godot's project-settings
 * loader only reconstructs a real InputEventKey from the `Object(InputEventKey,"prop":val,...)`
 * literal syntax; a plain JSON-shaped dictionary is read back as an inert Dictionary, never
 * converted to an InputEvent. Confirmed live: `Object(InputEventKey,"physical_keycode":68,...)`
 * below round-trips through a real Godot process as
 * `InputEventKey: keycode=68 (D), ... physical=true, ... pressed=false`, non-empty. This looks
 * like a genuine, pre-existing defect in `setInputAction`'s output (it writes project.godot text
 * that Godot's own editor would never produce, and that never actually binds a working
 * action) — out of scope to fix here (Task 3 is replay_input's live coverage only, and
 * project-config.ts / its pinned test are untouched), so it is used here in its known-working
 * form and the defect is recorded in task-3-report.md rather than silently worked around.
 */
function writeReplayFixture(root: string): void {
  writeProjectGodot(
    root,
    'run/main_scene="res://Main.tscn"\n\n' +
      "[input]\n\n" +
      "move_right={\n" +
      '"deadzone": 0.5,\n' +
      '"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"",' +
      '"device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,' +
      '"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":68,"key_label":0,' +
      '"unicode":0,"location":0,"echo":false,"script":null)\n' +
      "]\n" +
      "}\n"
  );
  fs.writeFileSync(
    path.join(root, "Main.tscn"),
    '[gd_scene load_steps=2 format=3]\n\n' +
      '[ext_resource type="Script" path="res://Player.gd" id="1"]\n\n' +
      '[node name="Player" type="Node2D"]\n' +
      'script = ExtResource("1")\n'
  );
  fs.writeFileSync(
    path.join(root, "Player.gd"),
    "extends Node2D\n\n" +
      "var input_events := 0\n" +
      "var action_frames := 0\n" +
      "var explicitly_null = null\n" +
      'var pipey := "a|b|c"\n\n' +
      "func _input(event: InputEvent) -> void:\n" +
      '\tif event.is_action("move_right"):\n' +
      "\t\tinput_events += 1\n\n" +
      "func _process(_delta: float) -> void:\n" +
      '\tif Input.is_action_pressed("move_right"):\n' +
      "\t\taction_frames += 1\n" +
      "\t\tposition.x += 10\n"
  );
}

d("replay_input against a real Godot binary (Phase 4b Task 3, P31-P34)", () => {
  it(
    "P32 regression — a synthesized event drives BOTH action-state polling AND _input, not just polling",
    async () => {
      const root = freshProject("replay-p32");
      writeReplayFixture(root);

      const report = await replayInput(root, {
        schedule: [
          { frame: 2, action: "move_right", pressed: true },
          { frame: 6, action: "move_right", pressed: false },
        ],
        frames: 10,
        dump: [{ node: ".", properties: ["position", "input_events"] }],
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(true);
      const position = report.state.find((s) => s.property === "position");
      const inputEvents = report.state.find((s) => s.property === "input_events");
      expect(position).toMatchObject({ present: true, value: '"(40.0, 0.0)"' });
      // This is the load-bearing assertion, and the whole reason this test is the most valuable
      // one in this phase: Input.action_press() ALSO updates action state, so the position
      // assertion above would pass even against that convenient-but-wrong API — measured
      // `input_calls: 0` for it (P32, docs/capability-matrix.md, and the module doc on
      // src/tools/replay.ts). Only a real InputEvent synthesized from the action's bound events
      // and fed through Input.parse_input_event() reaches _input at all, which is what this
      // asserts: input_events must be 2 (one press, one release), not 0.
      expect(inputEvents).toMatchObject({ present: true, value: "2" });

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "identical schedules produce equal event/state dumps (measured byte-identical across four separate runs)",
    async () => {
      const root = freshProject("replay-determinism");
      writeReplayFixture(root);

      const schedule = [
        { frame: 2, action: "move_right", pressed: true },
        { frame: 6, action: "move_right", pressed: false },
      ];
      const dump = [{ node: ".", properties: ["position", "input_events", "action_frames"] }];

      const first = await replayInput(root, { schedule, frames: 10, dump, binary: GODOT, timeoutMs: 30_000 });
      const second = await replayInput(root, { schedule, frames: 10, dump, binary: GODOT, timeoutMs: 30_000 });

      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      expect(second.events).toEqual(first.events);
      expect(second.state).toEqual(first.state);

      fs.rmSync(root, { recursive: true, force: true });
    },
    60_000
  );

  it(
    "P33 — an explicitly-null property, a never-declared property, and a real property are distinguishable, and a pipe-bearing String round-trips verbatim",
    async () => {
      const root = freshProject("replay-p33");
      writeReplayFixture(root);

      const report = await replayInput(root, {
        schedule: [{ frame: 2, action: "move_right", pressed: true }],
        frames: 5,
        dump: [{ node: ".", properties: ["explicitly_null", "never_declared_property", "pipey"] }],
        binary: GODOT,
        timeoutMs: 30_000,
      });

      const nul = report.state.find((s) => s.property === "explicitly_null");
      const absent = report.state.find((s) => s.property === "never_declared_property");
      const pipey = report.state.find((s) => s.property === "pipey");

      // Both an explicitly-null and a never-declared property read as null through get(); only
      // `present` separates them. Collapsing this would tell a caller who typo'd a property name
      // that their property exists and is null, rather than that it does not exist at all.
      expect(nul).toMatchObject({ present: true, value: "null" });
      expect(absent).toMatchObject({ present: false, value: null, type: null });
      expect(nul!.present).not.toBe(absent!.present);

      // Pipe-safety live guard: the wire format is one JSON object per line (Critical #1/#2 in
      // this phase's review), so a "|" inside a real String property must round-trip verbatim
      // rather than being truncated with a fabricated type.
      expect(pipey).toMatchObject({ present: true, value: '"a|b|c"', type: "String" });

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "an unknown action is reported delivered:false with ok:false, not silently ignored",
    async () => {
      const root = freshProject("replay-unknown-action");
      writeReplayFixture(root);

      const report = await replayInput(root, {
        schedule: [{ frame: 2, action: "totally_unknown_action_xyz", pressed: true }],
        frames: 5,
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(false);
      expect(report.events).toEqual([
        { frame: 2, action: "totally_unknown_action_xyz", pressed: true, delivered: false },
      ]);
      expect(report.findings.length).toBeGreaterThan(0);

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "a dump naming a nonexistent node fails distinctly (NODE_NOT_FOUND) from an absent property on a real node",
    async () => {
      const root = freshProject("replay-missing-node");
      writeReplayFixture(root);

      const report = await replayInput(root, {
        schedule: [{ frame: 2, action: "move_right", pressed: true }],
        frames: 5,
        dump: [
          { node: "Ghost", properties: ["position"] },
          { node: ".", properties: ["never_declared_property"] },
        ],
        binary: GODOT,
        timeoutMs: 30_000,
      });

      expect(report.ok).toBe(false);
      const nodeFindings = report.findings.filter((f) => f.code === "NODE_NOT_FOUND");
      expect(nodeFindings.length).toBe(1);
      expect(nodeFindings[0].message).toMatch(/Ghost/);

      const ghostEntry = report.state.find((s) => s.node === "Ghost");
      const absentEntry = report.state.find((s) => s.node === "." && s.property === "never_declared_property");
      // Distinct STRUCTURAL field (review round 2, Fix 3): a missing NODE reports nodeFound:false
      // and property:null, never confused with a real node's own genuinely-absent property (which
      // reports nodeFound:true, its own real property name, and produces no NODE_NOT_FOUND finding
      // at all). Previously this was an in-band sentinel string ("<no_node>") living IN `property`,
      // which collided with a caller who genuinely wanted to dump a property named "<no_node>".
      expect(ghostEntry).toMatchObject({ nodeFound: false, present: false, property: null });
      expect(absentEntry).toMatchObject({ nodeFound: true, present: false, property: "never_declared_property" });

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );
});

/**
 * P35 regression coverage for `set_input_action` (src/tools/project-config.ts) against a real
 * Godot binary — this is the case that shipped broken: the tool reported success, the file
 * parsed, and `InputMap.has_action()` returned true, while `InputMap.action_get_events()` came
 * back EMPTY (zero bound events, an action that can never fire) because the old code wrote a
 * JSON-style `{"class": "InputEventKey", ...}` dict, a shape Godot's ConfigFile parser never
 * reconstructs an InputEvent from. A test that only checked the file's TEXT would have passed
 * against that broken code (has_action would still stringify to a plausible-looking value in the
 * raw text) — every assertion below is instead against a live InputMap loaded by spawning the
 * real binary against a project this tool actually wrote, via scripts/probe/probe_input_action.gd.
 */
d("set_input_action against a real Godot binary (P35)", () => {
  function runProbe(root: string, action: string): Record<string, string> {
    const scriptPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "scripts",
      "probe",
      "probe_input_action.gd"
    );
    const run = spawnSync(GODOT, ["--headless", "--path", root, "--script", scriptPath], {
      encoding: "utf8",
      env: { ...process.env, MCP_ACTION: action },
      timeout: 30_000,
    });
    const out: Record<string, string> = {};
    for (const line of run.stdout.split("\n")) {
      const m = /^(MCP_[A-Z0-9_]+): (.*)$/.exec(line);
      if (m) out[m[1]] = m[2];
    }
    return out;
  }

  it(
    "a written single-event action loads into a live InputMap with a matching physical_keycode (the P35 defect, fixed)",
    async () => {
      const root = freshProject("input-action-p35-single");
      writeProjectGodot(root);

      await setInputAction(root, "jump", { events: [{ class: "InputEventKey", physical_keycode: 32 }] }, false);

      const probe = runProbe(root, "jump");
      expect(probe.MCP_HAS_ACTION).toBe("true");
      // This is the load-bearing assertion the shipped defect always failed: has_action was true
      // even when action_get_events came back empty (P35).
      expect(probe.MCP_EVENT_COUNT).toBe("1");
      expect(probe.MCP_EVENT_0_PHYSICAL).toBe("32");
      expect(probe.MCP_EVENT_0_DEVICE).toBe("-1");

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "a written two-event action loads both events into a live InputMap, in order", async () => {
      const root = freshProject("input-action-p35-two");
      writeProjectGodot(root);

      await setInputAction(
        root,
        "move_up",
        {
          events: [
            { class: "InputEventKey", physical_keycode: 87 },
            { class: "InputEventKey", physical_keycode: 4194320 }, // KEY_UP
          ],
        },
        false
      );

      const probe = runProbe(root, "move_up");
      expect(probe.MCP_HAS_ACTION).toBe("true");
      expect(probe.MCP_EVENT_COUNT).toBe("2");
      expect(probe.MCP_EVENT_0_PHYSICAL).toBe("87");
      expect(probe.MCP_EVENT_1_PHYSICAL).toBe("4194320");

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "keycode and modifier fields the caller supplies actually reach the live InputMap (previously silently dropped)",
    async () => {
      const root = freshProject("input-action-p35-keycode");
      writeProjectGodot(root);

      await setInputAction(
        root,
        "shifted_a",
        { events: [{ class: "InputEventKey", keycode: 65, shift_pressed: true, ctrl_pressed: true }] },
        false
      );

      const probe = runProbe(root, "shifted_a");
      expect(probe.MCP_HAS_ACTION).toBe("true");
      expect(probe.MCP_EVENT_COUNT).toBe("1");
      expect(probe.MCP_EVENT_0_KEYCODE).toBe("65");
      expect(probe.MCP_EVENT_0_PHYSICAL).toBe("0");
      expect(probe.MCP_EVENT_0_SHIFT).toBe("true");
      expect(probe.MCP_EVENT_0_CTRL).toBe("true");
      expect(probe.MCP_EVENT_0_ALT).toBe("false");
      expect(probe.MCP_EVENT_0_META).toBe("false");

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );

  it(
    "an action with zero events loads with has_action true and action_get_events empty (not the P35 defect — a genuine no-events action, requested as such)",
    async () => {
      const root = freshProject("input-action-p35-empty");
      writeProjectGodot(root);

      await setInputAction(root, "unbound", { events: [] }, false);

      const probe = runProbe(root, "unbound");
      expect(probe.MCP_HAS_ACTION).toBe("true");
      expect(probe.MCP_EVENT_COUNT).toBe("0");

      fs.rmSync(root, { recursive: true, force: true });
    },
    30_000
  );
});
