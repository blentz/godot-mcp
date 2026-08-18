import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile } from "../../src/scene/model.js";
import { rewriteNodeReferences, renameNode } from "../../src/scene/edit.js";
import { buildNodeTree } from "../../src/scene/tree.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[node name="Cam" type="Camera2D" parent="."]
target = NodePath("Walls/Brick")
other = NodePath("Cam")

[connection signal="hit" from="Walls/Brick" to="Cam" method="_on_hit"]
`;

describe("rewriteNodeReferences", () => {
  it("rewrites descendant parent attributes", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toContain("Barriers/Brick");
  });

  it("rewrites NodePath values, including nested paths", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    expect(serializeSceneFile(blocks)).toContain('target = NodePath("Barriers/Brick")');
  });

  it("rewrites connection endpoints", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    expect(serializeSceneFile(blocks)).toContain('from="Barriers/Brick"');
  });

  it("does not touch an unrelated path that merely shares a prefix", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Wall", "Barrier");
    const out = serializeSceneFile(blocks);
    expect(out).toContain('name="Walls"');
    expect(out).toContain('NodePath("Walls/Brick")');
  });

  it("leaves an unrelated NodePath alone", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    expect(serializeSceneFile(blocks)).toContain('other = NodePath("Cam")');
  });

  it("reports how many references it changed", () => {
    const blocks = parseSceneFile(SCENE);
    // Brick's parent attr, the NodePath, and the connection `from`.
    expect(rewriteNodeReferences(blocks, "Walls", "Barriers")).toBe(3);
  });
});

describe("renameNode", () => {
  it("renames the node and returns its new path", () => {
    const blocks = parseSceneFile(SCENE);
    expect(renameNode(blocks, "Walls", "Barriers")).toBe("Barriers");
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toEqual([".", "Barriers", "Barriers/Brick", "Cam"]);
  });

  it("renames a nested node", () => {
    const blocks = parseSceneFile(SCENE);
    expect(renameNode(blocks, "Walls/Brick", "Block")).toBe("Walls/Block");
    expect(serializeSceneFile(blocks)).toContain('from="Walls/Block"');
  });

  it("renames the root, whose path stays '.'", () => {
    const blocks = parseSceneFile(SCENE);
    expect(renameNode(blocks, ".", "Level")).toBe(".");
    expect(serializeSceneFile(blocks)).toContain('[node name="Level" type="Node2D"]');
  });

  it("throws when the node does not exist", () => {
    expect(() => renameNode(parseSceneFile(SCENE), "Nope", "X")).toThrow();
  });

  it("throws when a sibling already has the new name", () => {
    expect(() => renameNode(parseSceneFile(SCENE), "Walls", "Cam")).toThrow();
  });
});
