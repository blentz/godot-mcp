export type ErrorCode =
  | "NOT_MONO_BINARY"
  | "DISPLAY_REQUIRED"
  | "ASSEMBLY_NOT_BUILT"
  | "TIER_UNAVAILABLE"
  /** The path escapes the project root, directly or through a symlink. A security refusal. */
  | "PATH_OUTSIDE_PROJECT"
  /** No Godot project: the resolved root holds no project.godot. */
  | "PROJECT_NOT_FOUND"
  /** A file inside the project that the request names does not exist. Distinct from
   * PROJECT_NOT_FOUND: the project is fine, this one file is missing. */
  | "FILE_NOT_FOUND"
  /** The named node is not in the scene. Never use this for a name collision — it tells an
   * agent to create the node, which is the opposite of the correct action. */
  | "NODE_NOT_FOUND"
  /** The target is already occupied: a file that exists, or a sibling holding the name. */
  | "ALREADY_EXISTS"
  | "PARSE_FAILED"
  | "BUILD_FAILED";

export interface Remedy {
  tool: string;
  args?: Record<string, unknown>;
}

export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  remedy?: Remedy;
}

export class GodotMcpError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly remedy?: Remedy
  ) {
    super(message);
    this.name = "GodotMcpError";
  }
}

export function toErrorPayload(e: unknown): ErrorPayload {
  if (e instanceof GodotMcpError) {
    return e.remedy
      ? { code: e.code, message: e.message, remedy: e.remedy }
      : { code: e.code, message: e.message };
  }
  const message = e instanceof Error ? e.message : String(e);
  return { code: "PARSE_FAILED", message };
}
