import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getNodeProperties, setNodeProperty } from "../../src/tools/node-properties.js";
import { GodotMcpError } from "../../src/core/errors.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Lamp" type="PointLight2D" parent="."]
energy = 0.5
position = Vector2(3, 4)
`;

let root: string;
const scenePath = "res://S.tscn";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-prop-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.writeFileSync(path.join(root, "S.tscn"), SCENE);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("getNodeProperties", () => {
  it("returns raw literal values", async () => {
    expect(await getNodeProperties(root, scenePath, "Lamp")).toEqual({
      energy: "0.5",
      position: "Vector2(3, 4)",
    });
  });

  it("returns an empty object for a node with no properties", async () => {
    expect(await getNodeProperties(root, scenePath, ".")).toEqual({});
  });

  it("raises NODE_NOT_FOUND for a missing node", async () => {
    await expect(getNodeProperties(root, scenePath, "Nope")).rejects.toThrow(GodotMcpError);
  });
});

describe("setNodeProperty", () => {
  it("updates an existing property in place", async () => {
    await setNodeProperty(root, scenePath, "Lamp", "energy", "1.25", false);
    expect(await getNodeProperties(root, scenePath, "Lamp")).toEqual({
      energy: "1.25",
      position: "Vector2(3, 4)",
    });
  });

  it("adds a property that did not exist", async () => {
    await setNodeProperty(root, scenePath, "Lamp", "color", "Color(1, 0, 0, 1)", false);
    expect((await getNodeProperties(root, scenePath, "Lamp")).color).toBe("Color(1, 0, 0, 1)");
  });

  it("removes a property when value is null", async () => {
    await setNodeProperty(root, scenePath, "Lamp", "energy", null, false);
    expect(await getNodeProperties(root, scenePath, "Lamp")).toEqual({ position: "Vector2(3, 4)" });
  });

  it("writes nothing under dry_run but reports the diff", async () => {
    const result = await setNodeProperty(root, scenePath, "Lamp", "energy", "9", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+energy = 9");
    expect(fs.readFileSync(path.join(root, "S.tscn"), "utf8")).toBe(SCENE);
  });
});
