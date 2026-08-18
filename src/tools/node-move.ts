import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readSceneFile, writeSceneFile } from "../scene/io.js";
import { renameNode, reparentNode } from "../scene/edit.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export function registerNodeMoveTools(server: McpServer): void {
  server.registerTool(
    "rename_node",
    {
      description:
        "Rename a node, rewriting the references it can: descendant `parent` paths, signal connection " +
        '`from`/`to`, and relative NodePath("…") properties including subnames such as ' +
        'NodePath("Walls/Brick:position"). NOT rewritten: [editable path="…"] overrides of instanced ' +
        'scenes, and absolute NodePath("/root/…") values, which address the live scene tree rather ' +
        "than this file. Check those by hand if the scene uses them.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        node: z.string().describe('Node path within the scene, e.g. "Walls/Brick"; "." is the scene root.'),
        new_name: z.string().describe('Name the node should have, e.g. "Brick2". Not a path.'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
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

  server.registerTool(
    "reparent_node",
    {
      description:
        "Move a node and its whole subtree under a different parent, rewriting descendant `parent` paths, " +
        'signal connection `from`/`to`, and relative NodePath("…") properties including subnames such as ' +
        'NodePath("Walls/Brick:position"), and reordering the file so parents precede children. NOT ' +
        'rewritten: [editable path="…"] overrides of instanced scenes, and absolute NodePath("/root/…") ' +
        "values, which address the live scene tree rather than this file; check those by hand if the " +
        "scene uses them. Refuses to move the scene root, to move a node into its own descendant, or to " +
        "collide with an existing sibling name.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        node: z.string().describe('Node path within the scene, e.g. "Walls/Brick"; "." is the scene root.'),
        new_parent: z.string().describe('Destination parent path; "." is the scene root.'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ scene, node, new_parent, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        const blocks = await readSceneFile(root, scene);
        const newPath = reparentNode(blocks, node, new_parent);
        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({ ...result, node: newPath });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
