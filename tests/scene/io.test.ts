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

  // --- dangling-symlink escape (fix round 1) ---
  // A symlink whose target does NOT exist yet is invisible to fs.stat (it reports ENOENT
  // identically to "nothing here"), so a nearest-existing-ancestor walk built on fs.stat climbs
  // straight past it. These tests exercise the fs.lstat-based component-wise resolver instead.

  it("refuses to write through a dangling symlink whose eventual target is outside the project", async () => {
    const target = path.join(outside, "DoesNotExistYet.gd");
    fs.symlinkSync(target, path.join(root, "evil.gd"));

    await expect(writeTextFile(root, "res://evil.gd", "malicious\n", false)).rejects.toThrow(GodotMcpError);
    // The assertion that actually catches the bypass: nothing was created at the outside target.
    expect(fs.existsSync(target)).toBe(false);
  });

  it("refuses to read through a dangling symlink whose eventual target is outside the project", async () => {
    const target = path.join(outside, "DoesNotExistYet.tscn");
    fs.symlinkSync(target, path.join(root, "evil.tscn"));

    await expect(readSceneFile(root, "res://evil.tscn")).rejects.toThrow(GodotMcpError);
  });

  it("refuses a dry_run through a dangling symlink whose eventual target is outside the project", async () => {
    const target = path.join(outside, "DoesNotExistYet2.gd");
    fs.symlinkSync(target, path.join(root, "evil2.gd"));

    await expect(writeTextFile(root, "res://evil2.gd", "malicious\n", true)).rejects.toThrow(GodotMcpError);
    expect(fs.existsSync(target)).toBe(false);
  });

  it("refuses a symlink chain that eventually lands outside the project", async () => {
    fs.symlinkSync(outside, path.join(root, "link_b"), "dir");
    fs.symlinkSync(path.join(root, "link_b"), path.join(root, "link_a"), "dir");

    await expect(writeTextFile(root, "res://link_a/Chained.gd", "malicious\n", false)).rejects.toThrow(
      GodotMcpError
    );
    expect(fs.existsSync(path.join(outside, "Chained.gd"))).toBe(false);
  });

  it("rejects a symlink cycle instead of hanging or overflowing the stack", async () => {
    fs.symlinkSync(path.join(root, "cycle_b"), path.join(root, "cycle_a"));
    fs.symlinkSync(path.join(root, "cycle_a"), path.join(root, "cycle_b"));

    await expect(writeTextFile(root, "res://cycle_a", "x\n", false)).rejects.toThrow(GodotMcpError);
  });

  it("allows a legitimate intra-project symlink to a not-yet-existing file inside the project", async () => {
    fs.mkdirSync(path.join(root, "subdir"));
    fs.symlinkSync(path.join(root, "subdir", "NewFile.gd"), path.join(root, "link_to_new.gd"));

    const result = await writeTextFile(root, "res://link_to_new.gd", "extends Node\n", false);
    expect(result.written).toBe(true);
    expect(fs.readFileSync(path.join(root, "subdir", "NewFile.gd"), "utf8")).toBe("extends Node\n");
  });
});
