# Phase 3 decision record — C# intelligence

**Scope:** two tools that ask Godot itself what a script and a type expose, rather
than parsing C#: `csharp_script_info` and `validate_node_property`.

**Final state:** 112 commits, 43 tools, 638 tests passing against the real .NET
Godot binary (0 skipped, 0 failed), 609 passing with 29 skipped when no toolchain
is configured. Both tsconfigs clean. Error codes still exactly eleven. Both
Phase 0-1b gate files byte-unmodified.

## What was measured before anything was built

Four capability-matrix rows, all probed against the real binary:

- **P23** — introspection with a built assembly returns base type, properties with
  Variant type and PropertyHint ints, signals, method count. The first entry is a
  category header naming the class itself.
- **P24** — with no built assembly, `load()` on a `.cs` SUCCEEDS and returns an
  empty base type with empty everything, and nothing throws or logs. "Unbuilt
  assembly" and "script with genuinely zero exports" are indistinguishable at face
  value. This single fact shaped the entire phase.
- **P25** — `ClassDB.class_has_property()` does not exist in 4.7; the working call
  is `class_get_property_list(cls, no_inheritance)`.
- **P26** — Godot loads the **Debug** C# assembly. A Release-only build produces a
  valid dll that Godot cannot load, reporting the P24 signature.

## Defects found, and by what

Nine defects reached a verdict this phase. **Not one was found by reading a diff.**

| Found by | Defect |
|---|---|
| Probe, before dispatch | Task 2's helper matched the type-0 category header by name, so `validate_node_property(node, "FloorController")` answered yes |
| Probe, before dispatch | Near-name suggestions used substring matching, measurably false for `positon`/`position` in both directions — the plan's own test asserted a suggestion the helper could never emit |
| Implementer, running the helper | `var cls := node.get_class()` fails type inference from an untyped Variant |
| Task 1 review, running Godot | Zero helper output reported as "load() returned null", a cause never established |
| Task 2 review, running Godot | **Critical:** ClassDB group headers (`Transform`, `Visibility`, …) answered `exists: true` — ten fake properties |
| Task 2 review, running Godot | `type == 0` also discarded `loose_var`, a real untyped property (usage 135168) |
| Task 2 review, running Godot | A newline in `property` forged marker lines the parser trusted |
| Final review, running Godot | **Critical:** `validate_node_property` reported a real `[Export] float Speed` as absent when the assembly was unbuilt |
| Final re-review, running Godot | The duplicate-marker guard covered scalar markers only; list markers forged cleanly |

## The lesson this phase paid for three times

**Fixing a site instead of a class.** It happened three times in one phase:

1. The `type == 0` filter was one defect living in two helpers. Caught because the
   review checked both.
2. The marker-injection defence was applied to `validate_node_property` and not to
   `csharp_script_info`, which then forged cleanly (`baseType: "FAKEBASE"`).
3. The duplicate-marker guard covered scalar markers and not list markers.

The project had already paid for this pattern three times before Phase 3
(discard-findings-on-timeout, fixed separately in three functions). Every fix
dispatch now asks explicitly whether a second site of the same class exists.

## The controller's own misses, recorded because they were instructive

- **The Critical was my omission.** Task 2's brief never mentioned P24 handling,
  and neither did the review prompt I wrote for it — I listed "the distinctions
  this tool exists to preserve" and left out the one the phase is named after. A
  per-task reviewer cannot catch a requirement that was never stated. Only the
  whole-branch review could, and did. Per-task reviews are not a substitute for a
  final pass over the phase as a whole.
- **I asserted a defect I had not verified.** I told an implementer a Release-built
  project was "built and perfectly loadable" and that rejecting it was a bug. It
  was not: Godot cannot load a Release-only build. I had checked that the dll
  existed on disk, not that Godot could load it. Recorded as P26 and corrected in
  the ledger rather than quietly amended.
- **A probe that diverges from the artifact it validates tests nothing.** My
  property_check probe silently used `var cls: String = ...` where the plan said
  `var cls := ...`, which is exactly why probing did not catch the inference bug an
  implementer hit immediately.

## Accepted, not debts

- The header-filter logic is duplicated across the two helper GDScripts.
  Consolidating was judged premature by the final review and I agree: two short
  filters that have not drifted are cheaper than a shared abstraction across
  process boundaries.
- An unrelated engine error during a run sets `ok: false` even when the answer
  payload is correct and complete. This is fail-safe and matches `validate.ts`.
  Now documented in both tool descriptions rather than changed.
- `_declared_script_path` does not see scripts on instanced or inherited
  sub-scenes. `parseBothStreams` catches those cases, so no confident wrong answer
  is produced.

## Status

Nothing in this record is outstanding. No debts carried into Phase 4.
