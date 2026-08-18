import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { readSceneFile, writeSceneFile } from "../scene/io.js";
import { buildNodeTree, findNode, joinNodePath } from "../scene/tree.js";
import { insertNodeBlock, makeNodeBlock, removeNodeAndDescendants } from "../scene/edit.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export function registerSceneEditTools(server: McpServer): void {
  server.registerTool(
    "add_node",
    {
      description:
        "Add a node to a scene as the last child of `parent`. Property values are raw Godot literals, " +
        'exactly as they appear in a .tscn file: "3", "Vector2(4, 5)", "\\"some text\\"".',
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        name: z.string().describe('Name for the new node, e.g. "Brick".'),
        type: z.string().describe('Node class, e.g. "Sprite2D".'),
        parent: z.string().default(".").describe('Parent node path; "." is the root.'),
        properties: z.record(z.string()).optional().describe(
          'Property name to raw Godot literal, e.g. { "position": "Vector2(4, 5)", "text": "\\"some text\\"" }.'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ scene, name, type, parent, properties, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        const blocks = await readSceneFile(root, scene);
        const tree = buildNodeTree(blocks);

        if (!findNode(tree, parent)) {
          throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${parent}" in ${scene}.`);
        }
        const newPath = joinNodePath(parent, name);
        if (findNode(tree, newPath)) {
          throw new GodotMcpError("NODE_NOT_FOUND", `A node already exists at "${newPath}" in ${scene}.`);
        }

        insertNodeBlock(blocks, makeNodeBlock({ name, type, parent, properties }));

        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({ ...result, node: newPath });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "delete_node",
    {
      description:
        "Delete a node and all of its descendants from a scene. Also removes any [connection] " +
        "blocks whose from/to names the deleted subtree, matching what Godot's own editor does. " +
        "Does NOT edit NodePath(\"…\") property values that referenced the deleted subtree — " +
        "blanking a property is a data decision this tool has no basis to make — those are " +
        "reported back as danglingNodePaths for the caller to handle.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        node: z.string().describe('Node path, e.g. "Walls/Brick".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ scene, node, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        const blocks = await readSceneFile(root, scene);
        const removed = removeNodeAndDescendants(blocks, node);
        if (removed.blocksRemoved === 0) {
          throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);
        }
        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({
          ...result,
          blocksRemoved: removed.blocksRemoved,
          connectionsRemoved: removed.connectionsRemoved,
          danglingNodePaths: removed.danglingNodePaths,
        });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
