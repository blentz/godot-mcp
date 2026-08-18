import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runProcess } from "../cli/process.js";
import { parseBothStreams, type Finding } from "../cli/parse.js";
import { requireGodot, godotArgs } from "../cli/godot.js";
import { resolveInProject, toResPath } from "../core/paths.js";
import { existsInProject } from "../scene/io.js";
import { GodotMcpError } from "../core/errors.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

/** Absolute path to the runtime helper GDScript, resolved relative to THIS module (see the same
 * comment in validate.ts for why: it must work from both src/ under tsx and dist/ once built). */
const EXPORT_MESH_LIBRARY_SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "scripts",
  "runtime",
  "export_mesh_library.gd"
);

const UID_SIDECAR_EXTENSIONS = [".gd", ".shader", ".gdshader"];

/**
 * Every `.gd`/`.shader`/`.gdshader` file in the project that has no sibling `.uid` file, as
 * res:// paths. Pure filesystem scan — no Godot involved — so updateProjectUids can snapshot
 * "missing before" and "missing after" around the actual engine run and report what changed,
 * rather than parsing engine output that never names individual UID files.
 */
export function findMissingUidSidecars(projectRoot: string): string[] {
  const out: string[] = [];

  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue; // skips .godot, dotfiles, and any .uid itself
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(p);
      } else if (UID_SIDECAR_EXTENSIONS.some((ext) => e.name.endsWith(ext))) {
        if (!fs.existsSync(`${p}.uid`)) out.push(toResPath(projectRoot, p));
      }
    }
  };

  walk(projectRoot);
  return out;
}

export interface UidReport {
  ok: boolean;
  /** UID sidecars that were missing before the run and exist after it. */
  created: string[];
  /** UID sidecars that were missing before the run and are still missing after it. */
  stillMissing: string[];
  findings: Finding[];
  timedOut: boolean;
  durationMs: number;
}

export interface UpdateProjectUidsOptions {
  timeoutMs?: number;
  binary?: string;
  /** Frames to let the headless editor run before quitting, via `--quit-after`. The filesystem
   * scan that (re)generates missing UID sidecars runs as part of editor startup; too few frames
   * can abort the scan early (observed against a real Godot build). Default 60. */
  frames?: number;
}

/**
 * "Update project UIDs": there is no CLI flag for this (checked `godot --help` — doctool, build
 * solutions, and the export flags are the only editor-only operations exposed there) and a bare
 * `--headless --script` SceneTree cannot do it either — verified against a real Godot 4.7 build,
 * `ResourceSaver.save()` on a loaded script/scene from a non-editor script reports OK but writes no
 * `.uid` sidecar. What DOES work, also verified against a real build: running the actual editor
 * headlessly (`--headless --editor --quit-after N`) performs its normal filesystem scan, which
 * creates missing `.uid` sidecars for scripts/shaders as a side effect. This wraps that.
 *
 * The engine prints nothing that names individual UID files it created, so "what changed" is
 * answered by findMissingUidSidecars before and after the run rather than by scraping output —
 * the report is parsed findings (which files newly have a sidecar), not a raw log dump.
 */
export async function updateProjectUids(
  projectRoot: string,
  opts: UpdateProjectUidsOptions = {}
): Promise<UidReport> {
  const { binary } = await requireGodot(projectRoot, opts.binary);
  const before = new Set(findMissingUidSidecars(projectRoot));

  const frames = opts.frames ?? 60;
  const args = godotArgs(projectRoot, ["--editor", "--quit-after", String(frames)]);
  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 120_000,
  });

  // P16: Godot splits its errors across both streams — parse both, same as run_project/validate_script.
  const findings = parseBothStreams(result);
  const hasErrors = findings.some((f) => f.severity === "error");

  const stillMissingSet = new Set(findMissingUidSidecars(projectRoot));
  const created = [...before].filter((p) => !stillMissingSet.has(p));
  const stillMissing = [...before].filter((p) => stillMissingSet.has(p));

  // `stillMissing` IS the ground truth for this tool: it is the before/after filesystem scan, the
  // very thing the doc comment above says the report rests on instead of scraping output. Reporting
  // ok while handing back a non-empty stillMissing (measured: with `scripts/` read-only, this
  // returned ok:true, created:[], stillMissing:['res://scripts/A.gd','res://scripts/B.gd']) is the
  // tool computing the answer and then ignoring it. Godot prints no error in that case, so
  // findings alone cannot see the failure — the scan must decide.
  return {
    ok: !result.timedOut && !hasErrors && stillMissing.length === 0,
    created,
    stillMissing,
    findings,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
  };
}

export interface MeshLibraryReport {
  ok: boolean;
  /** The res:// path the library was saved to, from the helper's MCP_MESH_SAVED marker. Null on
   * failure. */
  outputPath: string | null;
  /** Item (child node) names actually included, from MCP_MESH_ITEM markers. */
  items: string[];
  /** The helper script's own reported failure (e.g. "no meshes found"), from its MCP_MESH_ERROR
   * marker on stderr. Null on success. */
  error: string | null;
  findings: Finding[];
  timedOut: boolean;
  durationMs: number;
}

export interface ExportMeshLibraryOptions {
  timeoutMs?: number;
  binary?: string;
  /** Only include children with these exact names; omit to include every eligible child. */
  meshItemNames?: string[];
}

function collectMarkers(text: string, prefix: string): string[] {
  const re = new RegExp(`^${prefix}(.*)$`, "gm");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

/**
 * Exports a scene's meshes as a `.res` MeshLibrary via a runtime helper script (scripts/runtime/
 * export_mesh_library.gd) — requires a scene path (any top-level child that is, or directly
 * contains, a MeshInstance3D becomes a library item) and an output path to write the `.res` to.
 * Fails — does not silently produce an empty library — when the scene has no eligible meshes.
 *
 * Reads both stdout and stderr (P16, applied to this project's own helper output the same way it
 * applies to engine output): item names, the saved path, and the total print to stdout; the
 * helper's own MCP_MESH_ERROR failure marker prints to stderr. A tool that only read one stream
 * would report a failed export as either silently empty or silently successful.
 */
export async function exportMeshLibrary(
  projectRoot: string,
  scenePath: string,
  outputPath: string,
  opts: ExportMeshLibraryOptions = {}
): Promise<MeshLibraryReport> {
  if (!(await existsInProject(projectRoot, scenePath))) {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such scene: ${scenePath}.`);
  }
  // Validate (and jail) the output path too, even though it need not exist yet.
  resolveInProject(projectRoot, outputPath);

  const { binary } = await requireGodot(projectRoot, opts.binary);
  const sceneRes = scenePath.startsWith("res://") ? scenePath : `res://${scenePath.replace(/^\/+/, "")}`;
  const outputRes = outputPath.startsWith("res://") ? outputPath : `res://${outputPath.replace(/^\/+/, "")}`;

  const scriptArgs = ["--script", EXPORT_MESH_LIBRARY_SCRIPT, "--", sceneRes, outputRes, ...(opts.meshItemNames ?? [])];
  const args = godotArgs(projectRoot, scriptArgs);
  const result = await runProcess(binary, args, {
    cwd: projectRoot,
    timeoutMs: opts.timeoutMs ?? 60_000,
  });

  const findings = parseBothStreams(result);
  const hasErrors = findings.some((f) => f.severity === "error");

  const items = collectMarkers(result.stdout, "MCP_MESH_ITEM: ");
  const saved = collectMarkers(result.stdout, "MCP_MESH_SAVED: ");
  const helperErrors = collectMarkers(result.stderr, "MCP_MESH_ERROR: ");

  const ok =
    !result.timedOut && result.exitCode === 0 && !hasErrors && helperErrors.length === 0 && saved.length > 0;

  return {
    ok,
    outputPath: saved[0] ?? null,
    items,
    error: helperErrors[0] ?? null,
    findings,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
  };
}

export function registerResourcesCliTools(server: McpServer): void {
  server.registerTool(
    "update_project_uids",
    {
      description:
        "Regenerate missing `.uid` sidecar files for the project's scripts and shaders (Godot " +
        "4.4+'s UID system) by running the editor headlessly and letting its filesystem scan " +
        "recreate them — there is no CLI flag for this, and a bare non-editor script cannot write " +
        "UID sidecars (verified against a real Godot build). Reports which files gained a sidecar " +
        "and which are still missing one, not a raw log.",
      inputSchema: {
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the editor scan to complete; default 120000 (2 minutes). " +
            "Reporting timeout as a failed update is guaranteed."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await updateProjectUids(root, { timeoutMs: timeout_ms, binary });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "export_mesh_library",
    {
      description:
        "Export a 3D scene's meshes as a MeshLibrary `.res` resource, for use with GridMap. " +
        "Requires a scene path (each top-level child that is, or directly contains, a " +
        "MeshInstance3D becomes one library item, with any sibling CollisionShape3D as its " +
        "collision) and an output path to write the `.res` to. Fails rather than silently writing " +
        "an empty library when the scene has no eligible meshes.",
      inputSchema: {
        scene: z.string().describe(
          'Scene to export from, e.g. "res://models/Library.tscn". Must exist in the project.'
        ),
        output: z.string().describe(
          'Where to write the MeshLibrary resource, e.g. "res://resources/library.res". Parent ' +
            "directories are created as needed."
        ),
        mesh_item_names: z.array(z.string()).optional().describe(
          "Only include top-level children with these exact names; omit to include every eligible " +
            "child (any child that is, or directly contains, a MeshInstance3D)."
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for the export to complete; default 60000 (1 minute). " +
            "Reporting timeout as a failed export is guaranteed."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ scene, output, mesh_item_names, project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const report = await exportMeshLibrary(root, scene, output, {
          meshItemNames: mesh_item_names,
          timeoutMs: timeout_ms,
          binary,
        });
        return ok(report);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
