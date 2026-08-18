import { describe, it, expect } from "vitest";
import { parseSceneFile } from "../../src/scene/model.js";
import {
  buildNodeTree, findNode, childrenOf, descendantsOf, joinNodePath, resolveExtResource,
} from "../../src/scene/tree.js";

const SCENE = `[gd_scene load_steps=3 format=3 uid="uid://abc"]

[ext_resource type="PackedScene" path="res://actors/GasCan.tscn" id="1_can"]

[node name="Floor" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[node name="Shape" type="CollisionShape2D" parent="Walls/Brick"]

[node name="Can" parent="." instance=ExtResource("1_can")]
position = Vector2(10, 20)
`;

const nodes = buildNodeTree(parseSceneFile(SCENE));

describe("buildNodeTree", () => {
  it("gives the root the path '.'", () => {
    expect(nodes[0]).toMatchObject({ name: "Floor", type: "Node2D", parent: null, path: "." });
  });

  it("computes nested paths", () => {
    expect(nodes.map((n) => n.path)).toEqual([".", "Walls", "Walls/Brick", "Walls/Brick/Shape", "Can"]);
  });

  it("resolves an instanced node to its scene path and leaves type null", () => {
    const can = findNode(nodes, "Can")!;
    expect(can.type).toBe(null);
    expect(can.instancePath).toBe("res://actors/GasCan.tscn");
  });
});

describe("lookup", () => {
  it("finds by path", () => {
    expect(findNode(nodes, "Walls/Brick")!.type).toBe("StaticBody2D");
  });

  it("returns undefined for a missing path", () => {
    expect(findNode(nodes, "Nope/Nothing")).toBeUndefined();
  });

  it("lists direct children only", () => {
    expect(childrenOf(nodes, "Walls").map((n) => n.name)).toEqual(["Brick"]);
    expect(childrenOf(nodes, ".").map((n) => n.name)).toEqual(["Walls", "Can"]);
  });

  it("lists all descendants", () => {
    expect(descendantsOf(nodes, "Walls").map((n) => n.path)).toEqual(["Walls/Brick", "Walls/Brick/Shape"]);
  });
});

describe("joinNodePath", () => {
  it("treats '.' as the root", () => {
    expect(joinNodePath(".", "A")).toBe("A");
  });
  it("joins nested paths", () => {
    expect(joinNodePath("A/B", "C")).toBe("A/B/C");
  });
});

describe("resolveExtResource", () => {
  it("maps an id to its res:// path", () => {
    expect(resolveExtResource(parseSceneFile(SCENE), "1_can")).toBe("res://actors/GasCan.tscn");
  });
  it("returns null for an unknown id", () => {
    expect(resolveExtResource(parseSceneFile(SCENE), "9_nope")).toBe(null);
  });
});

describe("instance attribute reading", () => {
  it("resolves an instance whose ExtResource id is quoted, via getAttr not raw attrs", () => {
    const blocks = parseSceneFile(
      `[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://a.tscn" id="1_a"]\n\n[node name="Root" type="Node2D"]\n\n[node name="Inst" parent="." instance=ExtResource("1_a")]\n`
    );
    const inst = buildNodeTree(blocks).find((n) => n.name === "Inst")!;
    expect(inst.instancePath).toBe("res://a.tscn");
    expect(inst.type).toBe(null);
  });
});

describe("descendantsOf edge cases", () => {
  it("descendantsOf('.') returns every non-root node", () => {
    const blocks = parseSceneFile(
      `[gd_scene format=3]\n\n[node name="R" type="Node2D"]\n\n[node name="A" type="Node2D" parent="."]\n\n[node name="B" type="Node2D" parent="A"]\n`
    );
    expect(descendantsOf(buildNodeTree(blocks), ".").map((n) => n.path)).toEqual(["A", "A/B"]);
  });

  it("descendantsOf does not match a sibling sharing a name prefix", () => {
    const blocks = parseSceneFile(
      `[gd_scene format=3]\n\n[node name="R" type="Node2D"]\n\n[node name="Wall" type="Node2D" parent="."]\n\n[node name="Walls" type="Node2D" parent="."]\n\n[node name="Brick" type="Node2D" parent="Walls"]\n`
    );
    expect(descendantsOf(buildNodeTree(blocks), "Wall")).toEqual([]);
  });
});
