import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import {
  parseSceneFile, serializeSceneFile, setEntry, removeEntry, entriesOf, makeBlock, appendBlankLine, quote, unquote,
  type SceneBlock,
} from "../scene/model.js";
import { readTextFile, writeTextFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

const FILE = "res://project.godot";

async function readProjectBlocks(projectRoot: string): Promise<SceneBlock[]> {
  // readTextFile applies the symlink-resolving jail; reading with fs directly would follow an
  // in-project link pointing outside. A PATH_OUTSIDE_PROJECT from it must NOT be swallowed —
  // only a genuinely absent file means "this is not a Godot project".
  try {
    return parseSceneFile(await readTextFile(projectRoot, FILE));
  } catch (e) {
    if (e instanceof GodotMcpError && e.code === "FILE_NOT_FOUND") {
      throw new GodotMcpError("PROJECT_NOT_FOUND", `No project.godot under ${projectRoot}.`);
    }
    throw e;
  }
}

function sectionOf(block: SceneBlock): string | null {
  return block.type;
}

export async function getProjectSettings(projectRoot: string): Promise<Record<string, string>> {
  const blocks = await readProjectBlocks(projectRoot);
  const out: Record<string, string> = {};
  for (const block of blocks) {
    const section = sectionOf(block);
    for (const e of entriesOf(block)) out[section ? `${section}/${e.key}` : e.key] = e.value;
  }
  return out;
}

function splitSetting(key: string): { section: string | null; entryKey: string } {
  const i = key.indexOf("/");
  if (i === -1) return { section: null, entryKey: key };
  return { section: key.slice(0, i), entryKey: key.slice(i + 1) };
}

function findOrCreateSection(blocks: SceneBlock[], section: string | null): SceneBlock {
  // Top-level keys live in the preamble: the leading block with no heading. A real project.godot
  // always opens with `config_version=N`, so its preamble is non-empty and is retained by the
  // parser. Guard anyway rather than trusting blocks[0] to be headingless.
  if (section === null) {
    const preamble = blocks[0];
    if (preamble && preamble.type === null) return preamble;
    const fresh: SceneBlock = makeBlock({ type: null });
    blocks.unshift(fresh);
    return fresh;
  }

  const existing = blocks.find((b) => b.type === section);
  if (existing) return existing;

  // Godot writes a blank line between a section heading and its first key, so this block gets
  // one raw blank item up front — the item sequence's first line, ahead of the first entry.
  const block: SceneBlock = makeBlock({ type: section });
  appendBlankLine(block);
  const previous = blocks.at(-1);
  if (previous) appendBlankLine(previous);
  blocks.push(block);
  return block;
}

/**
 * Placement policy for a new key in a project.godot section, decided explicitly here rather
 * than inferred by `setEntry` (which no longer infers anything from block shape — see its
 * `SetEntryOptions` doc in model.ts).
 *
 * A section's very first key must land AFTER Godot's heading-to-first-key blank line, so that
 * blank stays where Godot put it (`insert: "at-end"`, since nothing has been appended yet, the
 * end of `items` IS right after that blank). Every subsequent key must land BEFORE the block's
 * own trailing separator — the blank line ending the section, ahead of the next heading — same
 * as every `.tscn` caller (`insert: "before-trailing-blank"`, the default). Pinned by
 * project-config.test.ts: "writes the exact bytes Godot would for a brand-new section's first
 * key (regression)" for the empty case, and "keeps a blank line before the next [section]
 * heading when adding a setting (regression)" for the non-empty case.
 */
function projectGodotInsertPolicy(block: SceneBlock): "before-trailing-blank" | "at-end" {
  return entriesOf(block).length === 0 ? "at-end" : "before-trailing-blank";
}

async function writeProjectBlocks(
  projectRoot: string,
  blocks: SceneBlock[],
  dryRun: boolean
): Promise<WriteResult> {
  return writeTextFile(projectRoot, FILE, serializeSceneFile(blocks), dryRun);
}

export async function setProjectSetting(
  projectRoot: string,
  key: string,
  value: string | null,
  dryRun: boolean
): Promise<WriteResult> {
  const blocks = await readProjectBlocks(projectRoot);
  const { section, entryKey } = splitSetting(key);
  const block = findOrCreateSection(blocks, section);
  if (value === null) removeEntry(block, entryKey);
  else setEntry(block, entryKey, value, { sep: entriesOf(block)[0]?.sep ?? "=", insert: projectGodotInsertPolicy(block) });
  return writeProjectBlocks(projectRoot, blocks, dryRun);
}

export async function listAutoloads(
  projectRoot: string
): Promise<Array<{ name: string; path: string; singleton: boolean }>> {
  const blocks = await readProjectBlocks(projectRoot);
  const section = blocks.find((b) => b.type === "autoload");
  if (!section) return [];

  return entriesOf(section).map((e) => {
    const raw = unquote(e.value) ?? "";
    const singleton = raw.startsWith("*");
    return { name: e.key, path: singleton ? raw.slice(1) : raw, singleton };
  });
}

export async function setAutoload(
  projectRoot: string,
  name: string,
  scriptPath: string | null,
  dryRun: boolean,
  singleton = true
): Promise<WriteResult> {
  const blocks = await readProjectBlocks(projectRoot);
  const section = findOrCreateSection(blocks, "autoload");
  if (scriptPath === null) removeEntry(section, name);
  else
    setEntry(section, name, quote(`${singleton ? "*" : ""}${scriptPath}`), {
      sep: entriesOf(section)[0]?.sep ?? "=",
      insert: projectGodotInsertPolicy(section),
    });
  return writeProjectBlocks(projectRoot, blocks, dryRun);
}

export async function listInputActions(
  projectRoot: string
): Promise<Array<{ name: string; raw: string }>> {
  const blocks = await readProjectBlocks(projectRoot);
  const section = blocks.find((b) => b.type === "input");
  return section ? entriesOf(section).map((e) => ({ name: e.key, raw: e.value })) : [];
}

/**
 * A single input event bound to an action. Scope is deliberately narrow: `InputEventKey` by
 * `physical_keycode` is the only class whose Godot 4.7 ConfigFile serialization has been
 * observed (read from a real project.godot, and confirmed against Godot 4.7.1's own ConfigFile
 * writer). Every other class — InputEventJoypadButton, InputEventMouseButton,
 * InputEventJoypadMotion, etc. — is refused by `setInputAction` rather than guessed; guessing at
 * an unobserved serialization is exactly what deferred this tool in the first place.
 */
export interface InputEventSpec {
  class: "InputEventKey";
  physical_keycode: number;
}

export interface InputActionSpec {
  /** Defaults to 0.5, matching Godot's own default for a newly-created action. */
  deadzone?: number;
  events: InputEventSpec[];
}

/**
 * Render a float the way Godot's Variant writer does: a value with no fractional part still
 * gets a trailing ".0" (confirmed against Godot 4.7.1: `deadzone=1.0` writes as "1.0", not "1"),
 * because the field is statically typed as float in the Dictionary Godot serializes. Any other
 * value round-trips through JS's own shortest-round-trip formatting, which agrees with Godot's
 * writer for the deadzone values this tool actually produces (its own default, and whatever a
 * caller passes through untransformed).
 */
function formatFloat(n: number): string {
  return Number.isInteger(n) ? `${n}.0` : String(n);
}

/**
 * Render one event's field lines (no surrounding braces), keys in the alphabetical order Godot's
 * ConfigFile writer sorts a Dictionary's keys into — confirmed against Godot 4.7.1 by writing the
 * same event with fields set in a different order and observing identical, sorted output.
 */
function renderEventFields(ev: InputEventSpec): string[] {
  return [
    `"class": "${ev.class}",`,
    `"physical_keycode": ${ev.physical_keycode},`,
    `"resource_local_to_scene": false`,
  ];
}

/**
 * Render the `"events": [...]` line(s). An empty array stays on one line (`"events": []`), as
 * Godot writes it. With events present, each dict opens with `{` at the end of the previous
 * line and closes with `}` immediately followed by `, {` for the next element on the SAME
 * line — confirmed against Godot 4.7.1's own ConfigFile writer for a two-event action; every
 * observed real project.godot only had one event per action, so the single-event shape is
 * pinned by that corpus and the multi-event shape by this direct probe.
 */
function renderEventsLines(events: InputEventSpec[]): string[] {
  if (events.length === 0) return [`"events": []`];
  const lines: string[] = [`"events": [{`];
  events.forEach((ev, i) => {
    lines.push(...renderEventFields(ev));
    if (i < events.length - 1) lines.push(`}, {`);
  });
  lines.push(`}]`);
  return lines;
}

/**
 * Render an input action's full value text — everything after `name=` — exactly as Godot's
 * ConfigFile writer emits it: the value opens on the assignment line with `{`, every nested
 * brace/bracket opens at end-of-line, and continuation lines are not indented. Throws
 * PARSE_FAILED, naming the class, for any event whose class is not InputEventKey.
 */
function renderInputActionValue(action: InputActionSpec, ending: "\n" | "\r\n"): string {
  for (const ev of action.events) {
    if (ev.class !== "InputEventKey") {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `Cannot write an input event of class "${ev.class}": only InputEventKey is currently ` +
          `supported. Its Godot 4.7 ConfigFile serialization has not been observed, and ` +
          `guessing at it is exactly the mistake that deferred this tool before. Reading ` +
          `actions that already use this class still works; only writing them is refused.`
      );
    }
  }
  const deadzone = action.deadzone ?? 0.5;
  const lines = ["{", `"deadzone": ${formatFloat(deadzone)},`, ...renderEventsLines(action.events), "}"];
  return lines.join(ending);
}

/**
 * Set, replace, or remove one input action. `action === null` removes it; removing a name that
 * is not bound, or that doesn't exist because the project has no [input] section at all,
 * succeeds without changing the file (mirrors `setProjectSetting`/`setAutoload`'s no-op-remove
 * contract) — the section is only created on the write path, never merely to look for a key to
 * remove from it.
 */
export async function setInputAction(
  projectRoot: string,
  name: string,
  action: InputActionSpec | null,
  dryRun: boolean
): Promise<WriteResult> {
  const blocks = await readProjectBlocks(projectRoot);
  if (action === null) {
    const existing = blocks.find((b) => b.type === "input");
    if (existing) removeEntry(existing, name);
  } else {
    const ending = blocks[0]?.lineEnding ?? "\n";
    const value = renderInputActionValue(action, ending);
    const section = findOrCreateSection(blocks, "input");
    setEntry(section, name, value, {
      sep: entriesOf(section)[0]?.sep ?? "=",
      insert: projectGodotInsertPolicy(section),
    });
  }
  return writeProjectBlocks(projectRoot, blocks, dryRun);
}

export function registerProjectConfigTools(server: McpServer): void {
  server.registerTool(
    "get_project_settings",
    {
      description: 'Read every project setting, keyed the way Godot names them, e.g. "application/config/name".',
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ project }) => {
      try {
        return ok(await getProjectSettings(requireProjectRoot(project)));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "set_project_setting",
    {
      description:
        'Set or remove one project setting. `value` is a raw literal as stored in project.godot — ' +
        '"640", "\\"Pyro3\\"". Omit `value` to remove the setting. Creates the section if needed. ' +
        "Removing a key that does not exist succeeds without changing the file.",
      inputSchema: {
        key: z.string().describe(
          'Setting key in "section/name" form, e.g. "display/window/size/viewport_width". A key with no ' +
            'slash is stored at the top level, ahead of any [section].'
        ),
        value: z.string().optional().describe(
          'Raw literal exactly as it appears in project.godot, e.g. "640", "\\"Pyro3\\"" (quotes included). ' +
            "Omit to remove the setting."
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ key, value, project, dry_run }) => {
      try {
        return ok(await setProjectSetting(requireProjectRoot(project), key, value ?? null, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "list_autoloads",
    {
      description: "List autoload singletons: name, script path, and whether it is registered as a singleton.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ project }) => {
      try {
        return ok(await listAutoloads(requireProjectRoot(project)));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "add_autoload",
    {
      description: "Register an autoload. Registers it as a singleton unless `singleton` is false.",
      inputSchema: {
        name: z.string().describe('Autoload name, e.g. "GameState". This becomes the global variable name.'),
        path: z.string().describe('Script or scene path, e.g. "res://autoload/GameState.cs".'),
        singleton: z.boolean().default(true).describe(
          'Register with the "*" singleton marker Godot uses for autoloads, rather than as a plain preload.'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ name, path: scriptPath, singleton, project, dry_run }) => {
      try {
        return ok(await setAutoload(requireProjectRoot(project), name, scriptPath, dry_run, singleton));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "remove_autoload",
    {
      description:
        "Remove an autoload registration. Removing a name that is not registered succeeds without " +
        "changing the file.",
      inputSchema: {
        name: z.string().describe('Autoload name to remove, e.g. "GameState".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ name, project, dry_run }) => {
      try {
        return ok(await setAutoload(requireProjectRoot(project), name, null, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "list_input_actions",
    {
      description: "List input actions with their raw definitions.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ project }) => {
      try {
        return ok(await listInputActions(requireProjectRoot(project)));
      } catch (e) {
        return fail(e);
      }
    }
  );

  const inputEventSchema = z.object({
    class: z.string().describe(
      'Event class. Only "InputEventKey" is currently supported; any other class is refused ' +
        "with PARSE_FAILED rather than guessed at, since its serialization has not been observed."
    ),
    physical_keycode: z.number().int().describe(
      "Godot Key enum value for the physical key, e.g. 87 for W, 4194305 for Escape."
    ),
  });

  server.registerTool(
    "set_input_action",
    {
      description:
        "Create or replace an input action's key bindings, writing Godot's exact ConfigFile layout for " +
        '"[input]" entries. Scope is deliberately narrow: only InputEventKey events (by physical_keycode) ' +
        "are supported; any other event class is refused rather than guessed at. Creates the [input] " +
        "section if needed. Reading actions bound to unsupported classes (via list_input_actions) is " +
        "unaffected — only writing them is refused.",
      inputSchema: {
        name: z.string().describe('Action name, e.g. "move_up".'),
        events: z.array(inputEventSchema).describe(
          "Key bindings for this action, in order. An empty array is valid (an action with no bound keys)."
        ),
        deadzone: z.number().optional().describe(
          "Analog deadzone for this action. Defaults to 0.5, matching Godot's own default."
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ name, events, deadzone, project, dry_run }) => {
      try {
        // `class` is validated at runtime by setInputAction/renderInputActionValue (PARSE_FAILED
        // for anything but "InputEventKey"), not narrowed by the schema — the schema takes a
        // plain string so an unsupported class reaches that check instead of a generic zod
        // rejection, which is what lets the error name the offending class.
        return ok(
          await setInputAction(requireProjectRoot(project), name, { deadzone, events: events as InputEventSpec[] }, dry_run)
        );
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "remove_input_action",
    {
      description:
        "Remove an input action. Removing a name that is not bound, or that doesn't exist because the " +
        "project has no [input] section at all, succeeds without changing the file.",
      inputSchema: {
        name: z.string().describe('Action name to remove, e.g. "move_up".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ name, project, dry_run }) => {
      try {
        return ok(await setInputAction(requireProjectRoot(project), name, null, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
