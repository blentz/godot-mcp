# Godot MCP — Capability Matrix

Empirical validation of every questionable capability before it is committed to the design.
No tool in this server is built on an assumption; each row below was measured, not inferred.

**Environment measured**

| Item | Value |
|---|---|
| Godot binary | `pyro3/vendor/Godot_v4.7-stable_mono_linux_x86_64/Godot_v4.7-stable_mono_linux.x86_64` |
| Version string | `4.7.stable.mono.official.5b4e0cb0f` |
| Contrast binary | `/usr/bin/godot` → `4.7.1.stable.fedora.a13da4feb` (GDScript-only) |
| Display | X11 (`DISPLAY=:0`), Wayland session present; **no Xvfb installed** |
| GPU | AMD Radeon 610M (RADV RAPHAEL_MENDOCINO), Vulkan 1.4.354 |
| .NET | net10.0 |
| Probe date | 2026-08-17 |

## Results

| # | Capability | Verdict | Evidence |
|---|---|---|---|
| P1 | Headless screenshot | **FAIL** | `--headless` uses the dummy rendering driver. `get_viewport().get_texture().get_image()` returns null; engine logs `ERROR: Parameter "t" is null.` No PNG written. |
| P2 | Windowed screenshot | **PASS** | With a real display, `DisplayServer` reports X11, adapter reports the AMD GPU, and a 320x240 PNG is written with the expected fill colour. Verified visually, not just by file size. |
| P3 | `.tscn`/`.tres`/`project.godot` round-trip | **PASS** | A ~90-line block/key parser re-serialized 16/16 files byte-identically across the pyro3 and ee0pdt projects, including multi-line bracketed values. |
| P4 | C# member introspection | **PASS** | Loading a `.cs` as a `CSharpScript` and calling `get_script_property_list()`, `get_script_signal_list()`, and `get_instance_base_type()` returns exports with Variant type and hint, signals, and the base class. No Roslyn or reflection needed. Requires a built assembly. |
| P5 | Offline API docs | **PASS** | `--headless --doctool <dir> --no-docbase` exits 0 and emits 1037 class XML files. |
| P5b | C# API names | **PASS** | `GodotSharp/Api/Release/GodotSharp.xml` ships exact PascalCase C# signatures — better than mapping doctool's snake_case names heuristically. |
| P6 | Shader compile errors | **PASS (headless too)** | The dummy renderer still parses shader source. Assigning a broken shader to a `ShaderMaterial` emits `SHADER ERROR: <message>` with a caret-annotated source excerpt and a line number. Headless omits the `res://` path in the location field; windowed includes it. |
| P7 | Input replay | **PASS** | `InputMap.add_action` + `Input.parse_input_event` works headless. An injected key press was observed the following frame as `pressed=true just_pressed=true strength=1.0`, and release was observed correctly. |
| P8 | C# runtime stack traces | **PASS** | An exception thrown in `_Ready()` produces a full trace on stderr including the absolute source path and line number (`ProbeThrow.cs:line 16`), plus the Godot bridge frames. |
| P9 | Mono binary detection | **PASS** | The `--version` string contains `.mono.`, and the distribution ships a sibling `GodotSharp/` directory. Both discriminate a mono build from the GDScript-only Fedora build without running a compile. |
| P10 | `--build-solutions` diagnostics | **FAIL (partial)** | On a C# compile error, `--build-solutions` reports only `ERROR: An EditorPlugin build callback failed.` and `the build callback failed. Aborting.` — no error code, file, or line. `dotnet build` on the same broken source yields fully structured diagnostics: `<abs-path>(line,col): error CS0029: <message> [<csproj>]`. |
| P11 | GDScript validation | **PASS** | `--check-only -s <script>` emits `SCRIPT ERROR: Parse Error: <message>` with `at: GDScript::reload (res://broken.gd:5)` — file and line are parseable. **Exit-code caveat SUPERSEDED by P11b below** — it was re-measured on 2026-08-18 and the exit code is meaningful; the original probe was invalidated by piping output. |

## Design consequences

1. **Screenshots require a display.** There is no headless path. The tool must require either an existing
   display or a virtual one, must detect which is available, and must fail with an actionable message rather
   than silently returning a blank image. Xvfb is not currently installed on this machine.
2. **The scene file layer can be a real parser-writer, not a text patcher.** Byte-exact round-trip on every
   real file tested means edits can be modelled structurally while leaving untouched regions identical.
   Round-trip fidelity must become a permanent test over a corpus of scene files, not a one-time probe.
3. **C# introspection goes through Godot, not through Roslyn.** This removes an entire dependency, at the
   cost of requiring a successful build first — so the introspection tool must report "assembly not built"
   as a distinct, recoverable state.
4. **Build diagnostics come from `dotnet build`, never from `--build-solutions`.** Godot's own build wrapper
   discards the compiler output that makes an error actionable. `--build-solutions` remains useful only for
   producing the artifacts Godot itself expects.
5. **Shader validation works headless**, so it belongs in CI alongside the logic tests rather than in the
   display-dependent tier.
6. **Input replay needs no modification to the target project.** Actions can be registered at runtime and
   events injected on a frame schedule, observed the following frame.

## Reproducing

The probe scripts that produced these results are committed under `scripts/probe/`:

| File | Probes |
|---|---|
| `roundtrip.js` | P3 — run as `node roundtrip.js <project-dir>…`; prints byte-identical count and first differing line per failure |
| `shot.gd` | P1, P2 — run as `godot [--headless] --path <proj> -s shot.gd` with `PROBE_OUT` set to the target PNG |
| `probe_introspect.gd` | P4, P8 — requires `fixtures/ProbeThrow.cs` copied into the target project and built |
| `probe_input.gd` | P7 — run headless against any project |
| `fixtures/bad.gdshader` | P6 — a deliberately broken shader |
| `fixtures/ProbeThrow.cs` | P4, P8, P10 — exports, a signal, and a throwing `_Ready` |

A single-command runner is not yet written; it lands with the phase 0 test harness, at which point the
probes become part of the test suite.

The matrix is version-specific. Regenerate it when targeting a different Godot release.

---

## Phase 2 addendum — Tier B measurements (2026-08-18)

Measured before planning Phase 2, on the same Godot 4.7 mono binary and .NET 10.0.110.

| # | Capability | Verdict | Evidence |
|---|---|---|---|
| P11b | GDScript `--check-only` exit code | **PASS — supersedes P11** | Re-measured without a pipe, which is what invalidated the original probe. A file with a parse error exits **1**; a valid file exits **0**. Diagnostics still come from stderr (`SCRIPT ERROR: Parse Error: …` plus `at: GDScript::reload (res://file.gd:LINE)`), but the exit code is now a usable first-pass signal. |
| P12 | `dotnet test` — passing run | **PASS** | Exits 0. Summary line is parseable: `Passed!  - Failed:     0, Passed:    46, Skipped:     0, Total:    46, Duration: 652 ms - Pyro3.Tests.dll (net10.0)`. |
| P13 | `dotnet test` — assertion failure | **PASS** | Per-test block is parseable: a `[FAIL]` line, then `Failed <FullyQualifiedName> [Nms]`, `Error Message:` with the assertion text, and `Stack Trace:` carrying `at <Method>() in <abs-path>:line <N>`. Summary line reports the same shape with non-zero `Failed:`. |
| P14 | `dotnet test` — compile error | **PASS** | Reported in MSBuild's diagnostic form, identical to `dotnet build`: `<abs-path>(line,col): error CSxxxx: <message> [<csproj>]`. A build failure and a test failure are therefore distinguishable by shape, not just by exit code. |
| P15 | `run_project` exit code as a success signal | **FAIL — do not rely on it** | A project whose autoloads and main-scene scripts all fail to instantiate still exits **0**, with the failures visible only on stderr (`ERROR: Failed to instantiate an autoload …`, `ERROR: Cannot instantiate C# script …`). Meanwhile a project with a missing main scene exits **1**, and so does an empty-but-valid project with nothing to run. The exit code conflates "nothing to do" with "failed", and reports catastrophic script failure as success. |

| P16 | Which stream carries a Godot error | **SPLIT — both must be read** | `Error: Can't run project: no main scene defined in the project.` is printed to **stdout**, while `ERROR: Failed to instantiate an autoload …`, `SCRIPT ERROR:` and `SHADER ERROR:` go to **stderr**. A tool reading only stderr reports a project that never started as a clean run. Verified by capturing the two streams to separate files. |
| P17 | Shader error location, headless vs windowed | **DIFFERS** | Windowed emits `at: (null) (res://bad.gdshader:4)`; headless emits `at: (null) (:3)` — an empty file portion with a valid line. Since shader checking runs headless by design, a parser that requires a path before the colon discards the only location information available. |

| P18 | doctool output layout | **NESTED, not flat** | `--doctool <dir>` writes `<dir>/doc/classes/*.xml` PLUS per-module and per-platform `<dir>/**/doc_classes/*.xml`. A flat read of one directory finds only part of the API. Verified against a real 4.7 binary: a recursive walk yields 1037 class files. |
| P19 | UID resave has no CLI flag | **Requires `--editor`** | There is no command-line flag that resaves resources to refresh `.uid` sidecars, and a bare `--script` run cannot write them. `--headless --editor --quit-after N` does, because the sidecars are written by editor-side import. Measured while building `update_project_uids`. |
| P20 | A "can't run project" error under `--headless` with a live DISPLAY | **FAILS TO STAY HEADLESS** | `OS::alert()` unconditionally execs `zenity` to show a native GUI dialog for a critical top-level error (e.g. no main scene defined) — `--headless` does not suppress it, and there is no check for whether a display is actually usable. On a machine with a live X/Wayland session, the dialog blocks until clicked and, as a subprocess that inherits Godot's stdout/stderr pipes, keeps them open — Node's `close` event never fires, even after the Godot process itself is SIGKILLed and fully reaped, which means `--quit-after` effectively never fires either (the main loop that would count frames never starts) and a caller can hang past its own configured timeout. Verified against the real 4.7 binary via `/proc` (no zombie, no lingering Godot process, `close` still never arrives) and by hiding `zenity`/`kdialog`/`Xdialog` from `PATH` for the spawned child, which restores clean, fast process exit. Recorded in `.superpowers/sdd/2026-08-18-phase2-tier-b-headless/progress.md` (Task 9) rather than fixed at the source — the real fix (spawn each Godot child detached in its own process group and kill the group, not just the pid, on both the manual-stop and timeout paths) touches shared process-spawning code and deserves its own task. |

| P20 | Godot spawns a GUI dialog under `--headless` | **YES — and it defeats process timeouts** | A project with no main scene makes Godot call `OS::alert()`, which execs `zenity` even when `--headless` is passed. With a live `DISPLAY` the dialog inherits Godot's stdout and stderr and outlives it, so Node's `close` event never fires. Measured: a `runProcess` call with `timeoutMs: 3000` had not returned after 25 seconds. Any spawn wrapper that resolves on `close` and kills only the direct child is therefore unbounded in practice. |

| P21 | `--build-solutions` termination | **DOES NOT TERMINATE WITHOUT `--quit`** | `--build-solutions` implies `--editor` but not `--quit`, so on a project that builds cleanly Godot opens the editor and stays there. Measured on the 4.7 mono binary against a minimal `Godot.NET.Sdk/4.7.0` project: `--headless --path P --build-solutions` was still running at a 25s cap (`timeout` exit 124), while `--headless --path P --build-solutions --quit` exited **0** in ~3s. A tool that omits `--quit` therefore burns its entire timeout on a healthy project and then reports the timeout as a build failure. Two further measurements from the same session: on a build that FAILS, `--build-solutions` aborts on its own (exit 1) whether or not `--quit` is passed, which is why the defect was invisible against broken projects; and a **non-.NET** Godot ignores the flag entirely, opens the editor and exits **0** with an empty stderr even for C# that does not compile — so the binary must be checked for `.mono.` before the run is trusted. Corollary worth stating: `--doctool` (P5/P18) and `--editor --quit-after N` (P19) remain the ONLY editor-implying invocations whose termination is empirically established. Any other editor-implying flag must be measured, not assumed, before use. |
| P22 | Which stream carries a `dotnet build` diagnostic | **STDOUT ONLY (measured)** | On .NET 10.0.110, a `dotnet build` that fails with `CS0029` writes both diagnostics to **stdout** and **zero bytes** to stderr; `dotnet test` behaves the same. So parsing both streams in the .NET tools is belt-and-braces, not a live bug fix — unlike P16, which is a live split. It is still done, because host-level failures (`MSB1009: Project file does not exist`, a missing SDK, a bad global.json) do go to stderr, and "the one stream we read happened to carry everything we tested with" is precisely the unaudited assumption P16 punished. Contrast with the Godot side: `godot --build-solutions` prints its failure as engine `ERROR:` lines on **stderr** and nothing MSBuild-shaped anywhere (P21), so the two toolchains genuinely need different parsers pointed at different streams. |

| P23 | C# script introspection, assembly BUILT | **PASS** | `load("res://nodes/FireGridNode.cs")` yields a `CSharpScript`; `get_instance_base_type()` → `"Node2D"`; `get_script_property_list()` → `["FireGridNode:t0:h0", "TickHz:t3:h0"]`; `get_script_method_list()` → 3. Property entries carry a Variant `type` int and a PropertyHint `hint` int. **The FIRST entry is a category header naming the class itself, with type 0 (Nil)** — reporting it as a property would invent one named after the class. GDScript behaves identically, its header reading `"Built-in script"`. |
| P24 | C# script introspection, assembly NOT built | **FAILS SILENTLY — must be detected** | With `.godot/mono` removed, `load()` still SUCCEEDS (`cs != null`), and then `get_instance_base_type()` returns the EMPTY STRING while properties, signals and methods are all empty. Nothing throws. A tool that reports what it sees would say "this script has no exports", which is indistinguishable from a script that genuinely has none. The empty base type is the reliable discriminator: a real C# script always has one. |
| P25 | Validating a property against a built-in type | **PASS, via ClassDB** | `ClassDB.class_has_property()` **does not exist** in 4.7 — the working call is `ClassDB.class_get_property_list(cls, no_inheritance)`. With `no_inheritance = false` Node2D reports 52 properties including inherited `visible`; with `true`, 13. `position` is found, a bogus name is not. `ClassDB.class_exists(cls)` distinguishes an unknown class from a known class lacking the property. `type_string(t)` maps a Variant type int to a name (3 → `float`, 5 → `Vector2`). |
| P26 | Which C# build configuration Godot actually loads | **Debug only** | A project built ONLY with `dotnet build -c Release` puts a valid assembly at `.godot/mono/temp/bin/Release/Fx.dll`, and Godot running headless still reports an EMPTY base type for its scripts — the P24 signature. Godot loads the **Debug** assembly; a Release-only build is unusable to it. `--build-solutions` builds Debug. Once a Debug build exists alongside Release, introspection succeeds normally. Consequence: `ASSEMBLY_NOT_BUILT` is the correct verdict for a Release-only project, and its message should say that Godot loads the Debug assembly, or a user who just ran a successful Release build has no way to guess why. |
| P27 | `-s script.gd` does NOT load the main scene | **the phase's central trap** | A SceneTree script replaces the main loop, so `get_root()` has no children. Capturing then yields a NON-NULL image of the correct size, a PNG that writes fine, and exit 0 — showing solid black at frame 0 and solid `4c4c4c` (the default clear colour) after. Every signal says success. The capture helper must explicitly `load()` the scene and `add_child(packed.instantiate())`; measured, that produces the real content (`1933cc` 975px + `ff9900` 225px, and 225/1200 = 18.75% matches the box's true area exactly). |
| P28 | Frame 0 is always blank | **PASS, must refuse frame 0** | Even with a working display and the scene correctly loaded, capturing on the first `_process` tick yields solid black `000000`. Real content appears from frame 1 onward and is stable at frames 1, 2 and 5. A `frame` argument of 0 must be refused or clamped, never honoured — it silently returns a black image. |
| P29 | Distinguishing a failed render from a blank scene | **null image is the reliable signal** | `--headless` with a display present: `get_root().get_texture()` is null, engine logs `ERROR: Parameter "t" is null.`, no PNG (confirms P1). A legitimately EMPTY scene with a working display renders a valid single-colour `4c4c4c` image. So a single distinct colour does NOT prove failure — an empty scene looks identical. The null image is what proves the renderer was unavailable; colour analysis is a warning signal, not a verdict. |
| P30 | Detecting display availability | **`DISPLAY` alone is insufficient** | Unsetting `DISPLAY` did NOT fail: Godot logged `X11 Display is not available`, fell back to Wayland, and captured successfully. Only unsetting `DISPLAY`, `WAYLAND_DISPLAY` and `XDG_RUNTIME_DIR` together produced a true no-display run: exit **1**, `Can't connect to a Wayland display`, `Could not initialize the Wayland thread`, NO helper markers (the script never runs) and no PNG. Detection must key on the run's own failure, not on an environment variable. **Unverified here:** `Xvfb`/`xvfb-run` are absent on this machine, so the claim that a virtual display resolves the failure has NOT been measured — the tool must report what it detects, not promise a remedy nobody tested. |
| P31 | Headless input replay | **PASS, and deterministic** | `Input.parse_input_event()` under `--headless` delivers synthetic events to `_input` AND `_unhandled_input`, and updates action state: pressed at frame 2, released at frame 6 gives exactly 4 held frames and `position.x = 40.0`. Four identical runs produced byte-identical results, as did three runs under `--fixed-fps 60`. Tier B is the correct tier — no display is needed. |
| P32 | `Input.action_press()` vs a synthetic event | **they are NOT equivalent** | `Input.action_press("move_right")` updates action state (4 held frames, `position.x = 40.0`) but `_input` is **never called** — measured `input_calls: 0`. A game that polls `Input.is_action_pressed()` works either way; a game that handles `_input(event)` or `_unhandled_input(event)` sees nothing. The tool must therefore synthesize a real event from `InputMap.action_get_events(action)[0].duplicate()`, set `pressed`, and feed `parse_input_event` — measured to drive BOTH paths (`input_calls: 2`, `unhandled: 2`, 4 held frames). Using the convenient API would silently fail for every event-driven game. |
| P33 | State dump | **works, with two traps** | Reads script variables and built-in properties alike. Trap 1: `Vector2` serializes through `JSON.stringify` as the STRING `"(20.0, 0.0)"`, not a structured value. Trap 2: **a property explicitly set to `null` and a property that does not exist are indistinguishable by value** — both report `null` through `get()` and `var_to_str()`. Only `p in node` separates them. A dump must therefore carry an explicit presence flag, or a caller who typos a property name is told "null" rather than "no such property". |
| P34 | `InputMap` in a project with no `[input]` section | **91 built-in actions, 0 custom** | A bare `project.godot` with no `[input]` section still reports 91 actions, all built-in `ui_*`. So `InputMap.has_action(name)` succeeding is NOT evidence the project defined that action, and replaying `ui_accept` works anywhere. Anything listing available actions must separate custom from built-in `ui_*`, or a typo'd action name produces a confusing result. |
| P35 | How Godot serializes and reads an input event in `project.godot` | **only the `Object(...)` Variant literal works** | Godot's ConfigFile parser does NOT rebuild an `InputEventKey` from a JSON-style dict such as `{"class": "InputEventKey", "physical_keycode": 0}`. It reconstructs one only from the Variant object literal `Object(InputEventKey,"resource_local_to_scene":false,…,"keycode":68,…)`. Measured on a project written by this repo's own `set_input_action`: `InputMap.has_action("jump")` returns **true** while `InputMap.action_get_events("jump").size()` returns **0** — the action exists and can never fire. `has_action` succeeding is therefore not evidence the binding works (compare P34, where it is not evidence the project defined it either). **Confirmed from the other direction:** asking Godot itself to save an action (`ProjectSettings.set_setting("input/x", {"deadzone":0.5, "events":[InputEventKey.new()]})` then `save()`) writes `events: [Object(InputEventKey,"resource_local_to_scene":false,…,"physical_keycode":87,…)]`. The `{"class": "InputEventKey"}` dict shape is not Godot's serialization at all — nothing in Godot writes it, and Godot cannot read it back. |
| P36 | Editor plugin hosting a socket server | **PASS, and no display needed** | An `@tool EditorPlugin` loads from `[editor_plugins] enabled=PackedStringArray(...)`, and `TCPServer.listen(port, "127.0.0.1")` returns OK inside `_enter_tree`. The port accepts real connections from outside the process, `_process` keeps ticking, and the editor stays alive indefinitely without `--quit` (verified alive at 5s, 15s and 24s). Verified in BOTH `--editor` and `--headless --editor`. **Tier C does not require a display**, contrary to the assumption that an editor bridge needs a GUI session. |
| P37 | The five Tier C operations, headless | **all PASS** | Measured over a JSON-per-line socket protocol against `--headless --editor`: `editor_state` returns `open_scenes`, the edited scene name and `Engine.get_version_info()`; `open_scene_from_path` works and a follow-up `editor_state` shows `edited` flipping `null` → `"Demo"` with `open_scenes: ["res://Demo.tscn"]`; a recursive walk of `get_edited_scene_root()` yields the full tree with class and depth; `get_selection().get_selected_nodes()` is callable; and compiling a `GDScript` from source and calling into it evaluates arbitrary code (`6*7` → `42`), with a syntax error reported cleanly as `reload()` error 43 rather than crashing the editor. |
| P38 | Editor selection when headless | **always empty** | `get_selection().get_selected_nodes()` returns `[]` in a headless editor even with a scene open, because selection is a UI act. The API is callable and does not error. So `get_selected_node` must report "nothing is selected" as an honest state distinct from "the bridge is unavailable" — and it cannot be meaningfully integration-tested headless, only its no-selection path. |
| P39 | Port already in use | **`ERR_ALREADY_IN_USE` (22)** | `TCPServer.listen` returns 22 when the port is held — by a stale editor instance, or merely by a socket in TIME_WAIT from one killed seconds earlier. Measured during probing: a windowed run appeared to fail entirely and was nearly recorded as "windowed does not work", when in fact the previous headless probe's port had not been released. The addon must surface this distinctly, and the client must distinguish "no editor running" from "an editor is running but could not bind". |

### Design consequences

1. **`get_debug_output` must parse BOTH stdout and stderr, and the exit code is not a substitute for either.** P15 is the sharpest finding
   here: the single most obvious success signal reports a completely broken game as fine. Any tool that
   returns "ran successfully" on the strength of `exit === 0` is lying.
2. **`validate_script` can use the exit code as a fast path for GDScript** (P11b) but must still surface the
   stderr diagnostic, since the exit code carries no location.
3. **`run_tests` needs two parsers, not one** — MSBuild diagnostics for a build that failed before any test
   ran (P14), and the xunit block format for tests that ran and failed (P13). Reporting a compile error as
   "0 tests passed" would be true and useless.
4. The original P11's caveat is now closed. It was wrong because the probe piped output and read the
   pipeline's status; the lesson is recorded in the Phase 1c decision record.
5. **Any marker field carrying arbitrary or caller-supplied data must be JSON-encoded, never
   delimiter-separated.** Phase 4b's `MCP_RP_EVENT`/`MCP_RP_STATE` (P32-P34) originally used a
   pipe-joined line (`frame|action|pressed|status`, `node|property|present|value|type`). `action`/
   `node` are caller-supplied strings Godot itself does not restrict from containing `|`, and
   `value` is `JSON.stringify()` of arbitrary game data (a String, Dictionary, or Array can
   legitimately contain `|` too) — both corrupted the parse of a legitimate value AND let a forged
   value flip a reported outcome (e.g. `action: "nope|true|delivered"` forged a `delivered` status
   the helper had actually rejected). Fixed by emitting one JSON object per marker line instead.
   This governs every future marker design, not only replay.gd's: a pipe-split parser stays safe
   only while every field it splits is drawn from a closed, syntax-restricted vocabulary (an
   enum-like status string, a ClassDB type name, a script-declared identifier that GDScript's own
   grammar forbids from containing `|`) — the moment a field can carry unrestricted caller or live
   game data, it must move to one-JSON-object-per-line, not a delimiter. (The three existing
   pipe-splitting parsers — `csharp.ts` `parseProperty`/`parseFound`, `visual.ts` `parseColors` —
   were reviewed against this rule and left as-is: each splits only a closed vocabulary, not
   caller/game data, so rewriting reviewed working code for no measured gain was the wrong trade.
   `csharp.ts`'s `parseProperty` carries the least obvious invariant of the three; see the comment
   at its call site for exactly what it depends on and what would break it.)
