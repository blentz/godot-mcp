export type ErrorCode =
  | "NOT_MONO_BINARY"
  | "DISPLAY_REQUIRED"
  | "ASSEMBLY_NOT_BUILT"
  | "TIER_UNAVAILABLE"
  | "PATH_OUTSIDE_PROJECT"
  | "PROJECT_NOT_FOUND"
  | "NODE_NOT_FOUND"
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
