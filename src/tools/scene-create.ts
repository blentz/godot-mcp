import fs from "node:fs";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { serializeSceneFile, type SceneBlock } from "../scene/model.js";
import { makeNodeBlock } from "../scene/edit.js";
import { readSceneFile, writeSceneFile, writeTextFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export function newSceneBlocks(rootName: string, rootType: string): SceneBlock[] {
  const header: SceneBlock = {
    raw: null,
    type: "gd_scene",
    attrs: { format: "3" },
    entries: [],
    trailing: [""],
  };
  const rootNode = makeNodeBlock({ name: rootName, type: rootType, parent: "." });
  // The scene root carries no parent attribute.
  delete rootNode.attrs.parent;
  return [header, rootNode];
}

function refuseIfExists(projectRoot: string, resPath: string): void {
  if (fs.existsSync(resolveInProject(projectRoot, resPath))) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `${resPath} already exists. Refusing to overwrite it; delete it first or choose another path.`
    );
  }
}

export async function createScene(
  projectRoot: string,
  scene: string,
  rootName: string,
  rootType: string,
  dryRun: boolean
): Promise<WriteResult> {
  refuseIfExists(projectRoot, scene);
  return writeTextFile(projectRoot, scene, serializeSceneFile(newSceneBlocks(rootName, rootType)), dryRun);
}

export async function saveSceneAs(
  projectRoot: string,
  scene: string,
  target: string,
  dryRun: boolean
): Promise<WriteResult> {
  refuseIfExists(projectRoot, target);
  const blocks = await readSceneFile(projectRoot, scene);
  return writeSceneFile(projectRoot, target, blocks, dryRun);
}

export function registerSceneCreateTools(server: McpServer): void {
  server.registerTool(
    "create_scene",
    {
      description: "Create a new scene file with a single root node. Refuses to overwrite an existing file.",
      inputSchema: {
        scene: z.string().describe('Target path, e.g. "res://levels/One.tscn".'),
        root_name: z.string(),
        root_type: z.string().default("Node2D").describe('Root node class, e.g. "Node2D", "Control".'),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, root_name, root_type, project, dry_run }) => {
      try {
        return ok(await createScene(requireProjectRoot(project), scene, root_name, root_type, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "save_scene",
    {
      description:
        "Save a copy of a scene under a new path (a scene variant). Edits made by other tools are written " +
        "immediately, so this tool exists only to branch a scene, and it refuses to overwrite the target.",
      inputSchema: {
        scene: z.string(),
        target: z.string().describe("New path for the copy."),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, target, project, dry_run }) => {
      try {
        return ok(await saveSceneAs(requireProjectRoot(project), scene, target, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
