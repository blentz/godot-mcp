import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  summariseScriptInfo,
  getScriptInfo,
  CSHARP_SCRIPT_INFO_DESCRIPTION,
  summarisePropertyCheck,
} from "../../src/tools/csharp.js";

const R = (stderr: string, over = {}) => ({ stdout: "", stderr, exitCode: 0, timedOut: false, durationMs: 10, ...over });

const BUILT = `MCP_INFO_PATH: res://nodes/FireGridNode.cs
MCP_INFO_LOADED: true
MCP_INFO_BASE: Node2D
MCP_INFO_PROP: TickHz|3|0|float
MCP_INFO_SIGNAL: Boom
MCP_INFO_METHODS: 3
MCP_INFO_DONE: 1
`;

const UNBUILT = `MCP_INFO_PATH: res://nodes/FireGridNode.cs
MCP_INFO_LOADED: true
MCP_INFO_BASE:
MCP_INFO_METHODS: 0
MCP_INFO_DONE: 1
`;

describe("summariseScriptInfo", () => {
  it("reports members from a built assembly", () => {
    const r = summariseScriptInfo(R(BUILT), "godot", "res://nodes/FireGridNode.cs");
    expect(r.ok).toBe(true);
    expect(r.assemblyBuilt).toBe(true);
    expect(r.baseType).toBe("Node2D");
    expect(r.properties).toEqual([{ name: "TickHz", type: "float", typeId: 3, hint: 0 }]);
    expect(r.signals).toEqual(["Boom"]);
    expect(r.methodCount).toBe(3);
  });

  it("reports ASSEMBLY_NOT_BUILT rather than 'no exports' when the base type is empty", () => {
    const r = summariseScriptInfo(R(UNBUILT), "godot", "res://nodes/FireGridNode.cs");
    expect(r.ok).toBe(false);
    expect(r.assemblyBuilt).toBe(false);
    expect(r.properties).toEqual([]);
    expect(JSON.stringify(r)).toMatch(/assembly/i);
    expect(r.findings.some((f) => /build_csharp/.test(JSON.stringify(f)) || /assembly/i.test(f.message))).toBe(true);
  });

  it("distinguishes a script that genuinely has no exports from an unbuilt assembly", () => {
    const none = `MCP_INFO_PATH: res://a.gd\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: Node\nMCP_INFO_METHODS: 0\nMCP_INFO_DONE: 1\n`;
    const r = summariseScriptInfo(R(none), "godot", "res://a.gd");
    expect(r.ok).toBe(true);
    expect(r.assemblyBuilt).toBe(true);
    expect(r.baseType).toBe("Node");
    expect(r.properties).toEqual([]);
  });

  it("reports a script that could not be loaded at all", () => {
    const r = summariseScriptInfo(R(`MCP_INFO_PATH: res://x.cs\nMCP_INFO_LOADED: false\n`), "godot", "res://x.cs");
    expect(r.ok).toBe(false);
    expect(r.baseType).toBe(null);
  });

  it("reports failure when the helper never reached its DONE marker", () => {
    const r = summariseScriptInfo(R(`MCP_INFO_PATH: res://x.cs\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: Node\n`), "godot", "res://x.cs");
    expect(r.ok).toBe(false);
  });

  it("carries every ToolReport base field", () => {
    const r = summariseScriptInfo(R(BUILT), "godot", "res://a.cs");
    for (const f of ["ok", "findings", "timedOut", "durationMs", "command"]) expect(r).toHaveProperty(f);
  });
});

// Fix round 1, review Finding 1 (Major): a run with zero helper output was being reported as
// "load() returned null" — a specific cause asserted from a total absence of evidence. The
// MCP_INFO_PATH marker is the helper's first line, printed to prove _initialize() ran at all;
// these cases gate the diagnosis on whether it was actually seen.
describe("summariseScriptInfo — Finding 1: does not fabricate a cause from silence", () => {
  it("does not claim load() returned null when the helper produced no output at all", () => {
    const r = summariseScriptInfo(R(""), "godot", "res://x.cs");
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => /returned null/.test(f.message))).toBe(false);
    expect(r.findings.some((f) => /MCP_INFO_PATH/.test(f.message))).toBe(true);
  });

  it("does not claim load() returned null when Godot failed before ever reaching the script", () => {
    const r = summariseScriptInfo(
      R("ERROR: Failed to open project\n   at: main (main.cpp:1)\n", { exitCode: 1 }),
      "godot",
      "res://x.cs"
    );
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => /returned null/.test(f.message))).toBe(false);
  });

  it("does not claim load() returned null when the helper started but crashed before printing LOADED", () => {
    const r = summariseScriptInfo(R("MCP_INFO_PATH: res://x.cs\n"), "godot", "res://x.cs");
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => /returned null/.test(f.message))).toBe(false);
  });

  it("still reports the genuine load() failure when LOADED: false was actually printed", () => {
    const r = summariseScriptInfo(
      R("MCP_INFO_PATH: res://x.cs\nMCP_INFO_LOADED: false\n"),
      "godot",
      "res://x.cs"
    );
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => /returned null/.test(f.message))).toBe(true);
  });
});

// Fix round 1, review Finding 4 (Minor): a timeout with complete markers produced ok:false with
// an EMPTY findings array — nothing explained the failure beyond the timedOut flag. build.ts and
// test.ts both push an explicit finding on timeout; this summariser did not.
describe("summariseScriptInfo — Finding 4: a timeout always explains itself", () => {
  it("pushes an explicit finding when the run timed out even though markers were complete", () => {
    const r = summariseScriptInfo(R(BUILT, { timedOut: true }), "godot", "res://nodes/FireGridNode.cs");
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(true);
    expect(r.findings.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.findings)).toMatch(/timed out/i);
  });
});

// Fix round 2, capability matrix P26 (measured): Godot only ever loads the Debug build of a C#
// assembly, so a Release-only build reports this exact same empty result even though its .dll is
// right there on disk. A user who just watched `dotnet build -c Release` succeed has no way to
// guess why the tool disagrees unless the message names the actual cause (Debug-only loading) and
// the actual remedy (build_csharp / build_godot_artifacts, which both build Debug) — pinned here
// rather than left to the looser "mentions the word assembly" check the brief's own test uses.
describe("summariseScriptInfo — P26: ASSEMBLY_NOT_BUILT names Debug as the cause and remedy", () => {
  it("pins the ASSEMBLY_NOT_BUILT message to the measured Debug-only cause and remedy", () => {
    const r = summariseScriptInfo(R(UNBUILT), "godot", "res://nodes/FireGridNode.cs");
    const finding = r.findings.find((f) => f.code === "ASSEMBLY_NOT_BUILT");
    expect(finding).toBeDefined();
    expect(finding?.message).toMatch(/\bDebug\b/);
    expect(finding?.message).toMatch(/build_csharp/);
    expect(finding?.message).toMatch(/build_godot_artifacts/);
    // Keep it factual: no speculation about export presets or other unmeasured configurations.
    expect(finding?.message).not.toMatch(/export preset/i);
  });
});

// Fix round 1, review Finding 6 (Minor): the empty-base-type guard was C#-only, so a `.gd` (or
// extensionless) path with an empty base type reported ok:true with no findings — an empty base
// type means introspection produced nothing useful regardless of language.
describe("summariseScriptInfo — Finding 6: empty introspection is a failure for any language", () => {
  it("reports empty introspection as a failure for GDScript too, not just C#", () => {
    const stream = "MCP_INFO_PATH: res://a.gd\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: \nMCP_INFO_METHODS: 0\nMCP_INFO_DONE: 1\n";
    const r = summariseScriptInfo(R(stream), "godot", "res://a.gd");
    expect(r.ok).toBe(false);
    expect(r.baseType).toBe("");
    expect(r.findings.length).toBeGreaterThan(0);
    // Finding 6 explicitly preserves the ruling's `assemblyBuilt: true` for GDScript — only `ok`
    // changes, since GDScript genuinely has no "unbuilt assembly" concept.
    expect(r.assemblyBuilt).toBe(true);
  });
});

// Fix round 1, review Finding 7 (Minor): the tool description said "exported properties", but
// get_script_property_list() returns every script property, not only @export-marked ones.
describe("CSHARP_SCRIPT_INFO_DESCRIPTION — Finding 7: does not overstate what is returned", () => {
  it("does not claim only exported properties are reported", () => {
    expect(CSHARP_SCRIPT_INFO_DESCRIPTION).not.toMatch(/exported propert/i);
  });
});

/**
 * Fix round 1, review Finding 2 (Major, controller ruling: delete the short-circuit entirely,
 * always spawn) and Finding 5 (Minor). Integration-style tests against a fake "godot" binary — a
 * shell script that answers --version like a real build and, for a real run, echoes controlled
 * MCP_INFO_* markers — following the same pattern as tests/tools/docs.test.ts and
 * tests/tools/run.test.ts's fake-binary blocks, so no real Godot install is required.
 */
function writeFakeGodot(dir: string, version: string, runBody: string): string {
  const p = path.join(dir, "fake-godot.sh");
  fs.writeFileSync(
    p,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "${version}"
  exit 0
fi
${runBody}
`
  );
  fs.chmodSync(p, 0o755);
  return p;
}

describe("getScriptInfo — Finding 2: always spawns, never trusts detectAssembly alone", () => {
  it("spawns Godot even when detectAssembly's bin/Debug heuristic says the assembly is unbuilt", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-csharp-fastpath-"));
    fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
    fs.writeFileSync(path.join(root, "Game.csproj"), "<Project/>\n");
    fs.writeFileSync(path.join(root, "Foo.cs"), "public partial class Foo : Node {}\n");
    // Deliberately NO .godot/mono/temp/bin/Debug directory at all — detectAssembly(root) is false
    // here. NOTE (P26 correction): a real `-c Release`-only build is NOT an example of this —
    // Godot only ever loads Debug, so a Release-only project genuinely reports empty, and
    // detectAssembly's verdict would in fact be right there. What this fixture stands in for is
    // the general case detectAssembly cannot see at all: a build output it never checks (e.g. a
    // custom BaseOutputPath), where the real spawn below is the only way to know the truth. Before
    // the fix, the short-circuit returned ASSEMBLY_NOT_BUILT here without ever invoking this
    // binary for the real run — regardless of which of these cases it actually was.
    const bin = writeFakeGodot(
      root,
      "4.7.0.stable.mono.official",
      [
        '>&2 echo "MCP_INFO_PATH: res://Foo.cs"',
        '>&2 echo "MCP_INFO_LOADED: true"',
        '>&2 echo "MCP_INFO_BASE: RealBase"',
        '>&2 echo "MCP_INFO_METHODS: 0"',
        '>&2 echo "MCP_INFO_DONE: 1"',
        "exit 0",
      ].join("\n")
    );

    const report = await getScriptInfo(root, "res://Foo.cs", { binary: bin, timeoutMs: 10_000 });

    expect(report.ok).toBe(true);
    expect(report.baseType).toBe("RealBase");
    expect(report.assemblyBuilt).toBe(true);

    fs.rmSync(root, { recursive: true, force: true });
  }, 15_000);

  it("refuses a .cs script on a non-mono binary with NOT_MONO_BINARY, and never spawns it, even with no .csproj at all", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-csharp-nomono-"));
    fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
    fs.writeFileSync(path.join(root, "Foo.cs"), "public partial class Foo : Node {}\n");
    // No .csproj at all: requireMonoForCsharp's existing hasCsproj-gated check would no-op for
    // this project, per Finding 5.
    const bin = writeFakeGodot(
      root,
      "4.7.0.stable",
      '>&2 echo "MCP_INFO_PATH: should never be spawned"\nexit 1'
    );

    await expect(getScriptInfo(root, "res://Foo.cs", { binary: bin, timeoutMs: 10_000 })).rejects.toMatchObject({
      code: "NOT_MONO_BINARY",
    });

    fs.rmSync(root, { recursive: true, force: true });
  }, 15_000);
});

// Task 2: validate_node_property. A node's properties come from two places — the script
// attached to it, and the class it extends — and property_check.gd (scripts/runtime/) reports
// which one, if either, actually holds the queried name.
describe("summarisePropertyCheck", () => {
  const found = (src: string, t = "3", tn = "float") =>
    `MCP_CHECK_NODE: .\nMCP_CHECK_PROP: p\nMCP_CHECK_TYPE: Node2D\nMCP_CHECK_FOUND: ${src}|${t}|${tn}\nMCP_CHECK_DONE: 1\n`;

  it("reports a property defined by the attached script", () => {
    const r = summarisePropertyCheck(R(found("script")), "godot", ".", "p");
    expect(r).toMatchObject({ ok: true, exists: true, source: "script", propertyType: "float", effectiveType: "Node2D" });
  });

  it("reports a property inherited from the class", () => {
    const r = summarisePropertyCheck(R(found("class", "5", "Vector2")), "godot", ".", "position");
    expect(r).toMatchObject({ ok: true, exists: true, source: "class", propertyType: "Vector2" });
  });

  it("suggests the near name for a transposition typo", () => {
    // Measured: similarity("positon","position") = 0.769, above the helper's 0.6 floor.
    // Substring matching, which this plan originally specified, scores this pair false.
    const text = `MCP_CHECK_NODE: .\nMCP_CHECK_PROP: positon\nMCP_CHECK_TYPE: Node2D\nMCP_CHECK_NEAR: position\nMCP_CHECK_FOUND: none||\nMCP_CHECK_DONE: 1\n`;
    const r = summarisePropertyCheck(R(text), "godot", ".", "positon");
    expect(r.exists).toBe(false);
    expect(r.ok).toBe(true); // the question was answered; the answer is "no"
    expect(r.suggestions).toContain("position");
  });

  it("does not treat the script's category header as a property", () => {
    // Measured: a C# node with no exports still reports one type-0 entry named
    // after its class. Matching it would answer "yes" for a property that is
    // really the class name.
    const text = `MCP_CHECK_NODE: .\nMCP_CHECK_PROP: FloorController\nMCP_CHECK_TYPE: Node2D\nMCP_CHECK_FOUND: none||\nMCP_CHECK_DONE: 1\n`;
    const r = summarisePropertyCheck(R(text), "godot", ".", "FloorController");
    expect(r.exists).toBe(false);
  });

  it("fails when the node does not exist, rather than reporting the property absent", () => {
    const text = `MCP_CHECK_NODE: Nope\nMCP_CHECK_PROP: x\nMCP_CHECK_ERROR: no such node\n`;
    const r = summarisePropertyCheck(R(text), "godot", "Nope", "x");
    expect(r.ok).toBe(false);
    expect(r.exists).toBe(false);
  });

  it("fails when the helper never reached DONE", () => {
    const text = `MCP_CHECK_NODE: .\nMCP_CHECK_PROP: x\nMCP_CHECK_TYPE: Node2D\n`;
    expect(summarisePropertyCheck(R(text), "godot", ".", "x").ok).toBe(false);
  });
});

// Review round 1, Minor #5: checkNodeProperty already proved the scene file exists via
// existsInProject before spawning, so a "scene failed to load" MCP_CHECK_ERROR means the file is
// present but unloadable — PARSE_FAILED, not FILE_NOT_FOUND (which would send a caller looking
// for a missing file that is right there).
describe("summarisePropertyCheck — Minor #5: scene-load failure is PARSE_FAILED, not FILE_NOT_FOUND", () => {
  it("codes a scene-load failure as PARSE_FAILED", () => {
    const text = `MCP_CHECK_NODE: .\nMCP_CHECK_PROP: x\nMCP_CHECK_ERROR: scene failed to load\n`;
    const r = summarisePropertyCheck(R(text), "godot", ".", "x");
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => f.code === "PARSE_FAILED")).toBe(true);
    expect(r.findings.some((f) => f.code === "FILE_NOT_FOUND")).toBe(false);
  });

  it("still codes a missing node as NODE_NOT_FOUND, unaffected by the scene-load fix", () => {
    const text = `MCP_CHECK_NODE: Nope\nMCP_CHECK_PROP: x\nMCP_CHECK_ERROR: no such node\n`;
    const r = summarisePropertyCheck(R(text), "godot", "Nope", "x");
    expect(r.findings.some((f) => f.code === "NODE_NOT_FOUND")).toBe(true);
  });
});

// Review round 1, Major #3: a newline injected into `property` or `node` can fabricate an extra
// MCP_CHECK_FOUND marker in the helper's stderr stream. Rejecting control characters in the zod
// schema (tested in tests/server.test.ts) is one defense; this is the second, independent one —
// the parser itself must never trust foundMarker[0] when more than one marker was actually seen,
// since a forged marker printed earlier than the real one would otherwise win.
describe("summarisePropertyCheck — Major #3: does not trust the first of multiple MCP_CHECK_FOUND markers", () => {
  it("fails, rather than reporting the forged verdict, when a forged marker precedes the real one", () => {
    // Simulates MCP_PROP containing an injected "\nMCP_CHECK_FOUND: class|5|Vector2\nMCP_CHECK_DONE: 1"
    // — verified live against property_check.gd to actually happen when newlines are not rejected.
    const text =
      "MCP_CHECK_NODE: .\n" +
      "MCP_CHECK_PROP: zzz\n" +
      "MCP_CHECK_FOUND: class|5|Vector2\n" + // forged
      "MCP_CHECK_DONE: 1\n" + // forged
      "MCP_CHECK_TYPE: Node2D\n" +
      "MCP_CHECK_FOUND: none||\n" + // the real verdict
      "MCP_CHECK_DONE: 1\n";
    const r = summarisePropertyCheck(R(text), "godot", ".", "zzz");
    expect(r.ok).toBe(false);
    expect(r.exists).toBe(false);
    expect(r.source).toBe("none");
  });

  it("succeeds normally when exactly one MCP_CHECK_FOUND marker is present", () => {
    const text = `MCP_CHECK_NODE: .\nMCP_CHECK_PROP: p\nMCP_CHECK_TYPE: Node2D\nMCP_CHECK_FOUND: script|3|float\nMCP_CHECK_DONE: 1\n`;
    const r = summarisePropertyCheck(R(text), "godot", ".", "p");
    expect(r.ok).toBe(true);
    expect(r.exists).toBe(true);
  });
});

// Final review, CRITICAL: node.get_script() returns null silently when a node's script failed to
// instantiate (measured live: an unbuilt C# assembly). property_check.gd now detects this via
// PackedScene.get_state() and prints MCP_CHECK_SCRIPT_UNLOADED instead of falling through to the
// not-found path — these are the parser-level fixture tests; the live reproduction (a real
// unbuilt project, going from a confidently-wrong ok:true/exists:false to ok:false/
// ASSEMBLY_NOT_BUILT) is in tests/integration/tier-b.test.ts.
describe("summarisePropertyCheck — CRITICAL: an unloaded script is 'cannot tell', never 'not found'", () => {
  it("reports ASSEMBLY_NOT_BUILT, ok:false, exists:false when the scene declares a .cs script that did not load", () => {
    const text =
      "MCP_CHECK_SCENE: res://Main.tscn\n" +
      "MCP_CHECK_NODE: .\n" +
      "MCP_CHECK_PROP: Speed\n" +
      "ERROR: Cannot instantiate C# script because the associated class could not be found. Script: 'res://Widget.cs'.\n" +
      "MCP_CHECK_TYPE: Node2D\n" +
      "MCP_CHECK_SCRIPT_UNLOADED: res://Widget.cs\n";
    const r = summarisePropertyCheck(R(text), "godot", ".", "Speed");

    expect(r.ok).toBe(false);
    expect(r.exists).toBe(false); // "cannot tell" — never a confident "no"
    const finding = r.findings.find((f) => f.code === "ASSEMBLY_NOT_BUILT");
    expect(finding).toBeDefined();
    expect(finding?.file).toBe("res://Widget.cs");
    // The engine's own diagnostic (Major #3) is surfaced too, not just the derived finding.
    expect(r.findings.some((f) => /Cannot instantiate C# script/.test(f.message))).toBe(true);
  });

  it("does NOT report exists:false as a confident 'no' — it never even reaches the found/not-found branch", () => {
    // Before the fix, this exact stderr (a real unbuilt-project capture, minus the ERROR line
    // being parsed) fell through to MCP_CHECK_FOUND: none|| and reported ok:true.
    const text =
      "MCP_CHECK_SCENE: res://Main.tscn\n" +
      "MCP_CHECK_NODE: .\n" +
      "MCP_CHECK_PROP: Speed\n" +
      "MCP_CHECK_TYPE: Node2D\n" +
      "MCP_CHECK_SCRIPT_UNLOADED: res://Widget.cs\n";
    const r = summarisePropertyCheck(R(text), "godot", ".", "Speed");
    expect(r.ok).toBe(false);
    expect(r.source).toBe("none"); // default, never asserted as an answer since ok is false
  });

  it("uses PARSE_FAILED, not ASSEMBLY_NOT_BUILT, when the unloaded script is GDScript, not C#", () => {
    const text =
      "MCP_CHECK_SCENE: res://Main.tscn\n" +
      "MCP_CHECK_NODE: .\n" +
      "MCP_CHECK_PROP: x\n" +
      "MCP_CHECK_TYPE: Node2D\n" +
      "MCP_CHECK_SCRIPT_UNLOADED: res://Broken.gd\n";
    const r = summarisePropertyCheck(R(text), "godot", ".", "x");
    expect(r.ok).toBe(false);
    const finding = r.findings.find((f) => f.code === "PARSE_FAILED");
    expect(finding).toBeDefined();
    expect(r.findings.some((f) => f.code === "ASSEMBLY_NOT_BUILT")).toBe(false);
  });
});

// Final review, Minor #6: property_check's findings carried file:null throughout; script_info's
// carry file:scriptPath. MCP_CHECK_SCENE (echoed first by the helper) closes that gap.
describe("summarisePropertyCheck — Minor #6: findings carry a `file`, matching the sibling tool", () => {
  it("attributes a NODE_NOT_FOUND finding's `file` to the scene, when MCP_CHECK_SCENE is present", () => {
    const text = "MCP_CHECK_SCENE: res://Main.tscn\nMCP_CHECK_NODE: Nope\nMCP_CHECK_PROP: x\nMCP_CHECK_ERROR: no such node\n";
    const r = summarisePropertyCheck(R(text), "godot", "Nope", "x");
    const finding = r.findings.find((f) => f.code === "NODE_NOT_FOUND");
    expect(finding?.file).toBe("res://Main.tscn");
  });

  it("falls back to file:null when MCP_CHECK_SCENE is absent (older fixtures / partial runs)", () => {
    const text = "MCP_CHECK_NODE: Nope\nMCP_CHECK_PROP: x\nMCP_CHECK_ERROR: no such node\n";
    const r = summarisePropertyCheck(R(text), "godot", "Nope", "x");
    const finding = r.findings.find((f) => f.code === "NODE_NOT_FOUND");
    expect(finding?.file).toBe(null);
  });
});

// Final review, Minor #7: parseFound discarded the typeId property_check.gd already prints
// (source|typeId|typeString) — ScriptMember on the sibling tool carries typeId alongside type.
describe("summarisePropertyCheck — Minor #7: propertyTypeId is kept, not discarded", () => {
  it("reports the numeric typeId alongside propertyType for a found property", () => {
    const text = `MCP_CHECK_NODE: .\nMCP_CHECK_PROP: position\nMCP_CHECK_TYPE: Node2D\nMCP_CHECK_FOUND: class|5|Vector2\nMCP_CHECK_DONE: 1\n`;
    const r = summarisePropertyCheck(R(text), "godot", ".", "position");
    expect(r.propertyType).toBe("Vector2");
    expect(r.propertyTypeId).toBe(5);
  });

  it("reports propertyTypeId as null, matching propertyType, when the property does not exist", () => {
    const text = `MCP_CHECK_NODE: .\nMCP_CHECK_PROP: nope\nMCP_CHECK_TYPE: Node2D\nMCP_CHECK_FOUND: none||\nMCP_CHECK_DONE: 1\n`;
    const r = summarisePropertyCheck(R(text), "godot", ".", "nope");
    expect(r.propertyType).toBe(null);
    expect(r.propertyTypeId).toBe(null);
  });
});

// Final review, Major #3: neither new tool parsed Godot's own ERROR:/WARNING: diagnostics,
// diverging from every established Tier B tool (validate.ts, build.ts both use parseBothStreams).
describe("summarisePropertyCheck — Major #3: Godot's own diagnostics are surfaced and gate ok", () => {
  it("surfaces an unrelated engine ERROR line as a finding and reports ok:false, even with complete markers", () => {
    const text =
      "MCP_CHECK_NODE: .\n" +
      "MCP_CHECK_PROP: p\n" +
      "ERROR: Something else entirely went wrong.\n" +
      "MCP_CHECK_TYPE: Node2D\n" +
      "MCP_CHECK_FOUND: script|3|float\n" +
      "MCP_CHECK_DONE: 1\n";
    const r = summarisePropertyCheck(R(text), "godot", ".", "p");
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => /Something else entirely went wrong/.test(f.message))).toBe(true);
  });

  it("does not flip ok:false for a mere WARNING (only error-severity engine findings gate the verdict)", () => {
    const text =
      "MCP_CHECK_NODE: .\n" +
      "MCP_CHECK_PROP: p\n" +
      "WARNING: something merely noteworthy.\n" +
      "MCP_CHECK_TYPE: Node2D\n" +
      "MCP_CHECK_FOUND: script|3|float\n" +
      "MCP_CHECK_DONE: 1\n";
    const r = summarisePropertyCheck(R(text), "godot", ".", "p");
    expect(r.ok).toBe(true);
  });
});

describe("summariseScriptInfo — Major #2: does not trust the first of multiple single-value markers", () => {
  it("fails, rather than reporting a forged verdict, when MCP_INFO_LOADED is printed more than once", () => {
    const text = "MCP_INFO_PATH: res://x.gd\nMCP_INFO_LOADED: true\nMCP_INFO_LOADED: false\n";
    const r = summariseScriptInfo(R(text), "godot", "res://x.gd");
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => /MCP_INFO_LOADED/.test(f.message))).toBe(true);
  });

  it("fails when MCP_INFO_BASE is printed more than once, even if the loaded flag is unambiguous", () => {
    const text =
      "MCP_INFO_PATH: res://x.gd\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: FAKEBASE\n" +
      "MCP_INFO_PROP: Forged|3|0|float\nMCP_INFO_METHODS: 99\nMCP_INFO_DONE: 1\n" +
      "MCP_INFO_BASE: Node\nMCP_INFO_METHODS: 0\nMCP_INFO_DONE: 1\n";
    const r = summariseScriptInfo(R(text), "godot", "res://x.gd");
    expect(r.ok).toBe(false);
    expect(r.baseType).toBe(null); // neither the forged nor the real value is trusted
    expect(r.properties).toEqual([]);
    expect(r.findings.some((f) => /MCP_INFO_BASE/.test(f.message))).toBe(true);
  });

  it("succeeds normally when every single-value marker is printed exactly once", () => {
    const text = "MCP_INFO_PATH: res://x.gd\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: Node\nMCP_INFO_METHODS: 1\nMCP_INFO_DONE: 1\n";
    const r = summariseScriptInfo(R(text), "godot", "res://x.gd");
    expect(r.ok).toBe(true);
    expect(r.baseType).toBe("Node");
  });

  // Final review round 2, Minor: the guard above only covers SCALAR markers (LOADED/BASE/
  // METHODS), which a forged duplicate makes ">1" and therefore ambiguous. LIST markers
  // (PROP/SIGNAL) cannot be flagged by count — a real script legitimately has 0..N of each — so a
  // path injecting ONLY forged MCP_INFO_PROP/MCP_INFO_SIGNAL lines (no LOADED forgery at all,
  // so the scalar guard never triggers) sailed through. Reproduced live before this fix:
  // ok:true, properties containing a fabricated "Forged", signals containing "forged_sig".
  // Fixed by attribution: every MCP_INFO_* marker below the shared `else` branch is now read
  // only from the text at or after the one confirmed MCP_INFO_LOADED line — a forged marker
  // echoed via MCP_INFO_PATH (always printed BEFORE load() is ever attempted) can only ever
  // land earlier in the stream than that anchor, so it is never attributed to this run.
  it("ignores a forged MCP_INFO_PROP/MCP_INFO_SIGNAL pair injected ahead of the real MCP_INFO_LOADED line", () => {
    const text =
      "MCP_INFO_PATH: res://zzz\n" +
      "MCP_INFO_PROP: Forged|3|0|float\n" + // forged — precedes the real LOADED line
      "MCP_INFO_SIGNAL: forged_sig\n" + // forged — precedes the real LOADED line
      "MCP_INFO_LOADED: true\n" + // genuine — script_info.gd's real load() result
      "MCP_INFO_BASE: Node\n" +
      "MCP_INFO_METHODS: 0\n" +
      "MCP_INFO_DONE: 1\n";
    const r = summariseScriptInfo(R(text), "godot", "res://zzz");

    // The real script genuinely has no properties or signals, so this is a truthful ok:true —
    // the point is that neither forged entry made it into the result.
    expect(r.ok).toBe(true);
    expect(r.properties).toEqual([]);
    expect(r.signals).toEqual([]);
    expect(r.properties.some((p) => p.name === "Forged")).toBe(false);
    expect(r.signals).not.toContain("forged_sig");
  });

  it("still reports a GENUINE property/signal printed after the real MCP_INFO_LOADED line", () => {
    const text =
      "MCP_INFO_PATH: res://x.gd\n" +
      "MCP_INFO_LOADED: true\n" +
      "MCP_INFO_BASE: Node\n" +
      "MCP_INFO_PROP: real_prop|3|0|float\n" +
      "MCP_INFO_SIGNAL: real_signal\n" +
      "MCP_INFO_METHODS: 1\n" +
      "MCP_INFO_DONE: 1\n";
    const r = summariseScriptInfo(R(text), "godot", "res://x.gd");
    expect(r.ok).toBe(true);
    expect(r.properties).toEqual([{ name: "real_prop", type: "float", typeId: 3, hint: 0 }]);
    expect(r.signals).toEqual(["real_signal"]);
  });
});

describe("summariseScriptInfo — Major #3: Godot's own diagnostics are surfaced and gate ok", () => {
  it("surfaces a real GDScript parse error as a finding with a line number, not just the generic empty-base-type message", () => {
    const text =
      "MCP_INFO_PATH: res://Broken.gd\n" +
      "SCRIPT ERROR: Parse Error: Expected ')'\n" +
      "   at: (res://Broken.gd:3)\n" +
      "MCP_INFO_LOADED: false\n";
    const r = summariseScriptInfo(R(text), "godot", "res://Broken.gd");
    expect(r.ok).toBe(false);
    const parseFinding = r.findings.find((f) => /Parse Error/.test(f.message));
    expect(parseFinding).toBeDefined();
    expect(parseFinding?.line).toBe(3);
  });

  it("does not flip ok:false for a mere WARNING", () => {
    const text = "MCP_INFO_PATH: res://x.gd\nWARNING: harmless\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: Node\nMCP_INFO_METHODS: 0\nMCP_INFO_DONE: 1\n";
    const r = summariseScriptInfo(R(text), "godot", "res://x.gd");
    expect(r.ok).toBe(true);
  });
});
