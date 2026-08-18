# Phase 2b — Execution Decision Record

Rulings made while closing every Phase 2 debt. Preserved for the same reason as its predecessors:
these decisions are not recoverable from the code they produced.

## Ledger

Start: a761d2f. Baseline 557 tests, 41 tools, 0 tsc.

## Progress

Task 1: complete (commit 2f1e742, 554 passed/11 skipped; 565/0 with the real binary; 0 tsc). Controller
verified the load-bearing claim mechanically: every verdict condition is preserved verbatim, just lifted
into a variable — `!hasErrors && exitCode === 0` and `!timedOut && !hasErrors && stillMissing.length === 0`
are byte-identical, and P15 still holds (exit 0 with errors -> ok:false). All four summarisers now carry the
five base fields and `buildFindings` is gone.
Implementer's judgement call, accepted: `DebugOutput` and `StopResult` do not literally extend `ToolReport`
because `DebugOutput.ok` is `boolean | null` (a live background run has no verdict yet) and it has no single
`command`. Documented in doc comments rather than omitted silently, which is what the brief asked for.
NEW FINDING while verifying Task 1: `summariseRun` still discards findings on the timeout path. Phase 2's
fix wave item 8 fixed exactly this for `summariseBuild` and `summariseTestRun` and named only those two.
Added as Task 3 rather than carried, since P20 makes a timed-out run a real scenario and the pre-kill output
is the entire diagnostic.
Task 2: complete (commit 7829440, 559 passed/11 skipped; 570/0 with the real binary; 0 tsc). Controller
verified BOTH halves — the summary mentioned only collectMarkers, but the res:// consolidation was done too
(no inlined normalisation remains in either tool file; core/paths' `toResPath` is used). `collectMarkers`
now exists once, in `cli/markers.ts`.
Reconciliation reported honestly: validate.ts used split+match with a hardcoded regex, resources-cli.ts used
a multiline regex with exec(); consolidated on the multiline form and ADDED `.trim()` on captured values —
a small behaviour change, benign for path markers and more robust across CRLF.
Critically re-verified against the real binary: `check_shaders` on a good shader followed by a broken one
still attributes to the BROKEN file. That is the exact ordering that misattributed earlier in Phase 2, and
the marker protocol is what fixes it, so touching this helper needed that check rather than unit tests alone.
Task 3: complete (commit c8b5ac9, 561 passed/11 skipped; 572/0 with the real binary; 0 tsc). Implementer
audited 8 timeout-handling functions rather than patching the one named: 1 defect fixed (summariseRun), 7
already correct. Controller verified the claim directly across four summarisers — all now keep findings on
timeout while still reporting ok:false, so the report changed and the verdict did not.

## Phase 2b closed — zero debts carried forward
572 tests (11 integration cases skip without GODOT_TEST_BINARY, all executed with it), 41 tools, 0 tsc
errors on both configs, both Phase 0-1b gates unmodified throughout.
All 7 recorded Phase 2 debts closed. 3 items reclassified as accepted with reasons stated: POSIX-only
process groups (consistent with existing assumptions), the 200ms grace window (whose comment now explains
that backpressure rather than the constant is what makes it safe), and the integration fixture's SDK pin
(deliberately coupled to the 4.7 binary the file is gated on, and commented).
One NEW debt was found while verifying Task 1 and closed inside this phase rather than carried: summariseRun
discarded findings on timeout. That is the third appearance of one defect class — each previous fix
enumerated the call sites it knew about instead of auditing the shape. Task 3 required auditing the class,
which is why it can now be stated that all 8 timeout branches are correct rather than "the three we checked".
