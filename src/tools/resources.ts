import fs from "node:fs";
import fsp from "node:fs/promises";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import {
  parseSceneFile, serializeSceneFile, getAttr, setEntry, ensureTrailingBlankLine, quote, type SceneBlock,
} from "../scene/model.js";
import { writeTextFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export async function createResource(
  projectRoot: string,
  resPath: string,
  type: string,
  properties: Record<string, string>,
  dryRun: boolean
): Promise<WriteResult> {
  if (fs.existsSync(resolveInProject(projectRoot, resPath))) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `${resPath} already exists. Refusing to overwrite it.`
    );
  }

  const header: SceneBlock = {
    raw: null,
    type: "gd_resource",
    attrs: { type: quote(type), format: "3" },
    entries: [],
    trailing: [""],
  };
  // Build the body with setEntry so each entry is well-formed, then put the file's final
  // newline after the last entry rather than between the heading and the first entry.
  const body: SceneBlock = { raw: null, type: "resource", attrs: {}, entries: [], trailing: [] };
  for (const [key, value] of Object.entries(properties)) setEntry(body, key, value);
  ensureTrailingBlankLine(body);

  return writeTextFile(projectRoot, resPath, serializeSceneFile([header, body]), dryRun);
}

export async function readUid(
  projectRoot: string,
  resPath: string
): Promise<{ path: string; uid: string | null; source: "sidecar" | "header" | "none" }> {
  const abs = resolveInProject(projectRoot, resPath);
  if (!fs.existsSync(abs)) {
    throw new GodotMcpError("PROJECT_NOT_FOUND", `No such file: ${resPath} (looked at ${abs}).`);
  }

  try {
    const sidecar = (await fsp.readFile(`${abs}.uid`, "utf8")).trim();
    if (sidecar.startsWith("uid://")) return { path: resPath, uid: sidecar, source: "sidecar" };
  } catch {
    // No sidecar; fall through to the header.
  }

  if (/\.(tscn|tres)$/i.test(resPath)) {
    const blocks = parseSceneFile(await fsp.readFile(abs, "utf8"));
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
        properties: z.record(z.string()).optional(),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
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
      inputSchema: { path: z.string(), project: z.string().optional() },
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
