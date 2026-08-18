# Phase 1c — Execution Decision Record

Rulings made while paying down every recorded debt. Preserved for the same reason as its
predecessors: these decisions are not recoverable from the code they produced.

Task 5 (added mid-phase): `set_input_action` + `remove_input_action`, commit b48049e, 402 tests, 29 tools.
Origin: the close-out audit found this deferred in Phase 0+1 "until Godot's InputEvent serialization has
been probed rather than guessed" — the last carried scope with no plan owning it. I probed it: the format
Phase 0+1 recorded as the obstacle, `Object(InputEventKey,"resource_local_to_scene":false,…)`, was a GUESS
AND IT WAS WRONG. Godot 4.7 writes a nested dictionary with `"class"` / `"physical_keycode"` /
`"resource_local_to_scene"` keys. The blocker never existed in the form we wrote down, and it sat there
across three phases because nobody spent two minutes reading a real file.
Ruling: build it rather than defer a fourth time, with scope deliberately narrow — `InputEventKey` by
physical_keycode only; every other event class REFUSED with PARSE_FAILED rather than inferred. Guessing at
an unobserved serialization is what deferred this tool originally; repeating that would be worse than
leaving it unbuilt.
— Cost if wrong: joypad/mouse bindings must still be authored by hand; reading them is unaffected.
Controller verified against the REAL pyro3 project.godot: emitted action matches Godot's own format
character for character, the whole file still round-trips byte-exactly after an insert, `move_up` is
byte-identical, an unsupported class is refused, and the action reads back through `list_input_actions`.
Implementer went beyond the brief and probed the real Godot 4.7.1 binary via `ConfigFile.save` to establish
the multi-event layout, since no real multi-event example existed — the correct instinct, and the same
discipline that produced this project's capability matrix.
Follow-up dispatched: pin that probed multi-event layout with tests, since its correctness currently lives
only in a report. A format detail verified once and left untested is how this project acquired its earlier
defects.
Task 5 follow-up: complete (commit 398b9e2, 405 tests). Multi-event layout pinned with a comment recording
that it came from probing Godot 4.7.1's own ConfigFile writer, so the next reader need not re-derive it. No
src defect surfaced — the rendering was already correct, merely unpinned. The three-or-more-event case is
explicitly marked unprobed in a code comment rather than assumed to generalize; that is a known unknown
stated in the code, not a debt.

## Phase 1c closed — final audit
405 tests, 0 tsc errors across both tsconfigs, 29 tools, 14-file corpus byte-exact, mutate gate with ZERO
exemptions still catching both historical defects. Controller confirmed the only change to either gate file
across the whole phase is Task 2's authorized `expectedGaps` removal, and that no `expect(` assertion was
deleted in the process — the gate ends stricter than it started.
All 16 recorded debts closed. 4 items reclassified as deliberate decisions with reasons stated. 1 piece of
carried scope (`set_input_action`) closed after probing showed its stated blocker was a wrong guess.
Nothing is carried forward from this phase.
The one lesson worth carrying instead: this project's discipline — probe, never assume — was applied
rigorously to CAPABILITIES and not at all to a SCOPE decision, which is how a tool sat deferred across three
phases behind a format nobody read. Apply it to both.
