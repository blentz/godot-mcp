# Phase 4b decision record — Input replay

**Scope:** `replay_input` — run a scene headless against a frame-to-action input
schedule and return a state dump. Tier B, no display.

**Final state:** 133 commits, 45 tools, 733 tests passing against a real Godot
binary (0 skipped, 0 failed). Both tsconfigs clean. Error codes still exactly
eleven. Both Phase 0-1b gate files byte-unmodified.

## What was measured before anything was built

- **P31** — headless input replay works and is deterministic: pressed at frame 2,
  released at frame 6 gives exactly 4 held frames and `position.x = 40.0`, byte-
  identical across four runs. The spec's Tier B claim holds.
- **P32** — `Input.action_press()` updates action state but NEVER calls `_input`
  (`input_calls: 0`). It moves the node, produces correct held-frame counts, and
  would silently fail for every event-driven game. The helper must synthesize a
  real event from `InputMap.action_get_events()` and feed `parse_input_event`.
- **P33** — a property set to `null` and one never declared are indistinguishable
  by value; only `name in target` separates them.
- **P34** — a bare project already reports 91 built-in `ui_*` actions, so
  `has_action` succeeding proves nothing about the project.
- **P35** — found mid-phase: Godot serializes an input event ONLY as the
  `Object(InputEventKey,…)` Variant literal. Confirmed from both directions.

## Defects found, and by what

| Found by | Defect |
|---|---|
| Controller, testing a hypothesis | **Critical:** pipe-delimited markers corrupt any value containing `\|` — a String `"a\|b\|c"` truncated, the TYPE field fabricated from value fragments, `ok:true` |
| Task 1 review, running Godot | **Critical:** the same delimiter is an INJECTION vector — `node:"Ghost\|forged\|true\|999\|int"` fabricates a state entry and suppresses `NODE_NOT_FOUND` |
| Task 1 review | `MCP_RP_ERROR` emitted and never read: a malformed schedule returned `ok:true` with empty everything |
| Task 2 review, running Godot | `frames == max(scheduled frame)` accepted: the input is delivered and its effect can never be observed, `ok:true` |
| Final review, running Godot | `<no_node>` was an in-band sentinel in the `property` field, so dumping a property named `<no_node>` produced a false `NODE_NOT_FOUND` on a good node |
| Task 3, building its fixture | **`set_input_action` writes an input action Godot loads with ZERO events** — a shipped, reviewed Phase 1 tool |

## The lesson this phase added

**A delimiter is only safe if every field is provably delimiter-free.** Four
phases of hardening every tool against newline injection left the analogous
delimiter untouched, because nobody asked whether the delimiter itself could
appear in the data. A pipe is not a newline. Recorded as a standing convention in
the capability matrix's Design consequences: any marker field carrying arbitrary
data or caller-supplied strings must be JSON-encoded, never delimiter-separated.

The `<no_node>` sentinel was the same mistake in a second costume — control
information living in a field that also carries caller data. Both are now
structural: JSON objects on the wire, and a separate `nodeFound` key.

**Sibling gaps recurred twice more.** The `dump` array guard was missing after
`schedule` got one; then `pressed`, `action`, `dump[].properties[]` and `scene`
were all found relying on `NO_NEWLINE_RE`'s silent coercion. When the final review
flagged two, an explicit audit for a third sibling found two more. Enumerating
call sites is not the same as fixing a class — this project has now paid for that
six times.

## The controller's own errors

- The pipe delimiter was **my** marker format, specified in the brief. Both
  Criticals trace to it.
- `frames == max` was **my** brief wording ("if any scheduled frame EXCEEDS
  frames"). The implementer implemented exactly what I wrote. This is the third
  defect this session rooted in my specification rather than an implementer's
  work, after the Debug/Release assertion and the positional verdict rule, and all
  three share one shape: I specified the case I had in mind and did not ask what
  sat immediately adjacent to it.
- I ruled that the delimiter convention should live only in the SDD ledger. The
  final review disagreed, on the grounds that `csharp.ts`'s safety rests on an
  undocumented invariant a refactor would silently break. It was right; the rule
  and the invariant are now recorded in the repo.

## Accepted, not debts

- The three other pipe-splitting parsers (`csharp.ts:249`, `csharp.ts:617`,
  `visual.ts:299`) are NOT converted to JSON. Measured: every field is provably
  delimiter-free, and Godot cannot deliver a pipe-bearing name through the API
  those tools call. Rewriting reviewed working parsers for a theoretical risk
  trades certain regression risk for no measured gain. The invariant each depends
  on is now documented at its call site.
- The determinism test compares the tool to itself and survived both mutations —
  judged decorative but harmless, and kept because determinism is a claim the
  phase makes.

## Status

Nothing in this record is outstanding. One item is scheduled, not parked:
`set_input_action` (P35) is fixed immediately after this record, in its own
scoped change.
