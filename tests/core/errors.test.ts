import { describe, it, expect } from "vitest";
import { GodotMcpError, toErrorPayload } from "../../src/core/errors.js";

describe("error envelope", () => {
  it("carries code, message and remedy", () => {
    const e = new GodotMcpError("ASSEMBLY_NOT_BUILT", "no assembly at bin/Debug", { tool: "build_csharp" });
    expect(toErrorPayload(e)).toEqual({
      code: "ASSEMBLY_NOT_BUILT",
      message: "no assembly at bin/Debug",
      remedy: { tool: "build_csharp" },
    });
  });

  it("omits remedy when there is no next action", () => {
    const e = new GodotMcpError("PARSE_FAILED", "unbalanced bracket at line 12");
    expect(toErrorPayload(e)).toEqual({ code: "PARSE_FAILED", message: "unbalanced bracket at line 12" });
  });

  it("wraps unknown throwables rather than leaking them", () => {
    expect(toErrorPayload(new Error("boom"))).toEqual({ code: "PARSE_FAILED", message: "boom" });
    expect(toErrorPayload("boom")).toEqual({ code: "PARSE_FAILED", message: "boom" });
  });
});
