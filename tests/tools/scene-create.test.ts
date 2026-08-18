import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createScene, saveSceneAs, newSceneBlocks } from "../../src/tools/scene-create.js";
import { serializeSceneFile, parseSceneFile } from "../../src/scene/model.js";
import { buildNodeTree } from "../../src/scene/tree.js";
import { GodotMcpError } from "../../src/core/errors.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-create-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("newSceneBlocks", () => {
  it("emits a format 3 header and a root node", () => {
    expect(serializeSceneFile(newSceneBlocks("Level", "Node2D"))).toBe(
      '[gd_scene format=3]\n\n[node name="Level" type="Node2D"]\n'
    );
  });

  it("produces a scene whose root parses at path '.'", () => {
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(newSceneBlocks("Level", "Node2D"))));
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ path: ".", name: "Level", type: "Node2D" });
  });
});

describe("createScene", () => {
  it("writes a new scene file, creating directories", async () => {
    const result = await createScene(root, "res://levels/One.tscn", "Level", "Node2D", false);
    expect(result.written).toBe(true);
    expect(fs.readFileSync(path.join(root, "levels", "One.tscn"), "utf8")).toContain('name="Level"');
  });

  it("refuses to clobber an existing scene", async () => {
    await createScene(root, "res://A.tscn", "A", "Node2D", false);
    const err = await createScene(root, "res://A.tscn", "A", "Node2D", false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "ALREADY_EXISTS" });
  });

  it("writes nothing under dry_run", async () => {
    const result = await createScene(root, "res://B.tscn", "B", "Node2D", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain('+[node name="B" type="Node2D"]');
    expect(fs.existsSync(path.join(root, "B.tscn"))).toBe(false);
  });
});

describe("saveSceneAs", () => {
  it("copies a scene to a new path byte-for-byte", async () => {
    await createScene(root, "res://A.tscn", "A", "Node2D", false);
    await saveSceneAs(root, "res://A.tscn", "res://variants/A2.tscn", false);
    expect(fs.readFileSync(path.join(root, "variants", "A2.tscn"), "utf8")).toBe(
      fs.readFileSync(path.join(root, "A.tscn"), "utf8")
    );
  });

  it("refuses to overwrite the target", async () => {
    await createScene(root, "res://A.tscn", "A", "Node2D", false);
    await createScene(root, "res://B.tscn", "B", "Node2D", false);
    const err = await saveSceneAs(root, "res://A.tscn", "res://B.tscn", false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "ALREADY_EXISTS" });
  });
});
