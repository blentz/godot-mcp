import fs from "node:fs";
import path from "node:path";
import { findProjectRoot } from "../core/config.js";
import { GodotMcpError, toErrorPayload } from "../core/errors.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type { CallToolResult };

/**
 * Resolve the project root every path in a request is jailed to.
 *
 * The root is verified to actually contain a project.godot even when supplied explicitly.
 * Without that check an explicit `project` turned the jail into a no-op — `read_script({project:
 * "/", script: "etc/passwd"})` resolved inside the "project" and was read.
 */
export function requireProjectRoot(explicit?: string): string {
  const found = explicit ?? process.env.GODOT_PROJECT ?? findProjectRoot(process.cwd());
  if (!found) {
    throw new GodotMcpError(
      "PROJECT_NOT_FOUND",
      "No project.godot found. Pass `project`, or set GODOT_PROJECT."
    );
  }
  const root = path.resolve(found);
  if (!fs.existsSync(path.join(root, "project.godot"))) {
    throw new GodotMcpError(
      "PROJECT_NOT_FOUND",
      `${root} is not a Godot project: it contains no project.godot. Pass a project root, not a subdirectory or an unrelated path.`
    );
  }
  return root;
}

export function ok(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function fail(e: unknown): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify(toErrorPayload(e), null, 2) }] };
}
