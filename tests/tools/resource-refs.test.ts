import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachScript, instanceScene, loadSprite } from "../../src/tools/resource-refs.js";
import { GodotMcpError } from "../../src/core/errors.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Sprite" type="Sprite2D" parent="."]
`;

let root: string;
const scenePath = "res://S.tscn";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-resref-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.writeFileSync(path.join(root, "S.tscn"), SCENE);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function sceneOnDisk(): string {
  return fs.readFileSync(path.join(root, "S.tscn"), "utf8");
}

describe("attachScript", () => {
  it("attaches a script and the node's script entry references the new ext_resource id", async () => {
    fs.writeFileSync(path.join(root, "Player.cs"), "// script\n");
    const result = await attachScript(root, scenePath, "Sprite", "res://Player.cs", false);
    expect(result.written).toBe(true);
    const text = sceneOnDisk();
    expect(text).toMatch(/\[ext_resource type="Script" path="res:\/\/Player\.cs" id="(\d+_player)"\]/);
    const id = /id="(\d+_player)"/.exec(text)![1];
    expect(text).toContain(`script = ExtResource("${id}")`);
  });

  it("reuses a .uid sidecar's value when one exists beside the script", async () => {
    fs.writeFileSync(path.join(root, "Player.cs"), "// script\n");
    fs.writeFileSync(path.join(root, "Player.cs.uid"), "uid://abc123\n");
    const result = await attachScript(root, scenePath, "Sprite", "res://Player.cs", false);
    expect(result.written).toBe(true);
    expect(sceneOnDisk()).toContain('uid="uid://abc123"');
  });

  it("emits NO uid attribute when no sidecar exists", async () => {
    fs.writeFileSync(path.join(root, "Player.cs"), "// script\n");
    await attachScript(root, scenePath, "Sprite", "res://Player.cs", false);
    const line = sceneOnDisk()
      .split("\n")
      .find((l) => l.includes("res://Player.cs"))!;
    expect(line).not.toContain("uid=");
  });

  it("refuses a missing target file and leaves the scene file unchanged", async () => {
    const before = sceneOnDisk();
    const err = await attachScript(root, scenePath, "Sprite", "res://Nope.cs", false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(sceneOnDisk()).toBe(before);
  });

  it("refuses a missing node and leaves the scene file unchanged", async () => {
    fs.writeFileSync(path.join(root, "Player.cs"), "// script\n");
    const before = sceneOnDisk();
    const err = await attachScript(root, scenePath, "Nope", "res://Player.cs", false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "NODE_NOT_FOUND" });
    expect(sceneOnDisk()).toBe(before);
  });

  it("under dry_run returns a diff and leaves the file byte-identical", async () => {
    fs.writeFileSync(path.join(root, "Player.cs"), "// script\n");
    const before = sceneOnDisk();
    const result = await attachScript(root, scenePath, "Sprite", "res://Player.cs", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+script = ExtResource(");
    expect(sceneOnDisk()).toBe(before);
  });
});

describe("instanceScene", () => {
  beforeEach(() => {
    fs.writeFileSync(
      path.join(root, "GasCan.tscn"),
      '[gd_scene format=3]\n\n[node name="GasCan" type="RigidBody2D"]\n'
    );
  });

  it("produces the exact Godot instance heading shape, with no type= attribute", async () => {
    const result = await instanceScene(root, scenePath, "res://GasCan.tscn", "Can", ".", false);
    expect(result.written).toBe(true);
    expect(result.node).toBe("Can");
    const text = sceneOnDisk();
    const id = /\[ext_resource type="PackedScene" path="res:\/\/GasCan\.tscn" id="([^"]+)"\]/.exec(text)![1];
    const line = text.split("\n").find((l) => l.includes('name="Can"'))!;
    expect(line).toBe(`[node name="Can" parent="." instance=ExtResource("${id}")]`);
    expect(line).not.toContain("type=");
  });

  it("refuses a missing target scene and leaves the scene file unchanged", async () => {
    const before = sceneOnDisk();
    const err = await instanceScene(root, scenePath, "res://Nope.tscn", "Can", ".", false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(sceneOnDisk()).toBe(before);
  });

  it("refuses a missing parent node and leaves the scene file unchanged", async () => {
    const before = sceneOnDisk();
    const err = await instanceScene(root, scenePath, "res://GasCan.tscn", "Can", "Nope", false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "NODE_NOT_FOUND" });
    expect(sceneOnDisk()).toBe(before);
  });

  it("under dry_run returns a diff and leaves the file byte-identical", async () => {
    const before = sceneOnDisk();
    const result = await instanceScene(root, scenePath, "res://GasCan.tscn", "Can", ".", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+[node name=\"Can\" parent=\".\" instance=ExtResource(");
    expect(sceneOnDisk()).toBe(before);
  });
});

describe("loadSprite", () => {
  it("sets the texture entry to an ExtResource reference", async () => {
    fs.writeFileSync(path.join(root, "player.png"), "fake png bytes");
    const result = await loadSprite(root, scenePath, "Sprite", "res://player.png", false);
    expect(result.written).toBe(true);
    const text = sceneOnDisk();
    const id = /\[ext_resource type="Texture2D" path="res:\/\/player\.png" id="([^"]+)"\]/.exec(text)![1];
    expect(text).toContain(`texture = ExtResource("${id}")`);
  });

  it("refuses a missing target file and leaves the scene file unchanged", async () => {
    const before = sceneOnDisk();
    const err = await loadSprite(root, scenePath, "Sprite", "res://nope.png", false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(sceneOnDisk()).toBe(before);
  });

  it("refuses a missing node and leaves the scene file unchanged", async () => {
    fs.writeFileSync(path.join(root, "player.png"), "fake png bytes");
    const before = sceneOnDisk();
    const err = await loadSprite(root, scenePath, "Nope", "res://player.png", false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "NODE_NOT_FOUND" });
    expect(sceneOnDisk()).toBe(before);
  });

  it("under dry_run returns a diff and leaves the file byte-identical", async () => {
    fs.writeFileSync(path.join(root, "player.png"), "fake png bytes");
    const before = sceneOnDisk();
    const result = await loadSprite(root, scenePath, "Sprite", "res://player.png", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+texture = ExtResource(");
    expect(sceneOnDisk()).toBe(before);
  });
});
