# Phase 1c — Execution Decision Record

Rulings made while paying down every recorded debt. Preserved for the same reason as its
predecessors: these decisions are not recoverable from the code they produced.

## Ledger

Workspace: directly on `main`, carried forward from prior phases.
Start commit: d09ff45. Baseline: 364 tests, 0 tsc errors, 14-file corpus byte-exact,
mutate gate proven to catch both historical defects.

## Pre-flight scan

| Producer | Consumer | Finding |
|---|---|---|
| T1 entriesOf type | T2 setEntry rework | Clean — T1 only widens a declared type; T2 changes a parameter shape. Disjoint. |
| T2 setEntry options | T3 tools | project-config is the only caller passing a separator today; T3 touches different files. Sequential is enough. |
| T2 removes expectedGaps | mutate gate | The gate's exemption exists ONLY for the conflation T2 removes. If T2 lands and the gate then fails, that is a genuine defect, not a reason to restore the exemption. Stated in the dispatch. |
| T3 WriteResult.changed | every write caller | Additive field; existing callers ignore it. The risk is dry_run semantics — spec'd explicitly as "would a real write have changed the file". |
| T4 describe sweep | T3 tool descriptions | T3 also edits two tool descriptions (list_nodes, delete_node). T4 runs last so it sweeps the final text. |

Per-task self-agreement: each task's tests match the behaviour its implementation section specifies. T3's
delete_node test expects a returned object where the current code returns a bare number — an intentional
signature change, called out in the task.

### Rulings at pre-flight

Ruling A: `delete_node` will REMOVE dangling `[connection]` blocks but only REPORT dangling NodePath
values, not edit them. Godot's editor removes connections to a deleted node, so removing them matches the
tool the user actually compares us to; but blanking a NodePath property is a data decision with no obviously
correct answer, and silently rewriting user data to avoid a warning is the wrong trade.
— Cost if wrong: a caller must handle reported dangling paths itself rather than having them cleaned.

Ruling B: four recorded items are reclassified as deliberate decisions, not debts, and are removed from the
carry-forward list rather than fixed: the case-sensitive jail comparison (fails closed), reparent's
parser-based fidelity check (second-order now that reparent reaches every fixture and asserts its outcome),
absolute NodePath rewriting (unknowable statically — already an explicit prior ruling), and test-count prose
in spent plan documents (historical artifacts).
— Cost if wrong: a future reader must re-derive why these were left; the decision records state the reason.

## Progress

Task 1: complete (commit 07c58d8, 370 tests, 0 tsc). Controller verified: both gate files show an empty
diff, `entriesOf` declares `EntryItem[]` matching its implementation, `tree.ts` reads the instance attr via
`getAttr`, and the aliasing contract is now stated in both directions in JSDoc. Closes 5 recorded debts:
entriesOf type, aliasing under-testing, attrs.instance bypass, unused import, descendantsOf test gaps.
Task 2: complete (commit 4be12a1, 373 tests, 0 tsc). `expectedGaps` deleted from the mutate gate entirely.
Controller verified all four insertion cases end-to-end: a .tscn node with ZERO properties gaining its first
property now KEEPS the blank line before the next heading — the blemish itself is gone; a .tscn node with a
property behaves unchanged; a project.godot empty section keeps its heading-to-first-key blank; and a second
key in a populated section lands before the separator. Gate confirmed still biting after the exemption was
removed: reintroducing the layout defect fails 13 of 67, restored 67/67.
Ruling — CORRECTING MY OWN DIAGNOSIS: I called this a ".tscn/project.godot conflation" and told the
implementer to pass `insert: "at-end"` unconditionally in project-config. That instruction was wrong and it
broke a regression test. The shape check was never purely a bad proxy for format: for project.godot the rule
genuinely IS shape-dependent — an EMPTY section wants "at-end" so its heading blank survives, a POPULATED
one wants "before-trailing-blank" so the separator survives. Only .tscn is unconditionally
"before-trailing-blank". The implementer diagnosed this and introduced a named
`projectGodotInsertPolicy(block)` helper in project-config.ts rather than following my instruction into a
bug. That is the correct shape: the shared primitive now takes an unambiguous caller-chosen policy, and the
format-specific rule lives in the format-specific module where it is a real rule rather than a hidden
inference.
— What the debt actually was, restated: not "a shape check exists" but "a format-specific rule was buried in
a format-agnostic primitive, where it silently applied to the wrong format." That is now fixed.
— Cost if wrong: project-config carries one small policy helper; the .tscn path has no shape dependence at all.
Implementer also caught that `git checkout src/scene/model.ts` — which my acceptance steps specified — would
have wiped its own uncommitted work, and reverted by hand instead. My instruction was unsafe as written.
Task 3: complete (commit 35c9b04, 380 tests, 0 tsc, both gates green and unmodified). Controller verified
all four end-to-end: `list_nodes` raises NODE_NOT_FOUND for a missing parent while still returning [] for a
real childless node, so the two facts are now distinguishable; `changed` is false when a removal removed
nothing and true when it did; `delete_node` returns
{blocksRemoved:1, connectionsRemoved:1, danglingNodePaths:["Btn"]} with the [connection] gone and the
NodePath left intact as Ruling A specified; and a non-Godot binary yields version null instead of a
fabricated version string. Closes 4 recorded debts.
Task 4: complete (commit e78d113, 388 tests, 0 tsc, both gates green and unmodified). 80 undocumented
fields at start; controller verified 27 tools / 106 fields / 0 undocumented via a real MCP client, with
descriptions carrying concrete examples rather than restating field names. `classNameForPath` refuses
`3d_thing.cs` with PARSE_FAILED and still accepts valid stems. Closes the last 6 recorded debts.

## Phase 1c closed — zero debts carried forward
All 16 recorded debts closed; 4 items reclassified as deliberate decisions (Ruling B) and removed from the
carry-forward list with their reasons stated. No new standing items were created by this phase.
Final: 388 tests, 0 tsc errors across both tsconfigs, 14-file corpus byte-exact, mutate gate with no
exemptions still catching both historical defects.
Note on subagent behaviour, recorded because it is unusual: Task 4's implementer reported that it
disregarded several instructions arriving mid-task in system-reminder blocks, judging them possible
injection. Those were in fact legitimate session-level hooks in this environment, not injections, and the
task was completed correctly with standard tools either way. No action needed; noted so a future reader is
not alarmed by the same report.
