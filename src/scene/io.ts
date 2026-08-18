import fs from "node:fs/promises";
import path from "node:path";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { renderDiff } from "../core/diff.js";
import { parseSceneFile, serializeSceneFile, type SceneBlock } from "./model.js";

export interface WriteResult {
  path: string;
  written: boolean;
  /** True when the serialized text differs from what is currently on disk. Under dry_run this
   * reports whether a real write WOULD change the file, computed the same way. */
  changed: boolean;
  /** Unified diff when dryRun was requested; null when the write actually happened. */
  diff: string | null;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolve every symlink in a path WITHOUT requiring the final component to exist.
 * fs.realpath cannot be used directly: it throws for a path whose leaf is absent,
 * and fs.stat cannot see a dangling symlink at all (it follows the link and reports
 * ENOENT identically whether nothing is there or the link's target is absent — the
 * exact ambiguity a dangling-symlink escape exploits). fs.lstat describes the link
 * itself, so it can distinguish "no file here" from "a symlink to somewhere else".
 */
async function resolveLinks(p: string, depth = 0): Promise<string> {
  if (depth > 40) {
    throw new GodotMcpError("PATH_OUTSIDE_PROJECT", `Too many symlink levels resolving ${p}.`);
  }
  const parent = path.dirname(p);
  const realParent = parent === p ? p : await resolveLinks(parent, depth + 1);
  const candidate = path.join(realParent, path.basename(p));
  try {
    const st = await fs.lstat(candidate); // lstat, NOT stat
    if (st.isSymbolicLink()) {
      const target = await fs.readlink(candidate);
      const next = path.isAbsolute(target) ? target : path.join(realParent, target);
      return resolveLinks(next, depth + 1);
    }
  } catch {
    // Leaf does not exist yet — legitimate for a create.
  }
  return candidate;
}

/**
 * Defence in depth over the string-level jail: resolve symlinks (including dangling ones,
 * whose target does not exist yet) and confirm the target still lands inside the project.
 * `resolveInProject` cannot see symlinks at all.
 *
 * Known accepted gap: there is a TOCTOU window between this check and the later write/read —
 * a symlink could in principle be swapped after this returns but before the filesystem call
 * that follows it. Closing that fully needs open() with O_NOFOLLOW plus fstat, which is
 * disproportionate here: exploiting the window requires an attacker who already has concurrent
 * write access inside the project, and at that point they could do equivalent damage directly
 * without needing this race at all. Deliberately not closed.
 */
async function assertRealPathInside(projectRoot: string, abs: string, resPath: string): Promise<void> {
  const [resolved, realRoot] = await Promise.all([resolveLinks(abs), fs.realpath(projectRoot)]);
  if (!isInside(realRoot, resolved)) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `Refusing to touch ${resPath} (${abs}): it resolves (via symlink) to ${resolved}, which is outside the project root ${realRoot}.`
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

/**
 * Read a file inside the project, applying the same jail as the write path: the string-level
 * check, then symlink resolution. Reads must go through here rather than calling fs directly —
 * `resolveInProject` alone cannot see symlinks, so an in-project link pointing outside would be
 * followed and its contents handed back to the caller.
 */
export async function readTextFile(projectRoot: string, resPath: string): Promise<string> {
  const abs = resolveInProject(projectRoot, resPath);
  await assertRealPathInside(projectRoot, abs, resPath);
  try {
    return await fs.readFile(abs, "utf8");
  } catch {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such file: ${resPath} (looked at ${abs}).`);
  }
}

/**
 * Whether a path inside the project exists, under the same jail as `readTextFile`. A path that
 * escapes the project — including through a symlink — raises PATH_OUTSIDE_PROJECT rather than
 * reporting false, so callers cannot be tricked into treating an escape as "nothing there".
 */
export async function existsInProject(projectRoot: string, resPath: string): Promise<boolean> {
  const abs = resolveInProject(projectRoot, resPath);
  await assertRealPathInside(projectRoot, abs, resPath);
  try {
    await fs.stat(abs);
    return true;
  } catch {
    return false;
  }
}

export async function readSceneFile(projectRoot: string, resPath: string): Promise<SceneBlock[]> {
  return parseSceneFile(await readTextFile(projectRoot, resPath));
}

export async function writeTextFile(
  projectRoot: string,
  resPath: string,
  text: string,
  dryRun: boolean
): Promise<WriteResult> {
  const abs = resolveInProject(projectRoot, resPath);
  await assertRealPathInside(projectRoot, abs, resPath);
  const before = await readOrEmpty(abs);
  const changed = before !== text;
  if (dryRun) {
    return { path: resPath, written: false, changed, diff: renderDiff(resPath, before, text) };
  }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text, "utf8");
  return { path: resPath, written: true, changed, diff: null };
}

export async function writeSceneFile(
  projectRoot: string,
  resPath: string,
  blocks: SceneBlock[],
  dryRun: boolean
): Promise<WriteResult> {
  return writeTextFile(projectRoot, resPath, serializeSceneFile(blocks), dryRun);
}
