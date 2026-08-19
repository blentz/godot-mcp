# Phase 5 decision record — Tier C editor bridge

**Scope:** a GDScript editor addon hosting a loopback TCP listener, a Node bridge
client, and five tools: `editor_state`, `get_selected_node`, `live_scene_tree`,
`open_scene_in_editor`, `execute_editor_script`.

**Final state:** 143 commits, 50 tools, 792 tests passing against a real Godot
binary (0 skipped, 0 failed), zero editor processes surviving a full gated run
including one that launches five or more editors. Both tsconfigs clean. Error
codes still exactly eleven. Both Phase 0-1b gate files byte-unmodified.

## What was measured before anything was built

- **P36** — an `@tool EditorPlugin` can host a TCP listener; the port accepts
  external connections; the editor stays alive indefinitely without `--quit`; this
  works under BOTH `--editor` and `--headless --editor`. **Tier C needs no
  display**, contrary to the assumption an editor bridge requires a GUI session.
- **P37** — all five operations verified headless, including arbitrary GDScript
  evaluation with a syntax error surfacing as `reload()` error 43 rather than
  crashing the editor.
- **P38** — headless selection is ALWAYS empty, because selecting is a UI act.
- **P39** — `listen` returns 22 for a held port, including one in TIME_WAIT from an
  editor killed seconds earlier.

## Defects found, and by what

| Found by | Defect |
|---|---|
| Final review, running an editor | **Critical:** peers never removed or polled — measured growth 1→27→53→72, one leaked socket per tool call; editor CPU 1.07% → 13.60% at 1188 peers |
| Final review, running two editors | **Critical:** `_exit_tree` deleted the handshake unconditionally, so one editor's shutdown deleted a still-running editor's handshake |
| Final review | The addon did not buffer partial request lines although the client buffered replies — a split request became two `bad_request`s and was lost |
| Final review | The newline ban on `code` rested on a false premise, and its `;` workaround **silently returned wrong answers**: `var n=0; for i in 5: n+=1; return n` → `1` with `ok:true` |
| Final review | Timeout rejected as `TIER_UNAVAILABLE` though the editor was alive, discarded the report, and hardcoded `timedOut: false` in all five builders |
| Final review | The handshake file was mode 0644, with the token the only guard on arbitrary code execution |
| Final review | Installation was documented nowhere, leaving all five tools dead on arrival |
| Task 4 implementer, on itself | Its own test named a temp project `stale-comparison`, putting "stale" into a path that leaked into the NO-handshake message and produced a false regex match |

## The controller's own errors

- **The peers-array leak came from my probe skeleton**, which I handed to the
  implementer as measured-working code. It was measured working — for a handful of
  requests, which is exactly the condition under which an unbounded array looks
  fine. Measured code is only measured for the load it was measured under.
- **The newline ban was my blanket instruction.** I mandated rejecting newlines in
  every caller string reaching the wire. Correct for node paths and action names;
  wrong for `code`, where JSON escaping already prevents framing corruption — and
  the workaround it forced produced silently wrong answers. Same shape as Phase 4's
  positional verdict rule: a rule generalised without asking where it does not fit.
- **I specified the install documentation and never assigned it**, so it did not
  exist until the final review found the tools were unusable.

## Design decisions

- **Transport is newline-delimited JSON over loopback TCP, not the WebSocket the
  spec's wording names.** The only client is this Node server; a GDScript WebSocket
  handshake and frame codec adds failure surface for no capability this phase
  needs. The final review agreed — with the sharp caveat that the missing
  request-buffering was precisely the bug WebSocket framing would have prevented,
  so the decision is only sound now that buffering exists.
- **Installation is not automated.** It writes into the user's real project and the
  spec's five-tool list does not include it. Documented in `README.md` instead.
- **The bridge is authenticated** — a 256-bit per-session token in a 0600 handshake
  file, never echoed on failure. This is not defence against a hostile local user;
  it is defence against another local process stumbling onto a port that executes
  arbitrary GDScript.

## Accepted, not debts

- `_write_handshake` remains last-writer-wins across concurrent editors on one
  project. A write-guard was drafted and reverted: it would prevent a second editor
  from advertising itself at all, which is worse than the race it removes. Deleting
  is now pid-guarded, which was the actual Critical.
- Two Minors were left: a `bad_request` message that will read oddly in one
  fragmented case, and an unused `handshake.godot` field.

## Status

Nothing in this record is outstanding. Phases 0 through 5 are complete: the
server implements every tool in the spec across all four tiers.
