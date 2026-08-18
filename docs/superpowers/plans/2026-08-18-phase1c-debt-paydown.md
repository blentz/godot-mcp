# Phase 1c — Debt Paydown

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close every debt recorded in the Phase 0+1 and Phase 1b decision records, so that nothing is carried forward except what a plan owns.

**Architecture:** No new capability. Four tasks: model/API hygiene, resolving the `setEntry` format conflation, tool honesty, and documentation plus test-coverage gaps. The 27 tools keep their behaviour except where a recorded debt says that behaviour is dishonest.

**Tech Stack:** TypeScript, Node ≥20, vitest.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`
**Debt sources:** `docs/superpowers/2026-08-17-phase0-1-decision-record.md`, `docs/superpowers/2026-08-17-phase1b-decision-record.md`

## Global Constraints

- Node ≥20. TypeScript strict. ESM with `.js` extensions on relative imports.
- **Byte-exact round-trip is a hard gate** (14-file corpus), and **the mutate gate must keep biting**: reintroducing either historical defect must still fail it. Neither gate may be weakened.
- `npm test` runs `tsc --noEmit` first, across `tsconfig.json` and `tsconfig.test.json`; both must be clean.
- Error codes are fixed at eleven: `NOT_MONO_BINARY`, `DISPLAY_REQUIRED`, `ASSEMBLY_NOT_BUILT`, `TIER_UNAVAILABLE`, `PATH_OUTSIDE_PROJECT`, `PROJECT_NOT_FOUND`, `NODE_NOT_FOUND`, `PARSE_FAILED`, `BUILD_FAILED`, `ALREADY_EXISTS`, `FILE_NOT_FOUND`. Do not add a twelfth.
- `src/scene/model.ts` stays pure.
- TDD: failing test first, captured failure output, then implement.

## Debts closed by this plan

Recorded, with the task that closes each. Items marked **decision** are not debts and are reclassified rather than fixed.

| Debt | Task |
|---|---|
| `entriesOf` return type omits the `kind` tag its objects carry | 1 |
| Aliasing contract asymmetric, only half-tested | 1 |
| `buildNodeTree` reads `block.attrs.instance` directly, not via `getAttr` | 1 |
| Unused `getAttr` import in `tests/scene/edit.test.ts` | 1 |
| No test for `descendantsOf(".")` or the prefix-sibling case | 1 |
| `setEntry` conflates `.tscn` and `project.godot` insertion rules | 2 |
| Gate's `expectedGaps` exception exists only to accommodate that conflation | 2 |
| `list_nodes` returns `[]` for a parent that does not exist | 3 |
| Removing a nonexistent setting/autoload reports `written: true` | 3 |
| `delete_node` leaves dangling `[connection]` blocks | 3 |
| No validation that the resolved binary is actually Godot | 3 |
| `classNameForPath` can emit an invalid C# identifier | 4 |
| Only 26 of ~108 tool schema fields carry `.describe()` | 4 |
| No test: `resolveBinaryPath` PATH-only fallback | 4 |
| No test: add first property / remove only property | 4 |
| No test: `project.godot` missing `config/name` or `run/main_scene` | 4 |
| **decision** — jail comparison is case-sensitive (fails closed) | — |
| **decision** — reparent's fidelity check is parser-based; rename's is textual | — |
| **decision** — absolute `NodePath("/root/…")` is not rewritten | — |
| **decision** — plan-prose test counts in spent plan documents | — |

---

## Task 1: Model and API hygiene

**Files:**
- Modify: `src/scene/model.ts`, `src/scene/tree.ts`
- Test: `tests/scene/model.test.ts`, `tests/scene/tree.test.ts`, `tests/scene/edit.test.ts`

**Interfaces:**
- Produces: `entriesOf(block: SceneBlock): EntryItem[]` — the declared type matches what is actually returned

- [ ] **Step 1: Write the failing tests**

```ts
// tests/scene/model.test.ts
it("entriesOf's declared type matches what it returns — items carry their kind tag", () => {
  const [block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n`);
  const [entry] = entriesOf(block);
  expect(entry.kind).toBe("entry");
  expect(JSON.parse(JSON.stringify(entry))).toEqual({ kind: "entry", key: "x", sep: " = ", value: "1" });
});

it("entriesOf returns live elements, which rewriteNodeReferences depends on", () => {
  const [block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n`);
  entriesOf(block)[0].value = "2";
  expect(getEntry(block, "x")).toBe("2");
});

it("entriesOf returns a fresh array, so pushing to it does not add an entry", () => {
  const [block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n`);
  entriesOf(block).push({ kind: "entry", key: "ghost", sep: " = ", value: "1" });
  expect(entriesOf(block).map((e) => e.key)).toEqual(["x"]);
});
```

```ts
// tests/scene/tree.test.ts
it("resolves an instance whose ExtResource id is quoted, via getAttr not raw attrs", () => {
  const blocks = parseSceneFile(
    `[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://a.tscn" id="1_a"]\n\n[node name="Root" type="Node2D"]\n\n[node name="Inst" parent="." instance=ExtResource("1_a")]\n`
  );
  const inst = buildNodeTree(blocks).find((n) => n.name === "Inst")!;
  expect(inst.instancePath).toBe("res://a.tscn");
  expect(inst.type).toBe(null);
});

it("descendantsOf('.') returns every non-root node", () => {
  const blocks = parseSceneFile(
    `[gd_scene format=3]\n\n[node name="R" type="Node2D"]\n\n[node name="A" type="Node2D" parent="."]\n\n[node name="B" type="Node2D" parent="A"]\n`
  );
  expect(descendantsOf(buildNodeTree(blocks), ".").map((n) => n.path)).toEqual(["A", "A/B"]);
});

it("descendantsOf does not match a sibling sharing a name prefix", () => {
  const blocks = parseSceneFile(
    `[gd_scene format=3]\n\n[node name="R" type="Node2D"]\n\n[node name="Wall" type="Node2D" parent="."]\n\n[node name="Walls" type="Node2D" parent="."]\n\n[node name="Brick" type="Node2D" parent="Walls"]\n`
  );
  expect(descendantsOf(buildNodeTree(blocks), "Wall")).toEqual([]);
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run tests/scene/model.test.ts tests/scene/tree.test.ts`
Expected: FAIL — `entry.kind` is not on the declared type, so `tsc` rejects it.

- [ ] **Step 3: Implement**

- Widen `entriesOf`'s declared return to the actual item type (`EntryItem[]`), exporting `EntryItem` if it is not already exported. Update its JSDoc so the aliasing contract is stated in both directions: the array is fresh, the elements are live.
- In `src/scene/tree.ts`, read the instance attribute through `getAttr` rather than `block.attrs.instance`, matching the rest of the file.
- Remove the unused `getAttr` import from `tests/scene/edit.test.ts`.

- [ ] **Step 4: Full suite**

Run: `npm test`
Expected: PASS, including the corpus and mutate gates.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "fix(scene): entriesOf type matches its return; read instance via getAttr"
```

---

## Task 2: Resolve the setEntry format conflation

**Files:**
- Modify: `src/scene/model.ts`, `src/tools/project-config.ts`, `tests/scene/mutate-gate.test.ts`
- Test: `tests/scene/model.test.ts`

**Interfaces:**
- Produces: `setEntry(block, key, value, opts?: { sep?: string; insert?: "before-trailing-blank" | "at-end" })`

`setEntry` currently decides where to insert a new entry by asking whether the block already has entries. That question is a proxy for "is this a `.tscn` node or a `project.godot` section", and the proxy is wrong in one direction: a `.tscn` node that happens to have no properties yet gets `project.godot` placement, so its first-ever property can end up touching the next heading with no blank line between blocks. That is the blemish the mutate gate exempts by name.

Make the policy explicit at the call site instead of inferred from block shape.

- [ ] **Step 1: Write the failing tests**

```ts
it("insert:'before-trailing-blank' keeps the block separator last, even on a block with no entries", () => {
  const text = `[node name="A" type="Node"]\n\n[node name="B" type="Node" parent="."]\n`;
  const blocks = parseSceneFile(text);
  setEntry(blocks[1], "x", "1", { insert: "before-trailing-blank" });
  expect(serializeSceneFile(blocks)).toBe(
    `[node name="A" type="Node"]\nx = 1\n\n[node name="B" type="Node" parent="."]\n`
  );
});

it("insert:'at-end' keeps a heading-to-first-key blank line, as project.godot requires", () => {
  const text = `[display]\n\n[input]\n`;
  const blocks = parseSceneFile(text);
  setEntry(blocks[0], "window/size/viewport_width", "640", { sep: "=", insert: "at-end" });
  expect(serializeSceneFile(blocks)).toBe(`[display]\n\nwindow/size/viewport_width=640\n[input]\n`);
});

it("defaults to before-trailing-blank when no policy is given", () => {
  const blocks = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n\n`);
  setEntry(blocks[0], "y", "2");
  expect(serializeSceneFile(blocks)).toBe(`[node name="A" type="Node"]\nx = 1\ny = 2\n\n`);
});
```

- [ ] **Step 2: Run and watch fail**

Run: `npx vitest run tests/scene/model.test.ts`
Expected: FAIL — `setEntry` takes a bare `sep` string, not an options object.

- [ ] **Step 3: Implement**

- Change `setEntry`'s fourth parameter to an options object. Keep backwards compatibility ONLY if it costs nothing; otherwise update all call sites, which is the honest move.
- Default `insert` to `"before-trailing-blank"` — correct for every `.tscn` caller, and the shape the rest of the codebase assumes.
- `src/tools/project-config.ts` passes `insert: "at-end"` at both of its `setEntry` call sites, alongside the separator it already passes.
- Delete the block-has-entries heuristic. Placement is now decided by the caller, never inferred.
- Update the pinned unit test that asserted the old heuristic (`"leaves block.trailing untouched when the block has no entries yet"` or its successor) so it asserts the project.godot policy explicitly rather than the shape-based proxy.

- [ ] **Step 4: Remove the gate's exception**

With the conflation gone, `expectBlockSeparationIntact`'s `expectedGaps` parameter has no legitimate user. Remove the parameter, its documentation, and the call site that supplies it. The gate must now assert block separation with no exemptions.

- [ ] **Step 5: Prove the gate got STRICTER, not weaker**

Run: `npm test` — expected PASS.
Then reintroduce the historical layout defect and confirm the gate still fails:
```bash
perl -0pi -e 's/insert === "before-trailing-blank"/false/' src/scene/model.ts   # or the equivalent for your implementation
npx vitest run tests/scene/mutate-gate.test.ts   # MUST fail
git checkout src/scene/model.ts
```
Report both outputs. If removing `expectedGaps` made any test fail, that is a real defect this task must fix, not an exemption to restore.

- [ ] **Step 6: Commit**

```bash
git add src tests
git commit -m "fix(scene): make entry insertion policy explicit, ending the tscn/project.godot conflation"
```

---

## Task 3: Tool honesty

**Files:**
- Modify: `src/tools/scene-read.ts`, `src/scene/io.ts`, `src/tools/project-config.ts`, `src/tools/scene-edit.ts`, `src/scene/edit.ts`, `src/core/capability.ts`
- Test: the matching files under `tests/tools/`

Four tools currently report something that is not true.

- [ ] **Step 1: Write the failing tests**

```ts
// list_nodes must distinguish "no children" from "no such node"
it("list_nodes raises NODE_NOT_FOUND for a parent that does not exist", async () => {
  await expect(listNodesUnder(root, "res://S.tscn", "Nope")).rejects.toMatchObject({ code: "NODE_NOT_FOUND" });
});
it("list_nodes returns an empty array for a real node with no children", async () => {
  expect(await listNodesUnder(root, "res://S.tscn", "Leaf")).toEqual([]);
});

// a write that changed nothing must say so
it("removing a setting that does not exist reports changed:false", async () => {
  const r = await setProjectSetting(root, "application/config/nope", null, false);
  expect(r.changed).toBe(false);
});
it("removing a setting that exists reports changed:true", async () => {
  const r = await setProjectSetting(root, "application/config/name", null, false);
  expect(r.changed).toBe(true);
});

// deleting a node must not leave connections pointing at it
it("delete_node removes [connection] blocks referencing the deleted subtree", () => {
  const blocks = parseSceneFile(SCENE_WITH_CONNECTION);
  const removed = removeNodeAndDescendants(blocks, "Btn");
  expect(serializeSceneFile(blocks)).not.toContain("[connection");
  expect(removed.connectionsRemoved).toBe(1);
});
it("delete_node reports NodePath values left dangling rather than editing them", () => {
  const blocks = parseSceneFile(SCENE_WITH_NODEPATH);
  const removed = removeNodeAndDescendants(blocks, "Btn");
  expect(removed.danglingNodePaths).toContain("Btn");
  expect(serializeSceneFile(blocks)).toContain('NodePath("Btn")');
});

// a binary that is not Godot must be reported as such
it("describeEnvironment reports version null when the binary is not Godot", async () => {
  const env = await describeEnvironment({ explicitBinary: "/bin/echo", explicitProject: root });
  expect(env.version).toBe(null);
});
```

- [ ] **Step 2: Run and watch fail**

Run: `npm test`
Expected: FAIL on each.

- [ ] **Step 3: Implement**

- `listNodesUnder` raises `NODE_NOT_FOUND` when the parent path resolves to no node. `"."` always exists. Update the `list_nodes` tool description to say so.
- `WriteResult` gains `changed: boolean` — true when the serialized text differs from what was on disk. `writeTextFile` computes it; every caller passes it through unchanged. Under `dry_run`, `changed` reflects whether a real write WOULD have changed the file.
- `removeNodeAndDescendants` returns `{ blocksRemoved, connectionsRemoved, danglingNodePaths }` instead of a bare count. It deletes `[connection]` blocks whose `from` or `to` names the removed subtree — matching what Godot's editor does — and it does NOT edit `NodePath` property values, because blanking a property is a data decision the tool has no basis to make. It reports those paths so the caller can act. `delete_node`'s result and description carry both facts.
- `describeEnvironment` validates that `--version` output looks like a Godot version (`N.N…` with a build channel such as `stable`/`beta`/`rc`/`dev`) before accepting it. Anything else yields `version: null`, which callers already treat as "unknown".

- [ ] **Step 4: Full suite**

Run: `npm test`
Expected: PASS. Both gates green.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "fix(tools): distinguish absent from empty, report unchanged writes, clean dangling connections"
```

---

## Task 4: Schema documentation and the remaining test gaps

**Files:**
- Modify: every file under `src/tools/` that registers a tool; `src/scripts/templates.ts`
- Test: `tests/scripts/templates.test.ts`, `tests/core/config.test.ts`, `tests/tools/node-properties.test.ts`, `tests/tools/projects.test.ts`, `tests/server.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// every schema field is documented — the schema IS the agent-facing documentation
it("every tool input field carries a description", async () => {
  const undocumented: string[] = [];
  for (const tool of await listToolsViaClient()) {
    for (const [field, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
      if (!(schema as { description?: string }).description) undocumented.push(`${tool.name}.${field}`);
    }
  }
  expect(undocumented).toEqual([]);
});

// classNameForPath must never emit an invalid C# identifier
it("refuses a file stem that cannot be a C# identifier", () => {
  expect(() => classNameForPath("res://nodes/3d_thing.cs")).toThrow(/identifier/i);
  expect(() => classNameForPath("res://nodes/.cs")).toThrow(/identifier/i);
});
it("accepts a stem that is already a valid identifier", () => {
  expect(classNameForPath("res://nodes/FireGridNode.cs")).toBe("FireGridNode");
});

// resolveBinaryPath's last resort
it("falls back to PATH when no explicit, env, or vendored binary exists", () => {
  expect(resolveBinaryPath({ env: { PATH: binDir }, projectRoot: null })).toBe(path.join(binDir, "godot"));
});

// node property edge cases
it("adds a property to a node that has none", async () => { /* assert exact serialized text */ });
it("removes the only property a node has", async () => { /* assert exact serialized text */ });

// a project.godot missing the keys describeProject reads
it("reports null name and mainScene for a project.godot lacking them", async () => {
  expect(await describeProject(bareRoot)).toMatchObject({ name: null, mainScene: null });
});
```

- [ ] **Step 2: Run and watch fail**

Run: `npm test`
Expected: FAIL — the description test names roughly 80 undocumented fields.

- [ ] **Step 3: Implement**

- Add `.describe()` to every tool input field. A description says what the field means and gives an example where the format is not obvious — `scene` takes `"res://scenes/Floor.tscn"`, `value` takes a raw Godot literal. Do not write filler such as "the scene".
- `classNameForPath` throws `PARSE_FAILED` naming the file and explaining that `class_name` must be passed explicitly, when the derived name would not be a valid C# identifier.
- Fill the remaining test gaps listed above.

- [ ] **Step 4: Full suite**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "docs(tools): describe every schema field; refuse invalid C# identifiers"
```

---

## Done criteria

- `npm test` green; `tsc --noEmit` clean for both tsconfigs.
- Both gates still bite: reintroducing the heading-corruption defect and the layout defect each fails the mutate gate.
- `expectedGaps` no longer exists in the mutate gate.
- Every row in the debt table above is either closed by a task or marked **decision**.
- The decision records are updated to show each debt closed, and Phase 1c leaves no new standing items.

---

## Task 5: set_input_action — closing the last carried scope

**Added 2026-08-18, after a probe overturned the assumption that deferred it.**

Phase 0+1 deferred `set_input_action` "until Godot's InputEvent serialization has been probed rather than
guessed", recording the format as `Object(InputEventKey,"resource_local_to_scene":false,…,"keycode":65,…)`.
That was a guess and it was wrong. The real Godot 4.7 serialization, read from a real `project.godot`, is a
nested dictionary:

```
move_up={
"deadzone": 0.5,
"events": [{
"class": "InputEventKey",
"physical_keycode": 87,
"resource_local_to_scene": false
}]
}
```

Note the exact layout: the value opens on the assignment line, each nested brace opens at end-of-line, and
continuation lines are NOT indented. Godot's own `ConfigFile` writer produces this shape, so a generator
must reproduce it exactly or every subsequent Godot save will rewrite it and produce noisy diffs.

**Files:**
- Modify: `src/tools/project-config.ts`
- Test: `tests/tools/project-config.test.ts`

**Interfaces:**
- Produces: `setInputAction(projectRoot, name, action: InputActionSpec | null, dryRun): Promise<WriteResult>`
- `interface InputActionSpec { deadzone?: number; events: InputEventSpec[] }`
- `type InputEventSpec = { class: "InputEventKey"; physical_keycode: number }`
- Tool: `set_input_action`, and `remove_input_action` if that falls out naturally rather than being forced

**Scope, deliberately narrow.** Support `InputEventKey` by `physical_keycode`, plus `deadzone`, defaulting
to `0.5` as Godot does. Any other event class — `InputEventJoypadButton`, `InputEventMouseButton`,
`InputEventJoypadMotion` — is REFUSED with `PARSE_FAILED` naming the class and saying it is not yet
supported. Reading those actions must keep working; only writing them is refused. Guessing at a class whose
field set has not been observed is exactly what deferred this tool in the first place.

- [ ] **Step 1: Write the failing tests**

Cover: creating a new action in a project that has an `[input]` section; creating one in a project that has
none; replacing an existing action; removing an action by passing null; refusing an unsupported event class;
`dry_run` writing nothing; and — the important one — that a written action round-trips byte-identically
through `parseSceneFile`/`serializeSceneFile`, and that `list_input_actions` reads back what was written.

Assert the exact emitted text for at least one action, matching the layout above character for character.

- [ ] **Step 2: Run and watch fail**

Run: `npx vitest run tests/tools/project-config.test.ts`

- [ ] **Step 3: Implement**

Generate the value text exactly as Godot writes it. Use the existing `setEntry` with the project.godot
insertion policy already established in Task 2 — do not add a second placement path.

- [ ] **Step 4: Verify against the real corpus fixture**

`tests/fixtures/scenes/project.godot.txt` contains real input actions. Assert that parsing it and
re-serializing after writing a NEW action leaves the pre-existing actions byte-identical.

- [ ] **Step 5: Full suite and commit**

Run: `npm test`; both gates green and unmodified.

```bash
git add src tests
git commit -m "feat(project): set_input_action, on the real serialization rather than a guess"
```
