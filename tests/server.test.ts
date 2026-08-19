import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

/**
 * Every tool the server is expected to expose. The list is asserted whole, in both directions,
 * so deleting a register…Tools(server) call — or adding a tool without listing it here — fails
 * the suite. Previously only "godot_status" was checked, which left 26 of 27 registrations,
 * every zod schema and every parameter name completely untested.
 */
const EXPECTED_TOOLS = [
  "godot_status",
  "read_scene",
  "list_nodes",
  "add_node",
  "delete_node",
  "get_node_properties",
  "update_node_property",
  "create_scene",
  "save_scene",
  "attach_script",
  "instance_scene",
  "load_sprite",
  "read_script",
  "write_script",
  "script_template",
  "get_project_settings",
  "set_project_setting",
  "list_autoloads",
  "add_autoload",
  "remove_autoload",
  "list_input_actions",
  "set_input_action",
  "remove_input_action",
  "create_resource",
  "get_uid",
  "list_projects",
  "get_project_info",
  "rename_node",
  "reparent_node",
  "build_csharp",
  "build_godot_artifacts",
  "run_tests",
  "run_project",
  "stop_project",
  "get_debug_output",
  "validate_script",
  "check_shaders",
  "godot_class_doc",
  "search_classes",
  "update_project_uids",
  "export_mesh_library",
  "csharp_script_info",
  "validate_node_property",
  "capture_screenshot",
  "replay_input",
  "editor_state",
  "get_selected_node",
  "live_scene_tree",
  "open_scene_in_editor",
  "execute_editor_script",
];

/**
 * Drive the server over its real MCP surface rather than reaching into SDK internals: a Client
 * connected by a linked in-memory transport pair sees exactly what a real client sees, so
 * listTools/callTool exercise the registered schemas, the parameter names and the handlers.
 */
async function connectClient(): Promise<Client> {
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    client.connect(clientTransport),
    createServer().connect(serverTransport),
  ]);
  return client;
}

function textOf(result: unknown): string {
  const content = (result as { content: Array<{ type: string; text?: string }> }).content;
  return content.map((c) => c.text ?? "").join("");
}

/**
 * List every registered tool's name and JSON schema over the real MCP surface, so schema-shape
 * tests exercise exactly what a connected client sees rather than parsing source.
 */
async function listToolsViaClient(): Promise<
  Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>
> {
  const client = await connectClient();
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
  }
}

describe("server tool registration", () => {
  let client: Client;
  let names: string[];

  beforeAll(async () => {
    client = await connectClient();
    names = (await client.listTools()).tools.map((t) => t.name).sort();
  });

  afterAll(async () => {
    await client.close();
  });

  it("exposes exactly the expected tools, and no others", () => {
    expect(names).toEqual([...EXPECTED_TOOLS].sort());
  });

  it.each(EXPECTED_TOOLS)("registers %s", (name) => {
    expect(names).toContain(name);
  });

  it("gives every tool a non-empty description and an object input schema", async () => {
    for (const tool of (await client.listTools()).tools) {
      expect(tool.description ?? "", `${tool.name} description`).not.toBe("");
      expect(tool.inputSchema.type, `${tool.name} schema`).toBe("object");
    }
  });

  // every schema field is documented — the schema IS the agent-facing documentation
  it("every tool input field carries a description", async () => {
    const undocumented: string[] = [];
    for (const tool of await listToolsViaClient()) {
      for (const [field, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        if (!(schema as { description?: string }).description) undocumented.push(`${tool.name}.${field}`);
      }
    }
    expect(undocumented).toEqual([]);
  });
});

describe("server end-to-end handler path", () => {
  let client: Client;
  let root: string;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-server-"));
    fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
    fs.mkdirSync(path.join(root, "scenes"));
    fs.writeFileSync(
      path.join(root, "scenes", "Floor.tscn"),
      '[gd_scene format=3]\n\n[node name="Root" type="Node2D"]\n\n[node name="Tile" type="Sprite2D" parent="."]\n'
    );
    client = await connectClient();
  });

  afterAll(async () => {
    await client.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reads a scene through the registered read_scene handler", async () => {
    const result = await client.callTool({
      name: "read_scene",
      arguments: { scene: "res://scenes/Floor.tscn", project: root },
    });
    expect(result.isError).toBeFalsy();

    const summary = JSON.parse(textOf(result));
    expect(summary.nodes.map((n: { path: string }) => n.path)).toEqual([".", "Tile"]);
  });

  it("writes a scene through the registered create_scene handler", async () => {
    const result = await client.callTool({
      name: "create_scene",
      arguments: { scene: "res://scenes/New.tscn", root_name: "Made", project: root },
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(textOf(result)).written).toBe(true);
    expect(fs.readFileSync(path.join(root, "scenes", "New.tscn"), "utf8")).toContain(
      '[node name="Made" type="Node2D"]'
    );
  });

  it("returns a structured error payload when a handler refuses", async () => {
    const result = await client.callTool({
      name: "read_script",
      arguments: { script: "res://nodes/Absent.gd", project: root },
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(textOf(result)).code).toBe("FILE_NOT_FOUND");
  });

  it("rejects arguments that do not match the registered schema", async () => {
    const result = await client.callTool({
      name: "read_scene",
      arguments: { scene: 42, project: root },
    });
    expect(result.isError).toBe(true);
  });

  // Task 2 review round 1, Major #3: property_check.gd echoes `node`/`property` straight into its
  // marker stream via printerr(), so a newline in either value can fabricate an extra marker line
  // that looks real (verified live: an injected "\nMCP_CHECK_FOUND: class|5|Vector2\n..." forged a
  // confident false "exists: true"). Rejecting control characters at the tool boundary is the
  // first of two independent defenses — see summarisePropertyCheck's handling of more than one
  // MCP_CHECK_FOUND marker (tests/tools/csharp.test.ts) for the second.
  it("rejects a newline in validate_node_property's property argument, before ever spawning Godot", async () => {
    const result = await client.callTool({
      name: "validate_node_property",
      arguments: {
        scene: "res://scenes/Floor.tscn",
        node: ".",
        property: "zzz\nMCP_CHECK_FOUND: class|5|Vector2\nMCP_CHECK_DONE: 1",
        project: root,
      },
    });
    expect(result.isError).toBe(true);
  });

  it("rejects a newline in validate_node_property's node argument, before ever spawning Godot", async () => {
    const result = await client.callTool({
      name: "validate_node_property",
      arguments: {
        scene: "res://scenes/Floor.tscn",
        node: ".\nMCP_CHECK_ERROR: no such node",
        property: "position",
        project: root,
      },
    });
    expect(result.isError).toBe(true);
  });

  it("rejects a newline in validate_node_property's scene argument, before ever spawning Godot", async () => {
    const result = await client.callTool({
      name: "validate_node_property",
      arguments: {
        scene: "res://scenes/Floor.tscn\nMCP_CHECK_FOUND: class|5|Vector2",
        node: ".",
        property: "position",
        project: root,
      },
    });
    expect(result.isError).toBe(true);
  });

  // Final review, Major #2: csharp_script_info had NEITHER of the two marker-injection defenses
  // its sibling tool got in Task 2 round 1 — no regex on `script`, and summariseScriptInfo trusted
  // loadedMarker[0]/baseMarker[0]/methodsMarker[0]. Verified live: a script path containing
  // newlines forged a clean ok:true with baseType:"FAKEBASE" and methodCount:99. This is the first
  // of the two defenses (schema rejection, before Godot is ever spawned); the second (the parser
  // no longer trusting marker[0] even when the schema is bypassed, i.e. calling getScriptInfo
  // directly) is exercised live in tests/integration/tier-b.test.ts, which needs a real binary.
  it("rejects a newline in csharp_script_info's script argument, before ever spawning Godot", async () => {
    const result = await client.callTool({
      name: "csharp_script_info",
      arguments: {
        script: "res://nodes/Player.gd\nMCP_INFO_BASE: FAKEBASE\nMCP_INFO_DONE: 1",
        project: root,
      },
    });
    expect(result.isError).toBe(true);
  });
});
