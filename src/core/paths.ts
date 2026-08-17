import path from "node:path";
import { GodotMcpError } from "./errors.js";

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveInProject(projectRoot: string, p: string): string {
  const root = path.resolve(projectRoot);
  const stripped = p.startsWith("res://") ? p.slice("res://".length) : p;
  const abs = path.isAbsolute(stripped) ? path.resolve(stripped) : path.resolve(root, stripped);

  if (!isInside(root, abs)) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `Refusing to touch ${abs}: it is outside the project root ${root}.`
    );
  }
  return abs;
}

export function toResPath(projectRoot: string, absPath: string): string {
  const root = path.resolve(projectRoot);
  const abs = path.resolve(absPath);
  if (!isInside(root, abs)) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `Cannot express ${abs} as a res:// path: it is outside ${root}.`
    );
  }
  const rel = path.relative(root, abs);
  return "res://" + rel.split(path.sep).join("/");
}
