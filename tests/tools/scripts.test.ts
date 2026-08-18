import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readScriptText, writeScriptText } from "../../src/tools/scripts.js";
import { GodotMcpError } from "../../src/core/errors.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-script-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.mkdirSync(path.join(root, "nodes"));
  fs.writeFileSync(path.join(root, "nodes", "Player.cs"), "using Godot;\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("readScriptText", () => {
  it("reads a script", async () => {
    expect(await readScriptText(root, "res://nodes/Player.cs")).toBe("using Godot;\n");
  });
  it("raises for a missing script", async () => {
    await expect(readScriptText(root, "res://nodes/Nope.cs")).rejects.toThrow(GodotMcpError);
  });
});

describe("writeScriptText", () => {
  it("overwrites an existing script", async () => {
    const result = await writeScriptText(root, "res://nodes/Player.cs", "// new\n", false);
    expect(result.written).toBe(true);
    expect(fs.readFileSync(path.join(root, "nodes", "Player.cs"), "utf8")).toBe("// new\n");
  });

  it("creates a new script in a new directory", async () => {
    await writeScriptText(root, "res://deep/New.gd", "extends Node\n", false);
    expect(fs.existsSync(path.join(root, "deep", "New.gd"))).toBe(true);
  });

  it("honours dry_run", async () => {
    const result = await writeScriptText(root, "res://nodes/Player.cs", "// new\n", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+// new");
    expect(fs.readFileSync(path.join(root, "nodes", "Player.cs"), "utf8")).toBe("using Godot;\n");
  });

  it("rejects a path outside the project", async () => {
    await expect(writeScriptText(root, "res://../evil.gd", "x", false)).rejects.toThrow(GodotMcpError);
  });
});
