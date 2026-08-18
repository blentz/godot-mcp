import { describe, it, expect } from "vitest";
import { summariseBuild } from "../../src/tools/build.js";
import { summariseTestRun } from "../../src/tools/test.js";
import { summariseRun } from "../../src/tools/run.js";
import { summariseShaderCheck } from "../../src/tools/validate.js";

const RESULT = { stdout: "", stderr: "", exitCode: 0, timedOut: false, durationMs: 42 };
const BASE_FIELDS = ["ok", "findings", "timedOut", "durationMs", "command"] as const;

describe("every tool report carries the same base fields", () => {
  const reports: Array<[string, Record<string, unknown>]> = [
    ["summariseBuild", summariseBuild(RESULT, "dotnet build") as unknown as Record<string, unknown>],
    ["summariseTestRun", summariseTestRun(RESULT, "dotnet test") as unknown as Record<string, unknown>],
    ["summariseRun", summariseRun(RESULT, "godot") as unknown as Record<string, unknown>],
    ["summariseShaderCheck", summariseShaderCheck(RESULT, "godot -s check_shaders.gd") as unknown as Record<string, unknown>],
  ];

  for (const [name, report] of reports) {
    it(`${name} has every base field`, () => {
      for (const f of BASE_FIELDS) expect(report, `${name} is missing ${f}`).toHaveProperty(f);
    });

    it(`${name} calls its findings "findings"`, () => {
      expect(report).toHaveProperty("findings");
      expect(report).not.toHaveProperty("buildFindings");
    });
  }
});
