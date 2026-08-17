import fs from "node:fs/promises";
import path from "node:path";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { renderDiff } from "../core/diff.js";
import { parseSceneFile, serializeSceneFile, type SceneBlock } from "./model.js";

export interface WriteResult {
  path: string;
  written: boolean;
  /** Unified diff when dryRun was requested; null when the write actually happened. */
  diff: string | null;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Walk up from `p` until an ancestor that actually exists on disk is found. `p` itself may not
 * exist yet (a create), and neither may some of its parent directories (nested creates), so this
 * keeps climbing until it hits one that does. The project root always exists, so this terminates.
 */
async function nearestExistingAncestor(p: string): Promise<string> {
  let current = p;
  while (true) {
    try {
      await fs.stat(current);
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

/**
 * Defence in depth over the string-level jail: resolve symlinks and confirm the target
 * still lands inside the project. `resolveInProject` cannot see symlinks.
 */
async function assertRealPathInside(projectRoot: string, abs: string): Promise<void> {
  const ancestor = await nearestExistingAncestor(abs);
  const [realAncestor, realRoot] = await Promise.all([fs.realpath(ancestor), fs.realpath(projectRoot)]);
  if (!isInside(realRoot, realAncestor)) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `Refusing to touch ${abs}: it resolves (via symlink) to ${realAncestor}, which is outside the project root ${realRoot}.`
    );
  }
}

async function readOrEmpty(abs: string): Promise<string> {
  try {
    return await fs.readFile(abs, "utf8");
  } catch {
    return "";
  }
}

export async function readSceneFile(projectRoot: string, resPath: string): Promise<SceneBlock[]> {
  const abs = resolveInProject(projectRoot, resPath);
  await assertRealPathInside(projectRoot, abs);
  let text: string;
  try {
    text = await fs.readFile(abs, "utf8");
  } catch {
    throw new GodotMcpError("PROJECT_NOT_FOUND", `No such file: ${resPath} (looked at ${abs}).`);
  }
  return parseSceneFile(text);
}

export async function writeTextFile(
  projectRoot: string,
  resPath: string,
  text: string,
  dryRun: boolean
): Promise<WriteResult> {
  const abs = resolveInProject(projectRoot, resPath);
  await assertRealPathInside(projectRoot, abs);
  if (dryRun) {
    const before = await readOrEmpty(abs);
    return { path: resPath, written: false, diff: renderDiff(resPath, before, text) };
  }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text, "utf8");
  return { path: resPath, written: true, diff: null };
}

export async function writeSceneFile(
  projectRoot: string,
  resPath: string,
  blocks: SceneBlock[],
  dryRun: boolean
): Promise<WriteResult> {
  return writeTextFile(projectRoot, resPath, serializeSceneFile(blocks), dryRun);
}
