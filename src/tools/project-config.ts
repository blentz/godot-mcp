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
      description:
        "List input actions with their raw definitions. Read-only: writing input events is deferred until " +
        "Godot's InputEvent serialization has been probed rather than guessed.",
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
}
