# Phase 5 — Tier C editor bridge

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Five tools that talk to a live Godot editor through a GDScript addon, and fail honestly with `TIER_UNAVAILABLE` when no editor is there to talk to.

**Architecture:** A `@tool EditorPlugin` hosts a loopback TCP server and answers newline-delimited JSON commands. A Node client connects, authenticates with a token the addon writes into the project's `.godot/`, and exposes five tools. Measured: this works under `--headless --editor` as well as windowed, so Tier C does not require a display.

**Tech Stack:** TypeScript, Node ≥20, vitest, GDScript addon.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`
**Measured ground:** `docs/capability-matrix.md`, rows P36, P37, P38, P39 (and P20, P21 for editor process behaviour).

## Global Constraints

- Node ≥20. TypeScript strict. ESM with `.js` extensions on relative imports.
- **Both pre-existing gates stay green and byte-unmodified:** `tests/scene/roundtrip.test.ts`, `tests/scene/mutate-gate.test.ts`.
- `npm test` runs `tsc --noEmit` across both tsconfigs; both must be clean.
- **Error codes are fixed at eleven.** `TIER_UNAVAILABLE` already exists and is the one this phase needs. Do not add a twelfth.
- Every tool input field carries a `.describe()`; existing tests enumerate all tools and assert the full list by name.
- Reports extend `ToolReport` from `src/tools/report.ts`.
- **Every convention the last three phases paid for applies:**
  - Any wire field carrying arbitrary data or caller-supplied strings is JSON-encoded, never delimiter-separated (Design consequence #5 — Phase 4b shipped two Criticals on this).
  - Control information never lives in a field that also carries caller data (the `<no_node>` sentinel lesson).
  - No positional verdict rules; exempt an error only by exact content, with a comment citing its measurement.
  - Findings are PRESERVED on timeout. No verdict from an exit code alone.
  - Reject newlines in every caller string that reaches the wire, and **type-check each one** — Phase 4b found four sibling fields relying on a regex's silent coercion.
- **GDScript type inference is a live hazard in this codebase.** `var x := some_variant_returning_call()` fails to parse with "Cannot infer the type". It has bitten twice: `var cls := node.get_class()` and `var msg := peer.get_utf8_string(n)`. **Annotate explicitly** — `var msg: String = ...` — everywhere in the addon.
- TDD: failing test first, captured failure output, then implement.

## The four measurements this phase is built on

**P36 — Tier C does not need a display.** An `@tool EditorPlugin` enabled via `[editor_plugins] enabled=PackedStringArray(...)` loads, `TCPServer.listen(port, "127.0.0.1")` returns OK in `_enter_tree`, the port accepts connections from other processes, `_process` keeps ticking, and the editor stays alive indefinitely with no `--quit` (verified alive at 5s, 15s, 24s). Confirmed under BOTH `--editor` and `--headless --editor`.

**P37 — all five operations work headless.** Measured over newline-delimited JSON: `editor_state` returns open scenes, edited scene name and `Engine.get_version_info()`; `open_scene_from_path` works and a follow-up `editor_state` shows `edited` flipping `null` → `"Demo"`; a recursive walk of `get_edited_scene_root()` returns the tree with class and depth; `get_selection().get_selected_nodes()` is callable; and a `GDScript` compiled from source evaluates arbitrary code (`6*7` → `42`) with a syntax error surfacing as `reload()` error 43 rather than crashing the editor.

**P38 — selection is always empty headless.** Selecting is a UI act. `get_selected_node` must therefore report "nothing is selected" as an honest state DISTINCT from "the bridge is unavailable", and only its no-selection path can be integration-tested.

**P39 — `ERR_ALREADY_IN_USE` (22) is a distinct failure.** A stale editor, or merely a socket in TIME_WAIT from one killed seconds earlier, makes `listen` return 22. While probing, this made a windowed run look completely broken and was nearly recorded as "windowed does not work". The addon must surface it distinctly, and the client must separate "no editor running" from "an editor is running but could not bind".

## Two decisions taken deliberately, and why

**1. Transport is newline-delimited JSON over loopback TCP, not WebSocket.** The spec says "WebSocket to a GDScript editor addon", inherited from ee0pdt's design. The only client here is this Node server, which needs no browser compatibility, and raw TCP with newline framing is what I measured end to end. Implementing a WebSocket handshake and frame codec in GDScript adds a failure surface for no capability this phase needs. This is a deliberate deviation from the spec's wording, recorded here so it is visible rather than silent. If a browser client is ever wanted, the addon gains a second listener.

**2. There is no install tool, and installation is NOT automated.** The addon ships in this repo under `addon/godot_mcp/`. Installing it means copying files into the user's project and editing their `project.godot` — a write into someone's real project that the spec's five-tool list does not include. Automating it is a scope decision for the user, not one this phase should take unilaterally. Document the two-step install; the integration tests install into their own temp projects.

**3. The bridge is authenticated.** `execute_editor_script` evaluates arbitrary GDScript inside the editor, so an unauthenticated loopback port would let any local process run code in the user's editor. The addon generates a random token at `_enter_tree`, writes it with the chosen port to `.godot/mcp_bridge.json`, and rejects any command whose `token` does not match. `.godot/` is already outside version control. This is not defence against a hostile local user — it is defence against another process on the machine stumbling onto the port.

## File Structure

| File | Responsibility |
|---|---|
| `addon/godot_mcp/plugin.cfg` | Godot plugin manifest |
| `addon/godot_mcp/plugin.gd` | `@tool EditorPlugin`: listener, token, command dispatch |
| `src/bridge/client.ts` | Connect, authenticate, request/response with timeout, `TIER_UNAVAILABLE` |
| `src/tools/editor.ts` | The five tools and their summarisers |

---

## Task 1: The addon

**Files:** Create `addon/godot_mcp/plugin.cfg`, `addon/godot_mcp/plugin.gd`

**Interfaces:** Produces the wire protocol every later task consumes:
- Request: `{"token": "<hex>", "op": "<name>", ...args}` — one JSON object per line.
- Response: `{"ok": true, ...}` or `{"ok": false, "error": "<message>", "code": "<slug>"}` — one JSON object per line.
- Handshake file `.godot/mcp_bridge.json`: `{"port": <int>, "token": "<hex>", "pid": <int>, "godot": "<version>"}`.

Ops: `editor_state`, `selection`, `scene_tree`, `open_scene`, `eval`.

- [ ] **Step 1: Write `plugin.cfg`**

```
[plugin]

name="godot_mcp"
description="MCP editor bridge"
author="godot-mcp"
version="1.0"
script="plugin.gd"
```

- [ ] **Step 2: Write `plugin.gd`**

Requirements, each with its measured reason:
- Bind `127.0.0.1` only. Never `*`.
- Try the configured port, then a small range; on `ERR_ALREADY_IN_USE` (22) report which port failed (P39). Write the port actually bound into the handshake file, so the client never guesses.
- Generate a token with `Crypto.new().generate_random_bytes(32).hex_encode()`.
- Remove the handshake file in `_exit_tree`, so a stale file does not advertise a dead bridge.
- **Annotate every variable explicitly** — see the Global Constraints note; inference has failed twice on this codebase.
- Reject a command whose token does not match, with `code: "unauthorized"`, WITHOUT revealing the expected token.
- `eval` compiles a `GDScript` from source and calls into it. A compile failure returns `code: "compile_failed"` with `reload()`'s error number (measured: 43 for a syntax error), never a crash.
- Wrap per-command handling so one bad command cannot take the listener down.

- [ ] **Step 3: Verify against a real editor**

Launch `--headless --editor` on a temp project with the addon enabled, then from a separate process: read `.godot/mcp_bridge.json`, connect, and exercise all five ops plus a bad token. Paste the actual responses. **This is the verification that matters** — the addon cannot be unit-tested from TypeScript.

- [ ] **Step 4: Commit**

---

## Task 2: The bridge client

**Files:** Create `src/bridge/client.ts`; Test `tests/bridge/client.test.ts`

**Interfaces:**
- Produces:
  - `interface BridgeHandshake { port: number; token: string; pid: number; godot: string }`
  - `function readHandshake(projectRoot: string): BridgeHandshake | null`
  - `function bridgeRequest(projectRoot: string, op: string, args?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<Record<string, unknown>>`

Behaviour, each case explicit:
- No handshake file → throw `TIER_UNAVAILABLE` naming the remedy (start the editor with the addon enabled). This is the common case and its message is the one users will see most.
- Handshake file present but nothing listening (stale file, editor died) → `TIER_UNAVAILABLE`, and the message must say the file was found but the port refused, because that is a different fix from "no editor running" (P39).
- Connect succeeds, command returns `ok: false` → surface the addon's `error` and `code` verbatim; do not re-word them.
- Timeout → reject with a clear error; **never leave the socket open**.
- The response is newline-delimited JSON; a partial line must be buffered until complete, not parsed early.

- [ ] **Step 1: Write failing tests** against a stub TCP server in-process (no Godot needed) covering: happy path; a response split across two TCP packets mid-JSON; a server that accepts and never replies (timeout); a stale handshake with a closed port; a missing handshake file; and a malformed handshake file.
- [ ] **Step 2-5: Run, implement, full suite, commit**

---

## Task 3: The five tools

**Files:** Create `src/tools/editor.ts`; Modify `src/server.ts`; Test `tests/tools/editor.test.ts`

| Tool | Op | Notes |
|---|---|---|
| `editor_state` | `editor_state` | open scenes, edited scene, Godot version, bridge pid |
| `get_selected_node` | `selection` | **P38:** empty selection is `ok: true` with an explicit `selected: []`, NOT a failure |
| `live_scene_tree` | `scene_tree` | name, class, depth; fails clearly when no scene is open |
| `open_scene_in_editor` | `open_scene` | path validated through `resolveInProject` |
| `execute_editor_script` | `eval` | see below |

`execute_editor_script` **must be honest about what it is.** Its description states plainly that it executes arbitrary GDScript inside the user's editor process. A compile failure is a normal reported result (`code: "compile_failed"`), not a tool crash.

- [ ] **Step 1: Write failing tests** with the bridge client stubbed. Cover each tool's success shape, its `TIER_UNAVAILABLE` path, and specifically: an empty selection is `ok: true`; a compile failure is a reported result; a scene path outside the project is refused.
- [ ] **Step 2-5: Run, implement, full suite, commit**

---

## Task 4: Integration against a real editor

**Files:** Create `tests/integration/tier-c.test.ts`

Its own file: the gate is a real Godot binary AND a launched editor, distinct from Tier B (binary only) and Tier D (binary + display).

The harness must: copy `addon/godot_mcp/` into a temp project, enable it in `project.godot`, launch `--headless --editor` **detached in its own process group**, wait for `.godot/mcp_bridge.json` to appear (poll, do not sleep a fixed time), run the tests, then **kill the process group** in an `afterAll` that runs even on failure. P20/P21 recorded that editors do not exit on their own; a leaked editor per test run is not acceptable.

Cases: `editor_state` before and after `open_scene_in_editor` (assert `edited` flips `null` → the scene name — the measured behaviour); `live_scene_tree` returning the real tree with classes; an empty selection reported `ok: true`; `execute_editor_script` returning `42` for `return 6*7`; a syntax error reported as `compile_failed`; and a bad token rejected as `unauthorized`.

- [ ] **Steps: write, run both gated and ungated, paste both, commit**

---

## Done criteria

- `npm test` green; gated run green with a real binary; no editor process survives the run.
- `tsc --noEmit` clean on both tsconfigs; both pre-existing gates byte-unmodified.
- 50 tools registered, every input field described.
- "No editor running" and "editor running but unreachable" are distinct messages.
- An empty selection is a successful answer, not a failure.
- The bridge refuses unauthenticated commands.
- No new standing items; anything found and deliberately not fixed is recorded with its reason.
