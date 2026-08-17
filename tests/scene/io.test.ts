import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSceneFile, writeSceneFile, writeTextFile } from "../../src/scene/io.js";
import { setEntry } from "../../src/scene/model.js";
import { GodotMcpError } from "../../src/core/errors.js";

const SCENE = `[gd_scene format=3]\n\n[node name="Root" type="Node2D"]\nz_index = 1\n`;
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-io-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.mkdirSync(path.join(root, "scenes"));
  fs.writeFileSync(path.join(root, "scenes", "Floor.tscn"), SCENE);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("readSceneFile", () => {
  it("reads and parses", async () => {
    const blocks = await readSceneFile(root, "res://scenes/Floor.tscn");
    expect(blocks.some((b) => b.type === "node")).toBe(true);
  });

  it("raises PROJECT_NOT_FOUND style error for a missing file", async () => {
    await expect(readSceneFile(root, "res://scenes/Nope.tscn")).rejects.toThrow(GodotMcpError);
  });
});

describe("writeSceneFile", () => {
  it("writes when dryRun is false", async () => {
    const blocks = await readSceneFile(root, "res://scenes/Floor.tscn");
    setEntry(blocks.find((b) => b.type === "node")!, "z_index", "5");
    const result = await writeSceneFile(root, "res://scenes/Floor.tscn", blocks, false);

    expect(result.written).toBe(true);
    expect(result.diff).toBe(null);
    expect(fs.readFileSync(path.join(root, "scenes", "Floor.tscn"), "utf8")).toContain("z_index = 5");
  });

  it("writes nothing and returns a diff when dryRun is true", async () => {
    const blocks = await readSceneFile(root, "res://scenes/Floor.tscn");
    setEntry(blocks.find((b) => b.type === "node")!, "z_index", "5");
    const result = await writeSceneFile(root, "res://scenes/Floor.tscn", blocks, true);

    expect(result.written).toBe(false);
    expect(result.diff).toContain("+z_index = 5");
    expect(fs.readFileSync(path.join(root, "scenes", "Floor.tscn"), "utf8")).toBe(SCENE);
  });

  it("refuses to write outside the project", async () => {
    const blocks = await readSceneFile(root, "res://scenes/Floor.tscn");
    await expect(writeSceneFile(root, "res://../escape.tscn", blocks, false)).rejects.toThrow(GodotMcpError);
  });
});

describe("writeTextFile", () => {
  it("creates missing parent directories", async () => {
    const result = await writeTextFile(root, "res://deep/nested/New.gd", "extends Node\n", false);
    expect(result.written).toBe(true);
    expect(fs.readFileSync(path.join(root, "deep", "nested", "New.gd"), "utf8")).toBe("extends Node\n");
  });

  it("diffs against an empty file when creating under dryRun", async () => {
    const result = await writeTextFile(root, "res://deep/New.gd", "extends Node\n", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+extends Node");
    expect(fs.existsSync(path.join(root, "deep", "New.gd"))).toBe(false);
  });
});

describe("symlink defence in depth (assertRealPathInside)", () => {
  let outside: string;

  beforeEach(() => {
    outside = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-outside-"));
  });

  afterEach(() => fs.rmSync(outside, { recursive: true, force: true }));

  it("refuses to write through a symlink that points outside the project", async () => {
    fs.symlinkSync(outside, path.join(root, "escape_link"), "dir");
    await expect(
      writeTextFile(root, "res://escape_link/Evil.gd", "malicious\n", false)
    ).rejects.toThrow(GodotMcpError);
    // and nothing was actually written outside
    expect(fs.existsSync(path.join(outside, "Evil.gd"))).toBe(false);
  });

  it("refuses to read through a symlink that points outside the project", async () => {
    fs.writeFileSync(path.join(outside, "Leak.tscn"), SCENE);
    fs.symlinkSync(outside, path.join(root, "escape_link"), "dir");
    await expect(readSceneFile(root, "res://escape_link/Leak.tscn")).rejects.toThrow(GodotMcpError);
  });

  it("refuses a dry_run through a symlink that points outside the project rather than returning a diff", async () => {
    fs.symlinkSync(outside, path.join(root, "escape_link"), "dir");
    await expect(
      writeTextFile(root, "res://escape_link/Evil.gd", "malicious\n", true)
    ).rejects.toThrow(GodotMcpError);
  });

  it("allows a symlink that points to another location inside the project", async () => {
    fs.mkdirSync(path.join(root, "real_scenes"));
    fs.symlinkSync(path.join(root, "real_scenes"), path.join(root, "linked_scenes"), "dir");

    const result = await writeTextFile(root, "res://linked_scenes/New.gd", "extends Node\n", false);
    expect(result.written).toBe(true);
    expect(fs.readFileSync(path.join(root, "real_scenes", "New.gd"), "utf8")).toBe("extends Node\n");
  });

  it("works for ordinary paths when the project root itself is reached through a symlink", async () => {
    const rootLink = path.join(os.tmpdir(), `godot-mcp-rootlink-${process.pid}-${Date.now()}`);
    fs.symlinkSync(root, rootLink, "dir");
    try {
      const result = await writeTextFile(rootLink, "res://scenes/New2.gd", "extends Node\n", false);
      expect(result.written).toBe(true);
      expect(fs.readFileSync(path.join(root, "scenes", "New2.gd"), "utf8")).toBe("extends Node\n");
    } finally {
      fs.rmSync(rootLink, { force: true });
    }
  });
});
