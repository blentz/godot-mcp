import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describeEnvironment } from "../core/capability.js";
import { toErrorPayload } from "../core/errors.js";

export function registerStatusTools(server: McpServer): void {
  server.registerTool(
    "godot_status",
    {
      description:
        "Report the resolved Godot environment: binary path, version, whether it is a .NET (mono) build, " +
        "display availability, project root, and whether the C# assembly is built. Call this first to " +
        "learn which operations are possible.",
      inputSchema: {
        project: z.string().optional().describe("Project root; defaults to discovery from the working directory."),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ project, binary }) => {
      try {
        const environment = await describeEnvironment({
          explicitProject: project,
          explicitBinary: binary,
        });
        return { content: [{ type: "text", text: JSON.stringify(environment, null, 2) }] };
      } catch (e) {
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify(toErrorPayload(e), null, 2) }],
        };
      }
    }
  );
}
