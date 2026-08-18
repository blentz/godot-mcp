# Phase 3 — C# Intelligence

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two tools that let an agent ask what a node's script and type actually expose, instead of guessing property names and finding out at runtime.

**Architecture:** Both tools ask Godot itself rather than parsing C# — a helper GDScript run under `--headless -s` loads the script, reads `get_script_property_list()` / `get_script_signal_list()` / `get_instance_base_type()`, consults `ClassDB` for inherited and built-in properties, and prints marker lines that a pure parser turns into structured results. No Roslyn, no C# parsing, no second source of truth about what Godot thinks a type has.

**Tech Stack:** TypeScript, Node ≥20, vitest, GDScript helper scripts.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`
**Measured ground:** `docs/capability-matrix.md`, rows P4, P23, P24, P25.

## Global Constraints

- Node ≥20. TypeScript strict. ESM with `.js` extensions on relative imports.
- **Both pre-existing gates stay green and unmodified:** `tests/scene/roundtrip.test.ts`, `tests/scene/mutate-gate.test.ts`.
- `npm test` runs `tsc --noEmit` first across both tsconfigs; both must be clean.
- **Error codes are fixed at eleven.** `ASSEMBLY_NOT_BUILT` already exists and is the right one here. Do not add a twelfth.
- Every tool input field carries a `.describe()`; an existing test enumerates all tools and fails otherwise.
- Every report extends `ToolReport` from `src/tools/report.ts` — `ok`, `findings`, `timedOut`, `durationMs`, `command`.
- Marker protocol, from Phase 2's hard-won result: helper scripts emit `MCP_*` markers via `printerr()` so markers and Godot's own errors share one stream and can be correlated in a single pass. Use `collectMarkers` from `src/cli/markers.ts`.
- Never spawn without a timeout. Parse BOTH streams (capability matrix P16).
- No tool decides success from an exit code alone.
- TDD: failing test first, captured failure output, then implement.

## The finding that shapes this phase

**P24, measured.** With no built assembly, loading a C# script SUCCEEDS. `get_instance_base_type()` then returns the empty string and the property, signal and method lists are all empty. Nothing throws, nothing is logged.

So a tool that reports what it sees would say *"this script has no exports"* — which is exactly what a script with genuinely no exports looks like. That is the same silence-reads-as-success failure this project has now hit in five separate places.

**Therefore `csharp_script_info` must positively establish that introspection was possible before reporting an empty result**, and report `ASSEMBLY_NOT_BUILT` with a remedy otherwise. The empty base type is the reliable discriminator: a real script always has one.

## File Structure

| File | Responsibility |
|---|---|
| `scripts/runtime/script_info.gd` | Loads a script, emits `MCP_INFO_*` markers for base type, properties, signals, methods |
| `scripts/runtime/property_check.gd` | Resolves a node's effective type and reports whether a property exists, from script and ClassDB |
| `src/tools/csharp.ts` | `csharp_script_info`, `validate_node_property`, and their pure summarisers |

---

## Task 1: `script_info.gd` and the pure summariser

**Files:**
- Create: `scripts/runtime/script_info.gd`, `src/tools/csharp.ts`
- Test: `tests/tools/csharp.test.ts`

**Interfaces:**
- Produces:
  - `interface ScriptMember { name: string; type: string; typeId: number; hint: number }`
  - `interface ScriptInfoReport extends ToolReport { scriptPath: string; language: "csharp" | "gdscript"; baseType: string | null; properties: ScriptMember[]; signals: string[]; methodCount: number; assemblyBuilt: boolean }`
  - `function summariseScriptInfo(result: RunResult, command: string, scriptPath: string): ScriptInfoReport`

- [ ] **Step 1: Write the helper**

```gdscript
extends SceneTree

# Markers go to stderr via printerr() so they interleave with Godot's own errors in one
# stream and can be correlated in a single pass — the result Phase 2 arrived at after a
# cross-stream positional join misattributed a shader error to the wrong file.
func _initialize() -> void:
	var path := OS.get_environment("MCP_SCRIPT_PATH")
	printerr("MCP_INFO_PATH: ", path)
	var scr = load(path)
	if scr == null:
		printerr("MCP_INFO_LOADED: false")
		quit()
		return
	printerr("MCP_INFO_LOADED: true")
	# P24: with no built assembly this is the empty string while everything else is empty
	# too, and nothing throws. It is the only reliable signal that introspection failed.
	printerr("MCP_INFO_BASE: ", scr.get_instance_base_type())
	for d in scr.get_script_property_list():
		# P23: the first entry is a category header naming the class itself, type 0 (Nil) with
		# usage PROPERTY_USAGE_CATEGORY (128). Emitting it would invent a property named after
		# the class. CORRECTED (final review, Minor #4): `type == 0` alone is over-broad — an
		# untyped script var (`var loose_var`) is ALSO type 0, but with usage
		# PROPERTY_USAGE_SCRIPT_VARIABLE (4096) | PROPERTY_USAGE_NIL_IS_VARIANT (131072), a
		# genuine settable property `type == 0` wrongly discarded. Usage is the only field that
		# distinguishes the two; the shipped helper filters on usage, not type.
		if (int(d.get("usage", 0)) & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP)) != 0:
			continue
		printerr("MCP_INFO_PROP: ", d.get("name"), "|", d.get("type"), "|", d.get("hint"), "|", type_string(int(d.get("type", 0))))
	for d in scr.get_script_signal_list():
		printerr("MCP_INFO_SIGNAL: ", d.get("name"))
	printerr("MCP_INFO_METHODS: ", scr.get_script_method_list().size())
	printerr("MCP_INFO_DONE: 1")
	quit()
```

Note the category-header filter skips type 0 entries, which is correct for the header. If a real property is genuinely of type Nil that would also be skipped; that is acceptable because an exported Nil property is not a thing Godot produces, and the alternative — emitting a phantom property named after the class — is worse.

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { summariseScriptInfo } from "../../src/tools/csharp.js";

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
```

The DONE-marker test matters: a helper killed midway would otherwise look like a script with fewer members than it has.

- [ ] **Step 3: Run and watch fail; Step 4: Implement; Step 5: Full suite**

`csharp_script_info` takes `script` and optional `project`, `binary`, `timeout_ms`. Before spawning, consult `detectAssembly` from `src/core/capability.ts` and `requireMonoForCsharp` — a `.cs` script on a non-mono binary is `NOT_MONO_BINARY`, not a mystery empty result.

- [ ] **Step 6: Commit**

```bash
git add scripts/runtime/script_info.gd src/tools/csharp.ts tests/tools/csharp.test.ts src/server.ts
git commit -m "feat(tools): csharp_script_info, distinguishing an unbuilt assembly from an empty script"
```

---

## Task 2: `validate_node_property`

**Files:**
- Create: `scripts/runtime/property_check.gd`
- Modify: `src/tools/csharp.ts`, `src/server.ts`
- Test: `tests/tools/csharp.test.ts`

**Interfaces:**
- Produces:
  - `interface PropertyCheckReport extends ToolReport { node: string; effectiveType: string | null; property: string; exists: boolean; source: "script" | "class" | "none"; propertyType: string | null; suggestions: string[] }`
  - `function summarisePropertyCheck(result: RunResult, command: string, node: string, property: string): PropertyCheckReport`

A node's properties come from two places: the script attached to it, and the class it extends. Both must be consulted, and per P25 the ClassDB call is `class_get_property_list(cls, false)` — `class_has_property` does not exist — with `false` meaning "include inherited", which is what a caller asking "can I set `visible` on this node" needs.

- [ ] **Step 1: Write the helper**

```gdscript
extends SceneTree

func _has_class_prop(cls: String, prop: String) -> Dictionary:
	# P25: ClassDB.class_has_property() does not exist in 4.7. false = include inherited.
	for d in ClassDB.class_get_property_list(cls, false):
		if String(d.get("name", "")) == prop:
			return d
	return {}

func _initialize() -> void:
	var scene := OS.get_environment("MCP_SCENE")
	var node_path := OS.get_environment("MCP_NODE")
	var prop := OS.get_environment("MCP_PROP")
	printerr("MCP_CHECK_NODE: ", node_path)
	printerr("MCP_CHECK_PROP: ", prop)

	var packed = load(scene)
	if packed == null:
		printerr("MCP_CHECK_ERROR: scene failed to load")
		quit()
		return
	var root = packed.instantiate()
	var node = root if node_path == "." else root.get_node_or_null(node_path)
	if node == null:
		printerr("MCP_CHECK_ERROR: no such node")
		quit()
		return

	var cls := node.get_class()
	printerr("MCP_CHECK_TYPE: ", cls)

	var scr = node.get_script()
	if scr != null:
		for d in scr.get_script_property_list():
			# P23: skip the type-0 category header naming the class. Measured on a real
			# project: FloorController has NO exports, yet its property list is
			# ["FloorController"]. Without this filter, asking whether the property
			# "FloorController" exists on that node answers yes. CORRECTED (final review,
			# Minor #4): `type == 0` alone is over-broad — see the identical correction in
			# script_info.gd above. The shipped helper filters on usage flags
			# (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP), not
			# type, and applies that filter to the ClassDB side too (the phase's own Critical:
			# ClassDB group headers like "Transform"/"Visibility" are ALSO type 0).
			if _is_header(int(d.get("usage", 0))):
				continue
			if String(d.get("name", "")) == prop:
				printerr("MCP_CHECK_FOUND: script|", d.get("type"), "|", type_string(int(d.get("type", 0))))
				printerr("MCP_CHECK_DONE: 1")
				quit()
				return

	var found := _has_class_prop(cls, prop)
	if not found.is_empty():
		printerr("MCP_CHECK_FOUND: class|", found.get("type"), "|", type_string(int(found.get("type", 0))))
		printerr("MCP_CHECK_DONE: 1")
		quit()
		return

	# Not found — offer near names so the caller can see a typo rather than a bare "no".
	# CORRECTED (final review, Minor #4): the shipped helper filters this pool on usage flags
	# (see above), not `type == 0`, and applies the same filter to the ClassDB names gathered
	# below it, which this superseded snippet did not filter at all.
	var names := []
	if scr != null:
		for d in scr.get_script_property_list():
			if _is_header(int(d.get("usage", 0))):
				continue
			names.append(String(d.get("name", "")))
	for d in ClassDB.class_get_property_list(cls, false):
		names.append(String(d.get("name", "")))
	# Substring matching does NOT catch typos: measured, "position".contains("positon")
	# is false and so is the reverse, so the most common real case would suggest nothing.
	# String.similarity() (Sorensen-Dice) separates cleanly on measured pairs:
	#   positon~position 0.769, postion~position 0.769, visable~visible 0.667,
	#   speed~Speed 1.000 (case), modulate~modulate_self 0.737,
	#   rotation~position 0.429, xyz~position 0.000
	# 0.6 admits every typo above and rejects every unrelated name above.
	var low := prop.to_lower()
	var scored := []
	for n in names:
		if n == "":
			continue
		var s: float = low.similarity(n.to_lower())
		if s >= 0.6:
			scored.append([s, n])
	scored.sort_custom(func(a, b): return a[0] > b[0])
	for i in range(min(5, scored.size())):
		printerr("MCP_CHECK_NEAR: ", scored[i][1])
	printerr("MCP_CHECK_FOUND: none||")
	printerr("MCP_CHECK_DONE: 1")
	quit()
```

- [ ] **Step 2: Write the failing tests**

```ts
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
  expect(r.ok).toBe(true);            // the question was answered; the answer is "no"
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
```

The fourth test encodes the distinction that makes this tool trustworthy: **"the node does not exist" and "the property does not exist on this node" are different answers**, and collapsing them would send a caller looking for a typo in the wrong name.

- [ ] **Step 3: Run and watch fail; Step 4: Implement; Step 5: Full suite**

- [ ] **Step 6: Commit**

```bash
git add scripts/runtime/property_check.gd src/tools/csharp.ts tests/tools/csharp.test.ts src/server.ts
git commit -m "feat(tools): validate_node_property against script and ClassDB"
```

---

## Task 3: Integration against the real binary

**Files:**
- Modify: `tests/integration/tier-b.test.ts`

Every test above is parser-level. These prove the helpers actually work against Godot, and skip cleanly without `GODOT_TEST_BINARY`.

- [ ] **Step 1: Write the gated tests**

Cover, building temp projects as the existing integration tests do:
1. `csharp_script_info` on a real C# node in a BUILT project returns its base type and its exported property.
2. The same project with `.godot/mono` removed reports `assemblyBuilt: false` and does NOT claim the script has no exports. **This is P24 and the reason the phase exists** — assert on the distinction, not just on `ok`.
3. `csharp_script_info` on a GDScript file returns its exports too.
4. `validate_node_property` finds a built-in inherited property (`visible` on a `Node2D`).
5. `validate_node_property` rejects a bogus property and suggests the near name for a typo.
6. `validate_node_property` on a nonexistent node fails rather than reporting the property absent.

- [ ] **Step 2: Run both ways**

`npm test` — the new cases skip. With `GODOT_TEST_BINARY` set — they execute and pass. Paste both.

- [ ] **Step 3: Commit**

```bash
git add tests/integration/tier-b.test.ts
git commit -m "test: real-binary coverage for C# introspection and property validation"
```

---

## Done criteria

- `npm test` green both with and without `GODOT_TEST_BINARY`, integration cases executing in the latter.
- `tsc --noEmit` clean on both tsconfigs; both pre-existing gates unmodified.
- 43 tools registered, every input field described.
- An unbuilt assembly is reported as `ASSEMBLY_NOT_BUILT` with a `build_csharp` remedy, never as "no exports".
- "No such node" and "no such property" are distinct answers.
- No new standing items; anything found and deliberately not fixed is recorded with its reason.
