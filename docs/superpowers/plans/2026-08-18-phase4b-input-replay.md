# Phase 4b — Input replay

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One tool, `replay_input`, that runs a scene headless against a frame-to-action input schedule and returns a state dump that never confuses "this property is null" with "this property does not exist".

**Architecture:** Tier B — headless, no display. A helper GDScript loads the scene explicitly, advances frames, synthesizes real input events from the project's `InputMap` at scheduled frames, then dumps requested node properties with explicit presence flags. Markers on stderr, parsed by a pure summariser.

**Tech Stack:** TypeScript, Node ≥20, vitest, GDScript helper.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`
**Measured ground:** `docs/capability-matrix.md`, rows P27, P31, P32, P33, P34.

## Global Constraints

- Node ≥20. TypeScript strict. ESM with `.js` extensions on relative imports.
- **Both pre-existing gates stay green and byte-unmodified:** `tests/scene/roundtrip.test.ts`, `tests/scene/mutate-gate.test.ts`.
- `npm test` runs `tsc --noEmit` across both tsconfigs; both must be clean.
- **Error codes are fixed at eleven.** Use `PARSE_FAILED` for caller-argument problems (precedent: `capture_screenshot`'s frame validation, `project-config.ts:225`) and `NODE_NOT_FOUND` for a missing node. Do not add a twelfth.
- Every tool input field carries a `.describe()`; existing tests enumerate all tools and assert the full list by name.
- The report extends `ToolReport` from `src/tools/report.ts`.
- Markers via `printerr()` only, never `print()`.
- **Every convention the last two phases paid for applies:**
  - `parseBothStreams`, so Godot's diagnostics reach `findings`.
  - Reject newlines in every string that reaches the helper — action names, node paths, property names, and the serialized schedule. They travel through environment variables and are echoed into marker output.
  - Marker anchoring with a multiplicity guard on the anchor itself.
  - A `DONE` marker required before reporting success; findings PRESERVED on timeout; no verdict from an exit code alone.
  - **No positional verdict rules.** Phase 4 shipped one and it exempted every project-level startup error. If an engine error must be treated as non-fatal, exempt it by exact content and say why in a comment citing the measurement.

## The four measurements this phase is built on

**P32 — the one that decides the API, and the easy path is wrong.** `Input.action_press("move_right")` updates action state and looks like it works: the node moves, `position.x` reaches 40. But `_input` is NEVER called — measured `input_calls: 0`. A game polling `Input.is_action_pressed()` works either way; a game handling `_input(event)` or `_unhandled_input(event)` sees nothing at all. The helper MUST synthesize a real event:

```gdscript
var evs := InputMap.action_get_events(action)
var ev := (evs[0] as InputEvent).duplicate()
ev.pressed = pressed
Input.parse_input_event(ev)
```

Measured, that drives both paths: `input_calls: 2`, `unhandled: 2`, 4 held frames, `position.x = 40.0`.

**P33 — null and absent are indistinguishable by value.** A property explicitly set to `null` and one that was never declared BOTH report `null` through `get()` and `var_to_str()`. Only `p in node` separates them. The dump must carry an explicit presence flag, or a caller who typos a property name is told it is `null` rather than that it does not exist. Also measured: `Vector2` serializes through `JSON.stringify` as the STRING `"(20.0, 0.0)"`, not a structured value — document that shape rather than pretending it is a number pair.

**P34 — a bare project already has 91 actions.** A `project.godot` with no `[input]` section reports 91 built-in `ui_*` actions and 0 custom ones. So `InputMap.has_action(name)` succeeding proves nothing about the project, and replaying `ui_accept` works anywhere. When reporting available actions, separate custom from built-in `ui_*`.

**P27 still applies.** `-s script.gd` replaces the main loop, so the helper must `load()` and `add_child()` the scene explicitly or every run acts on an empty tree.

## File Structure

| File | Responsibility |
|---|---|
| `scripts/runtime/replay.gd` | Loads the scene, advances frames, emits scheduled input, dumps state |
| `src/tools/replay.ts` | `replay_input`, its pure summariser, schedule and dump validation |

---

## Task 1: `replay.gd` and the pure summariser

**Files:**
- Create: `scripts/runtime/replay.gd`, `src/tools/replay.ts`
- Test: `tests/tools/replay.test.ts`

**Interfaces:**
- Produces:
  - `interface ReplayEvent { frame: number; action: string; pressed: boolean; delivered: boolean }`
  - `interface StateEntry { node: string; property: string; present: boolean; value: string | null; type: string | null }`
  - `interface ReplayReport extends ToolReport { scenePath: string; framesRun: number; events: ReplayEvent[]; state: StateEntry[] }`
  - `function summariseReplay(result: RunResult, command: string, scenePath: string): ReplayReport`

- [ ] **Step 1: Write the helper**

The schedule arrives as JSON in `MCP_SCHEDULE`, the dump spec as JSON in `MCP_DUMP`, total frames in `MCP_FRAMES`.

```gdscript
extends SceneTree

var _n := 0
var _frames := 1
var _sched := {}      # frame -> Array of {action, pressed}
var _dump := []
var _root_node = null

func _initialize() -> void:
	_frames = maxi(1, int(OS.get_environment("MCP_FRAMES")))
	var scene_path := OS.get_environment("MCP_SCENE")
	printerr("MCP_RP_SCENE: ", scene_path)
	var packed = load(scene_path)
	if packed == null:
		printerr("MCP_RP_LOADERR: scene failed to load")
		return
	_root_node = packed.instantiate()
	if _root_node == null:
		printerr("MCP_RP_LOADERR: scene failed to instantiate")
		return
	# P27: a SceneTree script replaces the main loop, so without this the tree is empty
	# and every replay acts on nothing while still reporting plausible output.
	get_root().add_child(_root_node)
	printerr("MCP_RP_LOADED: ", get_root().get_child_count())

	var sched_json = JSON.parse_string(OS.get_environment("MCP_SCHEDULE"))
	if sched_json == null:
		printerr("MCP_RP_ERROR: schedule is not valid JSON")
		return
	for entry in sched_json:
		var f := int(entry.get("frame", 0))
		if not _sched.has(f):
			_sched[f] = []
		_sched[f].append(entry)
	var dump_json = JSON.parse_string(OS.get_environment("MCP_DUMP"))
	if dump_json != null:
		_dump = dump_json

func _emit(action: String, pressed: bool, frame: int) -> void:
	if not InputMap.has_action(action):
		# P34: a bare project still has 91 built-in ui_* actions, so has_action
		# succeeding proves nothing — but failing is still conclusive.
		printerr("MCP_RP_EVENT: ", frame, "|", action, "|", pressed, "|no_such_action")
		return
	var evs := InputMap.action_get_events(action)
	if evs.is_empty():
		printerr("MCP_RP_EVENT: ", frame, "|", action, "|", pressed, "|action_has_no_events")
		return
	# P32: Input.action_press() would update action state but never reach _input.
	# Synthesizing a real event drives both paths. Do not "simplify" this.
	var ev := (evs[0] as InputEvent).duplicate()
	ev.pressed = pressed
	Input.parse_input_event(ev)
	printerr("MCP_RP_EVENT: ", frame, "|", action, "|", pressed, "|delivered")

func _dump_state() -> void:
	for spec in _dump:
		var node_path := String(spec.get("node", "."))
		var target = _root_node if node_path == "." else _root_node.get_node_or_null(node_path)
		if target == null:
			printerr("MCP_RP_STATE: ", node_path, "|<no_node>|false||")
			continue
		for prop in spec.get("properties", []):
			var name := String(prop)
			# P33: null and absent both read as null through get(). Only `in` separates
			# them, so presence is reported explicitly rather than inferred from value.
			var present: bool = name in target
			if not present:
				printerr("MCP_RP_STATE: ", node_path, "|", name, "|false||")
				continue
			var v = target.get(name)
			printerr("MCP_RP_STATE: ", node_path, "|", name, "|true|", JSON.stringify(v), "|", type_string(typeof(v)))

func _process(_delta: float) -> bool:
	_n += 1
	if _root_node == null:
		return true
	if _sched.has(_n):
		for entry in _sched[_n]:
			_emit(String(entry.get("action", "")), bool(entry.get("pressed", true)), _n)
	if _n >= _frames:
		_dump_state()
		printerr("MCP_RP_FRAMES: ", _n)
		printerr("MCP_RP_DONE: 1")
		return true
	return false
```

- [ ] **Step 2: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { summariseReplay } from "../../src/tools/replay.js";

const R = (stderr: string, over = {}) => ({ stdout: "", stderr, exitCode: 0, timedOut: false, durationMs: 10, ...over });

const GOOD = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_EVENT: 2|move_right|true|delivered
MCP_RP_EVENT: 6|move_right|false|delivered
MCP_RP_STATE: .|position|true|"(40.0, 0.0)"|Vector2
MCP_RP_STATE: .|action_frames|true|4|int
MCP_RP_FRAMES: 10
MCP_RP_DONE: 1
`;

describe("summariseReplay", () => {
  it("reports delivered events and dumped state", () => {
    const r = summariseReplay(R(GOOD), "godot", "res://Main.tscn");
    expect(r.ok).toBe(true);
    expect(r.framesRun).toBe(10);
    expect(r.events).toEqual([
      { frame: 2, action: "move_right", pressed: true, delivered: true },
      { frame: 6, action: "move_right", pressed: false, delivered: true },
    ]);
    expect(r.state).toContainEqual({ node: ".", property: "position", present: true, value: '"(40.0, 0.0)"', type: "Vector2" });
  });

  it("distinguishes an ABSENT property from one whose value is null", () => {
    // P33: both read as null through get(); only the presence flag separates them.
    // Collapsing these tells a caller who typo'd a name that their property is null.
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 1\nMCP_RP_STATE: .|explicitly_null|true|null|Nil\nMCP_RP_STATE: .|never_declared|false||\nMCP_RP_FRAMES: 3\nMCP_RP_DONE: 1\n`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    const nul = r.state.find((s) => s.property === "explicitly_null");
    const absent = r.state.find((s) => s.property === "never_declared");
    expect(nul).toMatchObject({ present: true, value: "null" });
    expect(absent).toMatchObject({ present: false, value: null });
    expect(nul!.present).not.toBe(absent!.present);
  });

  it("reports an undeliverable action as not delivered, and does not claim success for it", () => {
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 1\nMCP_RP_EVENT: 2|nope|true|no_such_action\nMCP_RP_FRAMES: 5\nMCP_RP_DONE: 1\n`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    expect(r.events[0]).toMatchObject({ action: "nope", delivered: false });
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("reports a node that could not be resolved, distinctly from an absent property", () => {
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 1\nMCP_RP_STATE: Ghost|<no_node>|false||\nMCP_RP_FRAMES: 3\nMCP_RP_DONE: 1\n`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/Ghost/);
  });

  it("fails when the scene could not be loaded", () => {
    const r = summariseReplay(R(`MCP_RP_SCENE: res://G.tscn\nMCP_RP_LOADERR: scene failed to load\n`), "godot", "res://G.tscn");
    expect(r.ok).toBe(false);
  });

  it("fails when the helper never reached DONE", () => {
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 1\nMCP_RP_FRAMES: 10\n`;
    expect(summariseReplay(R(text), "godot", "res://M.tscn").ok).toBe(false);
  });

  it("fails when the tree was empty — LOADED must be >= 1", () => {
    // P27 regression guard: a helper that never add_child'd reports LOADED: 0
    // while still producing plausible frame and state output.
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 0\nMCP_RP_FRAMES: 10\nMCP_RP_DONE: 1\n`;
    expect(summariseReplay(R(text), "godot", "res://M.tscn").ok).toBe(false);
  });

  it("preserves findings on timeout", () => {
    const r = summariseReplay(R(GOOD, { timedOut: true }), "godot", "res://Main.tscn");
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("ignores a forged marker preceding the genuine anchor", () => {
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_FRAMES: 999\nMCP_RP_LOADED: 1\nMCP_RP_FRAMES: 10\nMCP_RP_DONE: 1\n`;
    expect(summariseReplay(R(text), "godot", "res://M.tscn").framesRun).toBe(10);
  });

  it("carries every ToolReport base field", () => {
    const r = summariseReplay(R(GOOD), "godot", "res://Main.tscn");
    for (const f of ["ok", "findings", "timedOut", "durationMs", "command"]) expect(r).toHaveProperty(f);
  });
});
```

- [ ] **Step 3: Run and watch fail; Step 4: Implement; Step 5: Full suite; Step 6: Commit**

```bash
git add scripts/runtime/replay.gd src/tools/replay.ts tests/tools/replay.test.ts
git commit -m "feat(tools): replay_input helper and summariser"
```

---

## Task 2: The tool, schedule validation, and registration

**Files:**
- Modify: `src/tools/replay.ts`, `src/server.ts`
- Test: `tests/tools/replay.test.ts`, `tests/server.test.ts`

**Interfaces:**
- Produces: `function replayInput(projectRoot: string, opts: ReplayOptions): Promise<ReplayReport>`
  where `ReplayOptions = { scene?: string; schedule: Array<{ frame: number; action: string; pressed: boolean }>; dump?: Array<{ node: string; properties: string[] }>; frames?: number; binary?: string; timeoutMs?: number }`

Reuse, verified present: `resolveInProject` (`src/core/paths.ts`), `getProjectSettings` for `application/run/main_scene`, `runProcess`, `requireGodot`. Follow `src/tools/visual.ts` and `src/tools/csharp.ts` for shape.

Validation rules, each with its reason:
- `frame` — integer ≥ 1. Use `!Number.isInteger(f) || f < 1`, not `f < 1`: in Phase 4 the looser check let `NaN` through as success and silently captured `2.9` at frame 2.
- `frames` (total) — integer ≥ 1, default `max(schedule frame) + 1`. **If any scheduled frame exceeds `frames`, reject** rather than silently never firing it. A schedule entry that never runs is a caller error worth naming.
- `action`, node paths, property names, `scene` — reject newlines and carriage returns. They reach the helper through environment variables and are echoed into marker output.
- `schedule` must be non-empty. An empty schedule is a caller mistake, not a no-op run.
- **Pass `--fixed-fps`** so timing is stable across machines. Measured: results were identical with and without it, so this costs nothing and removes a variable.

- [ ] **Step 1: Write the failing tests**

```ts
describe("replayInput input handling", () => {
  it("refuses a non-integer or sub-1 frame", async () => {
    for (const f of [0, -1, 2.5, NaN, Infinity]) {
      await expect(replayInput(ROOT, { schedule: [{ frame: f, action: "ui_accept", pressed: true }] }))
        .rejects.toMatchObject({ code: "PARSE_FAILED" });
    }
  });

  it("refuses a schedule entry that would never fire", async () => {
    await expect(replayInput(ROOT, { frames: 3, schedule: [{ frame: 9, action: "ui_accept", pressed: true }] }))
      .rejects.toThrow(/never/i);
  });

  it("refuses an empty schedule", async () => {
    await expect(replayInput(ROOT, { schedule: [] })).rejects.toThrow();
  });

  it("refuses newlines in an action name, a node path, and a property name", async () => {
    await expect(replayInput(ROOT, { schedule: [{ frame: 1, action: "a\nMCP_RP_DONE: 1", pressed: true }] })).rejects.toThrow();
    await expect(replayInput(ROOT, { schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
      dump: [{ node: ".\nx", properties: ["y"] }] })).rejects.toThrow();
    await expect(replayInput(ROOT, { schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
      dump: [{ node: ".", properties: ["y\nz"] }] })).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run and watch fail; Step 3: Implement; Step 4: Full suite; Step 5: Commit**

---

## Task 3: Integration against the real binary, headless

**Files:**
- Modify: `tests/integration/tier-b.test.ts` — this is Tier B, so it gates on `GODOT_TEST_BINARY` only. **No display is required** (P31), unlike Tier D.

Build the measured fixture: a project with a `move_right` action bound to key D, and a `Player.gd` that counts `_input` calls, counts frames the action is held, and moves `position.x += 10` per held frame.

- [ ] **Step 1: Write the gated tests**

1. **The P32 regression, the most valuable test here.** Press at frame 2, release at frame 6, run 10 frames. Assert BOTH that the action was held (`position.x == 40`) AND that `_input` actually fired — measured `input_calls: 2`. A test asserting only the position would pass against `Input.action_press()`, which never delivers events, so it must assert the event path too.
2. Determinism: run the identical schedule twice and assert both dumps are equal. Measured byte-identical across four runs.
3. P33: dump a property explicitly set to `null`, one never declared, and one real — assert `present` differs while both values read `null`.
4. An unknown action is reported `delivered: false` with `ok: false`, not silently ignored.
5. A dump naming a nonexistent node fails distinctly from an absent property.

- [ ] **Step 2: Run both ways and paste both** — `npm test` (cases skip) and the gated run.
- [ ] **Step 3: Commit**

---

## Done criteria

- `npm test` green; gated run green with the real binary. No display needed.
- `tsc --noEmit` clean on both tsconfigs; both pre-existing gates byte-unmodified.
- 45 tools registered, every input field described.
- Input reaches BOTH `_input` and action state — proven by a test that would fail against `action_press`.
- A `null` property and an absent property are distinguishable in the dump.
- An unscheduled or unreachable schedule entry is rejected, not silently dropped.
- No new standing items; anything found and deliberately not fixed is recorded with its reason.
