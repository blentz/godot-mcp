# Troubleshooting

Failure modes an agent or user actually hits, with the measured cause and the fix. Matrix rows
(`P<n>`) refer to `docs/capability-matrix.md`, which has the full evidence behind each one.

## `NOT_MONO_BINARY`

**What you'll see:** a C# tool (`build_csharp`, `run_tests`, `csharp_script_info`,
`validate_node_property`, or `validate_script`/`build_godot_artifacts` on a `.cs` file) refuses
immediately with `NOT_MONO_BINARY`, naming the resolved binary and the version string it reported.

**Cause:** the ordinary GDScript-only Godot distribution cannot compile, run, or introspect C#.
There is no `GodotSharp/` support in it at all. The server detects this by checking whether
`--version` contains `.mono.` (measured discriminator, P9) before doing anything C#-specific, so
the failure is immediate and explicit rather than an obscure error partway through a build.

**Fix:** point `GODOT_PATH` (or the tool's `binary` argument) at a `.NET`/mono build — its
`--version` output contains `.mono.`, e.g. `4.7.stable.mono.official.5b4e0cb0f`, and it ships a
sibling `GodotSharp/` directory next to the binary. `godot_status` reports the current binary's
mono flag directly.

## `ASSEMBLY_NOT_BUILT`

**What you'll see:** `csharp_script_info` or `validate_node_property` on a `.cs` script report
`ASSEMBLY_NOT_BUILT` even though you just built successfully — or the build genuinely never ran.

**Cause:** Godot only ever loads the **Debug** build of a C# assembly (measured, P26). A project
built with `dotnet build -c Release` produces a real, loadable `.dll` on disk — `dotnet` itself is
happy with it — but Godot's own `load()` still reports an empty base type and empty
properties/signals/methods, indistinguishable at first glance from a script that genuinely
exports nothing (P24). If you only ever build Release, every C# introspection tool will report
this, and a successful Release build gives you no hint why.

**Fix:** run `build_csharp` (bare `dotnet build`, no `-c` flag) or `build_godot_artifacts`
(`--build-solutions`) — both build Debug. Once a Debug assembly exists anywhere alongside the
project (even if a Release build also exists), introspection succeeds normally.

## `DISPLAY_REQUIRED`

**What you'll see:** `capture_screenshot`, or `run_project` with `windowed: true`, refuses with
`DISPLAY_REQUIRED`.

**Cause:** there is no headless rendering path in Godot (measured, P1) — `--headless` uses the
dummy rendering driver, `get_viewport().get_texture().get_image()` returns null, and the engine
logs `ERROR: Parameter "t" is null.` A windowed run needs an actual display, physical or virtual
(P2, P29, P30).

**The `DISPLAY` trap:** an unset `DISPLAY` environment variable does **not** by itself mean there
is no display. Godot falls back to Wayland — measured (P30): unsetting only `DISPLAY` did not
break capture at all, Godot logged `X11 Display is not available` and used Wayland successfully.
A true no-display environment requires `DISPLAY`, `WAYLAND_DISPLAY`, and `XDG_RUNTIME_DIR` all
unset, and even then the failure is detected from the run's actual outcome (no startup markers at
all, or a null viewport texture — P29), never inferred from environment variables alone.

**Fix:** run from an environment with a real display (physical, VNC, or similar). This project's
own probing did **not** verify that a virtual framebuffer like Xvfb resolves the failure — Xvfb
was not installed on the machine the matrix was measured on — so a `DISPLAY_REQUIRED` report
states only what was actually observed (whether `DISPLAY`/`WAYLAND_DISPLAY` are set, whether
`xvfb-run` is on `PATH`) as evidence, not as a promised remedy.

## `TIER_UNAVAILABLE`

**What you'll see:** any of the five editor-bridge tools (`editor_state`, `get_selected_node`,
`live_scene_tree`, `open_scene_in_editor`, `execute_editor_script`) fails with
`TIER_UNAVAILABLE`. There are two distinct messages, and they need different fixes:

1. **"No editor bridge handshake found at `<project>/.godot/mcp_bridge.json`"** — the addon has
   never written a handshake file for this project, because it either isn't installed, isn't
   enabled, or no editor has been launched since it was enabled.

   **Fix:** install the addon (copy `addon/godot_mcp/` into `<project>/addons/`), enable it
   (Project Settings > Plugins, or `[editor_plugins]` in `project.godot`), then launch the editor
   for this project — headless is fine (`--headless --editor --path <project>`). Full steps in
   `README.md`.

2. **"Found a bridge handshake file at `<project>/.godot/mcp_bridge.json`, but the port refused
   the connection"** — a handshake file exists, but nothing is listening on the port it names.

   **Fix:** this is a stale handshake left behind by an editor that was killed rather than closed
   cleanly (the file isn't removed on an unclean exit). The addon is correctly installed and was
   working at some point — just start (or restart) the Godot editor for this project. Do not
   reinstall the addon; that isn't the problem.

If you see `ERR_ALREADY_IN_USE` inside the editor's own logs when it starts the bridge, that's a
third, closely related situation: a previous editor instance (or a socket still in `TIME_WAIT`)
is holding the port. Wait a moment or fully stop any lingering Godot process, then relaunch.

## Input actions that exist but never fire

**What you'll see:** `set_input_action` reports success, `list_input_actions` and
`InputMap.has_action()` both confirm the action exists, but the bound key never triggers it —
`InputMap.action_get_events()` returns an empty array.

**Cause (measured, P35):** Godot's `ConfigFile` parser only reconstructs an `InputEventKey` from
its own Variant object literal — `Object(InputEventKey,"resource_local_to_scene":false,…,
"keycode":68,…)` — written when Godot itself saves an input action. A JSON-style dict such as
`{"class": "InputEventKey", "physical_keycode": 0}` is not something anything in Godot writes, and
Godot cannot read it back: the action gets created with zero events, silently. `has_action`
returning `true` is not evidence the binding actually works — this is the same trap as P34, where
`has_action` succeeding is also not evidence the *project* defined the action (91 built-in
`ui_*` actions exist even with no `[input]` section at all).

This is real: it broke a real project. `set_input_action` in this server writes the correct
`Object(...)` literal, so this failure mode should not occur through this tool — but if you (or
another tool, or hand-editing) ever write `project.godot`'s `[input]` section in the dict shape,
the action will look fine and never fire.

**Fix:** always write input action events through `set_input_action`, never by hand-constructing a
dict-shaped event. If you inherited a project.godot with dict-shaped input events, rewrite the
affected actions with `set_input_action` so they get the correct literal form. Scope note:
`set_input_action` itself only supports `InputEventKey` events (by keycode/physical_keycode/
modifiers) — other event classes (mouse, joypad) are refused outright rather than guessed at.

## Screenshots that come back blank

**What you'll see:** `capture_screenshot` succeeds (`ok: true`, a PNG is written) but the image is
solid black.

**Cause (measured, P27, P28):** two distinct traps produce this, both closed by the tool itself
but worth knowing about:

- **Frame 0 is always blank** (P28). Even with a working display and a correctly loaded scene,
  the very first `_process` tick renders solid `000000` — real content only appears from frame 1
  onward. `capture_screenshot` refuses `frame: 0` outright rather than silently returning the
  black frame; if you're still seeing black, check you didn't request frame 0.
- **A bare `-s script.gd` invocation never loads the main scene** (P27) — a SceneTree script
  replaces the main loop entirely, so `get_root()` has no children, and capturing yields a
  correctly-sized, successfully-written PNG that is solid black (or the default clear color) with
  every other signal saying success. `capture_screenshot`'s helper explicitly loads the target
  scene and instantiates it as a child before capturing, so this shouldn't surface through the
  tool — but it's the reason a hand-rolled headless screenshot script can look like it worked while
  capturing nothing.

**Fix:** if `capture_screenshot` returns black content at `frame >= 1` for a scene that has visible
content in the editor, check the scene actually renders that content by `frame` (some effects, UI
animations, or `_ready()`-triggered content may not be visible yet at a very low frame count) —
try a slightly higher `frame` value. If the response's `ok` is `false`, read `findings`; a null
viewport texture there means the real cause is `DISPLAY_REQUIRED`, not a genuinely empty scene
(P29 — a legitimately empty scene renders a valid single-color image, so color alone never proves
failure; only a null texture does).
