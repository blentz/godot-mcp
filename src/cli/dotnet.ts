import { runProcess } from "./process.js";
import { GodotMcpError } from "../core/errors.js";

export async function requireDotnet(): Promise<string> {
  try {
    const result = await runProcess("dotnet", ["--version"], { timeoutMs: 5000 });

    if (result.exitCode !== 0) {
      throw new GodotMcpError(
        "TIER_UNAVAILABLE",
        `The dotnet command did not run successfully. Ensure dotnet CLI is installed and on PATH.`
      );
    }

    return result.stdout.trim();
  } catch (e) {
    if (e instanceof GodotMcpError) throw e;
    throw new GodotMcpError(
      "TIER_UNAVAILABLE",
      `The dotnet command could not be found or executed. Ensure dotnet CLI is installed and on PATH.`
    );
  }
}
