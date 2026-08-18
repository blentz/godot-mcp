import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile } from "../../src/scene/model.js";
import { rewriteNodeReferences, renameNode } from "../../src/scene/edit.js";
import { buildNodeTree } from "../../src/scene/tree.js";
import { GodotMcpError } from "../../src/core/errors.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[node name="Cam" type="Camera2D" parent="."]
target = NodePath("Walls/Brick")
other = NodePath("Cam")

[connection signal="hit" from="Walls/Brick" to="Cam" method="_on_hit"]
`;

// A NodePath can address a property on a node via a colon suffix, e.g. "Walls/Brick:position".
const SCENE_WITH_SUBNAME = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[node name="Cam" type="Camera2D" parent="."]
target = NodePath("Walls/Brick:position")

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

describe("rewriteNodeReferences with NodePath subnames", () => {
  it("rewrites a NodePath subname reference when the renamed node is the target itself", () => {
    const blocks = parseSceneFile(SCENE_WITH_SUBNAME);
    expect(renameNode(blocks, "Walls/Brick", "Block")).toBe("Walls/Block");
    expect(serializeSceneFile(blocks)).toContain('target = NodePath("Walls/Block:position")');
  });

  it("rewrites a NodePath subname reference when renaming an ancestor", () => {
    const blocks = parseSceneFile(SCENE_WITH_SUBNAME);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    expect(serializeSceneFile(blocks)).toContain('target = NodePath("Barriers/Brick:position")');
  });

  it("does not touch a subname NodePath that merely shares a prefix", () => {
    const blocks = parseSceneFile(SCENE_WITH_SUBNAME);
    rewriteNodeReferences(blocks, "Wall", "Barrier");
    expect(serializeSceneFile(blocks)).toContain('NodePath("Walls/Brick:position")');
  });

  it("still rewrites connection endpoints exactly as before, unaffected by the colon boundary", () => {
    const blocks = parseSceneFile(SCENE_WITH_SUBNAME);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    expect(serializeSceneFile(blocks)).toContain('from="Barriers/Brick"');
  });

  it("counts a subname NodePath rewrite in the returned change count", () => {
    const blocks = parseSceneFile(SCENE_WITH_SUBNAME);
    // Brick's parent attr, the subname NodePath, and the connection `from`.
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

  it("throws NODE_NOT_FOUND when the node does not exist", () => {
    const error = (() => {
      try {
        renameNode(parseSceneFile(SCENE), "Nope", "X");
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(GodotMcpError);
    expect((error as GodotMcpError).code).toBe("NODE_NOT_FOUND");
  });

  it("throws ALREADY_EXISTS when a sibling already has the new name", () => {
    const error = (() => {
      try {
        renameNode(parseSceneFile(SCENE), "Walls", "Cam");
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(GodotMcpError);
    // Not NODE_NOT_FOUND: a different node holds the name, so "missing" would tell an agent
    // to create it — the opposite of the correct action.
    expect((error as GodotMcpError).code).toBe("ALREADY_EXISTS");
  });
});
