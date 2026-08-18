import { findProjectRoot } from "../core/config.js";
import { GodotMcpError, toErrorPayload } from "../core/errors.js";

export interface CallToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export function requireProjectRoot(explicit?: string): string {
  const root = explicit ?? process.env.GODOT_PROJECT ?? findProjectRoot(process.cwd());
  if (!root) {
    throw new GodotMcpError(
      "PROJECT_NOT_FOUND",
      "No project.godot found. Pass `project`, or set GODOT_PROJECT."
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
