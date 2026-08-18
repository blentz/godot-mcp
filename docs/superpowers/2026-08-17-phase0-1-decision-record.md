# Phase 0+1 — Execution Decision Record

Every ruling made while executing
`docs/superpowers/plans/2026-08-17-phase0-1-foundation-and-file-layer.md`, preserved because these
decisions are not reconstructible from the code they produced. Verbatim from the execution ledger.

## Ledger

Spec: docs/superpowers/specs/2026-08-17-godot-mcp-design.md (read, reachable)
Workspace consent: user chose to work **directly on main** (no worktree, no feature branch).
Start commit: bccfcc5 (chore: ignore build output and SDD scratch workspace)
Note: no TodoWrite tool available in this session — this ledger is the sole progress record.

## Pre-flight scan

### Cross-task rows (tasks sharing a file or an interface)

| Producer | Consumer | Produces → consumes | Finding |
|---|---|---|---|
| T1 `src/server.ts` | T5, T9–T18 all modify it | `createServer()` + registration list | Clean. Each later task appends one import + one call. T19 correctly does **not** touch it (its tool registers inside T18's `node-move.ts`). |
| T2 `core/errors.ts` | T3, T5, T8–T19 | `GodotMcpError`, `toErrorPayload`, 9 codes | Clean. |
| T3 `core/paths.ts` | T8, T13, T14, T16 | `resolveInProject`, `toResPath` | Clean. |
| T4 `core/config.ts` | T5, T9 (`shared.ts`), T17 | `findProjectRoot`, `resolveBinaryPath`, `parseVersionString` | Clean. |
| T6 `scene/model.ts` | T7, T8, T10, T12, T13, T15, T16, T17, T18 | block model + `getAttr`/`setAttr`/`getEntry`/`setEntry`/`removeEntry`/`quote`/`unquote` | Clean. |
| T7 `scene/tree.ts` | T9, T10, T11, T13, T18, T19 | `buildNodeTree`, `findNode`, `childrenOf`, `descendantsOf`, `joinNodePath`, `resolveExtResource` | Clean. |
| T8 `scene/io.ts` | T9–T16 | `readSceneFile`, `writeSceneFile`, `writeTextFile`, `WriteResult` | Clean. Single choke point for `dry_run`, as the constraint requires. |
| T9 `tools/shared.ts` | T10–T18 | `requireProjectRoot`, `ok`, `fail` | Clean. |
| T9 `tools/scene-read.ts` | T14 | `readSceneSummary` | Clean; T14 runs after T9. |
| T10 `scene/edit.ts` | T18 appends, T19 appends | `makeNodeBlock`, `insertNodeBlock`, `removeNodeAndDescendants`; T18 adds `rewriteNodeReferences`/`renameNode`/`matchesPath`; T19 adds `reparentNode` | **Was a defect** — T19 originally re-imported `descendantsOf` already imported by T10 (duplicate identifier, would not compile). Fixed in the plan before execution; T19 now states it needs no new imports. |
| T12 `scene-create.ts` | — | uses T10's `makeNodeBlock` then `delete attrs.parent` | Clean, but order-dependent: relies on T10 inserting attrs as name → type → parent. Verified consistent with T10's own test expectations. |
| T13 `resource-refs.ts` | — | uses T10's `makeNodeBlock({name, parent})` then sets `attrs.instance` | Clean. Yields `[node name= parent= instance=]`, matching the shape T7's tests parse. |
| T15 `project-config.ts` | T17 | `getProjectSettings` | Clean; T17 runs after T15. |
| T18 `tools/node-move.ts` | T19 modifies | `registerNodeMoveTools` | Clean. T19 adds a second `registerTool` call inside the existing function. |

### Per-task self-agreement rows

| Task | Tests vs code it specifies | Finding |
|---|---|---|
| T1 | Test asserts `_registeredTools` contains `godot_status`; code registers it | Agrees, but reaches into an SDK private field — see Ruling 2. |
| T2 | 3 tests vs `toErrorPayload` branches | Agrees. See Ruling 1 on the catch-all code. |
| T3 | 8 tests incl. prefix-sibling case vs `isInside` | Agrees. |
| T4 | 10 tests vs discovery order | Agrees. |
| T5 | 9 tests, all pure helpers; `describeEnvironment` (spawns a process) untested | Agrees; intentional — the only Tier B surface in the plan. |
| T6 | Unit tests + corpus vs parser/serializer | Agrees. Corpus ≥11 required; pyro3 supplies 10 `.tscn` + 1 `.tres` + `project.godot` = 12. |
| T7 | 10 tests vs tree derivation | Agrees. |
| T8 | 9 tests vs io + diff | Agrees. |
| T9 | 5 tests on `readSceneSummary`/`listNodesUnder` | Agrees. |
| T10 | 9 tests on pure `edit.ts`; handler validation untested | See Ruling 3. |
| T11 | 7 tests vs exported functions | Agrees. |
| T12 | 7 tests; exact byte-for-byte template asserted | Agrees; verified the expected string against the serializer's line-join semantics. |
| T13 | 10 tests on `resources.ts`; the three tool handlers untested | See Ruling 3. |
| T14 | 18 tests across templates + script io | Agrees. |
| T15 | 10 tests vs settings/autoload/input | Agrees. `set_input_action` deliberately absent, with rationale in the plan. |
| T16 | 8 tests vs create/read | Agrees. |
| T17 | 4 tests vs discovery + counting | Agrees. |
| T18 | 11 tests vs reference rewriting | Agrees. Note `renameNode` must rewrite references **before** changing `name`; the plan states this. |
| T19 | 10 tests vs reparent incl. 4 rejection cases | Agrees. |

### Rulings made at pre-flight

Ruling 1: Keep the nine error codes fixed by Global Constraints; `PARSE_FAILED` stays the catch-all for
unexpected throwables even where it reads oddly (a filesystem error surfacing as `PARSE_FAILED`).
— Why: adding a tenth code would contradict a Global Constraint mid-run, and the constraint is the spec's.
— Cost if wrong: unexpected internal failures carry a slightly misleading code; a later phase adds `INTERNAL`.

Ruling 2: T1's test may assert registration by whatever means the installed SDK actually exposes; if
`_registeredTools` is not the real internal shape, the implementer substitutes an equivalent assertion that
the server registers `godot_status`. Likewise, implementers may adapt `registerTool` call shape to the SDK
version actually installed.
— Why: the plan pins an SDK API from memory; the requirement is the tool's name and behaviour, not the call form.
— Cost if wrong: a smoke test asserts something marginally different from intended; no production impact.

Ruling 3: Accept that tool-handler validation branches (name collisions, NODE_NOT_FOUND guards in T10 and
T13) ship without direct unit tests, since the plan's architecture puts logic in pure modules and keeps
handlers thin. Not restructuring 19 tasks mid-run.
— Why: the untested code is short and uniform; the final whole-branch review is the right place to triage
whether it needs coverage before merge.
— Cost if wrong: some validation paths reach merge untested and need a follow-up test task.

## Progress

Task 1: implemented (base bccfcc5, head 8dd90bd, 1 commit, 1/1 test passing) — SDK API matched the plan
exactly, so Ruling 2's adaptation licence went unused.
Task 1: review — spec ✅, quality approved with 1 Important + 1 Minor.
Task 1: Ruling: the Important finding ("TDD red step not evidenced — single commit contains test plus
implementation, report shows only the passing run") is real but not retroactively fixable, and a fix round
cannot manufacture a red step that was not captured. The code is verifiably correct and matches the brief
verbatim. Remedy is forward-looking instead: from Task 2 onward every implementer dispatch requires the
failing-run output pasted into the report as evidence of the red step, and the task reviewer checks for it.
— Why: the finding is about process evidence, not defect; routing it forward fixes 18 tasks instead of
re-litigating one.
— Cost if wrong: Task 1's ~40 lines of scaffold were written test-after rather than test-first; the
behaviour is covered by a passing test either way.
Task 1: minor (deferred): tests/server.test.ts reads the SDK-private `_registeredTools`; brief-mandated,
fragile across SDK upgrades. Final review to triage.
Task 1: complete (commits bccfcc5..8dd90bd, review clean after rulings)
Task 2: implemented (base 8dd90bd, head 8b921c6, 1 commit, 3/3 tests passing) — implementer reports the
red step was captured this time.
Task 2: review — spec ✅, quality approved, zero findings. Red-step terminal output confirmed genuine.
Task 2: complete (commits 8dd90bd..8b921c6, review clean)
Task 3: implemented (base 8b921c6, head 7d3d8fe, 1 commit, 12/12 suite passing) — rejects the prefix-sibling
case via path.relative rather than string matching. Adversarial security review dispatched (sonnet, not the
cheap tier, because this is the jail every write passes through).
Task 3: review — spec ✅, quality approved. No in-scope input escapes the jail; mid-string `..`, trailing
separators, and the root itself all handled. Red-step output confirmed genuine.
Task 3: Ruling: the reviewer's Important observation — `resolveInProject` is pure string arithmetic, so a
symlink INSIDE the project pointing outside it passes the jail and escapes on disk when followed — is real,
is out of scope for Task 3's string-only interface, and is load-bearing: Task 8 is the first task that
actually touches the filesystem. Closing it there rather than deferring. Task 8's dispatch and its reviewer's
constraints both carry an added requirement: before writing, resolve the real path of the target's existing
parent directory and fail with `PATH_OUTSIDE_PROJECT` if it lands outside the root.
— Why: the plan's Global Constraints mandate a jail; a jail with a known bypass is defective, and the fix is
small and belongs exactly where the first write happens.
— Cost if wrong: Task 8 carries an extra fs call per write and a little complexity the plan text did not
specify; if the symlink case never arises the cost is one realpath call per write.
Task 3: minor (deferred): `resolveInProject(root, "")` returns the project directory itself rather than
erroring — a caller passing an empty path gets a valid-looking directory back. Final review to triage.
Task 3: minor (deferred): jail comparison is case-sensitive, so on a case-insensitive filesystem a
case-variant root would be misjudged (fails closed — a false rejection, not an escape).
Task 3: complete (commits 8b921c6..7d3d8fe, review clean, 1 ruling + 2 deferred minors)
Task 4: implemented (base 7d3d8fe, head fc373f2, 1 commit, 21/21 suite passing). Note for review: the plan's
step text predicts "10 tests" but the brief's test code contains 9 cases; asked the reviewer to report both
counts without assuming either is authoritative.
Task 4: review — spec ✅. 1 Important (plan-mandated), 2 Minor. Red-step output confirmed genuine. Reviewer
also confirmed no infinite-loop or symlink-cycle risk in either walk (depth hard-bounded at 3; dirname walk
provably terminates).
Task 4: Ruling: the Important finding — `fs.readdirSync` inside `findVendoredBinary`'s `walk` is unguarded,
so an unreadable directory under `vendor/` (EACCES) throws uncaught and aborts discovery — is inherited
verbatim from the plan's own code, but it is a plan defect rather than a deliberate choice: the sibling
helper `isExecutableFile` in the same file already swallows stat errors. Fixing it, against the plan text.
— Why: the spec forbids silent degradation and requires actionable failure; aborting all discovery because
one vendor subdirectory is unreadable is neither, and the plan contradicts itself on the same page.
— Cost if wrong: three lines of try/catch and one extra test; if no unreadable directory ever appears under
vendor/, the guard never fires.
Task 4: minor (deferred): the plan's Step 4 prose predicts "10 tests" where its own test code defines 9.
Plan-text defect only; implementation and test code agree at 9.
Task 4: minor (deferred): no test covers `resolveBinaryPath`'s final PATH-only fallback branch (explicit,
env, and vendored all absent). Brief coverage gap, not an implementer omission.
Task 4: fix round 1/5 (1 addressed, 0 open — readdirSync guard added with a regression test; commits
fc373f2..e2a7ae4). Re-review verdicted ADDRESSED but could not determine whether the test was vacuous.
Task 4: controller verified directly rather than spending a round: session uid is 1000 (non-root) and
`readdirSync` on a `chmod 000` directory does throw EACCES here, so the new test genuinely fails against the
unguarded code. Not a vacuous pass.
Task 4: complete (commits 7d3d8fe..e2a7ae4, review clean after 1 fix round, 2 deferred minors)
Task 5: implemented (base e2a7ae4, head abdc780, 1 commit, 31/31 suite passing incl. Task 1's server test
after the stub replacement).
Task 5: review — spec ✅, quality approved, 2 Minor (non-blocking). Stub registration confirmed genuinely
removed, not shadowed. Subprocess has a 20s timeout; hang/non-zero/spawn-failure all map to `version: null`,
which the reviewer judged an honest distinguishable result rather than silent degradation.
Task 5: minor (deferred): a binary exiting 0 with empty stdout yields `version: ""` rather than null — a
partial result distinguishable only by an application-level check, not by the type. Suggested guard:
`stdout.trim() || null`. Final review to triage.
Task 5: minor (deferred): no validation that the resolved binary is actually Godot (pointing at /bin/ls
would report garbage as a version). No error code covers this; flagged as a known gap.
Task 5: complete (commits e2a7ae4..abdc780, review clean, 2 deferred minors) — **Phase 0 done**.
Task 6: implemented (base abdc780, head 4cc0697, 1 commit, 55/55 suite passing, **12/12 corpus files
byte-identical**, `tsc --noEmit` clean). Corpus: 10 .tscn + tiles.tres + project.godot.txt.
Task 6: implementer found a defect in the PLAN's own reference parser: it emitted a spurious empty preamble
block for files starting directly with a heading, shifting blocks[0] off the real header. My probe parser
had filtered that; I dropped the filter when writing the plan, reasoning it was equivalent for round-trip.
It is equivalent for round-trip but not for the documented interface. Implementer restored the filter.
Task 6: CARRY INTO TASK 15 — `findOrCreateSection(blocks, null)` returns blocks[0] as the preamble for
top-level keys. That holds because a real project.godot begins with `config_version=N`, making its preamble
non-empty and therefore retained. The Task 6 reviewer is being asked to confirm non-empty preambles survive
the filter; if it reports otherwise, Task 15 must not assume blocks[0].
Task 6: review — spec ❌, 2 Critical + 1 Important, ALL inherited from the plan's own reference code. The
reviewer executed the parser against the real fixtures instead of reading it, which is why it found defects
the corpus test structurally could not. Preamble-filter deviation assessed and confirmed correct/minimal.
Task 6: Ruling (Critical 1): the `KV` regex requires `\s=\s`, so `project.godot`'s no-space `key=value`
lines are never parsed — every setting falls into `trailing` as opaque text and `getEntry` returns
undefined. Bytes still round-trip, which is precisely why the hard gate missed it. Fixing: parse both forms
and store the literal separator per entry (`SceneEntry.sep`) so byte-exactness survives.
— Why: Tasks 15 and 17 read and write project settings through this module; without it they cannot be built.
— Cost if wrong: one extra field on every entry.
Task 6: Ruling (Critical 2): `serializeSceneFile` emits all entries then all trailing lines, so a blank line
or comment BETWEEN two entries is hoisted to the end of the block — a hard-gate round-trip violation, missed
only because no corpus file has that shape. Fixing by interleaving: `SceneEntry.after` holds the raw lines
following each entry, and `trailing` narrows to mean lines between the heading and the first entry.
— Why: the byte-exact gate is the plan's central constraint; a known counterexample cannot ship.
— Cost if wrong: `trailing` changes meaning, so Tasks 10/12/13/15/16 must use the new `blockTail` /
`ensureTrailingBlankLine` helpers instead of poking `trailing` directly. **Plan amendment required before
Task 10 is dispatched.**
Task 6: Ruling (Important 3): CRLF files collapse into one untyped block because `HEADING` is anchored
`\]$`. Fixing for uniformly-LF and uniformly-CRLF files (detect, strip, re-emit); mixed-ending files keep
byte-exactness with possibly degraded structure. Deliberately scoped — Godot itself writes LF.
— Cost if wrong: mixed-ending files parse structurally worse than they could; bytes still exact.
Task 6: fix round 1/5 (commits 4cc0697..f1bfd75; 63/63 suite, 12/12 corpus still byte-identical, tsc clean).
Implementer self-flagged two things beyond the ruling: `removeEntry` now reattaches a removed entry's
`after` lines to the new tail (otherwise removing an entry silently deletes the raw lines that followed it),
and the detected line ending is carried on a non-enumerable Symbol property of the returned array. Scoped
re-review dispatched to verdict the three findings and to judge whether the Symbol side channel is a latent
trap for the 13 downstream tasks that construct, splice, and copy block arrays.
Task 6: re-review round 1 — all 3 findings ADDRESSED. `removeEntry` reattachment assessed on the merits and
judged correct and necessary (after the model change, an entry's `after` is the only place those raw lines
live, so not reattaching would newly drop bytes). Adversarial round-trip re-checked against the new data
model across 5 constructed inputs — all byte-identical. One NEW Important finding in the fix diff.
Task 6: Ruling: the Symbol-on-array line-ending channel is a real latent trap, not a style question.
`filter()` and spread build a new array through the iterator protocol, which copies no own properties, so
the ending is lost silently and a CRLF scene gets every line ending rewritten on the next serialize — no
error, and no test can catch it because the corpus is all LF. Moving the ending onto the block objects
(optional `lineEnding` field, set on every parsed block, resolved by `find`), which survive filter and
spread by reference. Symbol mechanism deleted outright rather than kept alongside.
— Why: the alternative fix (changing `parseSceneFile`'s return shape) would ripple through Task 8's io layer
and every task above it; a per-block optional field needs nothing from downstream constructors.
— Cost if wrong: one optional field on the interface, and the ending is still lost in the degenerate case
where a caller discards every originally-parsed block.
Task 6: fix round 2/5 (1 addressed, 0 open — lineEnding moved onto SceneBlock, Symbol deleted; commits
f1bfd75..31cc0da; 67/67 suite, 12/12 corpus). Re-review confirmed 3 of the 4 new tests genuinely fail
against the old implementation (verified against the captured before-fix run); the 4th is a labelled
sanity check. Controller separately grep-verified no Symbol/getLineEnding references remain.
Task 6: complete (commits abdc780..31cc0da, review clean after 2 fix rounds, 3 rulings)
PLAN AMENDED (commit follows Task 7): Task 6's corrected data model invalidated how Tasks 10, 12, 13, 15
and 16 construct blocks — they were written against `trailing` meaning "lines after the last entry", which
now means "lines before the first entry". Amended all five to build with `trailing: []`, add entries via
`setEntry`, then call `ensureTrailingBlankLine`; Task 15 additionally no longer assumes blocks[0] is the
preamble. Briefs 10/12/13/15/16 regenerated from the amended plan.
Task 7: implemented (base 31cc0da, head 5d15e37, 1 commit, 78/78 suite passing). Review dispatched with an
adversarial path-arithmetic brief (prefix-sibling paths, descendantsOf("."), orphans, duplicate names).
Task 7: review — spec ✅, quality approved, no blocking defects. Path arithmetic verified correct on the two
cases that would matter most: `descendantsOf(".")` returns every non-root node (prefix `""`), and the
trailing-slash prefix correctly stops `descendantsOf("Wall")` from swallowing `Walls/Brick`.
Task 7: Ruling: duplicate sibling names make `findNode` silently return the first match, which the reviewer
correctly identified as the nearest thing here to a wrong-node-edit risk. Accepting in scope rather than
adding validation. Godot's editor auto-renames duplicate siblings so a valid .tscn cannot contain them, and
on our side both write paths that could introduce one already refuse: Task 10's `add_node` rejects an
existing path and Task 18's `rename_node` rejects a sibling clash. The invariant is maintained at both ends.
— Cost if wrong: in a hand-edited or third-party-generated scene containing duplicates, the second node is
invisible to `findNode` and edits land on the first.
Task 7: Ruling: `buildNodeTree` does not validate that a node's `parent` names an existing node, so a
malformed scene yields an orphan with a plausible path. Accepting: such a scene is already corrupt and Godot
itself would refuse it, and our tools fail closed with NODE_NOT_FOUND when the parent path cannot be found.
— Cost if wrong: an edit against an already-corrupt scene could target an orphan rather than erroring.
Task 7: minor (deferred): `buildNodeTree` reads `block.attrs.instance` directly instead of via `getAttr`;
equivalent here because `unquote` is a no-op on unquoted values, but inconsistent with the rest of the file.
Task 7: minor (deferred): no test covers `descendantsOf(".")` or the prefix-sibling case, both of which the
reviewer verified correct by inspection. Brief gap, not an implementer shortcut.
Task 7: complete (commits 31cc0da..5d15e37, review clean, 2 rulings + 2 deferred minors)
Task 8: implemented (base 5d15e37, head 3a32956, 2 commits, 92/92 suite passing, tsc clean). Includes the
symlink defence-in-depth required by the Task 3 ruling; `fs.symlinkSync` works in this sandbox so all five
required symlink tests are real, not stubbed. Review dispatched, told to treat the added requirement as
in-scope and to check specifically whether the guard catches a FINAL component that is itself a symlink
(a parent-only check would let res://evil.tscn point at /etc/passwd).
Task 8: review — spec ✅, 1 Critical + 1 Important + 1 Minor. The final-component-symlink case I asked about
was handled correctly, but the reviewer found a different bypass and PROVED it with a standalone Node repro
rather than asserting it.
Task 8: Ruling (Critical): `nearestExistingAncestor` probes with `fs.stat`, which follows symlinks and
reports ENOENT identically for "nothing here" and "symlink whose target does not exist yet". So a DANGLING
symlink pointing outside the project is climbed straight past, the check passes, and `writeFile` then
follows that link and creates the file outside. Existence-based probing structurally cannot see this; `lstat`
can. Replacing the ancestor walk with component-wise link resolution (`lstat` + `readlink`, depth-capped
against cycles) that does not require the leaf to exist.
— Why: this is exactly the escape the Task 3 ruling created this guard to prevent; shipping it would have
left the jail defeated by a one-line symlink while looking fully defended, with five passing tests.
— Cost if wrong: a recursive resolver replacing a loop, plus a depth cap.
Task 8: Ruling (Important): the TOCTOU window between check and write is accepted, not fixed. Closing it
needs open-with-O_NOFOLLOW plus fstat; exploiting it requires an attacker with concurrent write access to
the project who could cause equivalent damage directly. Required to be documented in a code comment so the
next reader knows it was considered rather than missed.
— Cost if wrong: a narrow race remains exploitable only by an attacker who already has project write access.
Task 8: fix round 1/5 (commits 3a32956..b4d0fbc; 98/98 suite, tsc clean). lstat-based `resolveLinks` with a
depth-40 cycle guard; res:// path added to the message; TOCTOU documented in a code comment.
Task 8: controller verified the fix independently rather than trusting the agent's own tests — built the
module and ran the attack end-to-end (dangling symlink from inside the project to a non-existent outside
target). Result: refused with PATH_OUTSIDE_PROJECT, and no file created at the outside location. Scoped
re-review dispatched and told to take that headline case as empirically closed, spending its effort on
relative-target links, chains crossing back out, `..` after a symlink component, and the cycle cap instead.
Task 8: re-review — all 3 findings ADDRESSED, no new breakage. Relative targets resolve against the link's
own directory rather than process cwd; chains and embedded `..` handled; depth cap is per-call and a cycle
throws deterministically instead of overflowing; several non-existent trailing components still resolve, so
creating a new file in a new nested directory is unaffected. Reviewer traced the dangling-symlink test
against the OLD implementation and confirmed it would have failed there — a genuine discriminator.
Task 8: complete (commits 5d15e37..b4d0fbc, review clean after 1 fix round, 2 rulings)
Task 9: implemented (base b4d0fbc, head b97078c, 1 commit, 103/103 suite passing). First user-facing tools;
establishes the handler pattern later tools copy. Controller-requested deviation: brief's `listNodesUnder`
parsed the file twice, implementer refactored to one parse behind the same signature.
Task 9: review — spec ✅, quality approved, zero findings. No exception escapes a handler unstructured;
unresolvable ExtResource ids yield null rather than crashing; single-parse refactor verified behaviour-neutral.
Task 9: minor (deferred): `list_nodes` on a parent that does not exist returns an empty list rather than
NODE_NOT_FOUND. Reviewer judged it sensible and the brief specifies no error, but "no children" and "no such
node" are different facts and the empty list conflates them. Final review to triage.
Task 9: complete (commits b4d0fbc..b97078c, review clean, 1 deferred minor)
Task 10: implemented (base b97078c, head 6b24f60, 1 commit, 113/113 suite passing, corpus still green).
First mutating task, and the first run against an amended brief. Implementer changed one assertion the
amended brief specified (`entry.after` expected `[]`, changed to `[""]`), reporting it matches how
`ensureTrailingBlankLine` actually behaves. Sent to review for adjudication WITHOUT steering — the reviewer
was told to assume neither the brief nor the implementer is right, and to treat a test bent around a real
bug as Critical. My own reading is that the amended brief contradicted itself: its other assertion requires
`serializeSceneFile` to emit `…\nenergy = 0.5\n`, which is only reachable when `after` is `[""]`. Recording
that here so the ruling is checkable against the reviewer's independent finding rather than anchoring it.
Task 10: review — spec ✅, quality approved, 1 Minor. Adjudication landed exactly where my pre-recorded
reading did, derived independently: `blockTail` returns the last entry's `after` when entries exist, so
`ensureTrailingBlankLine` necessarily makes it `[""]`, and that is the only way the brief's own
serialization assertion can pass. The implementer aligned a stale assertion with the data model rather than
papering over a bug. Not Critical. My amended brief was the thing at fault.
Task 10: reviewer also confirmed the two invariants that matter for file integrity: `insertNodeBlock` always
places a new node after every existing node block, so parent-before-child holds in all reachable cases; and
`removeNodeAndDescendants` splices a descending-sorted index set, so no index is invalidated mid-removal and
no orphaned grandchild survives.
Task 10: minor (deferred): deleting a node leaves dangling `[connection]` blocks and `NodePath("…")` values
pointing at it. Reviewer confirmed the scene still parses and loads — Godot resolves those lazily — but a
stale connection logs a runtime error on instantiation and a stale NodePath resolves to null. Out of scope
per the brief. Task 18 builds `rewriteNodeReferences`, which a follow-up could reuse to clean these up.
Task 10: minor (deferred): `tests/scene/edit.test.ts` imports `getAttr` unused; inherited from the brief's
own scaffold, harmless because tsconfig scopes type-checking to `src/`.
Task 10: complete (commits b97078c..6b24f60, review clean, 2 deferred minors)
Task 11: implemented (base 6b24f60, head 76849d1, 1 commit, 120/120 suite passing, corpus green). Review
dispatched, asked specifically whether updating a property preserves that entry's separator and `after`
lines — losing either would break byte-exactness for project.godot-style files or files with trailing
comments — and whether internal fields leak into tool output.
Task 11: review — spec ✅, quality approved. No `sep`/`after` leak into tool output; `setEntry` preserves
both on update; `NODE_NOT_FOUND` is raised inside the locator before any mutation, so a failed lookup cannot
leave a half-edited file.
Task 11: minor (deferred): no test covers "add a property to a node that has none" or "remove the only
property". The reviewer inferred these work from the corpus test, but the corpus does not exercise either —
that inference is looser than it looks. Final review to triage.
Task 11: complete (commits 6b24f60..76849d1, review clean, 1 deferred minor)
Task 12: implemented (base 76849d1, head e0985c3, 1 commit, 127/127 suite passing, corpus green). Review
asked to verify the emitted scene is one Godot will actually open — specifically that the root node ends up
with NO `parent` attribute, since the brief builds it with `parent: "."` and then deletes it.
Task 12: review — spec ✅, quality approved. Root node confirmed emitted with no `parent`; overwrite refusal
precedes every write including under dry_run; `saveSceneAs` passes the block array through unrebuilt, so the
per-block `lineEnding` survives and the copy is byte-identical.
Task 12: minor (deferred): both tools report an existing-file refusal as `PATH_OUTSIDE_PROJECT`, which is
semantically wrong even though the message says "already exists". Defensible only because the nine-code set
has nothing meaning "already exists". Final review to triage whether the fixed code set should grow.
Task 12: complete (commits 76849d1..e0985c3, review clean, 1 deferred minor)
Task 13: implemented (base e0985c3, head befb729, 1 commit, 136/136 suite passing, corpus green). uid
sidecar policy held — no fabricated uid:// anywhere. Implementer also surfaced a defect wider than its task.
**CROSS-TASK CRITICAL — the build has been broken since Task 9.** Task 13's implementer noticed `tsc --noEmit`
failing and correctly identified it as pre-existing rather than its own. I verified directly: 11 errors at
HEAD across node-properties, resource-refs, scene-create, scene-edit and scene-read. `npm run build` fails,
so `dist/server.js` is never produced and the server cannot run at all. Root cause: `shared.ts` declares its
own `CallToolResult` without the `[x: string]: unknown` index signature the SDK's `registerTool` requires;
every tool task since Task 9 copied the pattern.
Ruling: fix at the source in `shared.ts` (prefer importing the SDK's own type so the local declaration
cannot drift again), NOT by patching five call sites and not with `any` or ts-expect-error. Additionally add
a `typecheck` script and make `npm test` run `tsc --noEmit` before vitest, so this regresses loudly instead
of silently. Dispatched as its own fix agent rather than folded into a task.
— Why it went unseen for five tasks: vitest does not type-check, the suite was green throughout, and my
dispatches demanded test evidence but never build evidence. That is my process gap, not an implementer's.
— Cost if wrong: a one-line interface change plus a test-script change; the alternative is shipping a
server that cannot be built.
Ruling: every remaining dispatch (Tasks 14-19) must require `npx tsc --noEmit` output as mandatory report
evidence alongside the test runs, and reviewers must check for it.
BUILD FIX: commit 587574b. Re-exported the SDK's own `CallToolResult` from `shared.ts` rather than adding an
index signature to the local shadow, so the declaration cannot drift from the SDK again. Added a `typecheck`
script and changed `test` to `tsc --noEmit && vitest run`; the agent verified the gate fails loudly (exit 2)
on an injected type error. Controller verified independently: 0 tsc errors, `npm run build` succeeds,
`dist/server.js` produced, gate present in package.json, only 2 files touched, working tree clean.
Task 13: minor (deferred): `requireFile` reports a missing script/scene/texture as `PROJECT_NOT_FOUND`.
Plan-mandated and unavoidable under the fixed nine codes, but the code says the project is missing when the
project is fine and one asset is not. Same family as Task 12's overwrite-refusal code. Final review should
consider these two together when deciding whether the nine-code set needs a tenth.
Task 13: minor (deferred): the plan's prose says "10 new tests" where its own test code defines 9 — the same
plan-text defect already recorded for Task 4.
Task 13: review — spec ✅, quality approved, 1 Important + 1 Minor. Reviewer verified by code reading that
the UID policy holds (no synthesis anywhere), idempotency survives across separate invocations because each
call re-reads from disk, id generation cannot collide by construction, `load_steps` correctly skips the
increment on reuse, and `instance_scene`'s heading matches Godot's real format.
Task 13: Ruling: the Important finding — `resource-refs.ts`'s three tools are covered by NO test, only the
helper module is — gets fixed rather than deferred, which partially REVERSES my pre-flight Ruling 3. That
ruling accepted untested validation *branches* inside otherwise-tested handlers; three entire tools with
zero coverage is a different thing. The `instance_scene` heading in particular was confirmed only by
inspection, and a wrong heading writes a scene Godot cannot resolve.
— Why: the cost is one test file; the alternative is trusting a code reading for the most corruption-prone
output this task produces.
— Cost if wrong: some duplicated fixture setup between test files.
Task 13: also folding in three invariants the reviewer confirmed by reading but nothing asserts —
`load_steps` unchanged on reuse, and insertion into scenes with no ext_resources / no nodes.
Task 13: fix round 1/5 (1 addressed, 0 open — commits befb729..1c11ff7; 153 tests, 0 tsc errors). To make
the tools testable the implementer extracted them into exported functions; re-review confirmed the refactor
is behaviour-preserving — same validation order, same codes, nothing moved outside the try/catch. All six
negative tests snapshot the file and assert byte-identity after rejection; all three dry_run tests do the
same. The `load_steps`-on-reuse invariant would genuinely fail without the early return.
Task 13: complete (commits e0985c3..1c11ff7, review clean after 1 fix round, 1 ruling + 2 deferred minors)
Task 14: implemented (base 1c11ff7, head a41da53, 1 commit, 173/173 suite passing, 0 tsc errors — first task
under the new mandatory build-evidence rule). Review told to judge the generated C#/GDScript as code a Godot
developer will compile, not as strings matching assertions: `partial` present on every C# path, `double
delta` vs GDScript's `float`, `InputEvent @event` keyword escape, tabs in GDScript, and whether
`classNameForPath` can ever emit an invalid C# identifier.
Task 14: review — spec ✅, quality approved. Generated code verified as compilable C#/GDScript, not just as
matching strings: `partial` on every C# path including with a namespace, `double delta`, `InputEvent @event`
escaped, file-scoped namespace syntax, tabs and `-> void` in GDScript, and a well-formed class body when no
lifecycle methods are selected.
Task 14: minor (deferred): `classNameForPath` has no edge-case tests for a stem with a leading digit or an
empty stem, either of which would emit an invalid C# identifier. Reviewer judged both unrealistic for Godot
file naming. Final review to triage.
Task 14: complete (commits 1c11ff7..a41da53, review clean, 1 deferred minor)
Task 15: implemented (base a41da53, head 0d8e25c, 1 commit, 183/183 suite passing, corpus green, 0 tsc
errors). Controller verified end-to-end before review: top-level and sectioned settings both read correctly,
and after a write the file keeps Godot's no-space separator (`config/name="Renamed"`, no drift to
`config/name = "Renamed"`). This is the task that vindicates the Task 6 separator fix — without it, not one
project setting would have been readable.
Task 15: review — spec ✅, 1 Important + 1 Minor. Confirmed correct: first-slash key split (so
`application/config/name` splits into section `application` + key `config/name`), the preamble guard's
fresh-block insertion at position 0, new-section blank lines matching Godot's layout, autoload `*` singleton
round-trip, and dry_run across all three mutating paths.
Task 15: Ruling: the Important finding is real and I missed it myself. Creating a BRAND-NEW section writes
scene-style ` = ` into project.godot instead of Godot's `=`, because `setEntry` falls back to `" = "` when a
block has zero entries — exactly the new-section case. Every brief test adds to a section that already has
entries, the corpus never creates a section, and my own end-to-end check only exercised an existing section,
so three independent checks all missed it for the same reason. Fixing in project-config only, as
`block.entries[0]?.sep ?? "="`, which keeps a section's existing style and defaults new ones to Godot's.
— Why not change `setEntry`'s default: scene files legitimately want `" = "`; the format difference belongs
at the project.godot call site, not in the shared primitive.
— Cost if wrong: two call sites pass an explicit separator; scene writing is provably unaffected by test 4.
Task 15: minor (deferred): removing a nonexistent setting or autoload no-ops and still reports
`written: true`, so a caller cannot tell "removed" from "never existed". Reviewer judged idempotent-delete
defensible and the nine-code set has no natural "not found" for a settings key; requiring a doc note in the
tool descriptions instead of a behaviour change.
Task 15: fix round 1/5 (commits 0d8e25c..6ffe00e; 187/187, corpus green, 0 tsc errors). Controller verified
end-to-end: new sections and new autoloads now emit `key=value`, and an existing section keeps its own style.
**CROSS-TASK IMPORTANT — found by controller verification, not by any review.** Re-running the end-to-end
check surfaced a second defect in the same output: when `setEntry` APPENDS an entry, the new entry lands
AFTER the blank line separating that block from the next, consuming the separator so the following heading
has none. Confirmed in both project.godot and scene files. Root cause is the interleaved model — the
separator blank lives in the LAST entry's `after`, and append goes after that entry.
Ruling: fix centrally in `setEntry`'s append path in `src/scene/model.ts` — move trailing WHITESPACE-ONLY
lines from the block's tail onto the newly appended entry, so they stay last. Comments must NOT move: a
trailing comment plausibly describes the entry above it, and relocating comments silently would be a worse
bug than the one being fixed. Dispatched as a standalone cross-cutting fix, like the build fix.
— Affects `update_node_property`, `add_node` with properties, `set_project_setting`, `add_autoload`,
`create_resource`. Tasks 11 and 15 already shipped with it and passed review.
— Not corruption: Godot's parser is line-based and still loads these files. But output stops matching how
Godot writes them, diffs get noisy, and it compounds with every edit.
— Cost if wrong: append-path change in one function; the corpus is unaffected since it never mutates.
Note: three reviews passed over this. It was only visible by running the tools and LOOKING at the bytes.
APPEND-LAYOUT FIX round 1: commit b1aeb9e (194 tests, 0 tsc). Verified end-to-end — `modulate` now lands
directly after `z_index = 1` with the blank line preserved before the next `[node ...]`. The one changed
pre-existing test legitimately encoded the buggy layout; the new assertion matches correct semantics.
Ruling: **my fix instruction was wrong on one point and introduced a regression**, caught by my own
verification. I told the agent to move whitespace out of `block.trailing` for entry-less blocks too. That is
wrong, because the two formats mean different things by that blank: in a scene it is a separator before the
next block, but in project.godot Godot writes a blank between a section heading and its first key. The fix
therefore made new sections emit `[display]\nkey=value` where Godot writes `[display]\n\nkey=value`.
Correction dispatched as round 2: restrict the move to blocks that ALREADY have entries (last entry's
`after` only); leave `trailing` untouched.
— Accepted cosmetic imperfection, stated explicitly rather than papered over: a scene node with ZERO
properties that gains its first one keeps its blank between heading and property instead of before the next
node. The file still parses and loads. Encoding a per-format distinction inside a shared primitive would be
worse than the blemish.
APPEND-LAYOUT FIX round 2: commit b7c245f (195 tests, 0 tsc). Controller verified both formats end-to-end:
scene appends in place with the separator preserved before the next node, and project.godot yields
`config/version` under `config/name`, a blank before `[display]`, and `[display]` followed by a blank then
its first key — exactly Godot's own layout.
Task 15 + layout: scoped re-review — both findings ADDRESSED, no new breakage. Round 2 confirmed a clean
narrowing (one `if (block.entries.length > 0)` guard, no leftover round-1 branch), comments still never
move in either case, and the `=` default is confined to project-config so scene writing is untouched.
Reviewer judged BOTH modified pre-existing tests to be legitimate corrections rather than tests bent to fit
a bug. (Its summary line said "one bent, one legitimate" while its analysis concluded both were legitimate;
I took the reasoned body over the heading.)
Task 15: complete (commits a41da53..b7c245f, review clean after 1 fix round + 2 cross-cutting layout rounds,
2 rulings + 1 deferred minor)
Task 16: implemented (base b7c245f, head 35c7925, 1 commit, 203/203 suite passing, corpus green, 0 tsc
errors). Controller grepped `src/` for uid synthesis before review — no construction path exists, only
sidecar reading. Review asked to confirm the emitted `.tres` bytes are unchanged by the central
append-layout fix, and that "file has no uid" is never conflated with "there is no file".
Task 16: review — spec ✅, quality approved. `.tres` bytes correct in both the with-properties and empty
cases despite the central layout fix; sidecar wins over header and an empty/invalid sidecar falls through
safely; a missing file raises PROJECT_NOT_FOUND rather than reporting `source: "none"`, keeping "no uid"
and "no file" distinct.
Task 16: minor (deferred): `get_uid`'s input schema omits `.describe()` on its parameters where sibling
tools include them — cosmetic inconsistency in tool documentation.
Task 16: the overwrite-refusal code observation is the SAME issue already tracked from Task 12, not a new
one. Three sites now (Task 12 create/save, Task 16 create_resource) misreport "already exists" as
PATH_OUTSIDE_PROJECT, plus Task 13's "asset missing" as PROJECT_NOT_FOUND. Final review decides the
nine-code question once, on the whole set.
Task 16: complete (commits b7c245f..35c7925, review clean, 1 deferred minor)
Task 17: implemented (base 35c7925, head bcdbc7a, 1 commit, 207/207 suite passing, 0 tsc errors).
Controller validated against the REAL pyro3 project before review: name "Pyro III", main scene, feature tags
including "C#", and counts of 10 scenes / 32 C# / 0 GDScript / 1 resource — an exact match to the file
census taken from git at the start of this session. The `addons/` skip correctly excludes the vendored
GDScript addon from source counts, and `.godot` exclusion keeps Godot's import cache out of the numbers.
Review asked to confirm BOTH walks tolerate an unreadable directory, since Task 4 shipped exactly that bug.
Task 17: review — spec ✅. Confirmed: both walks skip EACCES directories (the Task 4 bug did not recur),
non-nesting stops descent while still processing siblings, depth bound correct, skips apply to directories
only. Raised 1 Critical + 1 Important + 1 Minor.
Task 17: Ruling: the Critical — "countFiles has no cycle detection, a symlinked directory could loop
forever" — is REFUTED by direct experiment, not by argument. I planted a symlink inside a project pointing
back at its own root and ran `describeProject`: it completed immediately and counted correctly. Reason:
`readdirSync(dir, {withFileTypes: true})` uses lstat semantics, so a symlink to a directory reports
`isSymbolicLink()` and NOT `isDirectory()`. The walk never descends into symlinks at all, so the tree is
finite and the missing depth limit is harmless. Not entering the fix loop.
— Consequence worth knowing: a symlinked directory inside a project is never counted. Defensible — it is
not project source in its own right — but it is a real behaviour, so it is recorded rather than assumed.
— Cost if wrong: if a future change switches to stat-based descent, the cycle risk becomes real and this
ruling must be revisited.
Task 17: Ruling: the Important — "`features` is not unquoted like `name` and `mainScene`" — is declined.
The real value is `PackedStringArray("4.7", "C#", "Forward Plus")`, a compound literal rather than a quoted
string, so `unquote` would be a no-op on it. The field is deliberately raw. Recording as a documentation
point instead: the tool should say `features` is returned as its raw Godot literal.
Task 17: minor (deferred): no test covers a project.godot missing `config/name` or `run/main_scene`
entirely; behaviour on a malformed project is unverified.
Task 17: complete (commits 35c7925..bcdbc7a, review clean, 2 rulings + 1 deferred minor)
Task 18: implemented (base bcdbc7a, head 37ae1c0, 1 commit, 218/218 suite passing, corpus green, 0 tsc
errors). Controller verified the over-match trap end-to-end before review: renaming `Wall` in a scene that
also contains `Walls`, `Walls/Brick`, a `NodePath("Walls/Brick")` and a connection `from="Walls/Brick"`
touched ONLY `Wall` — all four Walls-references left byte-identical. A naive startsWith would have corrupted
every one of them.
Task 18: implementer reported the brief's own `renameNode` snippet did not compile under strict mode
(`target.parent` is `string | null`, not narrowed by a separately-computed `isRoot` bool) and rebound it as
`const parent = target.parent`. Sent to review to verify the control flow is genuinely equivalent across
root / direct-child / deeper cases rather than taking "no behaviour change" on trust.
Task 18: review — spec ✅, quality approved, 2 Important observations + 1 Minor. The strict-mode rebinding
was verified genuinely equivalent (same predicate, same value in the non-null branch), not merely
untested-and-assumed. Count accuracy, root handling, self-rename no-op, and the sibling set were all
confirmed correct. Reviewer also noted the rewrite ordering is non-load-bearing in THIS implementation
because `oldPath` is the literal argument and `target` was snapshotted pre-mutation — the invariant still
stands as a general rule, it just isn't what saves this code.
Task 18: Ruling: fix the subname gap. `matchesPath` treats only `/` as a boundary, so renaming `Walls/Brick`
misses `NodePath("Walls/Brick:position")` — Godot's colon syntax for addressing a property on a node. That
is exactly the silent breakage this task exists to prevent: the scene loads and the reference resolves to
null. Adding `:` as a boundary alongside `/`, preserving everything from the colon onward in the rewrite.
— Why now: `matchesPath` is shared, and Task 19 builds reparenting on it, so fixing it here closes the gap
in both tools rather than shipping it twice.
— Cost if wrong: one predicate gains a third clause; the over-match guard is re-asserted by test 3.
Task 18: Ruling: DECLINE rewriting absolute NodePaths like `NodePath("/root/Main/Walls")`. Those address the
live scene tree at runtime, and what they resolve to depends on where the scene gets instantiated — a static
.tscn rewrite could be actively wrong. Documented limitation rather than a silent omission.
— Cost if wrong: a project using absolute NodePaths must fix them by hand after a rename.
Task 18: minor (deferred): sibling-clash rejection reuses `NODE_NOT_FOUND`, semantically wrong since the
target exists and a DIFFERENT node holds the name. Fifth member of the error-code family for final review.
Task 18: fix round 1/5 (1 addressed, 0 open — commits 37ae1c0..dfbba3d; 223 tests, 0 tsc). Controller
verified all four behaviours end-to-end: subname rewritten with its `:position` suffix preserved, plain path
rewritten, absolute `/root/...` path untouched, sibling `Wall` untouched. Re-review confirmed no false
positive is reachable — a colon cannot appear in a Godot node name, it is reserved for subname syntax — and
that 2 of the 5 new tests genuinely fail against the pre-fix code (the other 3 are regression guards).
Task 18: complete (commits bcdbc7a..dfbba3d, review clean after 1 fix round, 2 rulings + 1 deferred minor)
Task 19: implemented (base dfbba3d, head 5e95dd4, 1 commit, 233/233 suite passing, corpus green, 0 tsc
errors). Controller verified end-to-end before review: moving `Walls/Brick` (with child `Shape`) under
`Props` relocated both blocks with Props before Brick before Shape, rewrote Shape's parent, the connection
endpoint, and `NodePath("Walls/Brick/Shape:position")` INCLUDING its subname — the Task 18 colon fix paying
off in the reparent path exactly as predicted when I ruled to fix it there. Root move and
move-into-own-descendant both refused. Review dispatched on the cases my check did NOT cover: insertion
index when the destination sits before vs after the subtree, moving to the root, childless nodes, and
whether the name-collision check precedes the splice.
Implementer flagged that the plan's own done-criteria include a manual pyro3 verification step that is not
part of Task 19 — controller will run it during finish rather than leaving it unclaimed.
Task 19: review — spec ✅, 1 Important + 1 Minor. Every hard property confirmed correct: insertion index
recomputed post-splice (stale-index bug avoided in both ordering directions), `Math.max` over the
destination's FULL recursive subtree so the moved node lands as genuine last child without splicing between
a sibling and its own descendants, move-to-root appends safely, subtree internal order preserved, and all
refusals precede the first splice so no partial mutation can escape.
Task 19: Ruling: the Important finding is MY defect, and a miss I can name precisely. `reparentNode` writes
the separator with `previous.trailing.push("")`. After Task 6's review inverted the meaning of `trailing`, I
amended that idiom in Tasks 10, 12, 13, 15 and 16 — and did not check Task 19, which pokes `trailing` too.
Reproduced: reparenting under a `Props` node carrying a `position` property pushes a blank line between the
heading and the property. Fix is to call the already-imported `ensureTrailingBlankLine`, which routes
through `blockTail`.
— Why it survived: no test fixture has a property-bearing node adjacent to an insertion point, and the
corpus never reparents. It would surface immediately on a real scene, where destinations almost always
carry a position or transform.
— Cost if wrong: two lines become one helper call.
Task 19: minor (rolled into the fix): the unknown-destination test asserts only `.toThrow()`; the
implementer's own report notes it passed even before `reparentNode` existed, so it cannot distinguish a
correct refusal from an unrelated crash. Tightening to assert the error code.
Task 19: fix round 1/5 (commits 5e95dd4..cad9184; 237 tests, 0 tsc). Implementer verified its new tests FAIL
against the reverted buggy code before confirming they pass — the discipline I have been asking reviewers to
check for, done unprompted. Controller verified the fix end-to-end: `position` now sits directly under the
Props heading with the separator correctly before the moved subtree.
DONE-CRITERIA (from the plan, flagged by Task 19's implementer as unclaimed): run against the REAL pyro3
project — `read_scene` succeeded on 10/10 scenes, and a `dry_run` edit of `res://ui/HUD.tscn` produced a
diff with exactly one added line and zero removals, touching only the intended line.
PYRO3 SAFETY CHECK: `git status` in pyro3 showed a modified `game/art/tiles.tres`. Investigated rather than
assumed. It was modified at 17:55:22 — more than three hours BEFORE this session's earliest write anywhere
(scratchpad 21:11, godot-mcp/.git 21:29) — and `game/.godot/uid_cache.bin` was written in the same second,
which is Godot resaving the resource. Attributable to the earlier session that evaluated the two MCP servers
against pyro3 (its HEAD commit enables the godot_mcp addon), not to this run. No committed probe script ever
targets pyro3/game as a `--path`. Reported to the user as an uncommitted change they may want to handle.
Task 19: re-review — both findings ADDRESSED, no new breakage.
Task 19: complete (commits dfbba3d..cad9184, review clean after 1 fix round, 1 ruling)
ALL 19 TASKS COMPLETE. 27 tools, 237 tests, 23 test files, 31 commits, 0 tsc errors, corpus byte-exact.

## Final whole-branch review (opus) — verdict: DO NOT MERGE AS-IS. 2 Criticals.
The final reviewer ran the built code rather than reading it, and found two data-corruption defects that
nineteen task reviews and all my own verification missed. Controller reproduced both before acting:
CRITICAL 1 — `renderHeading` regenerates a heading from the lossy `ATTR` parse whenever `raw` is nulled, and
`setAttr` nulls `raw` every call. `groups=["ui", "hud"]]` becomes `groups=["ui",]` — truncated, brackets
unbalanced, scene will not load. Fires on any grouped node touched by rename/reparent and on every
descendant whose parent attr is rewritten.
CRITICAL 2 — same cause: a connection's `binds= [1, 2]` is silently DELETED. That scene still loads and the
signal fires with the wrong arity, so nothing visibly fails. Worse than Critical 1.
Why everything missed it: the corpus gate is a READ-side gate — parse and re-serialize unmodified. Both
Criticals are WRITE-path defects, and no corpus fixture contains groups, binds, editable, or a multi-line
bracketed value. The gate structurally could not catch them.
Ruling: OVERTURNING my own Ruling 1 (nine-code set). The reviewer showed the design doc states the error
MODEL and lists codes as an enumeration — the plan hardened that into a "must not extend" invariant the
spec never asked for, and I then treated the plan as binding over the spec. That inverted the authority
order the process itself defines. Cost was SEVEN dishonest sites, not the five I had counted: emitting the
security code `PATH_OUTSIDE_PROJECT` for a benign overwrite trains an agent to ignore it, and
`NODE_NOT_FOUND` for a name collision tells the agent to create a node that already exists. Adding
`ALREADY_EXISTS` and `FILE_NOT_FOUND` before merge.
— Cost if wrong: two union members and seven call-site edits.
Also accepted from the review: the read side of the path jail is bypassed in six modules that import
`node:fs` directly, so `read_script` follows an in-project symlink pointing outside — my Task 3 ruling put
the guard at the io layer and I never checked that every reader went through it. And no test exercises a
registered handler: deleting a registration line leaves all 237 tests green.
Single fix wave dispatched (opus) covering: renderHeading textual substitution, digit-leading KV keys,
routing six reads through io.ts + validating explicit project root, the two new codes across seven sites,
a 27-name registration test with one end-to-end handler call, and a minor sweep incl. type-checking tests.
Deferred to phase 2 by the reviewer's own recommendation: the `trailing` two-meanings refactor, a
mutate-and-reparse corpus gate, `[editable]` rewriting, absolute NodePaths.

## Fix wave (commits 54d57c9, 1d86e78, 9d6aacc, b22d795) — all 6 items ADDRESSED
283 tests (was 237), 0 tsc errors across both tsconfigs, corpus byte-exact. Controller verified every item
independently: the groups/binds reproduction now differs from input in the renamed attribute ONLY; a heading
with no entries is no longer deleted; `getEntry` reads `0:0/0` from the real tiles.tres; genuinely-external
symlinks (live AND dangling) refused by read_script and get_uid; `requireProjectRoot("/")` refused.
Note: my first symlink test was itself wrong — I placed the "outside" directory inside the project root, so
the tool was right to allow it. Retested with a genuinely external target before believing the result.
The fix agent also found and fixed TWO defects nobody had asked about: `parseAttrs` truncating bracketed
values, and `parseSceneFile` silently DELETING a first heading that had no entries and no trailing lines.
Re-review confirmed the latter did not resurrect the spurious-empty-preamble bug Task 6 fixed — the two
failure modes are one condition apart.

## Residual findings — ADJUDICATED, not fixed (no second fix wave by process)
RESIDUAL 1 (Important): in `setAttrToken`, `block.attrs[name]` is written BEFORE the tokenise check, so when
a heading cannot be tokenised the write is correctly refused on `raw` while `attrs` keeps the new value —
the two representations then disagree. Confirmed by the reviewer's probe.
— Ruling: PARK. Real, and a one-line move to fix, but no current call path is exposed: every caller discards
the in-memory blocks array on that exception. Fixing it now would mean a second fix wave the process
forbids, on a latent defect with no reachable consequence.
— Cost if wrong: a future caller that catches PARSE_FAILED and keeps reading the same block object gets a
stale-but-plausible attribute value. First item on the phase-2 list.
RESIDUAL 2 (Critical-shaped, unreachable): with a duplicate attribute key in one heading, `setAttrToken`
splices the FIRST occurrence while `parseAttrs` lets the LAST win, so the requested value is silently lost
on the next read.
— Ruling: PARK. Godot never emits duplicate heading attributes, so this requires a hand-corrupted file. It
is genuinely the "representations diverge" shape the brief called Critical, which is why it is recorded in
full rather than downgraded — but it is unreachable through any file Godot writes.
— Cost if wrong: an agent editing a hand-mangled scene loses its own edit silently. Phase-2 fix is a guard
in `parseAttrs` (reject or normalise duplicates), not more splicing logic.
Both residuals surface to the user at finish, per process.

---

## Status: all deferred minors resolved (2026-08-18)

Every `minor (deferred)` above was closed by Phase 1c
(`docs/superpowers/plans/2026-08-18-phase1c-debt-paydown.md`), except four reclassified as deliberate
decisions rather than debts: the case-sensitive path-jail comparison (fails closed), reparent's
parser-based fidelity check (second-order — reparent now reaches every fixture and asserts its outcome),
absolute `NodePath("/root/…")` rewriting (unknowable from a static .tscn — an explicit prior ruling), and
test-count prose in plan documents that are now historical artifacts.

Nothing in this record is outstanding.
