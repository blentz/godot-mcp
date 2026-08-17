import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export function createServer(): McpServer {
  const server = new McpServer({ name: "godot-mcp", version: "0.1.0" });

  server.registerTool(
    "godot_status",
    {
      description: "Report the resolved Godot environment: binary, version, mono, display, project root.",
      inputSchema: { project: z.string().optional() },
    },
    async () => ({ content: [{ type: "text", text: JSON.stringify({ ok: true }) }] })
  );

  return server;
}

export async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
