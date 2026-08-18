import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readScriptText, writeScriptText } from "../../src/tools/scripts.js";
import { requireProjectRoot } from "../../src/tools/shared.js";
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
  it("raises FILE_NOT_FOUND for a missing script", async () => {
    const err = await readScriptText(root, "res://nodes/Nope.cs").catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "FILE_NOT_FOUND" });
  });

  it("refuses to read through an in-project symlink pointing outside the project", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-outside-"));
    try {
      const secret = path.join(outside, "secret.gd");
      fs.writeFileSync(secret, "SECRET\n");
      fs.symlinkSync(secret, path.join(root, "nodes", "Leak.gd"));

      const err = await readScriptText(root, "res://nodes/Leak.gd").catch((e) => e);
      expect(err).toBeInstanceOf(GodotMcpError);
      expect(err).toMatchObject({ code: "PATH_OUTSIDE_PROJECT" });
      expect(String(err.message)).not.toContain("SECRET");
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("requireProjectRoot", () => {
  it("refuses an explicit project that is not a Godot project", () => {
    const notAProject = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-notproj-"));
    try {
      const err = (() => {
        try {
          requireProjectRoot(notAProject);
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(err).toBeInstanceOf(GodotMcpError);
      expect(err).toMatchObject({ code: "PROJECT_NOT_FOUND" });
    } finally {
      fs.rmSync(notAProject, { recursive: true, force: true });
    }
  });

  it('refuses "/" as a project, so read_script cannot be aimed at /etc/passwd', () => {
    expect(() => requireProjectRoot("/")).toThrow(GodotMcpError);
  });

  it("accepts a directory that does contain project.godot", () => {
    expect(requireProjectRoot(root)).toBe(path.resolve(root));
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
