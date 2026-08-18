import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readSceneFile, writeSceneFile } from "../scene/io.js";
import { renameNode } from "../scene/edit.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export function registerNodeMoveTools(server: McpServer): void {
  server.registerTool(
    "rename_node",
    {
      description:
        "Rename a node, updating every reference to it: descendant parent paths, signal connections, and " +
        'NodePath("…") properties.',
      inputSchema: {
        scene: z.string(),
        node: z.string(),
        new_name: z.string(),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, node, new_name, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        const blocks = await readSceneFile(root, scene);
        const newPath = renameNode(blocks, node, new_name);
        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({ ...result, node: newPath });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
