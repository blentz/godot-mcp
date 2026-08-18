import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { removeEntry, setEntry, entriesOf } from "../scene/model.js";
import { buildNodeTree, findNode } from "../scene/tree.js";
import { readSceneFile, writeSceneFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

async function locate(projectRoot: string, scene: string, node: string) {
  const blocks = await readSceneFile(projectRoot, scene);
  const target = findNode(buildNodeTree(blocks), node);
  if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);
  return { blocks, block: blocks[target.blockIndex] };
}

export async function getNodeProperties(
  projectRoot: string,
  scene: string,
  node: string
): Promise<Record<string, string>> {
  const { block } = await locate(projectRoot, scene, node);
  return Object.fromEntries(entriesOf(block).map((e) => [e.key, e.value]));
}

export async function setNodeProperty(
  projectRoot: string,
  scene: string,
  node: string,
  key: string,
  value: string | null,
  dryRun: boolean
): Promise<WriteResult> {
  const { blocks, block } = await locate(projectRoot, scene, node);
  if (value === null) removeEntry(block, key);
  else setEntry(block, key, value);
  return writeSceneFile(projectRoot, scene, blocks, dryRun);
}

export function registerNodePropertyTools(server: McpServer): void {
  server.registerTool(
    "get_node_properties",
    {
      description: "Read a node's properties as raw Godot literals, exactly as stored in the scene file.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        node: z.string().describe('Node path within the scene, e.g. "Walls/Brick"; "." is the scene root.'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ scene, node, project }) => {
      try {
        return ok(await getNodeProperties(requireProjectRoot(project), scene, node));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "update_node_property",
    {
      description:
        "Set or remove one property on a node. `value` is a raw Godot literal exactly as it appears in a " +
        '.tscn file — "3", "Vector2(4, 5)", "Color(1, 0, 0, 1)", "\\"text\\"". Omit `value` to remove the property. ' +
        "This tool does not validate the property against the node's class; use validate_node_property for that.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        node: z.string().describe('Node path within the scene, e.g. "Walls/Brick"; "." is the scene root.'),
        property: z.string().describe('Property name, e.g. "position", "energy".'),
        value: z.string().optional().describe(
          'Raw Godot literal exactly as it appears in a .tscn file, e.g. "3", "Vector2(4, 5)", ' +
            '"Color(1, 0, 0, 1)", or "\\"some text\\"" (quotes included). Omit to remove the property.'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ scene, node, property, value, project, dry_run }) => {
      try {
        const result = await setNodeProperty(
          requireProjectRoot(project), scene, node, property, value ?? null, dry_run
        );
        return ok(result);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
