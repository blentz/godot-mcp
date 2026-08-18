import fs from "node:fs";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { setEntry, quote } from "../scene/model.js";
import { buildNodeTree, findNode, joinNodePath } from "../scene/tree.js";
import { ensureExtResource } from "../scene/resources.js";
import { makeNodeBlock, insertNodeBlock } from "../scene/edit.js";
import { readSceneFile, writeSceneFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

/** Godot writes "Player.cs.uid" beside "Player.cs". Reuse it; never invent one. */
export function readSidecarUid(projectRoot: string, resPath: string): string | null {
  try {
    const text = fs.readFileSync(resolveInProject(projectRoot, `${resPath}.uid`), "utf8").trim();
    return text.startsWith("uid://") ? text : null;
  } catch {
    return null;
  }
}

function requireFile(projectRoot: string, resPath: string, what: string): void {
  if (!fs.existsSync(resolveInProject(projectRoot, resPath))) {
    throw new GodotMcpError("PROJECT_NOT_FOUND", `${what} not found: ${resPath}.`);
  }
}

export async function attachScript(
  projectRoot: string,
  scene: string,
  node: string,
  script: string,
  dryRun: boolean
): Promise<WriteResult> {
  requireFile(projectRoot, script, "Script");

  const blocks = await readSceneFile(projectRoot, scene);
  const target = findNode(buildNodeTree(blocks), node);
  if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);

  const id = ensureExtResource(blocks, {
    type: "Script",
    path: script,
    uid: readSidecarUid(projectRoot, script),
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
  requireFile(projectRoot, instance, "Scene to instance");

  const blocks = await readSceneFile(projectRoot, scene);
  const tree = buildNodeTree(blocks);
  if (!findNode(tree, parent)) {
    throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${parent}" in ${scene}.`);
  }
  const newPath = joinNodePath(parent, name);
  if (findNode(tree, newPath)) {
    throw new GodotMcpError("NODE_NOT_FOUND", `A node already exists at "${newPath}" in ${scene}.`);
  }

  const id = ensureExtResource(blocks, {
    type: "PackedScene",
    path: instance,
    uid: readSidecarUid(projectRoot, instance),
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
  requireFile(projectRoot, texture, "Texture");

  const blocks = await readSceneFile(projectRoot, scene);
  const target = findNode(buildNodeTree(blocks), node);
  if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);

  const id = ensureExtResource(blocks, {
    type: "Texture2D",
    path: texture,
    uid: readSidecarUid(projectRoot, texture),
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
        scene: z.string(),
        node: z.string(),
        script: z.string().describe('Script path, e.g. "res://nodes/Player.cs".'),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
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
        scene: z.string().describe("Scene to edit."),
        instance: z.string().describe('Scene to instance, e.g. "res://actors/GasCan.tscn".'),
        name: z.string().describe("Name for the new child node."),
        parent: z.string().default("."),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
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
        scene: z.string(),
        node: z.string(),
        texture: z.string().describe('Image path, e.g. "res://art/player.png".'),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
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
