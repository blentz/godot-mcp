import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { setEntry, quote } from "../scene/model.js";
import { buildNodeTree, findNode, joinNodePath } from "../scene/tree.js";
import { ensureExtResource } from "../scene/resources.js";
import { makeNodeBlock, insertNodeBlock } from "../scene/edit.js";
import {
  existsInProject, readSceneFile, readTextFile, writeSceneFile, type WriteResult,
} from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

/**
 * Godot writes "Player.cs.uid" beside "Player.cs". Reuse it; never invent one.
 * Reads through the jail so a sidecar symlinked out of the project is refused, not followed.
 */
export async function readSidecarUid(projectRoot: string, resPath: string): Promise<string | null> {
  try {
    const text = (await readTextFile(projectRoot, `${resPath}.uid`)).trim();
    return text.startsWith("uid://") ? text : null;
  } catch {
    return null;
  }
}

async function requireFile(projectRoot: string, resPath: string, what: string): Promise<void> {
  if (!(await existsInProject(projectRoot, resPath))) {
    throw new GodotMcpError("FILE_NOT_FOUND", `${what} not found: ${resPath}.`);
  }
}

export async function attachScript(
  projectRoot: string,
  scene: string,
  node: string,
  script: string,
  dryRun: boolean
): Promise<WriteResult> {
  await requireFile(projectRoot, script, "Script");

  const blocks = await readSceneFile(projectRoot, scene);
  const target = findNode(buildNodeTree(blocks), node);
  if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);

  const id = ensureExtResource(blocks, {
    type: "Script",
    path: script,
    uid: await readSidecarUid(projectRoot, script),
  });
  setEntry(blocks[target.blockIndex], "script", `ExtResource(${quote(id)})`);

  return writeSceneFile(projectRoot, scene, blocks, dryRun);
}

export async function instanceScene(
  projectRoot: string,
  scene: string,
  instance: string,
  name: string,
  parent: string,
  dryRun: boolean
): Promise<WriteResult & { node: string }> {
  await requireFile(projectRoot, instance, "Scene to instance");

  const blocks = await readSceneFile(projectRoot, scene);
  const tree = buildNodeTree(blocks);
  if (!findNode(tree, parent)) {
    throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${parent}" in ${scene}.`);
  }
  const newPath = joinNodePath(parent, name);
  if (findNode(tree, newPath)) {
    // ALREADY_EXISTS, not NODE_NOT_FOUND: the node is present, and reporting it as missing
    // would tell an agent to create it — the exact opposite of the correct action.
    throw new GodotMcpError("ALREADY_EXISTS", `A node already exists at "${newPath}" in ${scene}.`);
  }

  const id = ensureExtResource(blocks, {
    type: "PackedScene",
    path: instance,
    uid: await readSidecarUid(projectRoot, instance),
  });

  const block = makeNodeBlock({ name, parent });
  block.attrs.instance = `ExtResource(${quote(id)})`;
  insertNodeBlock(blocks, block);

  const result = await writeSceneFile(projectRoot, scene, blocks, dryRun);
  return { ...result, node: newPath };
}

export async function loadSprite(
  projectRoot: string,
  scene: string,
  node: string,
  texture: string,
  dryRun: boolean
): Promise<WriteResult> {
  await requireFile(projectRoot, texture, "Texture");

  const blocks = await readSceneFile(projectRoot, scene);
  const target = findNode(buildNodeTree(blocks), node);
  if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);

  const id = ensureExtResource(blocks, {
    type: "Texture2D",
    path: texture,
    uid: await readSidecarUid(projectRoot, texture),
  });
  setEntry(blocks[target.blockIndex], "texture", `ExtResource(${quote(id)})`);

  return writeSceneFile(projectRoot, scene, blocks, dryRun);
}

export function registerResourceRefTools(server: McpServer): void {
  server.registerTool(
    "attach_script",
    {
      description:
        "Attach a C# or GDScript file to a node. Reuses the script's .uid sidecar when Godot has written " +
        "one; otherwise references it by path, which Godot resolves.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        node: z.string().describe('Node path within the scene, e.g. "Walls/Brick"; "." is the scene root.'),
        script: z.string().describe('Script path, e.g. "res://nodes/Player.cs".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ scene, node, script, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        return ok(await attachScript(root, scene, node, script, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "instance_scene",
    {
      description: "Add an instance of another scene as a child node.",
      inputSchema: {
        scene: z.string().describe('Scene to edit, e.g. "res://scenes/Floor.tscn".'),
        instance: z.string().describe('Scene to instance, e.g. "res://actors/GasCan.tscn".'),
        name: z.string().describe('Name for the new child node, e.g. "GasCan".'),
        parent: z.string().default(".").describe('Parent node path for the new instance; "." is the scene root.'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ scene, instance, name, parent, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        return ok(await instanceScene(root, scene, instance, name, parent, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "load_sprite",
    {
      description: "Set the texture of a Sprite2D (or any node with a `texture` property) to an image file.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        node: z.string().describe('Node path within the scene, e.g. "Walls/Brick"; "." is the scene root.'),
        texture: z.string().describe('Image path, e.g. "res://art/player.png".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ scene, node, texture, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        return ok(await loadSprite(root, scene, node, texture, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
