import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import {
  parseSceneFile, serializeSceneFile, getAttr, setEntry, makeBlock, appendBlankLine, quote, type SceneBlock,
} from "../scene/model.js";
import { existsInProject, readTextFile, writeTextFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export async function createResource(
  projectRoot: string,
  resPath: string,
  type: string,
  properties: Record<string, string>,
  dryRun: boolean
): Promise<WriteResult> {
  if (await existsInProject(projectRoot, resPath)) {
    throw new GodotMcpError(
      "ALREADY_EXISTS",
      `${resPath} already exists. Refusing to overwrite it.`
    );
  }

  const header: SceneBlock = makeBlock({ type: "gd_resource", attrs: { type: quote(type), format: "3" } });
  appendBlankLine(header);
  // Build the body with setEntry so each entry is well-formed, then put the file's final
  // newline after the last entry rather than between the heading and the first entry.
  const body: SceneBlock = makeBlock({ type: "resource" });
  for (const [key, value] of Object.entries(properties)) setEntry(body, key, value);
  appendBlankLine(body);

  return writeTextFile(projectRoot, resPath, serializeSceneFile([header, body]), dryRun);
}

export async function readUid(
  projectRoot: string,
  resPath: string
): Promise<{ path: string; uid: string | null; source: "sidecar" | "header" | "none" }> {
  // existsInProject / readTextFile, not fs: they resolve symlinks, so a link inside the
  // project that points outside it is refused rather than read.
  if (!(await existsInProject(projectRoot, resPath))) {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such file: ${resPath}.`);
  }

  try {
    const sidecar = (await readTextFile(projectRoot, `${resPath}.uid`)).trim();
    if (sidecar.startsWith("uid://")) return { path: resPath, uid: sidecar, source: "sidecar" };
  } catch {
    // No sidecar; fall through to the header.
  }

  if (/\.(tscn|tres)$/i.test(resPath)) {
    const blocks = parseSceneFile(await readTextFile(projectRoot, resPath));
    const header = blocks.find((b) => b.type === "gd_scene" || b.type === "gd_resource");
    const uid = header ? getAttr(header, "uid") : null;
    if (uid) return { path: resPath, uid, source: "header" };
  }

  return { path: resPath, uid: null, source: "none" };
}

export function registerResourceTools(server: McpServer): void {
  server.registerTool(
    "create_resource",
    {
      description:
        "Create a .tres resource file of a given type. Property values are raw Godot literals. " +
        "Refuses to overwrite an existing file.",
      inputSchema: {
        path: z.string().describe('Target path, e.g. "res://data/Tuning.tres".'),
        type: z.string().describe('Resource class, e.g. "Resource", "Environment".'),
        properties: z.record(z.string()).optional().describe(
          'Property name to raw Godot literal, e.g. { "gravity": "9.8", "clear_color": "Color(0, 0, 0, 1)" }.'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
      },
    },
    async ({ path: resPath, type, properties, project, dry_run }) => {
      try {
        const result = await createResource(
          requireProjectRoot(project), resPath, type, properties ?? {}, dry_run
        );
        return ok(result);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "get_uid",
    {
      description:
        "Read a file's Godot UID from its .uid sidecar or its resource header. Reports source \"none\" when " +
        "the file has no UID; this tool never generates one.",
      inputSchema: {
        path: z.string().describe('File path, e.g. "res://art/player.png", "res://scenes/Floor.tscn".'),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ path: resPath, project }) => {
      try {
        return ok(await readUid(requireProjectRoot(project), resPath));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
