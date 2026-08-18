# Phase 1b — Ordered Items Model + Mutate Gate

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the two-meaning `trailing` field with one ordered sequence, under the protection of a corpus gate that can actually see write-path defects.

**Architecture:** `SceneBlock` currently stores raw lines in two places whose meaning depends on whether the block has entries: `trailing` (lines before the first entry, or all lines when there are none) and `SceneEntry.after` (lines following that entry). `blockTail` and `ensureTrailingBlankLine` exist only to paper over that split. Replacing both with a single ordered `items: Array<SceneItem>` makes those helpers unnecessary and the seam disappears. The existing corpus gate cannot protect this work — it only proves that parsing and re-serializing an *unmodified* file is byte-exact, and every write-path defect found in Phase 0+1 was invisible to it. So the gate is built first.

**Tech Stack:** TypeScript, Node ≥20, vitest.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`
**Prior decisions:** `docs/superpowers/2026-08-17-phase0-1-decision-record.md`

## Global Constraints

- Node ≥20. TypeScript strict. ESM with `.js` extensions on relative imports.
- **Byte-exact round-trip stays a hard gate.** The existing 12-file corpus test must remain green and must not be weakened.
- `npm test` runs `tsc --noEmit` before vitest; both `tsconfig.json` and `tsconfig.test.json` must report zero errors.
- The eleven error codes are fixed: `NOT_MONO_BINARY`, `DISPLAY_REQUIRED`, `ASSEMBLY_NOT_BUILT`, `TIER_UNAVAILABLE`, `PATH_OUTSIDE_PROJECT`, `PROJECT_NOT_FOUND`, `NODE_NOT_FOUND`, `PARSE_FAILED`, `BUILD_FAILED`, `ALREADY_EXISTS`, `FILE_NOT_FOUND`.
- `src/scene/model.ts` stays pure: no filesystem, no imports from `src/core/` except `GodotMcpError`.
- No tool behaviour changes in this phase. The 27 tools must behave identically before and after; only their access to the model changes.
- TDD: write the failing test first, run it and capture the failure output, then implement.

## Why the gate comes first

Phase 0+1 shipped three defects the corpus could not see, all found only by running the tools and looking at the bytes:

| Defect | Why the corpus was blind |
|---|---|
| `groups=["ui", "hud"]` truncated on rename | write-path; corpus never mutates |
| connection `binds` silently deleted | write-path; no fixture has `binds` |
| appended entry landing after the block separator | write-path; no fixture is mutated |

A gate that mutates and re-parses would have caught all three.

---

## Task 1: Corpus fixtures for the constructs that broke

**Files:**
- Create: `tests/fixtures/scenes/Constructs.tscn`, `tests/fixtures/scenes/Wiring.tscn`
- Test: existing `tests/scene/roundtrip.test.ts` picks these up automatically

**Interfaces:**
- Consumes: nothing
- Produces: two fixtures the existing byte-exact corpus test covers, and which Task 2's mutate gate will exercise

The current corpus has zero fixtures containing `groups=`, `[editable]`, or a `[connection]` section, and one with a multi-line value. Those are exactly the constructs that produced Phase 0+1's two Critical defects.

- [ ] **Step 1: Write the fixtures**

`tests/fixtures/scenes/Constructs.tscn` — hand-written to carry the awkward shapes, not copied from a real project:

```
[gd_scene load_steps=2 format=3 uid="uid://cwbqf2xk8p3rt"]

[ext_resource type="Script" path="res://ui/panel.gd" id="1_panel"]

[node name="Root" type="Control" groups=["ui", "hud"]]
script = ExtResource("1_panel")
anchors_preset = 15

[node name="Grid" type="GridContainer" parent="." groups=["ui"]]
columns = 3
custom_minimum_size = Vector2(320, 240)

[node name="Poly" type="Polygon2D" parent="."]
polygon = PackedVector2Array(0, 0, 64, 0, 64, 64, 0, 64)
uv = PackedVector2Array(
0, 0,
1, 0,
1, 1
)

[node name="Tuning" type="Node" parent="."]
table = {
"alpha": 1.0,
"beta": [1, 2, 3]
}
```

`tests/fixtures/scenes/Wiring.tscn` — the connection and instance shapes:

```
[gd_scene load_steps=2 format=3 uid="uid://b7yn4qx2mvk1e"]

[ext_resource type="PackedScene" path="res://actors/GasCan.tscn" id="1_can"]

[node name="Root" type="Node2D"]

[node name="Button" type="Button" parent="."]
text = "Go"

[node name="Can" parent="." instance=ExtResource("1_can")]
position = Vector2(10, 20)

[editable path="Can"]

[connection signal="pressed" from="Button" to="." method="_on_pressed"]

[connection signal="body_entered" from="Can" to="Button" method="_on_body" binds= [1, "two"]]
```

Both files must end with a trailing newline and use LF endings.

- [ ] **Step 2: Run the corpus test and confirm the new fixtures round-trip**

Run: `npx vitest run tests/scene/roundtrip.test.ts`
Expected: PASS, with the file count risen from 12 to 14. If either new fixture does NOT round-trip byte-exactly, that is a real parser defect the old corpus was hiding — do not alter the fixture to make it pass. Report it, fix the parser, and keep the fixture.

- [ ] **Step 3: Raise the corpus floor**

`tests/scene/roundtrip.test.ts` asserts a minimum file count. Raise it from 11 to 14 so the corpus cannot silently shrink.

- [ ] **Step 4: Run the full suite**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/fixtures/scenes/Constructs.tscn tests/fixtures/scenes/Wiring.tscn tests/scene/roundtrip.test.ts
git commit -m "test: add corpus fixtures for groups, binds, editable and multi-line values"
```

---

## Task 2: The mutate-and-reparse gate

**Files:**
- Create: `tests/scene/mutate-gate.test.ts`
- Test: itself

**Interfaces:**
- Consumes: `parseSceneFile`, `serializeSceneFile`, `setEntry`, `setAttr` from `src/scene/model.js`; `renameNode`, `reparentNode`, `makeNodeBlock`, `insertNodeBlock`, `removeNodeAndDescendants` from `src/scene/edit.js`; `buildNodeTree` from `src/scene/tree.js`
- Produces: a permanent gate that exercises every corpus fixture through every mutation kind

This is the gate Phase 0+1 lacked. For each corpus fixture and each mutation, it asserts three properties. The third is the one that catches the whole class of defect the old gate missed.

- [ ] **Step 1: Write the gate**

```ts
// tests/scene/mutate-gate.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseSceneFile, serializeSceneFile, setEntry } from "../../src/scene/model.js";
import { buildNodeTree } from "../../src/scene/tree.js";
import { renameNode, reparentNode, makeNodeBlock, insertNodeBlock, removeNodeAndDescendants } from "../../src/scene/edit.js";

const DIR = path.join(import.meta.dirname, "../fixtures/scenes");
const sceneFiles = fs.readdirSync(DIR).filter((f) => f.endsWith(".tscn"));

/** Lines present in `a` but not `b`, and vice versa — order-insensitive. */
function lineDelta(before: string, after: string): { removed: string[]; added: string[] } {
  const b = before.split("\n");
  const a = after.split("\n");
  const bCount = new Map<string, number>();
  for (const l of b) bCount.set(l, (bCount.get(l) ?? 0) + 1);
  const added: string[] = [];
  for (const l of a) {
    const n = bCount.get(l) ?? 0;
    if (n > 0) bCount.set(l, n - 1);
    else added.push(l);
  }
  const removed: string[] = [];
  for (const [l, n] of bCount) for (let i = 0; i < n; i++) removed.push(l);
  return { removed, added };
}

/**
 * The property the old corpus gate could not express: whatever a mutation
 * writes must itself be a file this parser reproduces byte-exactly. Any
 * output that does not survive its own round-trip is malformed, whether or
 * not it happens to look right.
 */
function expectStableOutput(output: string): void {
  expect(serializeSceneFile(parseSceneFile(output))).toBe(output);
}

/** Every non-blank, non-heading line that vanished must be accounted for. */
function expectNoUnexplainedLoss(before: string, after: string, allowedToVanish: RegExp[]): void {
  const { removed } = lineDelta(before, after);
  const unexplained = removed.filter(
    (l) => l.trim() !== "" && !allowedToVanish.some((re) => re.test(l))
  );
  expect(unexplained).toEqual([]);
}

describe("mutate gate: every fixture survives every mutation", () => {
  it("covers the whole corpus", () => {
    expect(sceneFiles.length).toBeGreaterThanOrEqual(13);
  });

  for (const name of sceneFiles) {
    const original = fs.readFileSync(path.join(DIR, name), "utf8");

    it(`${name}: setting a property on every node keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      for (const node of buildNodeTree(blocks)) {
        setEntry(blocks[node.blockIndex], "mcp_probe", "1");
      }
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectNoUnexplainedLoss(original, out, []);
      // Every node gained exactly one line, and nothing else changed.
      const { added } = lineDelta(original, out);
      expect(added.filter((l) => l.trim() !== "").every((l) => l.includes("mcp_probe"))).toBe(true);
    });

    it(`${name}: renaming every node keeps output stable and loses nothing`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      for (const node of tree) {
        if (node.parent === null) continue; // root rename is covered separately
        renameNode(blocks, node.path, `${node.name}_r`);
      }
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      // A renamed node's own heading and any line naming its path legitimately change.
      expectNoUnexplainedLoss(original, out, [/^\[node /, /^\[connection /, /^\[editable /, /NodePath\(/]);
      expect(() => buildNodeTree(parseSceneFile(out))).not.toThrow();
    });

    it(`${name}: adding a node keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      if (tree.length === 0) return;
      insertNodeBlock(blocks, makeNodeBlock({ name: "McpProbe", type: "Node", parent: "." }));
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectNoUnexplainedLoss(original, out, []);
      expect(buildNodeTree(parseSceneFile(out)).some((n) => n.name === "McpProbe")).toBe(true);
    });

    it(`${name}: deleting a leaf keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      const leaf = [...tree].reverse().find((n) => n.parent !== null);
      if (!leaf) return;
      removeNodeAndDescendants(blocks, leaf.path);
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expect(buildNodeTree(parseSceneFile(out)).some((n) => n.path === leaf.path)).toBe(false);
    });

    it(`${name}: reparenting a leaf to the root keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      const leaf = [...tree].reverse().find((n) => n.parent !== null && n.parent !== ".");
      if (!leaf) return;
      reparentNode(blocks, leaf.path, ".");
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectNoUnexplainedLoss(original, out, [/^\[node /, /^\[connection /, /^\[editable /, /NodePath\(/]);
      expect(() => buildNodeTree(parseSceneFile(out))).not.toThrow();
    });
  }
});
```

- [ ] **Step 2: Run it and expect real failures**

Run: `npx vitest run tests/scene/mutate-gate.test.ts`

This gate is being introduced against code that has never faced it. **Failures here are findings, not test bugs.** If a fixture fails, determine which of these it is and report it before changing anything:

- a genuine defect in the parser or an edit function — fix the source, keep the assertion
- a mutation the gate applies that is not legal for that fixture (for example reparenting a node whose destination is inside its own subtree) — narrow the gate's *selection* of what to mutate, never its assertions
- an `allowedToVanish` pattern that is too narrow to express a legitimate change — widen that specific pattern with a comment saying why

Do NOT weaken `expectStableOutput`. That assertion is the entire point of the gate.

- [ ] **Step 3: Get it green, reporting every source fix**

Run: `npm test`
Expected: PASS. Report each source defect the gate exposed, with the fixture that revealed it.

- [ ] **Step 4: Commit**

```bash
git add tests/scene/mutate-gate.test.ts
git commit -m "test: add mutate-and-reparse gate over the whole corpus"
```

---

## Task 3: The ordered items model

**Files:**
- Modify: `src/scene/model.ts` (the model, parse, serialize, and entry helpers)
- Modify: `src/scene/edit.ts`, `src/scene/resources.ts`, `src/tools/project-config.ts`, `src/tools/resources.ts`, `src/tools/scene-create.ts`, `src/tools/node-properties.ts` (consumers)
- Test: `tests/scene/model.test.ts` and any test asserting on `entries`/`trailing`

**Interfaces:**
- Produces:
  - `type SceneItem = { kind: "entry"; key: string; sep: string; value: string } | { kind: "raw"; text: string }`
  - `interface SceneBlock { raw: string | null; type: string | null; attrs: Record<string, string>; items: SceneItem[]; lineEnding?: "\n" | "\r\n" }`
  - `function makeBlock(args: { type: string | null; attrs?: Record<string, string> }): SceneBlock`
  - `function entriesOf(block: SceneBlock): Array<{ key: string; sep: string; value: string }>` — a fresh array, in document order
  - `blockTail` and `ensureTrailingBlankLine` are DELETED; `ensureTrailingBlankLine`'s callers use a new `appendBlankLine(block)` that pushes a `raw` item only when the block does not already end with one
- Removed: `SceneBlock.entries`, `SceneBlock.trailing`, `SceneEntry.after`

The two-meaning `trailing` field and the per-entry `after` array collapse into one ordered sequence. `blockTail` and `ensureTrailingBlankLine` existed only to hide the split and disappear with it. Serialization becomes: heading, then each item in order.

- [ ] **Step 1: Write the failing tests**

Add to `tests/scene/model.test.ts`:

```ts
describe("ordered items model", () => {
  it("stores heading-adjacent raw lines and entries in one document-ordered sequence", () => {
    const text = `[node name="A" type="Node"]\n; leading note\nx = 1\n\ny = 2\n`;
    const [, block] = parseSceneFile(text);
    expect(block.items.map((i) => (i.kind === "entry" ? `entry:${i.key}` : `raw:${i.text}`))).toEqual([
      "raw:; leading note",
      "entry:x",
      "raw:",
      "entry:y",
    ]);
  });

  it("entriesOf returns entries in document order and excludes raw lines", () => {
    const [, block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n\ny = 2\n`);
    expect(entriesOf(block).map((e) => e.key)).toEqual(["x", "y"]);
  });

  it("entriesOf returns a fresh array that does not alias block state", () => {
    const [, block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n`);
    entriesOf(block).push({ key: "ghost", sep: " = ", value: "1" });
    expect(entriesOf(block).map((e) => e.key)).toEqual(["x"]);
  });

  it("appending an entry places it before a trailing blank line", () => {
    const text = `[node name="A" type="Node"]\nx = 1\n\n[node name="B" type="Node" parent="."]\n`;
    const blocks = parseSceneFile(text);
    setEntry(blocks[1], "y", "2");
    expect(serializeSceneFile(blocks)).toBe(
      `[node name="A" type="Node"]\nx = 1\ny = 2\n\n[node name="B" type="Node" parent="."]\n`
    );
  });

  it("appending an entry does not move a trailing comment", () => {
    const blocks = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n; note\n`);
    setEntry(blocks[1], "y", "2");
    expect(serializeSceneFile(blocks)).toBe(`[node name="A" type="Node"]\nx = 1\n; note\ny = 2\n`);
  });

  it("removeEntry drops the entry and keeps the raw lines that followed it", () => {
    const blocks = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n\ny = 2\n`);
    removeEntry(blocks[1], "x");
    expect(serializeSceneFile(blocks)).toBe(`[node name="A" type="Node"]\n\ny = 2\n`);
  });

  it("makeBlock produces a block that serializes to just its heading", () => {
    const block = makeBlock({ type: "ext_resource", attrs: { type: quote("Script"), path: quote("res://a.gd") } });
    expect(serializeSceneFile([block])).toBe('[ext_resource type="Script" path="res://a.gd"]');
  });
});
```

- [ ] **Step 2: Run and watch them fail**

Run: `npx vitest run tests/scene/model.test.ts`
Expected: FAIL — `items`, `entriesOf` and `makeBlock` do not exist.

- [ ] **Step 3: Implement the model change**

In `src/scene/model.ts`:
- Replace `SceneEntry`/`SceneBlock`'s `entries`, `trailing` and `after` with `items: SceneItem[]`.
- `parseSceneFile` pushes an `entry` item for a `key = value` line (continuing a multi-line value onto that same item's `value`) and a `raw` item for anything else, in the order encountered.
- `serializeSceneFile` emits the heading, then walks `items` in order: an entry renders `key + sep + value`, a raw item renders its text.
- `getEntry`/`setEntry`/`removeEntry` operate over `items`. `setEntry` appending must insert BEFORE any run of trailing whitespace-only raw items, and must not move comments — that behaviour is already specified by the tests above and must be preserved exactly.
- Add `entriesOf`, `makeBlock`, `appendBlankLine`. Delete `blockTail` and `ensureTrailingBlankLine`.

Then update the six consumers listed in Files to use `entriesOf(block)` instead of `block.entries`, `makeBlock(...)` instead of object literals, and `appendBlankLine(...)` instead of `ensureTrailingBlankLine(...)`.

- [ ] **Step 4: Run the full suite**

Run: `npm test`
Expected: PASS — including the byte-exact corpus AND the Task 2 mutate gate. The gate is the real check: it proves the refactor changed no observable behaviour across every fixture and every mutation.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "refactor(scene): one ordered items sequence replaces trailing and after"
```

---

## Done criteria

- `npm test` green: byte-exact corpus, mutate gate, and all prior tests.
- `tsc --noEmit` clean for both tsconfigs.
- `grep -rn "\.trailing\b\|\.entries\b\|blockTail\|ensureTrailingBlankLine" src/` returns nothing outside comments.
- The 27 tools behave identically: no tool file changes except swapping model accessors.
