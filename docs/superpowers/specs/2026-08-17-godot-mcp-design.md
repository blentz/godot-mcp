# Godot MCP Server — Design

**Status:** approved design, pending implementation planning
**Date:** 2026-08-17
**Companion document:** [`docs/capability-matrix.md`](../../capability-matrix.md) — the measured evidence every
decision here rests on.

## Purpose

A Model Context Protocol server that lets an AI agent work on a Godot 4.x project the way a developer does:
read and edit scenes, write scripts, build, test, run, look at the result, and debug what went wrong.

It replaces two existing servers that were evaluated and found insufficient for the pyro3 project:

- **ee0pdt/Godot-MCP** — a Godot editor addon reached over WebSocket. Rich live introspection, but nothing
  works unless the editor is open with the plugin enabled, which rules out CI and headless work.
- **Coding-Solo/godot-mcp** — a headless CLI driver. Works without the editor, but cannot see live editor
  state, and routes C# builds through `--build-solutions`, which discards compiler diagnostics entirely.

Neither supports C# as a first-class language. pyro3 is a C#/.NET Godot project.

## Audience and scope

The server is **general-purpose**: it targets any Godot 4.x project, treats GDScript and C# as equally
first-class, and takes all environment specifics from configuration and discovery. pyro3 is the first
consumer and the dogfooding project, not a hardcoded assumption.

**Non-goals:**

- Godot 3.x support.
- Replacing the Godot editor for visual authoring. Tools operate on files and processes, not on a canvas.
- A general asset pipeline. Import settings beyond what existing tools need are out of scope.
- Multiplayer, networking, or remote-debugger protocol integration.

## Architecture

### Three tiers

Every tool is served by the lowest tier that can answer it:

| Tier | Mechanism | Requires |
|---|---|---|
| **A** — file layer | Direct read/write of `.tscn`, `.tres`, `.cs`, `.gd`, `project.godot` | Nothing |
| **B** — headless CLI | `godot --headless …` and `dotnet …` subprocesses | Godot binary and/or .NET SDK |
| **C** — editor bridge | WebSocket to a GDScript editor addon | Running editor with plugin enabled |

This is the core design decision. Both predecessor servers picked a single mechanism and inherited its
limits. Routing per tool means scene reads happen in milliseconds with no Godot process, builds and tests
work in CI, and only genuinely live questions — what is the user looking at right now — require the editor.

A fourth designation, **D**, marks tools that additionally require a display. It is not a transport; it is a
capability constraint on certain Tier B tools.

### Module boundaries

```
src/
  server.ts           MCP wiring only: tool registration, stdio transport
  tools/              one file per catalog group; schema + handler, delegating all logic
  core/config.ts      discovery: project root, binary, mono, display
  core/capability.ts  which tiers and capabilities are live right now
  core/paths.ts       path jail; res:// <-> filesystem mapping
  core/diff.ts        dry-run diff rendering
  scene/model.ts      .tscn/.tres parse and serialize — PURE, no filesystem, no Godot
  scene/io.ts         filesystem wrapper around the pure model
  cli/godot.ts        process spawn, argument building, output capture
  cli/dotnet.ts       dotnet build and test invocation
  cli/parse.ts        Godot and MSBuild output -> structured findings — PURE
  docs/index.ts       doctool XML + GodotSharp.xml -> cached, queryable index
  bridge/client.ts    WebSocket client to the editor addon
addon/godot_mcp/      GDScript editor plugin (Tier C)
scripts/probe/        capability probes, re-runnable against any binary
```

The two modules carrying the most risk — the scene parser and the output parsers — are pure functions over
strings. They are exhaustively testable with no Godot installed, which is also what makes the test suite
runnable in CI.

The editor addon is GDScript regardless of the target project's language: Godot's plugin bootstrap is most
reliable in GDScript, and the addon must load in projects that have no .NET solution at all.

## Language and runtime

TypeScript on Node, using the official MCP SDK, distributed so it can be run with `npx`. This matches both
reference servers and the wider MCP ecosystem, and keeps the server independent of whether the target
project has a .NET toolchain.

## Configuration and discovery

Resolution order for both the Godot binary and the project root:

1. Explicit tool argument
2. Environment (`GODOT_PATH`, `GODOT_PROJECT`)
3. Vendored binary discovered under the project (`vendor/**/Godot*`), as pyro3 ships
4. `PATH`

When the project contains a `.csproj` and the resolved binary is not a mono build, every C# tool refuses
with `NOT_MONO_BINARY` rather than failing obscurely inside a build. Mono builds are identified by `.mono.`
in the `--version` string and by a sibling `GodotSharp/` directory; both discriminators were verified
against a mono binary and a GDScript-only distribution build.

`godot_status` reports the whole resolved environment in one call — binary, version, mono, display
availability, project root, whether the C# assembly is built — so an agent can determine what is possible
before attempting anything.

## Error model

Every tool returns either a result or an error envelope:

```
{ code:    "ASSEMBLY_NOT_BUILT",
  message: "C# introspection needs a compiled assembly; none found at .godot/mono/temp/bin/Debug/",
  remedy:  { tool: "build_csharp" } }
```

Capability gaps are a distinct category from failures. An unbuilt assembly, a missing display, or a closed
editor are recoverable states with a named next action, not errors to be retried blindly.

Codes: `NOT_MONO_BINARY`, `DISPLAY_REQUIRED`, `ASSEMBLY_NOT_BUILT`, `TIER_UNAVAILABLE`,
`PATH_OUTSIDE_PROJECT`, `PROJECT_NOT_FOUND`, `NODE_NOT_FOUND`, `PARSE_FAILED`, `BUILD_FAILED`.

**No silent degradation.** A tool that cannot do what it promises fails loudly. `capture_screenshot` in
particular must never return a blank frame — the headless probe showed exactly how such a failure would look
like success.

## Safety

- **Path jail.** Every write path is resolved and required to be inside the project root.
- **`dry_run`.** Every mutating tool accepts it and returns a unified diff instead of writing.
- **No backup store.** Version control is the undo system. This is a deliberate simplification; a project
  not under version control is expected to use `dry_run` before mutating writes.

## Tool catalog

Tier is marked per tool. All mutating tools accept `dry_run`.

### Environment and discovery

| Tool | Tier | Description |
|---|---|---|
| `godot_status` | B | Resolved binary, version, mono flag, display availability, project root, assembly build state |
| `list_projects` | A | Find Godot projects under a directory |
| `get_project_info` | A | Project name, main scene, structure summary |

### Scene and node

All Tier A.

| Tool | Description |
|---|---|
| `read_scene` | Node tree plus external and sub-resources |
| `list_nodes` | Children under a parent path |
| `create_scene` | New scene with a specified root node type |
| `save_scene` | Save, optionally to a variant path |
| `add_node` | Add a node with properties |
| `delete_node` | Remove a node and its descendants |
| `rename_node` | Rename, updating references that point through it |
| `reparent_node` | Move a node, rewriting descendant parent paths and affected NodePath properties |
| `instance_scene` | Add an instance of another scene as a child |
| `get_node_properties` | Read a node's properties |
| `update_node_property` | Set a property |
| `attach_script` | Attach a C# or GDScript file, writing the matching `.uid` |
| `load_sprite` | Set a texture on a Sprite2D |

### Resources

| Tool | Tier | Description |
|---|---|---|
| `create_resource` | A | Write a `.tres` of a given type |
| `get_uid` | A | UID for a file |
| `update_project_uids` | B | Resave resources to refresh UID references |
| `export_mesh_library` | B | Export a 3D scene as a MeshLibrary for GridMap |

### Scripts

| Tool | Tier | Description |
|---|---|---|
| `read_script` | A | By script path or by the node it is attached to |
| `write_script` | A | Create or edit, C# or GDScript |
| `script_template` | A | C# emits a `partial class` with correct Godot idioms; GDScript emits `extends` with optional lifecycle methods |
| `validate_script` | B | `--check-only` for GDScript; `dotnet build` for C# |

### Project configuration

All Tier A. Both reference servers are read-only in this area.

`get_project_settings` · `set_project_setting` · `list_autoloads` · `add_autoload` · `remove_autoload` ·
`list_input_actions` · `set_input_action`

### Build and test

All Tier B.

| Tool | Description |
|---|---|
| `build_csharp` | `dotnet build`, returning structured diagnostics: file, line, column, code, severity, message |
| `run_tests` | `dotnet test` with optional filter, returning structured pass/fail results |
| `build_godot_artifacts` | `--build-solutions`, for artifacts Godot itself expects. Explicitly does not promise diagnostics |
| `check_shaders` | Validate shader sources; works headless |

`build_csharp` is the single most important tool in the server. Godot's `--build-solutions` reports only
that a build callback failed, with no error code, file, or line, which makes an edit-build-fix loop
impossible. `dotnet build` on identical sources yields fully structured diagnostics.

### Run and debug

All Tier B.

| Tool | Description |
|---|---|
| `run_project` | Headless or windowed; a `frames` argument drives the `--quit-after` smoke pattern |
| `stop_project` | Terminate a running instance |
| `get_debug_output` | Structured findings: engine errors, GDScript parse errors, and C# stack traces with absolute path and line |

### Visual

| Tool | Tier | Description |
|---|---|---|
| `capture_screenshot` | D | Capture a frame from the main scene or a named scene, at a given resolution and frame index |

Requires a display. There is no headless path — the headless renderer produces no image. The tool detects
display availability and, when absent, reports that plainly along with whether a virtual display would
resolve it.

### Replay

| Tool | Tier | Description |
|---|---|---|
| `replay_input` | B | Run with a frame-to-action input schedule and return a state dump |

Requires no modification to the target project: input actions can be registered at runtime and events
injected on a frame schedule.

### Documentation

| Tool | Tier | Description |
|---|---|---|
| `godot_class_doc` | B | Class or member documentation, selectable between C# and GDScript naming |
| `search_classes` | B | Find classes and members by name |

Built from two sources, cached per binary version: `--doctool` XML for structure and descriptions, and the
`GodotSharp.xml` shipped with the mono distribution for exact C# signatures. Using the shipped C# docs
avoids heuristically mapping snake_case engine names to their PascalCase C# equivalents.

### C# intelligence

| Tool | Tier | Description |
|---|---|---|
| `csharp_script_info` | B | Exported properties with type and hint, signals, and base type for a C# script |
| `validate_node_property` | B | Whether a property exists on a node's actual C# type |

Both work by asking Godot to load the script and report its members, rather than by reflecting over the
assembly or parsing sources with Roslyn. This removes a dependency, at the cost of requiring a successful
build first — reported as `ASSEMBLY_NOT_BUILT` with a remedy rather than as a failure.

### Editor bridge

All Tier C, matching ee0pdt's feature set.

`editor_state` · `get_selected_node` · `live_scene_tree` · `execute_editor_script` · `open_scene_in_editor`

## Testing strategy

Test-driven throughout.

- **Round-trip corpus.** Every `.tscn`, `.tres`, and `project.godot` from the pyro3 and ee0pdt projects, plus
  synthetic edge cases, must re-serialize byte-identically. This is a permanent regression gate, not a
  one-time validation.
- **Recorded fixtures.** Real captured output from Godot and MSBuild — shader errors, GDScript parse errors,
  C# compile errors, C# stack traces — drives the parser tests, so those tests need no Godot installed.
- **Integration tests** gated on `godot_status`, skipped when the binary is absent.
- **Display tests** skipped when no display is available.
- **The capability probes are part of the suite** and can be re-run against any Godot binary to regenerate
  the capability matrix for a different version.

## Implementation phases

Phases 1, 2, and 5 are independent once phase 0 lands, and may proceed in parallel.

| # | Phase | Contents |
|---|---|---|
| 0 | Foundation | Server bootstrap, discovery and configuration, mono detection, path jail, error envelope, test harness and fixture projects |
| 1 | Tier A file layer | Scene parser-writer, scene and node tools, script tools, project configuration tools, dry-run diffs |
| 2 | Tier B headless | Run, stop, debug output, `dotnet build` and `dotnet test`, artifact build, shader check, documentation index |
| 3 | C# intelligence | Script introspection and property validation |
| 4 | Visual | Screenshot capture with display detection |
| 4b | Replay | Input replay harness |
| 5 | Tier C addon | GDScript editor plugin, WebSocket bridge, live editor tools |

## Risks and open questions

- **Scene format coverage.** Round-trip fidelity was proven on 16 real files. Formats not represented in that
  corpus — animation tracks, tilemap data, packed byte arrays — may expose parser gaps. Mitigation: the
  corpus grows with every format encountered, and the parser preserves unrecognized content verbatim rather
  than normalizing it.
- **`reparent_node` is the hardest tool in the catalog.** A node's identity in `.tscn` is its name plus a
  parent path string, so moving one node rewrites every descendant's parent path and any NodePath property
  that routed through the old location. It should be implemented last within phase 1, against dedicated
  fixtures.
- **GDScript `--check-only` exit codes were not cleanly measured** — the probe piped output, so the observed
  status belonged to the pipeline. Diagnostics are taken from stderr regardless; the exit-code behaviour
  should be re-measured during phase 2 rather than assumed.
- **Screenshot capture on Wayland.** The probe succeeded through X11 with a real display present. Behaviour
  under a pure Wayland session, or with no display at all, needs handling and a clear failure message. Xvfb
  is not currently installed on the development machine.
- **Editor bridge protocol.** The WebSocket message schema between the server and the addon is not specified
  here; it is designed in phase 5 against the tools it must serve.
