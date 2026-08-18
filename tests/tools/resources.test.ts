import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createResource, readUid } from "../../src/tools/resources.js";
import { GodotMcpError } from "../../src/core/errors.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-res-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.writeFileSync(path.join(root, "Player.cs"), "using Godot;\n");
  fs.writeFileSync(path.join(root, "Player.cs.uid"), "uid://bxyz123\n");
  fs.writeFileSync(path.join(root, "Level.tscn"), '[gd_scene format=3 uid="uid://cabc456"]\n');
  fs.writeFileSync(path.join(root, "Plain.gd"), "extends Node\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("createResource", () => {
  it("writes a gd_resource header and a resource section", async () => {
    await createResource(root, "res://Tuning.tres", "Resource", { speed: "4.5" }, false);
    expect(fs.readFileSync(path.join(root, "Tuning.tres"), "utf8")).toBe(
      '[gd_resource type="Resource" format=3]\n\n[resource]\nspeed = 4.5\n'
    );
  });

  it("writes an empty resource section when there are no properties", async () => {
    await createResource(root, "res://Empty.tres", "Resource", {}, false);
    expect(fs.readFileSync(path.join(root, "Empty.tres"), "utf8")).toBe(
      '[gd_resource type="Resource" format=3]\n\n[resource]\n'
    );
  });

  it("refuses to overwrite with ALREADY_EXISTS, not a security code", async () => {
    await createResource(root, "res://A.tres", "Resource", {}, false);
    const err = await createResource(root, "res://A.tres", "Resource", {}, false).catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "ALREADY_EXISTS" });
  });

  it("honours dry_run", async () => {
    const result = await createResource(root, "res://B.tres", "Resource", {}, true);
    expect(result.written).toBe(false);
    expect(fs.existsSync(path.join(root, "B.tres"))).toBe(false);
  });
});

describe("readUid", () => {
  it("reads a .uid sidecar", async () => {
    expect(await readUid(root, "res://Player.cs")).toEqual({
      path: "res://Player.cs", uid: "uid://bxyz123", source: "sidecar",
    });
  });

  it("reads a uid from a scene header", async () => {
    expect(await readUid(root, "res://Level.tscn")).toEqual({
      path: "res://Level.tscn", uid: "uid://cabc456", source: "header",
    });
  });

  it("reports none rather than inventing a uid", async () => {
    expect(await readUid(root, "res://Plain.gd")).toEqual({
      path: "res://Plain.gd", uid: null, source: "none",
    });
  });

  it("raises FILE_NOT_FOUND for a file that does not exist", async () => {
    const err = await readUid(root, "res://Nope.gd").catch((e) => e);
    expect(err).toBeInstanceOf(GodotMcpError);
    expect(err).toMatchObject({ code: "FILE_NOT_FOUND" });
  });

  it("refuses to read through an in-project symlink pointing outside the project", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-outside-"));
    try {
      const secret = path.join(outside, "Secret.tscn");
      fs.writeFileSync(secret, '[gd_scene format=3 uid="uid://leaked"]\n');
      fs.symlinkSync(secret, path.join(root, "Leak.tscn"));

      const err = await readUid(root, "res://Leak.tscn").catch((e) => e);
      expect(err).toBeInstanceOf(GodotMcpError);
      expect(err).toMatchObject({ code: "PATH_OUTSIDE_PROJECT" });
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
