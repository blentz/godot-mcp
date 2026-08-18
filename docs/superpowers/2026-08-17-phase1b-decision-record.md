# Phase 1b — Execution Decision Record

Rulings made while executing `docs/superpowers/plans/2026-08-17-phase1b-items-model-and-mutate-gate.md`.
Preserved for the same reason as Phase 0+1's: these decisions are not recoverable from the code.

## Ledger

Spec: docs/superpowers/specs/2026-08-17-godot-mcp-design.md
Prior decisions: docs/superpowers/2026-08-17-phase0-1-decision-record.md
Workspace: user chose to work directly on `main` (carried forward from Phase 0+1).
Start commit: 3462460. Baseline: 288 tests, 0 tsc errors, 12-file corpus byte-exact.

## Pre-flight scan

Three tasks, strictly sequential — each depends on the previous.

| Producer | Consumer | Produces → consumes | Finding |
|---|---|---|---|
| T1 fixtures | T2 gate | 2 new .tscn fixtures carrying groups/binds/editable/connection/multi-line | Clean. T2 iterates the corpus directory, so it picks them up automatically. |
| T1 | T2 | corpus floor raised 11 → 14 | Clean, but note T2's own floor assertion says `>= 13` (it counts only `.tscn`, and the corpus includes `project.godot.txt` and `tiles.tres`). Verified consistent: 12 existing files include 10 `.tscn`; +2 new = 12 `.tscn`, and 14 files total. **T2's `>= 13` is therefore WRONG — it would fail.** See ruling below. |
| T2 gate | T3 refactor | a gate that proves behaviour is unchanged across every fixture × every mutation | Clean, and this is the whole reason for the ordering. |
| T3 model | 6 consumer modules | `items`, `entriesOf`, `makeBlock`, `appendBlankLine` replace `entries`, `trailing`, `blockTail`, `ensureTrailingBlankLine` | Clean. Consumer surface verified by grep before planning: `.trailing` appears nowhere outside model.ts; `.entries` is read (never mutated) in 6 places; 6 object-literal construction sites. |

### Per-task self-agreement

| Task | Finding |
|---|---|
| T1 | Fixtures are hand-written to carry specific constructs rather than copied, so they cannot drift with someone's project. Agrees with itself. |
| T2 | Assertions agree with the helpers they use. The `>= 13` floor is the one internal error — see ruling. |
| T3 | Test expectations agree with the specified serialization order (heading, then items in order). The append-before-trailing-blank and comment-does-not-move behaviours are pinned by tests carried over from Phase 0+1's two layout fix rounds, so the refactor cannot silently undo them. |

### Rulings at pre-flight

Ruling A: Task 2's corpus-floor assertion `expect(sceneFiles.length).toBeGreaterThanOrEqual(13)` counts only `.tscn` files, of which there will be 12 (10 existing + 2 new), not 13. Left as-is in the plan and corrected in the dispatch instead: the implementer is told the intended floor is 12 `.tscn` files and to assert that.
— Why: the plan is committed and the brief is generated from it; correcting in the dispatch is cheaper than a doc churn cycle, and the ledger records the discrepancy.
— Cost if wrong: an off-by-one in a floor assertion, caught immediately by a red test.

Ruling B: Task 2's gate is being introduced against code that has never faced it, so failures are expected and are findings rather than test bugs. The dispatch forbids weakening `expectStableOutput` and permits narrowing only the gate's SELECTION of what to mutate, never its assertions.
— Why: this is precisely the gate that would have caught all three Phase 0+1 write-path defects; a gate that gets relaxed on first contact is worthless.
— Cost if wrong: extra fix rounds in Task 2 before it goes green.

## Progress

Task 1: complete (commit 622df17, corpus 12 → 14 files, floor raised to 14, 0 tsc errors). Both new
fixtures round-trip byte-exactly on first contact — no hidden parser defect behind the old corpus gap.
Controller verified independently: `groups=` in Constructs.tscn, `binds` + `[editable]` + `[connection]` in
Wiring.tscn, multi-line values in Constructs.tscn, and all 14 fixtures byte-exact via a direct parse/
serialize loop rather than trusting the suite. Reviewed by controller inspection rather than a review agent:
the deliverable is two data files and a numeric floor, fully verified above, so a review seat would add
nothing a grep did not already establish.
Task 2: implemented (commit b2f35db, 351 tests, 0 tsc). Implementer reported 5 initial failures, all traced
to a stale-path bug in the gate's own rename loop, and 0 source defects.
Task 2: **controller mutation-tested the gate and it was VACUOUS.** "The gate had a bug, not the code" is
the shape of a rationalization, so rather than accept it I reintroduced the actual Phase 0+1 Critical into
model.ts — made `setAttr` null `raw` so headings regenerate from the lossy attrs parse, the exact bug that
truncated `groups=["ui", "hud"]` and deleted connection `binds`. The gate passed 61/61 against it.
Ruling: this is MY design flaw, not the implementer's. I wrote `allowedToVanish` to blanket-permit
`/^\[node /` and `/^\[connection /` lines during rename, on the reasoning that a heading legitimately
changes when a node is renamed. That makes a CORRUPTED heading indistinguishable from a correctly renamed
one — and corrupted output still round-trips, since a mangled heading is still a line the parser echoes
verbatim, so `expectStableOutput` cannot see it either. The gate proved output was STABLE but never that it
was FAITHFUL. Those are different properties and only the second was the point.
— Fix dispatched: compare headings attribute-by-attribute via the parser's own `attrs`, asserting the key
set is identical and every value byte-identical except an explicit changeable list (name, parent, from, to,
path). Plus a direct regression pinning the literal groups/binds strings.
— Acceptance criterion is now empirical, not argumentative: the implementer must reintroduce the defect,
show the gate RED, restore, and show the suite green. A gate that cannot be shown to bite is not a gate.
— Cost if wrong: a stricter comparison may flag legitimate reparent block movement; the dispatch asks for
an explicitly-chosen pairing strategy and for what it would miss to be stated.
Note for the phase-2 record: the ONLY reason this was caught is that I tested the test. Both the implementer
and I had reported Task 2 as a success on the strength of a green suite.
Task 2: fix round 1 (commit 72228e2, 352 tests). Implementer added attribute-level preservation checks and a
pinned regression, and reported honestly that the GENERIC check did not trip on my reproduction — only the
pinned one did. That honesty was correct and led to the real finding.
Task 2: controller re-probed properly. My first reproduction was weaker than the historical defect: nulling
`raw` alone no longer loses attribute values, because `parseAttrs` now tokenises bracketed values correctly.
Reproducing the ORIGINAL faithfully — lossy `ATTR` regex in `parseAttrs` AND raw-nulling in `setAttr` — the
gate DID fail, 1 of 62, via the pinned regression.
Ruling: the generic check's silence is structural, not a bug. It compares before/after by parsing BOTH with
the same parser, so when the PARSER is what loses information, both sides lose it identically and the
comparison passes. A parser-based assertion is blind to parser-level loss. This matters acutely right now
because Task 3 refactors the parser's core data model — the gate would be weakest exactly where the next
task is riskiest.
— Round 2 dispatched: add a parser-INDEPENDENT textual heading check for the rename test (redact the
changeable attribute tokens from both lines by string replace, assert byte-identical remainder). Reparent
keeps the attribute-based check because blocks move and positional pairing does not hold; the implementer is
required to state that limitation in a code comment rather than fake a stronger-looking check.
— Acceptance is again empirical: reproduce BOTH halves of the original defect and show the new textual check
failing, not merely the pinned regression.
— Cost if wrong: one more round on a test file before the refactor it exists to protect.
Also corrected: my first probe script silently failed (a Python escaping error) and I nearly read the
resulting "62 passed" as evidence. It was a run against unmodified code. Re-ran with a working patch.
Task 2: fix round 2 (commit 0fc7363, 352 tests, 0 tsc). Parser-independent textual heading check added for
rename; reparent keeps the attribute-based check with its parser-blindness documented in-line rather than
disguised. Implementer reported the textual check caught the defect on a REAL corpus fixture (Wiring.tscn,
dropped `binds=`) after the parser-based check had passed on that same fixture under the same defect —
demonstrating the blindness directly instead of by argument.
Task 2: controller re-verified independently and got a STRONGER result than reported: reproducing both
halves of the original defect fails 4 of 62, including the generic corpus check on three real fixtures
(Constructs.tscn, Floor.tscn, Wiring.tscn), not merely the pinned regression. Restored: 352/352 green.
Task 2: complete (commits 3462460..0fc7363, 2 fix rounds, gate empirically proven to bite)
Standing limitation, recorded not hidden: reparent's fidelity check remains parser-blind, because block
motion defeats positional pairing and no honest textual counterpart exists yet. Revisit after Task 3.
**CORRECTION — that standing limitation named the wrong hole.** The close-out reviewer showed reparent's
real problem is not parser-blindness at all: it is SKIPPED on 7 of 12 fixtures, including both fixtures Task
1 added, and it asserts no semantic outcome (only that `buildNodeTree` does not throw — which, per a Phase
0+1 ruling, does not validate parents, so an orphan passes). I recorded a subtle second-order limit while a
first-order one sat next to it.

Task 3: complete (commit 0a38066, 359 tests, 0 tsc). Controller verified: `entriesOf`/`makeBlock`/
`appendBlankLine` exported, no live `.trailing`/`blockTail`/`ensureTrailingBlankLine` in src, both pinned
behaviours pass end-to-end, and the gate still bites after the parser was refactored beneath it.
Implementer corrected two off-by-one indices in my brief's test snippets (`blocks[1]` where `blocks[0]` was
right, since `parseSceneFile` drops an empty preamble) — consistent with a Phase 0+1 pinned invariant, so my
error, confirmed by the close-out review.

## Close-out review (opus) — refactor faithful, gate NOT
The reviewer differential-fuzzed 4000 generated files plus 11 adversarial shapes through both the old and
new model implementations: zero divergences, every round-trip byte-exact. The `trailing` scar is genuinely
gone rather than renamed. No Critical in the refactor.
**But it found the gate still misses defect #3 of its own motivating table**, and I confirmed it directly:
disabling `setEntry`'s insertion scan reintroduces the append-after-separator defect, and the gate passes
62/62 while 8 Phase 0+1 pinned unit tests fail. So the refactor WAS protected — by the old pinned tests,
not by the gate built to protect it.
Ruling: fix rather than ship. The user asked for a mutate gate; a gate that misses one of the three defects
it was justified by is not the thing asked for. Round 3 dispatched: a textual layout assertion (every
heading after the first must be preceded by a blank line) which is the check that closes this gap; loud
failure when a fixture is silently unexercised; nested children in Constructs/Wiring so reparent reaches
them; semantic outcome assertions for rename and reparent; and correction of a doc comment whose stated
justification is checkable and false.
— Why not defer: this is the deliverable, not a nicety. Deferring would ship a gate whose headline claim is
untrue and which I would have described to the user as protection.
— Cost if wrong: one more round on a test file and two fixtures; `src/` untouched.
Note: my own probe misfired twice this phase — a Python escaping error, then a regex pattern miss — each
time producing a green run I could have mistaken for evidence. Both caught only because I checked whether
the patch actually applied. Verification needs its own verification.
Task 2: fix round 3 (commit 281cd61, 364 tests, 0 tsc). Controller verified BOTH acceptance criteria
independently: reintroducing defect #3 (disabling setEntry's insertion scan) now fails 13 of 67 inside the
new `expectBlockSeparationIntact` — it was 0 of 62 before; and the round-2 heading defect still fails 4 of
67, so nothing regressed. Restored: 364/364 green.
Verified the remaining items by inspection rather than another review seat: mutation counts now assert
`applied > 0` so no fixture is silently unexercised, with non-.tscn fixtures given an explicit named
expectation instead of a bare skip; `Constructs.tscn` gained `Label parent="Grid"` and `Wiring.tscn` gained
`Nozzle parent="Can"` (the node owning the binds connection) so reparent reaches both; rename and reparent
now assert the node is reachable at its new path; the false doc comment is gone.
Scrutinised the `expectedGaps` escape hatch, since an exception inside a gate can swallow the defect it is
meant to exclude. It is narrow and honest: callers must name the exact heading text being exempted, the list
is computed from the PRE-mutation tree so the mutation's own output cannot widen it, and the documentation
states plainly that the exempted case is real and is being accepted because a prior phase pinned the
opposite behaviour for project.godot. The implementer chose to scope around a pinned src invariant rather
than change `src/` to suit its test — the right call.
Task 2: complete (3 fix rounds; gate now empirically catches all three defects from its motivating table)

## Phase 1b closed
Tasks 1-3 complete. 364 tests, 0 tsc errors across both tsconfigs, 14-file corpus byte-exact, 12 .tscn
fixtures mutated through 5 mutation kinds with per-fixture mutation counts asserted non-zero.
The `trailing`/`after` split is gone — replaced by one ordered `items` sequence, verified faithful by the
close-out reviewer's differential fuzz of 4000 generated files plus 11 adversarial shapes against the old
implementation, with zero divergences.
Standing items for the next phase, none of them hidden:
- `entriesOf`'s declared return type omits the `kind: "entry"` tag the objects actually carry. Harmless
  today because all seven consumers project explicit fields; a future JSON.stringify would leak it.
- The aliasing contract is asymmetric and only half-tested: the returned ARRAY is fresh, the ELEMENTS are
  live, and `rewriteNodeReferences` depends on the elements not being fresh. Documented in JSDoc only.
- The Phase 0+1 blemish survives deliberately: `setEntry` skips its separator scan when a block has zero
  entries, so a property-less node gaining its first property can end up touching the next heading. Pinned
  by a test, exempted by name in the gate, and the residue of the .tscn/project.godot format conflation.
- Reparent's fidelity check is still parser-based where rename's is textual; block motion defeats
  positional pairing. Now a genuinely second-order concern, since reparent reaches every fixture and
  asserts its semantic outcome.
- Phase 0+1 RESIDUAL 1 and 2 are both resolved and can come off the list.

---

## Status: all standing items resolved (2026-08-18)

The four standing items above were closed by Phase 1c. Specifically: `entriesOf` now declares `EntryItem[]`
and its aliasing contract is stated in both directions and pinned by tests; the `setEntry` blemish is gone,
with insertion policy chosen explicitly by the caller and the mutate gate's `expectedGaps` exemption deleted
outright; and reparent's parser-based check is reclassified as a deliberate decision rather than a debt.

Nothing in this record is outstanding.
