# godot-mcp

An MCP server exposing Godot 4 project tooling (scene editing, script validation, shader
checking, running projects, C# builds/tests, and the offline API doc reference) to MCP clients.

## The editor bridge tools

`editor_state`, `get_selected_node`, `live_scene_tree`, `open_scene_in_editor`, and
`execute_editor_script`.

These five tools talk to a live, running Godot editor over a loopback TCP socket instead of
spawning a process. That requires a small GDScript editor addon to be installed and enabled in
the target project first — there is no install tool (writing into a user's `addons/` directory
and mutating their `project.godot` is exactly what this project's path-jail discipline exists to
avoid doing automatically), so this is a one-time manual step:

1. Copy `addon/godot_mcp/` from this repository into the target project's `addons/` directory, so
   it ends up at `<project>/addons/godot_mcp/plugin.cfg`.
2. Enable the plugin — either in the editor (Project Settings > Plugins > godot_mcp > Enable), or
   by adding it directly to `project.godot`:
   ```
   [editor_plugins]

   enabled=PackedStringArray("res://addons/godot_mcp/plugin.cfg")
   ```
3. Launch (or restart) the Godot editor for that project — headless is fine
   (`--headless --editor --path <project>`), no display is required. The addon writes a handshake
   file to `<project>/.godot/mcp_bridge.json` on startup; the five tools read it to find the
   bridge's port and per-session token.

Until the addon is installed and an editor with it enabled is running, all five tools fail with
`TIER_UNAVAILABLE` — that is expected, not a bug, and the error message says which of the two
(no editor, or a stale handshake left by one that was killed rather than closed) applies.

## Testing

```sh
npm test
```

Runs `tsc --noEmit` against both `tsconfig.json` and `tsconfig.test.json`, then the full Vitest
suite. Nearly every test is parser-level: it feeds canned Godot/MSBuild output through the parsers
and asserts on the structured result, so the suite runs with no Godot install and no .NET
toolchain, and stays fast and portable (CI, containers, a laptop with neither installed).

### `GODOT_TEST_BINARY`

Two blocks are different: `tests/integration/tier-b.test.ts` drives a **real** Godot binary —
building temp projects on disk and invoking `validate_script`, `check_shaders`, `run_project`, and
`godot_class_doc` against it — because a parser can be tested against canned text forever without
ever proving the tool's own process-spawning, argument-building, and stream-reading code actually
works against the real engine. `tests/integration/tier-c.test.ts` does the same for the editor
bridge tools, with a materially different requirement: it must launch a real Godot editor as a
long-lived, detached process (editors do not exit on their own) and reliably reap it afterward,
including on test failure.

- **Unset** (the default): both blocks report as `SKIPPED`. Nothing else in `npm test` is
  affected.
- **Set** to the path of a Godot 4.7+ binary: both blocks actually execute end-to-end against it.

```sh
GODOT_TEST_BINARY=/path/to/Godot_v4.7-stable_linux.x86_64 npm test
```

A mono/.NET build is not required for this block. If you're also working on the C#-facing tools
(`build_csharp`, `run_tests`), you'll separately want a `dotnet` on `PATH`; there's currently no
equivalent gate variable for that since none of the `GODOT_TEST_BINARY` block's tests need it.
