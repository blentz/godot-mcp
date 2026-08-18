import fs from "node:fs";
import path from "node:path";

/**
 * Parse a `godot --version` line. `version` is null when the binary printed nothing usable, so
 * "no version" stays distinguishable from a version that happens to be an empty string —
 * callers report it as "unknown" rather than as a real, blank answer.
 */
export function parseVersionString(s: string): { version: string | null; isMono: boolean } {
  const version = s.trim();
  if (version === "") return { version: null, isMono: false };
  return { version, isMono: version.includes(".mono.") };
}

export function findProjectRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, "project.godot"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function isExecutableFile(p: string): boolean {
  try {
    const st = fs.statSync(p);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export function findVendoredBinary(projectRoot: string): string | null {
  const vendor = path.join(projectRoot, "vendor");
  if (!fs.existsSync(vendor)) return null;

  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.startsWith("Godot") && isExecutableFile(p)) found.push(p);
    }
  };
  walk(vendor, 0);
  if (found.length === 0) return null;

  const mono = found.find((p) => p.toLowerCase().includes("mono"));
  return mono ?? found[0];
}

function findOnPath(env: NodeJS.ProcessEnv): string | null {
  const dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const name of ["godot", "godot4", "godot-mono"]) {
    for (const d of dirs) {
      const p = path.join(d, name);
      if (isExecutableFile(p)) return p;
    }
  }
  return null;
}

export function resolveBinaryPath(opts: {
  explicit?: string;
  env?: NodeJS.ProcessEnv;
  projectRoot?: string | null;
}): string | null {
  if (opts.explicit) return opts.explicit;
  const env = opts.env ?? {};
  if (env.GODOT_PATH) return env.GODOT_PATH;
  if (opts.projectRoot) {
    const vendored = findVendoredBinary(opts.projectRoot);
    if (vendored) return vendored;
  }
  return findOnPath(env);
}
