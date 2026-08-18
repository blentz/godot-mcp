import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile, getAttr } from "../../src/scene/model.js";
import { ensureExtResource, makeExtResourceId } from "../../src/scene/resources.js";

const SCENE = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://a.gd" id="1_aaa"]

[node name="Root" type="Node2D"]
`;

describe("makeExtResourceId", () => {
  it("is deterministic for the same file and path", () => {
    const blocks = parseSceneFile(SCENE);
    expect(makeExtResourceId(blocks, "res://actors/Player.cs")).toBe(
      makeExtResourceId(blocks, "res://actors/Player.cs")
    );
  });

  it("does not collide with an existing id", () => {
    const blocks = parseSceneFile(SCENE);
    expect(makeExtResourceId(blocks, "res://a.gd")).not.toBe("1_aaa");
  });

  it("derives a readable id from the file name", () => {
    const blocks = parseSceneFile(SCENE);
    expect(makeExtResourceId(blocks, "res://actors/Player.cs")).toMatch(/^\d+_player$/);
  });
});

describe("ensureExtResource", () => {
  it("adds a new ext_resource block and returns its id", () => {
    const blocks = parseSceneFile(SCENE);
    const id = ensureExtResource(blocks, { type: "PackedScene", path: "res://actors/GasCan.tscn" });
    const out = serializeSceneFile(blocks);
    expect(out).toContain(`[ext_resource type="PackedScene" path="res://actors/GasCan.tscn" id="${id}"]`);
  });

  it("reuses the existing block when the path is already referenced", () => {
    const blocks = parseSceneFile(SCENE);
    const before = blocks.filter((b) => b.type === "ext_resource").length;
    expect(ensureExtResource(blocks, { type: "Script", path: "res://a.gd" })).toBe("1_aaa");
    expect(blocks.filter((b) => b.type === "ext_resource").length).toBe(before);
  });

  it("includes uid when one is supplied", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://b.cs", uid: "uid://xyz" });
    expect(serializeSceneFile(blocks)).toContain('uid="uid://xyz"');
  });

  it("omits uid entirely when none is supplied", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://b.cs" });
    const line = serializeSceneFile(blocks).split("\n").find((l) => l.includes("res://b.cs"))!;
    expect(line).not.toContain("uid=");
  });

  it("increments load_steps on the scene header", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://b.cs" });
    expect(getAttr(blocks.find((b) => b.type === "gd_scene")!, "load_steps")).toBe("3");
  });

  it("inserts the new block after existing ext_resources and before the first node", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://b.cs" });
    const out = serializeSceneFile(blocks);
    expect(out.indexOf("res://b.cs")).toBeGreaterThan(out.indexOf("res://a.gd"));
    expect(out.indexOf("res://b.cs")).toBeLessThan(out.indexOf("[node"));
  });

  it("does not increment load_steps when an existing ext_resource is reused", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://a.gd" });
    expect(getAttr(blocks.find((b) => b.type === "gd_scene")!, "load_steps")).toBe("2");
  });

  it("inserts correctly into a scene with no existing ext_resource blocks", () => {
    const NO_EXT = `[gd_scene load_steps=1 format=3]

[node name="Root" type="Node2D"]
`;
    const blocks = parseSceneFile(NO_EXT);
    const id = ensureExtResource(blocks, { type: "Script", path: "res://b.cs" });
    const out = serializeSceneFile(blocks);
    expect(out).toContain(`[ext_resource type="Script" path="res://b.cs" id="${id}"]`);
    expect(out.indexOf("res://b.cs")).toBeLessThan(out.indexOf("[node"));
    expect(getAttr(blocks.find((b) => b.type === "gd_scene")!, "load_steps")).toBe("2");
  });

  it("inserts correctly into a scene with no node blocks at all", () => {
    const NO_NODES = `[gd_scene load_steps=1 format=3]\n`;
    const blocks = parseSceneFile(NO_NODES);
    const id = ensureExtResource(blocks, { type: "Script", path: "res://b.cs" });
    const out = serializeSceneFile(blocks);
    expect(out).toContain(`[ext_resource type="Script" path="res://b.cs" id="${id}"]`);
    expect(getAttr(blocks.find((b) => b.type === "gd_scene")!, "load_steps")).toBe("2");
  });
});
