# Phase 2 — Execution Decision Record

Rulings made while building the Tier B headless tools. Preserved for the same reason as its
predecessors: these decisions are not recoverable from the code they produced.

## Ledger

Workspace: directly on `main`, carried forward from prior phases.
Start commit: 4bdea56. Baseline: 405 tests, 0 tsc errors, 29 tools,
14-file corpus byte-exact, mutate gate with zero exemptions catching both historical defects.
Measured ground: docs/capability-matrix.md incl. the Phase 2 addendum (P11b, P12-P15).

## Pre-flight scan

| Producer | Consumer | Produces -> consumes | Finding |
|---|---|---|---|
| T1 process.ts | T3,T4,T5,T6,T7,T8 | `runProcess`, `startProcess`, `RunResult`, `ProcessHandle` | Clean. Every later task consumes `RunResult` by the same shape. |
| T2 parse.ts | T4,T5,T6,T7 | `Finding`, `parseGodotOutput`, `parseMsbuildDiagnostics`, `parseDotnetTestOutput`, `TestResults` | Clean. Pure module; no task mutates its types. |
| T3 godot.ts/dotnet.ts | T4-T8 | `requireGodot`, `godotArgs`, `requireDotnet`, `findSolutionOrProject` | Clean. |
| T4 build.ts | T7 validate_script | `buildCsharp` for .cs validation | Clean — T7 runs after T4, and filters findings by file. |
| T2 fixtures | T5 tests | `tests/fixtures/output/*.txt` reused by T5's summariseTestRun tests | Clean; T5 reads the same fixture files T2 creates. Sequential order matters and is respected. |
| all tools | tests/server.test.ts | every input field needs `.describe()` | The existing test fails otherwise. Each task must describe its own fields; noted in every dispatch. |

Per-task self-agreement: each task's tests match the interfaces its block declares. T7's
`summariseShaderCheck`/`filterFindingsForFile` were missing from its Interfaces block on first draft and
were added during self-review before execution.

### Rulings at pre-flight

Ruling A: Tasks 4-8 ship complete tests and interfaces but not implementation bodies. Evidence-based, not a
shortcut: hand-written implementation code in the previous three phases' plans was itself the source of six
defects, every one caught by an implementer working from the tests. Measured facts (output formats, exit-code
behaviour) still appear verbatim, since those cannot be derived.
— Cost if wrong: implementers spend longer on design; reviews catch divergence from the declared interfaces.

Ruling B: exit codes are never the verdict, per capability-matrix P15. Every summarise* function decides from
parsed findings and treats the exit code as corroboration. T4 and T6 each carry a test asserting failure
despite `exitCode: 0`.
— Cost if wrong: a tool reports failure on a project that genuinely succeeded but printed an error line;
preferable to reporting a catastrophically broken game as fine, which is the measured status quo.

## Progress

Task 1: complete (commit 7c4a347, 412 tests, 0 tsc, both gates green and unmodified). Controller verified
the three behaviours most easily got wrong: a timed-out process surrenders both the stdout AND stderr it
produced before the kill ("early"/"alsoerr"), a non-existent command REJECTS with FILE_NOT_FOUND rather than
resolving to an empty successful-looking result, and `kill()` leaves no orphan (pid confirmed gone via
signal 0).
Task 2: implemented (commit f01b92d, 424 tests, 0 tsc, both gates unmodified). All 12 brief tests pass for
the right reasons. Implementer flagged that parse.ts imports nothing from core/ — that is a better outcome
than the brief anticipated, not a concern: the module is now fully pure.
Task 2: **controller generated FRESH output from the real Godot binary rather than only re-running the
recorded fixtures, and found two shapes the parser drops.** Both are my fault for supplying incomplete
fixtures, and both would have shipped into every tool built on this module.
GAP 1: my shader fixture used the WINDOWED location form `at: (null) (res://bad.gdshader:4)`. Headless —
which is the mode check_shaders actually runs in — emits `at: (null) (:3)`: empty file, VALID line. The
parser returned file:null AND line:null, discarding the only useful half. The capability matrix already
recorded this asymmetry under P6 and I still wrote the wrong variant into the plan.
GAP 2: `Error: Can't run project: no main scene defined in the project.` uses a different prefix (`Error:`,
not `ERROR:`) with no `at:` continuation, and parsed to zero findings — so a tool would have called that
run clean.
Ruling: fix both, and add a structural guard rather than just the two cases — a test asserting that every
fixture whose filename contains `error` or `fail` yields at least one finding. A failure fixture that parses
to nothing is precisely the silent hole found twice here, and the guard makes adding another one visible.
— Cost if wrong: one broad assertion that could flag a legitimately findings-free failure fixture; none
exists today and the naming convention is under our control.
Lesson for the phase: recorded fixtures verify a parser against what was captured once. Only fresh output
verifies it against what the tool will actually meet. Both gaps were invisible to the 12 passing tests.
Task 2: fix round 1 (commit d2a739b, 433 tests, 0 tsc). Controller re-verified against FRESH real output:
headless shader now yields line 3 (was null), gdscript still correct, and the `Error:` form parses.
Task 2: **a third finding surfaced while verifying the second.** My re-check fed the parser stderr only and
showed 0 findings for `Error: Can't run project` — the parser was fine; the message goes to STDOUT. Godot
splits its error output: `Error: …` on stdout, while `ERROR:`, `SCRIPT ERROR:` and `SHADER ERROR:` go to
stderr. A tool reading only stderr would report a project that never started as a clean run.
Recorded as capability-matrix P16, with P17 for the headless-vs-windowed shader location difference.
CARRY INTO TASK 6 AND TASK 7 (binding): `summariseRun`, `get_debug_output` and `check_shaders` must parse
BOTH streams. The plan's Task 6 tests pass output via `stderr:` only, so an implementation that reads
`result.stderr` alone will pass those tests and still be wrong. Task 6's dispatch must require a test that
puts a failure on STDOUT and asserts it is still reported.
Task 2: complete (commits 4bdea56..d2a739b, 1 fix round, 2 gaps closed + 1 downstream requirement created)
Task 3: complete (commit db72ca0, 438 tests, 0 tsc, both gates unmodified). Controller verified against the
REAL toolchain rather than mocks: the actual Godot mono binary resolves with isMono true; `/bin/echo` — a
binary that exists but is not Godot — is rejected as TIER_UNAVAILABLE rather than accepted with a nonsense
version; dotnet resolves; and a GDScript-only project yields FILE_NOT_FOUND with a message that says the
project may simply be GDScript-only rather than implying something is broken.
Minor, not worth a round: `requireDotnet()` returns the dotnet VERSION string rather than a command path.
The interface declared `Promise<string>` without saying which, so this is ambiguity in my brief, not a
defect. Downstream invokes `dotnet` by name regardless. Noted so Task 4 and 5 are not surprised by it.
Task 4: complete (commit 5d919c9, 444 tests, 0 tsc, 31 tools, both gates unmodified). Controller verified
against a REAL Godot C# project rather than fixtures: a clean build reports ok:true / 0 findings, and after
deliberately breaking a real source file the tool returns
  CS0029 Scoring.cs:19:44 Cannot implicitly convert type 'string' to 'int'
  CS0103 Scoring.cs:19:52 The name 'UndefinedThing' does not exist in the current context
This is the project's founding thesis working end to end. For the same input, the two MCP servers this
project replaces emit only `ERROR: An EditorPlugin build callback failed.` — no file, no line, no code —
because they route C# builds through Godot's --build-solutions (capability matrix P10).
Task 5: complete (commit 3488b4e, 448 tests, 0 tsc, 32 tools, both gates unmodified). Controller verified
all three real outcomes against the live toolchain: a passing suite reports ok/ranTests true with 46/46; a
genuinely failing assertion reports ok:false ranTests:true with the test name and line 17; and a real
compile error reports ok:false **ranTests:false, results:null** with CS0029 in buildFindings — i.e. it says
the tests never ran rather than claiming zero passed. That distinction was the task's entire reason to exist
and it holds against real output, not just fixtures.
Task 6: complete (commit 631bb50, 467 tests, 0 tsc, 35 tools, both gates unmodified). The implementer
implemented dual-stream parsing from the start because the dispatch named the trap, then — unprompted —
VERIFIED the stdout test was load-bearing by reverting summariseRun to stderr-only and confirming it failed,
then restoring. That is mutation-testing the test, applied without being asked.
Controller verified both measured failure modes against real Godot:
  no-main-scene   -> error on STDOUT, exit 1 -> ok:false, 1 finding   (P16 handled)
  broken-autoload -> errors on STDERR, exit 0 -> ok:false, 3 findings (P15 handled)
The second is the phase's governing claim proven end to end: Godot reported success and the tool reports
failure, with the reasons attached.
Implementer chose a discriminated union `RunProjectOutcome = {mode:"completed", report} | {mode:"background", pid}`
rather than the looser shape my brief implied — better design, and it made my first verification probe fail
loudly instead of silently reading undefined. Noted as an improvement on the plan.
Accepted limitation, recorded: `ProcessHandle` exposes no exit code, so `get_debug_output.ok` is null while
a background run is live and is derived from findings alone once stopped. Changing `process.ts` was out of
scope for this task; documented in code comments rather than left implicit.
Task 7: implemented (commit a4d7087, 480 tests, 0 tsc, 37 tools, gates unmodified). Implementer honestly
flagged that shader attribution was "exact for trailing failures but approximate if failures interleave",
since RunResult carries no cross-stream timestamp.
Task 7: **controller tested it against real Godot and it MISATTRIBUTES — worse than flagged.** Two shaders,
good first and broken second (the exact case I asked to be pinned): the finding was attributed to
`res://a_good.gdshader`, the WORKING file. A user would be sent to fix a healthy shader while the broken one
went unreported. That is worse than reporting no file at all.
Ruling: this is structural, not a tuning problem, so the fix is structural. `RunResult` holds stdout and
stderr as two separate accumulated strings with no record of how they interleaved; the markers were on
stdout and the errors on stderr. Correlation across two independent strings is impossible, not approximate.
Fix dispatched: emit the per-shader marker via `printerr()` so markers and errors share one stream and
ordering is preserved, then correlate within stderr alone.
— Cost if wrong: the helper's progress markers become stderr output rather than stdout; nothing else reads
them.
Note on why the unit test missed it: the synthetic RunResult in the test happened to have an ordering under
which the old scheme produced the right answer. Real output does not. Required the fix to verify all three
orderings against the real binary, and to build the unit fixture so it cannot pass under the old scheme.
Task 7: fix round 1 (commit af0062a, 481 tests, 0 tsc). Marker moved to `printerr()` so markers and shader
errors share one stream; correlation is now a top-to-bottom scan of stderr tracking the most recent marker.
Controller re-verified all four cases against the real binary: good-then-BAD names b_bad, BAD-then-good
names a_bad, BAD-then-BAD names both, and a project with no shaders reports ok with zero checked. The
misattribution is gone.
Correction to my own verification: my first re-check printed "WRONG" for three cases because I asserted one
finding per shader. Each broken shader legitimately yields TWO findings — the `SHADER ERROR:` carrying the
file and line, and a follow-on `ERROR: Shader compilation failed.` carrying neither. The code was right and
my expectation was miscalibrated. Recording this because a mis-stated verification result is exactly the
kind of thing that gets acted on later as if it were a defect.
Ruling: the follow-on `ERROR: Shader compilation failed.` stays UNATTRIBUTED rather than inheriting the
current marker's file. Attributing every subsequent error to the last-seen shader is precisely the
over-eager correlation that produced the bug this round fixed; an unrelated engine error arriving after the
final shader would be blamed on that shader. Restricting attribution to SHADER ERROR lines is conservative,
and the actionable finding — file, line, message — is correctly attributed either way.
— Cost if wrong: each shader failure carries one companion finding with a null file, which is noise in the
report but never misleading.
Task 8: complete (commit 95f764f, 510 tests, 0 tsc, 41 tools, gates unmodified). Implementer chose a
hand-rolled regex XML parser over adding a dependency — right call for a shallow, regular schema used from
two call sites. Controller verified against the real binary with a COLD cache: 1037 XML files indexed
(exactly P5's measured count), Node2D resolves with 11 methods / 12 properties inheriting CanvasItem,
`apply_scale -> void(ratio: Vector2)`, search finds get_angle_to, a missing class raises FILE_NOT_FOUND
rather than returning empty, the C# view reads the shipped GodotSharp.xml, and a warm cache answers in
0.13s against 1.75s cold.
Two empirical discoveries by the implementer, now recorded as capability-matrix P18 and P19: doctool output
is NESTED (`doc/classes/` plus per-module/platform `doc_classes/`), so a flat directory read finds only part
of the API; and UID resave has no CLI flag at all — a bare `--script` cannot write `.uid` sidecars, so
`--headless --editor --quit-after N` is required. Neither was in my plan; both were found by running the
real binary rather than reasoning about it.
Correction: two of my verification probes this task called the wrong function signature (an options object
where a positional string was expected) and produced errors I briefly read as defects. The code was right
both times. Recording it for the same reason as before — a mis-stated verification is acted on later as if
it were real.

Task 9: complete (516 tests, 0 tsc, gates unmodified). Added `tests/integration/tier-b.test.ts`, gated on
`GODOT_TEST_BINARY` via `describe.skip` at module scope: unset, 6 tests report SKIPPED and the other 510
pass in ~2.4s; set to the real 4.7 mono binary, all 6 EXECUTE and pass in ~3.5s on top of the same 510.
Covers: validate_script parse-error-with-location and valid-file-success; check_shaders attributing a
broken shader to itself (not the good one); run_project P15 (autoload instantiation failure, exit 0,
reported as failure) and P16 (no-main-scene error on stdout, reported as failure); godot_class_doc building
a real doctool index into a throwaway cache dir and resolving Node2D with real methods (apply_scale,
get_angle_to). No dotnet-gated cases were needed — none of the six touches build_csharp/run_tests, which
already have parser-level coverage elsewhere — so there is no second gate variable in this file.

Two more real discoveries, found only because this task finally runs the real binary instead of a
fixture-fed fake one:

1. **check_shaders' directory-walk order is not alphabetical.** The original test named shaders
   "a_good.gdshader" / "b_broken.gdshader" expecting Godot's directory listing to visit them in that
   order (mirroring Task 7's controller naming). On this filesystem it visited b_broken FIRST. The
   underlying attribution logic (fixed in Task 7 round 1) is order-agnostic and was unaffected — only my
   test's assertion on `checked`'s exact order was wrong. Fixed by comparing `checked` as a sorted set and
   asserting the attribution invariant (every non-null-file finding points at the broken file) instead of
   asserting traversal order. Not a product defect, a test-authoring one, caught immediately by running for
   real rather than assumed correct because it "looked right."

2. **A "can't run project" class of error pops a real GUI dialog, even under `--headless`, and that
   breaks the timeout guarantee.** `Error: Can't run project: no main scene defined in the project.` isn't
   just printed — Godot's `OS::alert()` fallback unconditionally execs `zenity` to show a native dialog,
   with no check for whether a display is actually usable. On a workstation with a live DISPLAY (this
   machine), `zenity` renders a window that only closes on a click, and it inherits Godot's stdout/stderr
   pipe file descriptors as a subprocess. Node's `close` event — the one both `runProcess` and
   `startProcess` wait on to resolve or to flip `running` to false — never fires while ANY process holding
   those pipes is alive, so it never fires here even after the Godot process itself is SIGKILLed and fully
   reaped (verified via `/proc`: no zombie, no lingering Godot process, `close` still never came, `exit` did
   fire immediately). Consequence: `--quit-after` never fires either, since the main loop that would count
   frames never starts — a run against a no-main-scene project doesn't just fail, it can hang past its own
   `timeoutMs`, because `runProcess`'s own SIGKILL-on-timeout path has the identical `close`-event
   dependency. This directly threatens the "never spawn without a timeout" constraint: the timeout fires,
   but the promise it's supposed to unblock doesn't resolve.
   — Not fixed at the source this task, on purpose: `runProject`/`runProcess`/`startProcess` have no `env`
   override today, and the real fix (spawn each Godot child detached in its own process group, kill the
   group rather than the single pid on both the manual-stop and timeout paths) touches process-spawning
   code shared by every tool in the project — a change that deserves its own task and full regression pass,
   not a rider on a test-only one. Worked around IN THE TEST ONLY: hide `zenity`/`kdialog`/`Xdialog` from
   `PATH` for just the spawned child (`pathWithoutDialogHelpers`/`withoutDialogHelpers` in the test file),
   which makes `OS::alert()`'s exec fail and fall back to a plain stdout print — matching true headless/CI
   conditions (no DISPLAY, typically no zenity either) and letting the process exit normally. Verified this
   is not just paint-over: with the dialog helper hidden, `--quit-after` on a no-main-scene project now
   exits cleanly and quickly instead of hanging, confirming the dialog subprocess was the entire cause.
   — Cost if wrong: an agent or CI running `run_project` against a project that hits this exact class of
   critical error, on a machine with a live desktop session and no PATH sanitization, could see the tool
   hang past its configured timeout instead of returning a timed-out result. On CI/headless boxes (no
   DISPLAY, and typically no zenity binary at all) this cannot happen. Recording as a standing item rather
   than silently working around it only in the test.
Task 9: complete (commit 0e92e51). Both required runs produced: unset -> 510 passed / 6 skipped; with
GODOT_TEST_BINARY -> 516 passed / 0 skipped, so the integration tests have genuinely executed at least once
rather than existing as test-shaped placeholders.
Task 9 surfaced a real production defect, recorded as capability-matrix P20 and escalated to Task 10 rather
than deferred: Godot calls `OS::alert()` for a "can't run project" error and that execs **zenity even under
--headless**. With a live DISPLAY the dialog inherits Godot's stdout/stderr and outlives it, so Node's
`close` event never fires and `runProcess` hangs past its own timeout. Controller reproduced it: a 3000ms
timeout had not returned after 25 seconds.
Ruling: fix rather than defer, despite the implementer reasonably scoping its own workaround to the tests.
This defeats the single constraint the timeout exists to enforce — a hung Godot must not hang the server —
and it sits in shared spawn code that all twelve Tier B tools call. Deferring it would mean shipping a phase
whose timeout guarantee is false on any developer machine with a display.
— The fix is two parts: resolve on `exit` rather than solely `close`, and spawn detached so the process
GROUP can be killed, taking grandchildren with it.
— Cost if wrong: `detached` changes child parenting, so a normal fast exit must still report its code
correctly; that is explicitly tested.
Task 10: complete (commit 23025d6, 519 tests / 6 skipped without the binary, 0 tsc). Controller verified the
ORIGINAL failure case on the real PATH with DISPLAY live and zenity installed: returned in 3211ms against a
3000ms timeout (previously >25s), zero zenity survivors, a normal fast exit still reports code 7 correctly
under `detached`, and a 5000-byte write is not truncated by the 200ms stdio grace window.
Implementer partially removed Task 9's PATH workaround — dropped where OS::alert() never fires, kept
narrowly for the no-main-scene test with the reason stated: zenity blocks Godot's MAIN THREAD on a live
DISPLAY, so that case can only end via our timeout, which is a different premise than that test's "normal
completion". Honest scoping rather than a blanket removal or a blanket keep.
Accepted limitations, recorded not hidden: group-kill relies on POSIX process groups, consistent with the
codebase's existing Unix-only assumptions; and the 200ms stdio grace window is a heuristic, covered by tests
including a 5000-byte non-truncation check but not formally proven under extreme load.

## Phase 2 closed — all 10 tasks
519 tests (6 integration tests skip without GODOT_TEST_BINARY and have been run at least once with it),
0 tsc errors across both tsconfigs, 41 tools, both Phase 0-1b gates unmodified and green throughout.
Six capability-matrix rows were added DURING this phase, every one found by running the real binary rather
than reasoning about it: P11b, P12-P15 (planning), P16-P17 (parser gaps), P18-P19 (docs/uid), P20 (the
timeout defeat). Four of them changed the design.

## Final whole-branch review (opus) — verdict: NOT YET, one Critical
Reviewer ran the tools against the real binary rather than reading them, which is how it found what ten
task reviews did not.
CRITICAL confirmed by controller: `build_godot_artifacts` can never return success. `--build-solutions`
implies `--editor` but NOT `--quit`, so Godot opens the editor and sits there. Measured: without `--quit`
exit 124 at a 25s cap, with `--quit` exit 0 immediately; the tool on a CLEANLY-BUILDING project returned
ok:false timedOut:true after burning its whole timeout, and the default is 300s. Second, independent defect
in the same tool: it routes through `summariseBuild`, which parses MSBuild diagnostics from stdout, but
Godot emits `ERROR: An EditorPlugin build callback failed.` on stderr and never in MSBuild form — so
findings is structurally always [] and ok collapses to exitCode === 0. That is the phase's one outright
violation of its own governing rule, in the tool whose description claims otherwise.
Why it survived: Task 9 excluded the build tools from real-binary coverage as "no dotnet-gated cases were
needed". `build_godot_artifacts` is GODOT-gated, not dotnet-gated — the exclusion was wrong on its own terms
and it hid the phase's only Critical. The lesson the phase learned ten times (fresh output beats fixtures)
was applied to ten tools and skipped on two.
Three further MAJORs where silence reads as success, each demonstrated by the reviewer: update_project_uids
returns ok:true while reporting stillMissing entries it computed itself; get_debug_output reports a
SIGKILLed run as ok:true because ProcessHandle carries no exit code; and buildDocsIndex writes its
BUILT_MARKER even at classCount 0, permanently poisoning the per-version cache so every later class lookup
returns FILE_NOT_FOUND and never rebuilds.
Ruling: my Task 10 escalation was right but under-scoped. I asked for "make the timeout hold" and did not
ask what else `detached: true` changes — it removes the child from the server's process group, and with no
SIGINT/SIGTERM handler anywhere in src/, Ctrl-C now orphans every Godot child. A regression introduced by a
fix I ordered. Included in the fix wave.
Ruling: the shader companion-finding decision stands, but the reviewer found a latent bug the ruling did not
cover — summariseShaderCheck joins findings to markers BY POSITION across a stdout+stderr concatenation,
so any shader finding on stdout shifts every attribution by one, re-creating Task 7's misattribution. Not
reachable today; fixed structurally rather than left dormant.
Ruling: the 200ms grace window is accepted, and the reviewer established WHY it is safe — pipe backpressure
bounds the residual to one 64KB buffer, so the constant is not what makes it work. That reasoning goes in
the code comment, since the current wording invites someone to tune a number that is not doing the job.
Deliberately deferred to a planned follow-up rather than folded into the fix wave: result-shape drift across
the twelve tools (timedOut/durationMs/command present inconsistently, findings named buildFindings in one
place, StopResult lacking ok). Real, but a consistency refactor during a correctness fix wave is how
regressions get in.
Fix wave: complete (10 commits b264a2f..eed0313). All 12 findings ADDRESSED per scoped re-review, which
verified the non-mono claim independently: `/usr/bin/godot` with a live DISPLAY runs
`--headless --build-solutions --quit` on a project with a real CS0029 and exits 0 with EMPTY stderr,
confirming the tool would have reported ok:true for C# that does not compile. The implementer's two
unrequested additions (a `binary` option and the pre-existing-but-dead `requireMonoForCsharp` guard) were
judged justified and in-family — eight other Godot-backed tools already take `binary`.
Controller verified the Critical directly: clean project ok:true in 3.7s (was ok:false timedOut:true after
the full timeout), broken C# now yields two engine findings parsed from stderr, non-mono refused with
NOT_MONO_BINARY.
Ruling: the one residual — group-kill on the NORMAL path firing before the 200ms grace window, measured to
lose grandchild output that the pre-fix code captured — gets a planned Task 11 rather than a park. Two of my
own fixes contradicted each other: Task 10 added the window to capture late output, the fix wave added the
kill to stop leaks, and the kill runs first. Neither was wrong alone; nobody examined the composite until a
reviewer measured it. It is ordering, not a trade-off, and silently dropping output in a server whose
purpose is capturing output is the wrong failure to ship.
Task 11: implemented (commit d574348). Product behaviour verified by controller: late output captured
(114ms), fast path unaffected (2ms echo), timeout path still prompt (1004ms vs an 800ms limit).
Task 11: one test is RED — its survivor check uses `pgrep -f "sleep 0.1"`, which counts the checking command
itself because the pattern appears in that command's own argv. I hit the identical trap while verifying:
my `pgrep -f 'Godot_v4.7'` reported two "stray Godot processes" that were my own shell command. Both false.
Ruling: fix by asking the right question rather than by escaping the pattern. The test wants "is the process
group I created still alive", not "how many processes match a string" — `process.kill(-pgid, 0)` answers it
exactly and has nothing to self-match. Also required an audit of the other survivor assertions for the same
flaw, since a test passing because it counted itself is as untrustworthy as one failing for that reason.
Task 11: complete (commit 2b6cd23, test-only; src unchanged since d574348). Survivor check replaced with
`process.kill(-pgid, 0)` using the child's own `$$` reported through stdout — no signature change, nothing
to self-match. Implementer ran the specific test 8x back-to-back for stability and audited the other three
`pgrep -f "^${marker}-"` checks, which are safe by construction because they are anchored and the checking
shell's own cmdline never begins with the marker.
Controller verified: three consecutive suite runs identical at 546 passed / 11 skipped, 557 / 0 with the
real binary, 0 tsc errors on both configs, both pre-existing gates byte-untouched across the whole phase,
41 tools, 11 error codes.

## Phase 2 closed — 11 tasks + one fix wave
557 tests (11 integration cases skip without GODOT_TEST_BINARY and have all been executed with it), 41
tools, 0 tsc errors, both Phase 0-1b gates unmodified throughout.
Ten capability-matrix rows were added during this phase — P11b, P12-P22 — and EVERY ONE was found by
running the real toolchain rather than reasoning about it. Four changed the design outright: P15 (exit 0 on
total script failure), P16 (errors split across stdout and stderr), P20 (zenity defeats the spawn timeout),
P21 (--build-solutions never terminates without --quit).
DELIBERATELY DEFERRED, owned and named rather than floating: result-shape drift across the twelve tools —
`timedOut` required in some reports, optional in one, absent from others; `durationMs` and `command` present
inconsistently; findings named `buildFindings` in exactly one place; `StopResult` has no `ok`. A caller
cannot write one handler across the set. Real, and not fixed here because a consistency refactor during a
correctness fix wave is how regressions arrive. It needs its own small plan before Phase 3 adds two more
tools to the same surface.

---

## Status: all deferred items resolved (2026-08-18)

The result-shape drift named above was closed by Phase 2b
(`docs/superpowers/plans/2026-08-18-phase2b-debt-paydown.md`), along with two duplicated helpers. Three
items were reclassified as deliberate decisions rather than debts: POSIX-only process groups, the 200ms
stdio grace window, and the integration fixture's SDK pin. Phase 2b also found and closed one further
defect — `summariseRun` discarding findings on timeout.

Nothing in this record is outstanding.
