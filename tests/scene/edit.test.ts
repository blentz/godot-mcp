import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile, entriesOf } from "../../src/scene/model.js";
import { makeNodeBlock, insertNodeBlock, removeNodeAndDescendants } from "../../src/scene/edit.js";
import { buildNodeTree } from "../../src/scene/tree.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[connection signal="ready" from="." to="." method="_on_ready"]
`;

describe("makeNodeBlock", () => {
  it("builds a heading with quoted attributes", () => {
    const block = makeNodeBlock({ name: "Lamp", type: "Light2D", parent: "." });
    expect(block.raw).toBe(null);
    expect(serializeSceneFile([block])).toBe('[node name="Lamp" type="Light2D" parent="."]\n');
  });

  it("omits type when the node is an instance placeholder", () => {
    const block = makeNodeBlock({ name: "Can", parent: "." });
    expect(serializeSceneFile([block])).toBe('[node name="Can" parent="."]\n');
  });

  it("carries properties as well-formed entries", () => {
    const block = makeNodeBlock({
      name: "Lamp", type: "Light2D", parent: ".",
      properties: { energy: "0.5" },
    });
    expect(serializeSceneFile([block])).toContain("energy = 0.5");
    expect(entriesOf(block)[0]).toEqual({ kind: "entry", key: "energy", sep: " = ", value: "0.5" });
  });

  it("puts the trailing blank line after the last entry, not after the heading", () => {
    const block = makeNodeBlock({ name: "Lamp", type: "Light2D", parent: ".", properties: { energy: "0.5" } });
    expect(serializeSceneFile([block])).toBe('[node name="Lamp" type="Light2D" parent="."]\nenergy = 0.5\n');
  });
});

describe("insertNodeBlock", () => {
  it("inserts after the last node and before connections", () => {
    const blocks = parseSceneFile(SCENE);
    insertNodeBlock(blocks, makeNodeBlock({ name: "Lamp", type: "Light2D", parent: "." }));
    const out = serializeSceneFile(blocks);
    expect(out.indexOf('name="Lamp"')).toBeGreaterThan(out.indexOf('name="Brick"'));
    expect(out.indexOf('name="Lamp"')).toBeLessThan(out.indexOf("[connection"));
  });

  it("produces a scene that still parses with the new node in the tree", () => {
    const blocks = parseSceneFile(SCENE);
    insertNodeBlock(blocks, makeNodeBlock({ name: "Lamp", type: "Light2D", parent: "Walls" }));
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toContain("Walls/Lamp");
  });

  it("separates the inserted block from the previous one with a blank line", () => {
    const blocks = parseSceneFile(SCENE);
    insertNodeBlock(blocks, makeNodeBlock({ name: "Lamp", type: "Light2D", parent: "." }));
    expect(serializeSceneFile(blocks)).toContain('\n\n[node name="Lamp"');
  });
});

describe("removeNodeAndDescendants", () => {
  it("removes the node and everything beneath it", () => {
    const blocks = parseSceneFile(SCENE);
    const removed = removeNodeAndDescendants(blocks, "Walls");
    expect(removed.blocksRemoved).toBe(2);
    expect(removed.connectionsRemoved).toBe(0);
    expect(removed.danglingNodePaths).toEqual([]);
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toEqual(["."]);
  });

  it("leaves siblings untouched", () => {
    const blocks = parseSceneFile(SCENE);
    removeNodeAndDescendants(blocks, "Walls/Brick");
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toEqual([".", "Walls"]);
  });

  it("returns all-zero counts for an unknown path", () => {
    const blocks = parseSceneFile(SCENE);
    expect(removeNodeAndDescendants(blocks, "Nope")).toEqual({
      blocksRemoved: 0,
      connectionsRemoved: 0,
      danglingNodePaths: [],
    });
  });

  it("removes [connection] blocks referencing the deleted subtree", () => {
    const SCENE_WITH_CONNECTION = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Btn" type="Button" parent="."]

[connection signal="pressed" from="Btn" to="." method="_on_pressed"]
`;
    const blocks = parseSceneFile(SCENE_WITH_CONNECTION);
    const removed = removeNodeAndDescendants(blocks, "Btn");
    expect(serializeSceneFile(blocks)).not.toContain("[connection");
    expect(removed.connectionsRemoved).toBe(1);
  });

  it("reports NodePath values left dangling rather than editing them", () => {
    const SCENE_WITH_NODEPATH = `[gd_scene format=3]

[node name="Root" type="Node2D"]
target = NodePath("Btn")

[node name="Btn" type="Button" parent="."]
`;
    const blocks = parseSceneFile(SCENE_WITH_NODEPATH);
    const removed = removeNodeAndDescendants(blocks, "Btn");
    expect(removed.danglingNodePaths).toContain("Btn");
    expect(serializeSceneFile(blocks)).toContain('NodePath("Btn")');
  });
});
