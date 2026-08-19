import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerStatusTools } from "./tools/status.js";
import { registerSceneReadTools } from "./tools/scene-read.js";
import { registerSceneEditTools } from "./tools/scene-edit.js";
import { registerNodePropertyTools } from "./tools/node-properties.js";
import { registerSceneCreateTools } from "./tools/scene-create.js";
import { registerResourceRefTools } from "./tools/resource-refs.js";
import { registerScriptTools } from "./tools/scripts.js";
import { registerProjectConfigTools } from "./tools/project-config.js";
import { registerResourceTools } from "./tools/resources.js";
import { registerProjectTools } from "./tools/projects.js";
import { registerNodeMoveTools } from "./tools/node-move.js";
import { registerBuildTools } from "./tools/build.js";
import { registerTestTools } from "./tools/test.js";
import { registerRunTools } from "./tools/run.js";
import { registerValidateTools } from "./tools/validate.js";
import { registerDocsTools } from "./tools/docs.js";
import { registerResourcesCliTools } from "./tools/resources-cli.js";
import { registerCsharpTools } from "./tools/csharp.js";
import { registerVisualTools } from "./tools/visual.js";
import { registerReplayTools } from "./tools/replay.js";
import { registerEditorTools } from "./tools/editor.js";

export function createServer(): McpServer {
  const server = new McpServer({ name: "godot-mcp", version: "0.1.0" });
  registerStatusTools(server);
  registerSceneReadTools(server);
  registerSceneEditTools(server);
  registerNodePropertyTools(server);
  registerSceneCreateTools(server);
  registerResourceRefTools(server);
  registerScriptTools(server);
  registerProjectConfigTools(server);
  registerResourceTools(server);
  registerProjectTools(server);
  registerNodeMoveTools(server);
  registerBuildTools(server);
  registerTestTools(server);
  registerRunTools(server);
  registerValidateTools(server);
  registerDocsTools(server);
  registerResourcesCliTools(server);
  registerCsharpTools(server);
  registerVisualTools(server);
  registerReplayTools(server);
  registerEditorTools(server);
  return server;
}

export async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
