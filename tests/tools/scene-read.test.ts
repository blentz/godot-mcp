import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSceneSummary, listNodesUnder } from "../../src/tools/scene-read.js";

const SCENE = `[gd_scene load_steps=2 format=3 uid="uid://abc"]

[ext_resource type="Script" path="res://nodes/FireGridNode.cs" id="1_x"]

[node name="Floor" type="Node2D"]
script = ExtResource("1_x")

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]
`;

let root: string;

const S = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Leaf" type="Node2D" parent="."]
`;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-read-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.mkdirSync(path.join(root, "scenes"));
  fs.writeFileSync(path.join(root, "scenes", "Floor.tscn"), SCENE);
  fs.writeFileSync(path.join(root, "S.tscn"), S);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("readSceneSummary", () => {
  it("reports the uid and every node with its path", async () => {
    const summary = await readSceneSummary(root, "res://scenes/Floor.tscn");
    expect(summary.uid).toBe("uid://abc");
    expect(summary.nodes.map((n) => n.path)).toEqual([".", "Walls", "Walls/Brick"]);
  });

  it("lists external resources", async () => {
    const summary = await readSceneSummary(root, "res://scenes/Floor.tscn");
    expect(summary.extResources).toEqual([
      { id: "1_x", type: "Script", path: "res://nodes/FireGridNode.cs" },
    ]);
  });

  it("reports the script attached to a node", async () => {
    const summary = await readSceneSummary(root, "res://scenes/Floor.tscn");
    expect(summary.nodes[0].script).toBe("res://nodes/FireGridNode.cs");
    expect(summary.nodes[1].script).toBe(null);
  });
});

describe("listNodesUnder", () => {
  it("lists direct children of a parent path", async () => {
    const children = await listNodesUnder(root, "res://scenes/Floor.tscn", "Walls");
    expect(children.map((n) => n.name)).toEqual(["Brick"]);
  });

  it("lists the root's children for '.'", async () => {
    const children = await listNodesUnder(root, "res://scenes/Floor.tscn", ".");
    expect(children.map((n) => n.name)).toEqual(["Walls"]);
  });

  it("raises NODE_NOT_FOUND for a parent that does not exist", async () => {
    await expect(listNodesUnder(root, "res://S.tscn", "Nope")).rejects.toMatchObject({ code: "NODE_NOT_FOUND" });
  });

  it("returns an empty array for a real node with no children", async () => {
    expect(await listNodesUnder(root, "res://S.tscn", "Leaf")).toEqual([]);
  });
});
