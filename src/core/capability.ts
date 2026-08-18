import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { GodotMcpError } from "./errors.js";
import { findProjectRoot, parseVersionString, resolveBinaryPath } from "./config.js";

const execFileAsync = promisify(execFile);

export interface Environment {
  projectRoot: string | null;
  binaryPath: string | null;
  version: string | null;
  isMono: boolean;
  hasCsproj: boolean;
  displayAvailable: boolean;
  assemblyBuilt: boolean;
}

/**
 * Whether a parsed `--version` string looks like something Godot itself would print: a numeric
 * `major.minor` (optionally `.patch`), followed by a build channel — `stable`, `beta`, `rc`, or
 * `dev`, each optionally followed by digits (e.g. `beta1`, `dev6`). Anything else — including
 * whatever an unrelated binary prints for `--version` — is not a Godot version, and callers must
 * see `version: null` (the existing "unknown" contract) rather than nonsense reported as fact.
 */
const GODOT_VERSION = /^\d+\.\d+(?:\.\d+)?\.(?:stable|beta\d*|rc\d*|dev\d*)\b/;

function looksLikeGodotVersion(v: string): boolean {
  return GODOT_VERSION.test(v);
}

export function detectDisplay(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export function detectCsproj(projectRoot: string | null): boolean {
  if (!projectRoot) return false;
  try {
    return fs.readdirSync(projectRoot).some((f) => f.endsWith(".csproj"));
  } catch {
    return false;
  }
}

export function detectAssembly(projectRoot: string | null): boolean {
  if (!projectRoot) return false;
  const binDir = path.join(projectRoot, ".godot", "mono", "temp", "bin", "Debug");
  try {
    return fs.readdirSync(binDir).some((f) => f.endsWith(".dll"));
  } catch {
    return false;
  }
}

export function requireMonoForCsharp(env: Environment): void {
  if (env.hasCsproj && !env.isMono) {
    throw new GodotMcpError(
      "NOT_MONO_BINARY",
      `This project contains a .csproj, but ${env.binaryPath ?? "the resolved binary"} ` +
        `reports "${env.version ?? "unknown"}", which is not a .NET (mono) build. ` +
        `C# operations cannot work with it. Point GODOT_PATH at a "Godot … (.NET)" build.`
    );
  }
}

export async function describeEnvironment(opts: {
  explicitBinary?: string;
  explicitProject?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<Environment> {
  const env = opts.env ?? process.env;
  const projectRoot =
    opts.explicitProject ?? env.GODOT_PROJECT ?? findProjectRoot(opts.cwd ?? process.cwd());
  const binaryPath = resolveBinaryPath({ explicit: opts.explicitBinary, env, projectRoot });

  let version: string | null = null;
  let isMono = false;
  if (binaryPath) {
    try {
      const { stdout } = await execFileAsync(binaryPath, ["--version"], { timeout: 20_000 });
      const parsed = parseVersionString(stdout.split("\n").filter(Boolean).pop() ?? "");
      // A binary that isn't Godot at all can still print SOMETHING for --version (e.g. /bin/echo
      // just echoes its argument back). parseVersionString only rules out empty output; validate
      // the shape here so an unrelated binary reports as "unknown" rather than as a real version.
      if (parsed.version !== null && looksLikeGodotVersion(parsed.version)) {
        version = parsed.version;
        isMono = parsed.isMono;
      }
    } catch {
      version = null;
    }
  }

  return {
    projectRoot,
    binaryPath,
    version,
    isMono,
    hasCsproj: detectCsproj(projectRoot),
    displayAvailable: detectDisplay(env),
    assemblyBuilt: detectAssembly(projectRoot),
  };
}
