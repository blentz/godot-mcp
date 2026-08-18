import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile } from "../../src/scene/model.js";
import { reparentNode } from "../../src/scene/edit.js";
import { buildNodeTree } from "../../src/scene/tree.js";
import { GodotMcpError } from "../../src/core/errors.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[node name="Shape" type="CollisionShape2D" parent="Walls/Brick"]

[node name="Props" type="Node2D" parent="."]

[node name="Cam" type="Camera2D" parent="."]
target = NodePath("Walls/Brick/Shape")

[connection signal="hit" from="Walls/Brick" to="Cam" method="_on_hit"]
`;

const paths = (blocks: ReturnType<typeof parseSceneFile>) =>
  buildNodeTree(parseSceneFile(serializeSceneFile(blocks))).map((n) => n.path);

// Same fixture, but the destination ("Props") carries a property, as most real destination
// nodes do (position/transform). Regression fixture for the blank-line-placement bug.
const SCENE_WITH_PROPS = SCENE.replace(
  '[node name="Props" type="Node2D" parent="."]\n\n[node name="Cam"',
  '[node name="Props" type="Node2D" parent="."]\nposition = Vector2(5, 5)\n\n[node name="Cam"'
);

describe("reparentNode", () => {
  it("moves a node and its whole subtree", () => {
    const blocks = parseSceneFile(SCENE);
    expect(reparentNode(blocks, "Walls/Brick", "Props")).toBe("Props/Brick");
    expect(paths(blocks)).toEqual([".", "Walls", "Props", "Props/Brick", "Props/Brick/Shape", "Cam"]);
  });

  it("keeps the parent ahead of its children in the file", () => {
    const blocks = parseSceneFile(SCENE);
    reparentNode(blocks, "Walls/Brick", "Props");
    const out = serializeSceneFile(blocks);
    expect(out.indexOf('name="Props"')).toBeLessThan(out.indexOf('name="Brick"'));
    expect(out.indexOf('name="Brick"')).toBeLessThan(out.indexOf('name="Shape"'));
  });

  it("rewrites NodePath references to the moved subtree", () => {
    const blocks = parseSceneFile(SCENE);
    reparentNode(blocks, "Walls/Brick", "Props");
    expect(serializeSceneFile(blocks)).toContain('target = NodePath("Props/Brick/Shape")');
  });

  it("rewrites connection endpoints", () => {
    const blocks = parseSceneFile(SCENE);
    reparentNode(blocks, "Walls/Brick", "Props");
    expect(serializeSceneFile(blocks)).toContain('from="Props/Brick"');
  });

  it("moves a node to the scene root", () => {
    const blocks = parseSceneFile(SCENE);
    expect(reparentNode(blocks, "Walls/Brick", ".")).toBe("Brick");
    expect(paths(blocks)).toContain("Brick/Shape");
  });

  it("refuses to move the root", () => {
    expect(() => reparentNode(parseSceneFile(SCENE), ".", "Props")).toThrow(/root/i);
  });

  it("refuses to move a node into its own descendant", () => {
    expect(() => reparentNode(parseSceneFile(SCENE), "Walls", "Walls/Brick")).toThrow(/descendant/i);
  });

  it("refuses to move a node into itself", () => {
    expect(() => reparentNode(parseSceneFile(SCENE), "Walls", "Walls")).toThrow(/descendant|itself/i);
  });

  it("refuses when the destination already has a child of that name", () => {
    const scene = SCENE.replace(
      '[node name="Props" type="Node2D" parent="."]',
      '[node name="Props" type="Node2D" parent="."]\n\n[node name="Brick" type="Node2D" parent="Props"]'
    );
    let error: unknown;
    try {
      reparentNode(parseSceneFile(scene), "Walls/Brick", "Props");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(GodotMcpError);
    expect((error as GodotMcpError).code).toBe("ALREADY_EXISTS");
    expect((error as GodotMcpError).message).toMatch(/already has a child/i);
  });

  it("throws NODE_NOT_FOUND for an unknown destination", () => {
    let error: unknown;
    try {
      reparentNode(parseSceneFile(SCENE), "Walls/Brick", "Nope");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(GodotMcpError);
    expect((error as GodotMcpError).code).toBe("NODE_NOT_FOUND");
  });

  it("throws NODE_NOT_FOUND for an unknown source node", () => {
    let error: unknown;
    try {
      reparentNode(parseSceneFile(SCENE), "Nope", "Props");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(GodotMcpError);
    expect((error as GodotMcpError).code).toBe("NODE_NOT_FOUND");
  });

  it("leaves a property-bearing destination's properties directly under its heading, with no blank line inserted between them", () => {
    const blocks = parseSceneFile(SCENE_WITH_PROPS);
    reparentNode(blocks, "Walls/Brick", "Props");
    const out = serializeSceneFile(blocks);
    expect(out).toContain('[node name="Props" type="Node2D" parent="."]\nposition = Vector2(5, 5)\n');
    expect(out).not.toContain('[node name="Props" type="Node2D" parent="."]\n\nposition');
  });

  it("still places the separator blank line before the newly inserted subtree's first block", () => {
    const blocks = parseSceneFile(SCENE_WITH_PROPS);
    reparentNode(blocks, "Walls/Brick", "Props");
    const out = serializeSceneFile(blocks);
    expect(out).toContain(
      '[node name="Props" type="Node2D" parent="."]\nposition = Vector2(5, 5)\n\n[node name="Brick"'
    );
  });

  it("still places the separator blank line before the moved subtree when the destination has no properties (regression)", () => {
    const blocks = parseSceneFile(SCENE);
    reparentNode(blocks, "Walls/Brick", "Props");
    const out = serializeSceneFile(blocks);
    expect(out).toContain('[node name="Props" type="Node2D" parent="."]\n\n[node name="Brick"');
  });
});
