import fs from "node:fs";
import path from "node:path";
import { describeEnvironment, type Environment } from "../core/capability.js";
import { GodotMcpError } from "../core/errors.js";

export function godotArgs(projectRoot: string, extra: string[]): string[] {
  return ["--headless", "--path", projectRoot, ...extra];
}

export async function requireGodot(
  projectRoot: string,
  explicitBinary?: string
): Promise<{ binary: string; env: Environment }> {
  const env = await describeEnvironment({ explicitBinary, explicitProject: projectRoot });

  if (env.binaryPath === null || env.version === null) {
    throw new GodotMcpError(
      "TIER_UNAVAILABLE",
      `No Godot binary can be resolved. Set GODOT_PATH to point to a Godot editor or console binary.`
    );
  }

  return { binary: env.binaryPath, env };
}

export async function findSolutionOrProject(projectRoot: string): Promise<string> {
  const files = fs.readdirSync(projectRoot);

  // Prefer .sln if present
  const sln = files.find((f) => f.endsWith(".sln"));
  if (sln) return path.join(projectRoot, sln);

  // Fall back to a single .csproj
  const csproj = files.filter((f) => f.endsWith(".csproj"));
  if (csproj.length === 1) return path.join(projectRoot, csproj[0]);

  // No C# at all
  throw new GodotMcpError(
    "FILE_NOT_FOUND",
    `No .sln or .csproj found in project root. This project may be GDScript-only.`
  );
}
