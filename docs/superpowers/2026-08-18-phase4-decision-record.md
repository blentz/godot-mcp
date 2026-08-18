# Phase 4 decision record — Visual capture

**Scope:** `capture_screenshot`, a Tier D tool that renders a scene to a PNG. It
requires a real display; there is no headless path.

**Final state:** 119 commits, 44 tools, 689 tests passing against a real .NET Godot
binary with a real display (0 skipped, 0 failed); 652 passing with 37 skipped when
no toolchain or display is present. Both tsconfigs clean. Error codes still exactly
eleven. Both Phase 0-1b gate files byte-unmodified.

## What was measured before anything was built

- **P27** — `-s script.gd` replaces Godot's main loop, so the main scene is never
  instantiated. Capturing then yields a non-null, correctly-sized PNG written
  cleanly with exit 0: solid black at frame 0, solid `4c4c4c` after. Every signal
  reads as success. This is the exact failure the spec said must never happen, and
  it fired on the first probe of the phase.
- **P28** — frame 0 always captures solid black, even when everything else is right.
- **P29** — a null viewport texture is the only reliable proof rendering failed. A
  legitimately empty scene renders a valid single-colour image, so a single colour
  does NOT prove failure.
- **P30** — `DISPLAY` unset does not mean no display: Godot falls back to Wayland
  and captures fine. A true no-display run exits 1 with zero helper markers. `Xvfb`
  was absent where this was measured, so no claim that a virtual display resolves
  the failure has been verified.

## Defects found, and by what

| Found by | Defect |
|---|---|
| Probe, before any code | P27 itself — the blank capture that reports success |
| Task 1 review, running Godot | The `MCP_SHOT_LOADED` anchor was forgeable; a load failure emits no `LOADED` at all, so the true cause was reported inverted |
| Task 1 review, running Godot | **A recovered X11 error made a perfect capture report `ok:false`** — on Wayland-only hosts, the default modern Linux desktop |
| Task 1 review | `LOADED`'s child count was discarded, so a P27-broken run emitting `LOADED: 0` would still pass |
| Task 2 review, running the tool | `frame` integrality unchecked: `NaN` returned success, `2.9` silently captured at frame 2 — contradicting the tool's own "refused, not clamped" message |
| Task 2 implementer, on itself | Its own new test passed BEFORE the fix existed, via a different cause throwing the same code. It tightened the assertion rather than banking the green. |
| Final review, running Godot | **The positional verdict rule I mandated exempted every project-level startup error**, so a broken autoload captured and reported `ok: true` |

## The controller's own errors, recorded because they repeat

Twice this phase I generalised from a single measurement.

1. I told an implementer a Release-built project was "built and perfectly loadable"
   and that rejecting it was a defect. It was not — Godot loads only the Debug
   assembly. I had verified the dll existed on disk, not that Godot could load it.
2. Worse, and structurally identical: I measured ONE recovered display error
   (X11 → Wayland) and generalised **position** into a rule covering all pre-marker
   errors. I explicitly instructed the implementer that this was "a positional rule
   I measured, not a whitelist of error strings," and rejected a content-based
   exemption as less principled. That was backwards — positional is *less* precise,
   because every project-level startup failure occupies exactly that position. The
   rule exempted the errors that matter most.

The pattern in both: I verified the case the rule was designed for and never tested
whether other cases shared its shape. The replacement rule exempts one exact
message and only when the run reached DONE — narrower, and erring toward calling a
good run bad rather than a broken run good.

## Design decisions

- **No `dry_run`.** The spec mandates it for mutating tools and defines it as a
  unified diff. A diff of a PNG is meaningless, and this tool produces an artifact
  rather than editing sources. Documented in the tool description.
- **The tool reports observed display state and promises no remedy.** The spec asked
  it to report whether a virtual display would resolve a failure; P30 records that
  Xvfb was unavailable to test, so that claim is not made.
- **`width`/`height` must be given together or not at all.** A lone dimension
  throws rather than falling back, because a 640x240 capture of a 320x240 project is
  a wrong-aspect image indistinguishable in the report from an intended one.
- **Tier D lives in its own test file.** Its gate is a strict superset of Tier B's:
  a real binary AND a real display.

## Accepted, not debts

- `out` and `scene` are jailed asymmetrically: a `scene` outside the project is
  rewritten to `res://…` and reported `FILE_NOT_FOUND` rather than
  `PATH_OUTSIDE_PROJECT`. It is not an escape — `res://../` is correctly refused —
  and the behaviour is inherited verbatim from `csharp.ts`, `validate.ts` and
  `resources-cli.ts`. Recorded as a candidate for a dedicated debt-paydown rather
  than changed across four reviewed tools mid-phase.

## Status

Nothing in this record is outstanding. One cross-cutting item is parked above with
its reasons. No debts carried into Phase 4b.
