import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { serializeSceneFile, makeBlock, appendBlankLine, type SceneBlock } from "../scene/model.js";
import { makeNodeBlock } from "../scene/edit.js";
import {
  existsInProject, readSceneFile, writeSceneFile, writeTextFile, type WriteResult,
} from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export function newSceneBlocks(rootName: string, rootType: string): SceneBlock[] {
  const header: SceneBlock = makeBlock({ type: "gd_scene", attrs: { format: "3" } });
  appendBlankLine(header);
  const rootNode = makeNodeBlock({ name: rootName, type: rootType, parent: "." });
  // The scene root carries no parent attribute.
  delete rootNode.attrs.parent;
  return [header, rootNode];
}

async function refuseIfExists(projectRoot: string, resPath: string): Promise<void> {
  // ALREADY_EXISTS, not PATH_OUTSIDE_PROJECT: this is a benign "the target is occupied",
  // not a security refusal, and reporting it as one misreads the situation entirely.
  if (await existsInProject(projectRoot, resPath)) {
    throw new GodotMcpError(
      "ALREADY_EXISTS",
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
  await refuseIfExists(projectRoot, scene);
  return writeTextFile(projectRoot, scene, serializeSceneFile(newSceneBlocks(rootName, rootType)), dryRun);
}

export async function saveSceneAs(
  projectRoot: string,
  scene: string,
  target: string,
  dryRun: boolean
): Promise<WriteResult> {
  await refuseIfExists(projectRoot, target);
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
        root_name: z.string().describe('Name for the root node, e.g. "One".'),
        root_type: z.string().default("Node2D").describe('Root node class, e.g. "Node2D", "Control".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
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
        scene: z.string().describe('Scene to copy, e.g. "res://scenes/Floor.tscn".'),
        target: z.string().describe('New path for the copy, e.g. "res://scenes/Floor2.tscn".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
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
