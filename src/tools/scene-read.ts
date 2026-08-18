import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getAttr, getEntry } from "../scene/model.js";
import { buildNodeTree, childrenOf, findNode, resolveExtResource } from "../scene/tree.js";
import { readSceneFile } from "../scene/io.js";
import { GodotMcpError } from "../core/errors.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export interface ExtResourceSummary {
  id: string | null;
  type: string | null;
  path: string | null;
}

export interface NodeSummary {
  name: string;
  path: string;
  type: string | null;
  instancePath: string | null;
  script: string | null;
}

export interface SceneSummary {
  path: string;
  uid: string | null;
  format: string | null;
  extResources: ExtResourceSummary[];
  nodes: NodeSummary[];
}

const SCRIPT_REF = /ExtResource\("([^"]+)"\)/;

function buildSceneSummary(resPath: string, blocks: Array<any>): SceneSummary {
  const header = blocks.find((b) => b.type === "gd_scene" || b.type === "gd_resource");

  const extResources = blocks
    .filter((b) => b.type === "ext_resource")
    .map((b) => ({ id: getAttr(b, "id"), type: getAttr(b, "type"), path: getAttr(b, "path") }));

  const nodes = buildNodeTree(blocks).map((n) => {
    const scriptEntry = getEntry(blocks[n.blockIndex], "script");
    const idMatch = scriptEntry ? SCRIPT_REF.exec(scriptEntry) : null;
    return {
      name: n.name,
      path: n.path,
      type: n.type,
      instancePath: n.instancePath,
      script: idMatch ? resolveExtResource(blocks, idMatch[1]) : null,
    };
  });

  return {
    path: resPath,
    uid: header ? getAttr(header, "uid") : null,
    format: header ? getAttr(header, "format") : null,
    extResources,
    nodes,
  };
}

export async function readSceneSummary(projectRoot: string, resPath: string): Promise<SceneSummary> {
  const blocks = await readSceneFile(projectRoot, resPath);
  return buildSceneSummary(resPath, blocks);
}

export async function listNodesUnder(
  projectRoot: string,
  resPath: string,
  parentPath: string
): Promise<NodeSummary[]> {
  const blocks = await readSceneFile(projectRoot, resPath);
  const summary = buildSceneSummary(resPath, blocks);
  const tree = buildNodeTree(blocks);
  // "." is the scene root and always exists, even when the root has no children — distinct
  // from a genuinely unknown parent path, which must be reported rather than silently treated
  // as "no children".
  if (!findNode(tree, parentPath)) {
    throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${parentPath}" in ${resPath}.`);
  }
  const wanted = new Set(childrenOf(tree, parentPath).map((n) => n.path));
  return summary.nodes.filter((n) => wanted.has(n.path));
}

export function registerSceneReadTools(server: McpServer): void {
  server.registerTool(
    "read_scene",
    {
      description:
        "Read a scene: its uid, format, external resources, and every node with path, type, instance, and script. " +
        "Works without a running Godot process.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ scene, project }) => {
      try {
        return ok(await readSceneSummary(requireProjectRoot(project), scene));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "list_nodes",
    {
      description:
        "List the direct children of a node in a scene. Use '.' for the scene root. " +
        "The parent must exist — an unknown parent path raises NODE_NOT_FOUND rather than " +
        "returning an empty list, so \"no children\" stays distinguishable from \"no such node\".",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        parent: z.string().default(".").describe('Parent node path; "." is the root.'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ scene, parent, project }) => {
      try {
        return ok(await listNodesUnder(requireProjectRoot(project), scene, parent));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
