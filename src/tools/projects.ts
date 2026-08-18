import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { unquote } from "../scene/model.js";
import { getProjectSettings } from "./project-config.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

const SKIP_DIRS = new Set([".godot", ".git", "node_modules", "obj", "bin", "vendor", "addons"]);

export function listProjectsUnder(dir: string, maxDepth = 4): string[] {
  const found: string[] = [];

  const walk = (current: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.isFile() && e.name === "project.godot")) {
      found.push(current);
      return; // Godot projects do not nest.
    }
    for (const e of entries) {
      if (e.isDirectory() && !SKIP_DIRS.has(e.name)) walk(path.join(current, e.name), depth + 1);
    }
  };

  walk(path.resolve(dir), 0);
  return found;
}

export interface ProjectInfo {
  root: string;
  name: string | null;
  mainScene: string | null;
  features: string | null;
  counts: { scenes: number; scripts: { gdscript: number; csharp: number }; resources: number };
}

function countFiles(root: string): ProjectInfo["counts"] {
  const counts = { scenes: 0, scripts: { gdscript: 0, csharp: 0 }, resources: 0 };

  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
        continue;
      }
      if (e.name.endsWith(".tscn")) counts.scenes++;
      else if (e.name.endsWith(".tres")) counts.resources++;
      else if (e.name.endsWith(".gd")) counts.scripts.gdscript++;
      else if (e.name.endsWith(".cs")) counts.scripts.csharp++;
    }
  };

  walk(root);
  return counts;
}

export async function describeProject(projectRoot: string): Promise<ProjectInfo> {
  const settings = await getProjectSettings(projectRoot);
  return {
    root: projectRoot,
    name: unquote(settings["application/config/name"]),
    mainScene: unquote(settings["application/run/main_scene"]),
    features: settings["application/config/features"] ?? null,
    counts: countFiles(projectRoot),
  };
}

export function registerProjectTools(server: McpServer): void {
  server.registerTool(
    "list_projects",
    {
      description: "Find Godot projects (directories containing project.godot) beneath a directory.",
      inputSchema: {
        directory: z.string().describe('Directory to search, e.g. "/home/user/projects".'),
        max_depth: z.number().int().min(1).max(8).default(4).describe(
          "How many directory levels below `directory` to search."
        ),
      },
    },
    async ({ directory, max_depth }) => {
      try {
        return ok(listProjectsUnder(directory, max_depth));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "get_project_info",
    {
      description:
        "Report a project's name, main scene, feature tags, and file counts by kind. `features` is " +
        'the raw Godot literal as stored in project.godot, e.g. PackedStringArray("4.7", "C#"), not ' +
        "a parsed list.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ project }) => {
      try {
        return ok(await describeProject(requireProjectRoot(project)));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
