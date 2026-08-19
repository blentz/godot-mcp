# Tool reference

All 50 tools, generated from a live `tools/list` call against `dist/server.js` (see the repro
command at the bottom of this file — re-run it if this file and the server ever disagree, the
server is the source of truth). Grouped by area; within each group, tier is noted per tool. See
`README.md` for what the tiers mean and what each requires.

Every mutating tool accepts `dry_run` (returns a unified diff instead of writing) and `project`
(overrides project discovery for that call). Most Tier B/C/D tools also accept `timeout_ms` and/or
`binary` to override discovery for that call. Those two are omitted below except where a tool has
nothing else to show for its inputs.

## Environment and discovery

| Tool | Tier | Purpose | Key inputs |
|---|---|---|---|
| `godot_status` | B | Resolved binary, version, mono flag, display availability, project root, C# assembly build state — call this first | `project`, `binary` |
| `list_projects` | A | Find Godot projects (directories with `project.godot`) under a directory | `directory`, `max_depth` |
| `get_project_info` | A | Project name, main scene, feature tags, file counts by kind | `project` |

## Scene and node (all Tier A)

| Tool | Purpose | Key inputs |
|---|---|---|
| `read_scene` | Read a scene's uid, format, external resources, and every node | `scene`, `project` |
| `list_nodes` | List direct children of a node (`.` for scene root) | `scene`, `parent` |
| `create_scene` | Create a new scene with one root node; refuses to overwrite | `scene`, `root_name`, `root_type` |
| `save_scene` | Save a copy of a scene under a new path (a variant); refuses to overwrite | `scene`, `target` |
| `add_node` | Add a node as the last child of `parent`; property values are raw Godot literals | `scene`, `name`, `type`, `parent`, `properties` |
| `delete_node` | Delete a node and its descendants, plus any `[connection]` blocks touching them; does not blank dangling `NodePath` references — reports them as `danglingNodePaths` | `scene`, `node` |
| `get_node_properties` | Read a node's properties as raw literals | `scene`, `node` |
| `update_node_property` | Set one property (raw literal); omit `value` to remove it | `scene`, `node`, `property`, `value` |
| `attach_script` | Attach a C# or GDScript file to a node | `scene`, `node`, `script` |
| `instance_scene` | Add an instance of another scene as a child | `scene`, `instance`, `name`, `parent` |
| `load_sprite` | Set the `texture` property (Sprite2D or similar) to an image file | `scene`, `node`, `texture` |
| `rename_node` | Rename, rewriting descendant parent paths, connections, and relative `NodePath` references (not absolute `/root/...` paths or `[editable path]` overrides) | `scene`, `node`, `new_name` |
| `reparent_node` | Move a node and its subtree, rewriting the same references as `rename_node`; refuses to move the root, move into its own descendant, or collide with a sibling name | `scene`, `node`, `new_parent` |

## Resources

| Tool | Tier | Purpose | Key inputs |
|---|---|---|---|
| `create_resource` | A | Write a `.tres` resource file of a given type; refuses to overwrite | `path`, `type`, `properties` |
| `get_uid` | A | Read a file's Godot UID from its `.uid` sidecar or resource header (never generates one) | `path` |
| `update_project_uids` | B | Regenerate missing `.uid` sidecars by running the editor headlessly (no CLI flag exists for this) | `project`, `timeout_ms`, `binary` |
| `export_mesh_library` | B | Export a 3D scene's meshes as a `.res` MeshLibrary for GridMap | `scene`, `output`, `mesh_item_names` |

## Scripts

| Tool | Tier | Purpose | Key inputs |
|---|---|---|---|
| `read_script` | A | Read by script path, or by the node it's attached to (supply `script`, or both `scene` and `node`) | `script`, `scene`, `node` |
| `write_script` | A | Create or overwrite a script file, C# or GDScript | `script`, `text` |
| `script_template` | A | Generate idiomatic boilerplate (C# emits a `partial class`, GDScript emits `extends` with optional lifecycle methods) | `script`, `base_type`, `class_name`, `ready`, `process`, `physics_process`, `input`, `write` |
| `validate_script` | B | GDScript via `--check-only`; C# delegates to `build_csharp` and narrows to this file | `script` |

## Project configuration (all Tier A)

| Tool | Purpose | Key inputs |
|---|---|---|
| `get_project_settings` | Read every project setting, keyed as Godot names them (e.g. `application/config/name`) | `project` |
| `set_project_setting` | Set or remove one setting (raw literal); creates the section if needed; removing a nonexistent key is a no-op success | `key`, `value` |
| `list_autoloads` | List autoload singletons: name, script path, singleton flag | `project` |
| `add_autoload` | Register an autoload (singleton by default) | `name`, `path`, `singleton` |
| `remove_autoload` | Remove an autoload registration; removing a name not registered is a no-op success | `name` |
| `list_input_actions` | List input actions with their raw definitions | `project` |
| `set_input_action` | Create/replace an action's key bindings, writing Godot's exact `Object(InputEventKey,...)` literal. Only `InputEventKey` events are supported — see `docs/troubleshooting.md` P35 for why | `name`, `events`, `deadzone` |
| `remove_input_action` | Remove an input action; a no-op success if it isn't bound or `[input]` doesn't exist | `name` |

## Build and test (all Tier B)

| Tool | Purpose | Key inputs |
|---|---|---|
| `build_csharp` | `dotnet build`, returning structured diagnostics (file, line, column, code, severity); stops on first error | `project`, `timeout_ms` |
| `build_godot_artifacts` | `godot --headless --build-solutions --quit`, for the native artifacts Godot itself expects. Reports only Godot's own engine-level failure lines, never per-file compiler diagnostics — use `build_csharp` for that | `project`, `timeout_ms`, `binary` |
| `run_tests` | `dotnet test`, distinguishing build failures (compile errors, no summary) from test failures (ran, some failed) | `project`, `timeout_ms`, `filter` |
| `check_shaders` | Compile every `.gdshader` in the project, headless; zero shaders is a success, not a failure | `project`, `timeout_ms`, `binary` |

## Run and debug (all Tier B, except windowed runs which need Tier D)

| Tool | Purpose | Key inputs |
|---|---|---|
| `run_project` | With `frames`, runs to completion via `--quit-after` (CI smoke pattern). Without it, starts a background process and returns its pid. Only one project can run at a time. Exit code is not trusted as a success signal — verdicts come from parsed stdout+stderr | `project`, `frames`, `windowed`, `timeout_ms`, `binary` |
| `stop_project` | Stop the background process started by `run_project`; stopping an already-stopped run is a no-op success | (none) |
| `get_debug_output` | Parsed diagnostics from the running or last-finished `run_project` process, reading both stdout and stderr | `max_bytes` |

## C# intelligence (all Tier B, require a mono binary and a built assembly)

| Tool | Purpose | Key inputs |
|---|---|---|
| `csharp_script_info` | A script's base type, every property `get_script_property_list()` returns (not just `@export`ed ones), signals, method count, via `load()` in a headless helper. Refused with `NOT_MONO_BINARY` on a non-mono binary; reports `ASSEMBLY_NOT_BUILT` distinctly from a script with genuinely no exports | `script` |
| `validate_node_property` | Whether a property exists on a node's actual type (script + inherited class), by instantiating the scene headlessly. Distinguishes "node not found" (failure) from "property genuinely absent" (success, `exists: false`, with near-name `suggestions`) | `scene`, `node`, `property` |

## Documentation (both Tier B)

| Tool | Purpose | Key inputs |
|---|---|---|
| `godot_class_doc` | Offline API reference for a class/member, built from `--doctool` XML on first use per Godot version and cached after. `language: "csharp"` reads the shipped `GodotSharp.xml` for exact PascalCase signatures. Unknown class is `FILE_NOT_FOUND` | `class_name`, `member`, `language` |
| `search_classes` | Search the same offline index by substring, for when you half-remember a name | `query` |

## Visual (Tier D)

| Tool | Purpose | Key inputs |
|---|---|---|
| `capture_screenshot` | Capture a frame from a scene (default: the project's main scene) to a PNG, windowed only — there is no headless rendering path. `frame` must be >= 1 (frame 0 always captures black — measured, P28). No `dry_run`: it produces an artifact, not a source edit | `out`, `scene`, `frame`, `width`, `height` |

## Replay (Tier B)

| Tool | Purpose | Key inputs |
|---|---|---|
| `replay_input` | Run a scripted `{frame, action, pressed}` schedule against a scene headlessly, synthesizing real `InputEvent`s (reaches both polling and `_input`/`_unhandled_input`), and optionally dump named node properties at the end | `schedule`, `dump`, `scene`, `frames` |

## Editor bridge (all Tier C — require the addon; see README.md)

| Tool | Purpose | Key inputs |
|---|---|---|
| `editor_state` | Open scenes, the currently edited one, editor's Godot version, bridge pid | `project`, `timeout_ms` |
| `get_selected_node` | Nodes currently selected in the editor's Scene panel. Empty selection is a normal, successful result (always true in a headless editor) | `project`, `timeout_ms` |
| `live_scene_tree` | Full node tree (name, class, depth) of the scene open in the editor | `project`, `timeout_ms` |
| `open_scene_in_editor` | Open a scene in the editor, as if double-clicked in the FileSystem panel; `scene` is path-jailed before it reaches the bridge | `scene`, `project`, `timeout_ms` |
| `execute_editor_script` | Run arbitrary GDScript inside the editor process — not a sandbox, same privileges as the editor itself. `code` is the body of a generated function; end with `return <expr>` for a value; do not join statements with `;` (folds into the preceding block header and can silently run only one loop iteration) | `code`, `project`, `timeout_ms` |

## Regenerating this list

```sh
npm run build
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"d","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | node dist/server.js 2>/dev/null | tail -1
```

That returns all 50 tools with their live descriptions and full input schemas — the ground truth
this file summarizes.
