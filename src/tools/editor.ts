import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { bridgeRequest, BridgeTimeoutError } from "../bridge/client.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { ok, fail, requireProjectRoot } from "./shared.js";
import type { ToolReport, Finding } from "./report.js";
// Reports here extend ToolReport (per the brief) but are not built with `baseReport` — that
// helper assembles its fields from a runProcess RunResult, and every op in this file talks to the
// editor bridge over TCP instead of spawning a process. Fields are assembled directly from the
// bridge's own reply and this file's own wall-clock timing instead.

/**
 * The five Tier C editor tools: a thin bridge over the `godot_mcp` GDScript editor addon (see
 * README.md for install steps) via `bridgeRequest`. Every op here is a single request/reply
 * round trip — there is no process to spawn and no marker stream to parse, unlike every Tier B
 * tool in this codebase.
 *
 * P38 (the distinction most likely to get implemented backwards): `get_selection()` is ALWAYS
 * empty in a headless editor, because selecting a node is a UI act nothing scripted ever performs.
 * An empty selection is therefore a SUCCESSFUL answer — `ok: true`, `selected: []` — not a failure
 * and not TIER_UNAVAILABLE. This file never infers "bridge unavailable" from an empty array; that
 * signal comes exclusively from `bridgeRequest` itself rejecting (handshake missing/stale/timed
 * out), which happens before any of these functions ever construct a report at all.
 *
 * Every op's own `ok`/`code`/`error` fields (verified against a real headless editor in Tasks 1/2)
 * are surfaced VERBATIM into the report — as `ok`, and as one `Finding` carrying the addon's own
 * `code` and `error` string — never re-worded or re-coded into one of this project's own
 * ErrorCodes. There is no twelfth error code: a bridge-reported failure is not thrown as a
 * GodotMcpError at all, it is returned as `ok: false` with a finding, exactly like every other
 * Tier B/C summariser in this codebase reports a failed run.
 */

// ---------------------------------------------------------------------------------------------
// Narrow, defensive readers over the bridge's untyped JSON reply. The addon is a trusted
// first-party component and its measured replies are exactly the shapes read below, but the reply
// crosses a process boundary as `Record<string, unknown>` — these never trust a field's shape
// without checking it, matching every other summariser in this codebase (visual.ts/replay.ts).
// ---------------------------------------------------------------------------------------------

function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asNumber(v: unknown): number | null {
  return typeof v === "number" ? v : null;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function bridgeOk(resp: Record<string, unknown>): boolean {
  return resp.ok === true;
}

/** Surfaces the addon's own `code`/`error` verbatim as one Finding — never re-worded, per the
 * brief's instruction to surface these exactly as measured. */
function bridgeErrorFinding(resp: Record<string, unknown>): Finding {
  return {
    severity: "error",
    source: "godot",
    message: asString(resp.error) ?? "Bridge request failed with no error message.",
    file: null,
    line: null,
    column: null,
    code: asString(resp.code),
  };
}

/**
 * A bridge timeout means the editor WAS reachable and simply did not reply within the budget —
 * distinct from every other bridge failure, which means no editor was reachable at all. Unlike
 * those, this must never discard the report: the caller gets `ok: false, timedOut: true` and a
 * finding explaining why, exactly like every process-spawning tool in this codebase reports a
 * timeout, instead of the whole call rejecting with a bare error the way it did before this fix
 * (when `timedOut` was hardcoded `false` and unreachable in every one of these five reports).
 */
function bridgeTimeoutFinding(e: BridgeTimeoutError): Finding {
  return {
    severity: "error",
    source: "godot",
    message: e.message,
    file: null,
    line: null,
    column: null,
    code: "bridge_timeout",
  };
}

// ---------------------------------------------------------------------------------------------
// editor_state
// ---------------------------------------------------------------------------------------------

export interface EditorStateReport extends ToolReport {
  openScenes: string[];
  edited: string | null;
  godot: string | null;
  pid: number | null;
}

function buildEditorStateReport(resp: Record<string, unknown>, durationMs: number): EditorStateReport {
  const okResult = bridgeOk(resp);
  return {
    ok: okResult,
    findings: okResult ? [] : [bridgeErrorFinding(resp)],
    timedOut: false,
    durationMs,
    command: "bridge:editor_state",
    openScenes: asStringArray(resp.open_scenes),
    edited: asString(resp.edited),
    godot: asString(resp.godot),
    pid: asNumber(resp.pid),
  };
}

export async function getEditorState(projectRoot: string, timeoutMs?: number): Promise<EditorStateReport> {
  const start = Date.now();
  try {
    const resp = await bridgeRequest(projectRoot, "editor_state", undefined, { timeoutMs });
    return buildEditorStateReport(resp, Date.now() - start);
  } catch (e) {
    if (e instanceof BridgeTimeoutError) {
      return {
        ok: false,
        findings: [bridgeTimeoutFinding(e)],
        timedOut: true,
        durationMs: Date.now() - start,
        command: "bridge:editor_state",
        openScenes: [],
        edited: null,
        godot: null,
        pid: null,
      };
    }
    throw e;
  }
}

export const EDITOR_STATE_DESCRIPTION =
  "Reports the live state of the user's running Godot editor: which scenes are open, which one is " +
  "currently being edited, the editor's Godot version, and the bridge's process id. Requires the " +
  "godot_mcp editor addon to be installed and enabled for this project (see README.md) — fails " +
  "with TIER_UNAVAILABLE, not a generic error, when no editor is reachable.";

// ---------------------------------------------------------------------------------------------
// get_selected_node
// ---------------------------------------------------------------------------------------------

export interface SelectionReport extends ToolReport {
  selected: string[];
}

function buildSelectionReport(resp: Record<string, unknown>, durationMs: number): SelectionReport {
  const okResult = bridgeOk(resp);
  return {
    ok: okResult,
    findings: okResult ? [] : [bridgeErrorFinding(resp)],
    timedOut: false,
    durationMs,
    command: "bridge:selection",
    selected: asStringArray(resp.selected),
  };
}

export async function getSelectedNode(projectRoot: string, timeoutMs?: number): Promise<SelectionReport> {
  const start = Date.now();
  try {
    const resp = await bridgeRequest(projectRoot, "selection", undefined, { timeoutMs });
    return buildSelectionReport(resp, Date.now() - start);
  } catch (e) {
    if (e instanceof BridgeTimeoutError) {
      return {
        ok: false,
        findings: [bridgeTimeoutFinding(e)],
        timedOut: true,
        durationMs: Date.now() - start,
        command: "bridge:selection",
        selected: [],
      };
    }
    throw e;
  }
}

/** P38: an empty selection is the NORMAL result in a headless editor — selecting a node in the
 * editor UI is a human act nothing scripted performs, so `selected: []` is what every genuinely
 * successful call to this tool reports by default. Documented plainly so a caller does not read
 * an empty array as evidence the bridge is broken. */
export const GET_SELECTED_NODE_DESCRIPTION =
  "Reports the nodes currently selected in the user's running Godot editor. An empty selection " +
  "(`selected: []`) is reported as `ok: true` — it is the NORMAL result whenever nothing has been " +
  "clicked in the editor's Scene panel (a headless editor session in particular will always report " +
  "this), not a failure and not evidence the bridge is unavailable. A genuinely unreachable bridge " +
  "fails the call outright with TIER_UNAVAILABLE instead of returning an empty selection.";

// ---------------------------------------------------------------------------------------------
// live_scene_tree
// ---------------------------------------------------------------------------------------------

export interface SceneTreeNode {
  name: string;
  class: string;
  depth: number;
}

export interface SceneTreeReport extends ToolReport {
  tree: SceneTreeNode[];
}

function parseTreeEntry(v: unknown): SceneTreeNode | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.name !== "string" || typeof o.class !== "string" || typeof o.depth !== "number") return null;
  return { name: o.name, class: o.class, depth: o.depth };
}

function buildSceneTreeReport(resp: Record<string, unknown>, durationMs: number): SceneTreeReport {
  const okResult = bridgeOk(resp);
  const tree =
    okResult && Array.isArray(resp.tree)
      ? resp.tree.map(parseTreeEntry).filter((e): e is SceneTreeNode => e !== null)
      : [];
  return {
    ok: okResult,
    findings: okResult ? [] : [bridgeErrorFinding(resp)],
    timedOut: false,
    durationMs,
    command: "bridge:scene_tree",
    tree,
  };
}

export async function getLiveSceneTree(projectRoot: string, timeoutMs?: number): Promise<SceneTreeReport> {
  const start = Date.now();
  try {
    const resp = await bridgeRequest(projectRoot, "scene_tree", undefined, { timeoutMs });
    return buildSceneTreeReport(resp, Date.now() - start);
  } catch (e) {
    if (e instanceof BridgeTimeoutError) {
      return {
        ok: false,
        findings: [bridgeTimeoutFinding(e)],
        timedOut: true,
        durationMs: Date.now() - start,
        command: "bridge:scene_tree",
        tree: [],
      };
    }
    throw e;
  }
}

export const LIVE_SCENE_TREE_DESCRIPTION =
  "Reads the node tree of the scene currently open in the user's running Godot editor — name, " +
  "class, and depth for every node, in the addon's own depth-first order. Fails clearly with the " +
  "addon's own `no_scene_open` code/error, surfaced verbatim, when no scene is open in the editor.";

// ---------------------------------------------------------------------------------------------
// open_scene_in_editor
// ---------------------------------------------------------------------------------------------

export interface OpenSceneReport extends ToolReport {
  opened: string | null;
}

function buildOpenSceneReport(resp: Record<string, unknown>, durationMs: number): OpenSceneReport {
  const okResult = bridgeOk(resp);
  return {
    ok: okResult,
    findings: okResult ? [] : [bridgeErrorFinding(resp)],
    timedOut: false,
    durationMs,
    command: "bridge:open_scene",
    opened: asString(resp.opened),
  };
}

/** `scene` (a path, not caller data with a legitimate reason to span lines) is rejected on an
 * embedded newline BEFORE the call — matching visual.ts/replay.ts's NO_NEWLINE_RE convention.
 * `code` is deliberately NOT checked against this (see M2 in the phase review): a newline there
 * is legitimate multi-line GDScript, and JSON-encoding already prevents it from corrupting the
 * wire's framing. `bridgeRequest` also rejects newlines internally for `scene`/`path`, but only
 * for values that are ALREADY typeof "string" (its own args loop skips typechecking anything
 * else) — Phase 4b found four sibling fields elsewhere in this codebase that relied on a regex's
 * silent ToString coercion to paper over a missing `typeof` check, so `scene` gets its own
 * explicit `typeof` guard first here too, not just a regex. */
const NO_NEWLINE_RE = /^[^\r\n]*$/;

export async function openSceneInEditor(
  projectRoot: string,
  scene: string,
  timeoutMs?: number
): Promise<OpenSceneReport> {
  if (typeof scene !== "string") {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `scene must be a string naming a scene path; got ${typeof scene}.`
    );
  }
  if (!NO_NEWLINE_RE.test(scene)) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `scene must not contain a newline or carriage return: it is sent to the editor bridge as the ` +
        `path to open, and the bridge wire protocol is one JSON object per line.`
    );
  }

  // Path jail first, exactly as every other tool in this codebase resolves a caller-supplied path
  // before doing anything else with it: throws PATH_OUTSIDE_PROJECT if `scene` escapes the project
  // root, directly or through a symlink.
  resolveInProject(projectRoot, scene);

  const resScene = scene.startsWith("res://") ? scene : `res://${scene.replace(/^\/+/, "")}`;

  const start = Date.now();
  try {
    const resp = await bridgeRequest(projectRoot, "open_scene", { path: resScene }, { timeoutMs });
    return buildOpenSceneReport(resp, Date.now() - start);
  } catch (e) {
    if (e instanceof BridgeTimeoutError) {
      return {
        ok: false,
        findings: [bridgeTimeoutFinding(e)],
        timedOut: true,
        durationMs: Date.now() - start,
        command: "bridge:open_scene",
        opened: null,
      };
    }
    throw e;
  }
}

export const OPEN_SCENE_IN_EDITOR_DESCRIPTION =
  "Opens a scene in the user's running Godot editor, exactly as if the user had double-clicked it " +
  "in the FileSystem panel. `scene` is resolved through the project path jail before anything is " +
  "sent to the editor — a path outside the project root is refused with PATH_OUTSIDE_PROJECT rather " +
  "than reaching the bridge at all. If the scene does not exist, the addon's own `no_such_scene` " +
  "code/error is surfaced verbatim.";

// ---------------------------------------------------------------------------------------------
// execute_editor_script
// ---------------------------------------------------------------------------------------------

export interface EvalReport extends ToolReport {
  result: string | null;
  godotError: number | null;
}

function buildEvalReport(resp: Record<string, unknown>, durationMs: number): EvalReport {
  const okResult = bridgeOk(resp);
  return {
    ok: okResult,
    findings: okResult ? [] : [bridgeErrorFinding(resp)],
    timedOut: false,
    durationMs,
    command: "bridge:eval",
    result: asString(resp.result),
    godotError: asNumber(resp.godot_error),
  };
}

export async function executeEditorScript(
  projectRoot: string,
  code: string,
  timeoutMs?: number
): Promise<EvalReport> {
  if (typeof code !== "string") {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `code must be a string of GDScript to execute; got ${typeof code}.`
    );
  }
  // M2: no newline ban here. JSON.stringify escapes an embedded newline as the two characters
  // `\` `n`, which never reaches the wire's framing (one JSON object per line) — verified live,
  // multi-line GDScript round-trips and executes correctly. The `;`-joined single-line workaround
  // this used to require is actively unsafe: GDScript folds a `;`-separated statement into the
  // PRECEDING block header, so e.g. `for i in 5: n+=1; return n` silently returns after the first
  // iteration with `ok: true` and no error. Do not reintroduce either the ban or that advice.

  const start = Date.now();
  try {
    const resp = await bridgeRequest(projectRoot, "eval", { code }, { timeoutMs, allowNewlinesIn: ["code"] });
    return buildEvalReport(resp, Date.now() - start);
  } catch (e) {
    if (e instanceof BridgeTimeoutError) {
      return {
        ok: false,
        findings: [bridgeTimeoutFinding(e)],
        timedOut: true,
        durationMs: Date.now() - start,
        command: "bridge:eval",
        result: null,
        godotError: null,
      };
    }
    throw e;
  }
}

/** This tool must be honest about what it is: it runs arbitrary, caller-supplied GDScript inside
 * the user's own editor process, with that process's full privileges — not a sandbox, not a
 * simulation. A GDScript compile error is a normal, expected outcome of that (the addon's own
 * `compile_failed` code plus its `godot_error` value), reported as `ok: false` with those fields
 * carried verbatim — never thrown as a tool crash and never re-worded. */
export const EXECUTE_EDITOR_SCRIPT_DESCRIPTION =
  "Executes arbitrary GDScript inside the user's running Godot editor process, via the editor " +
  "addon (see README.md to install it). `code` becomes the body of a function run in-process — it " +
  "can read and mutate live editor state, the currently open scene, and anything else reachable " +
  "from GDScript, with the same privileges as the editor itself. This is not a sandbox. `code` may " +
  "be multiple lines; each continuation line must include its own leading indentation (the code " +
  "runs as the body of a generated function), e.g. \"var a = 20\\n\\tvar b = 22\\n\\treturn a + b\". " +
  "Do NOT join statements with `;` to avoid newlines — GDScript folds a `;`-joined statement into " +
  "the preceding block header, so e.g. a `for`/`while`/`if` written that way can silently execute " +
  "only its first iteration and still report `ok: true`. End with `return <expr>` to get a value " +
  "back. A GDScript compile error is a normal reported result — `ok: false`, the addon's own " +
  "`code: \"compile_failed\"` and `godot_error` value — not a tool crash.";

// ---------------------------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------------------------

const PROJECT_FIELD = z
  .string()
  .optional()
  .describe("Project root; defaults to discovery from the working directory. Must itself contain a project.godot.");

// M3: matches replay_input's timeout_ms (replay.ts) — the bridge's 5s default is otherwise a hard
// ceiling no caller can raise, so any editor-side operation slower than that becomes unreachable.
const TIMEOUT_MS_FIELD = z
  .number()
  .int()
  .min(1000)
  .max(3600000)
  .optional()
  .describe(
    "Maximum milliseconds to wait for the editor bridge to reply; default 5000. A timeout means " +
      "the editor was reachable and may still be working — it is reported as `ok: false, " +
      "timedOut: true`, not TIER_UNAVAILABLE."
  );

export function registerEditorTools(server: McpServer): void {
  server.registerTool(
    "editor_state",
    {
      description: EDITOR_STATE_DESCRIPTION,
      inputSchema: { project: PROJECT_FIELD, timeout_ms: TIMEOUT_MS_FIELD },
    },
    async ({ project, timeout_ms }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await getEditorState(root, timeout_ms);
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "get_selected_node",
    {
      description: GET_SELECTED_NODE_DESCRIPTION,
      inputSchema: { project: PROJECT_FIELD, timeout_ms: TIMEOUT_MS_FIELD },
    },
    async ({ project, timeout_ms }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await getSelectedNode(root, timeout_ms);
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "live_scene_tree",
    {
      description: LIVE_SCENE_TREE_DESCRIPTION,
      inputSchema: { project: PROJECT_FIELD, timeout_ms: TIMEOUT_MS_FIELD },
    },
    async ({ project, timeout_ms }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await getLiveSceneTree(root, timeout_ms);
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "open_scene_in_editor",
    {
      description: OPEN_SCENE_IN_EDITOR_DESCRIPTION,
      inputSchema: {
        scene: z
          .string()
          .regex(NO_NEWLINE_RE, "must not contain a newline or carriage return")
          .describe(
            'Scene to open in the editor, e.g. "res://scenes/Main.tscn" or a path relative to the ' +
              "project root. Resolved through the project path jail; must land inside the project root."
          ),
        project: PROJECT_FIELD,
        timeout_ms: TIMEOUT_MS_FIELD,
      },
    },
    async ({ scene, project, timeout_ms }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await openSceneInEditor(root, scene, timeout_ms);
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "execute_editor_script",
    {
      description: EXECUTE_EDITOR_SCRIPT_DESCRIPTION,
      inputSchema: {
        code: z
          .string()
          .describe(
            "GDScript to execute inside the editor process, run as the body of a generated " +
              'function, e.g. "return 21 + 21". May be multiple lines — each continuation line ' +
              'must include its own leading indentation, e.g. "var a = 20\\n\\tvar b = 22\\n\\t' +
              'return a + b". Do not join statements with `;` to avoid newlines: GDScript folds a ' +
              "`;`-joined statement into the preceding block header, which silently runs only the " +
              "first iteration of a `for`/`while` written that way. End with `return <expr>` to " +
              "get a value back."
          ),
        project: PROJECT_FIELD,
        timeout_ms: TIMEOUT_MS_FIELD,
      },
    },
    async ({ code, project, timeout_ms }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await executeEditorScript(root, code, timeout_ms);
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
