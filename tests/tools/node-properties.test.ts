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

  it("adds a property to a node that has none", async () => {
    await setNodeProperty(root, scenePath, ".", "z_index", "1", false);
    expect(fs.readFileSync(path.join(root, "S.tscn"), "utf8")).toBe(
      `[gd_scene format=3]\n\n[node name="Root" type="Node2D"]\nz_index = 1\n\n[node name="Lamp" type="PointLight2D" parent="."]\nenergy = 0.5\nposition = Vector2(3, 4)\n`
    );
  });

  it("removes the only property a node has", async () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-prop-solo-"));
    try {
      fs.writeFileSync(path.join(r, "project.godot"), "config_version=5\n");
      const solo = `[gd_scene format=3]\n\n[node name="Root" type="Node2D"]\n\n[node name="Lamp" type="PointLight2D" parent="."]\nenergy = 0.5\n`;
      fs.writeFileSync(path.join(r, "S.tscn"), solo);

      await setNodeProperty(r, "res://S.tscn", "Lamp", "energy", null, false);
      expect(fs.readFileSync(path.join(r, "S.tscn"), "utf8")).toBe(
        `[gd_scene format=3]\n\n[node name="Root" type="Node2D"]\n\n[node name="Lamp" type="PointLight2D" parent="."]\n`
      );
    } finally {
      fs.rmSync(r, { recursive: true, force: true });
    }
  });

  it("keeps a blank line before the next [node] heading when adding a property (regression)", async () => {
    const SCENE2 = `[gd_scene format=3]

[node name="Root" type="Node2D"]
z_index = 1

[node name="Kid" type="Node2D" parent="."]
z_index = 2
`;
    const r = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-prop-layout-"));
    try {
      fs.writeFileSync(path.join(r, "project.godot"), "config_version=5\n");
      fs.writeFileSync(path.join(r, "S.tscn"), SCENE2);
      await setNodeProperty(r, "res://S.tscn", ".", "modulate", "Color(1,0,0,1)", false);
      const text = fs.readFileSync(path.join(r, "S.tscn"), "utf8");
      expect(text).toBe(`[gd_scene format=3]

[node name="Root" type="Node2D"]
z_index = 1
modulate = Color(1,0,0,1)

[node name="Kid" type="Node2D" parent="."]
z_index = 2
`);
    } finally {
      fs.rmSync(r, { recursive: true, force: true });
    }
  });
});
