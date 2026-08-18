import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listProjectsUnder, describeProject } from "../../src/tools/projects.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-proj-"));

  const game = path.join(root, "game");
  fs.mkdirSync(path.join(game, "scenes"), { recursive: true });
  fs.mkdirSync(path.join(game, "nodes"), { recursive: true });
  fs.mkdirSync(path.join(game, ".godot"), { recursive: true });
  fs.writeFileSync(
    path.join(game, "project.godot"),
    'config_version=5\n\n[application]\n\nconfig/name="Pyro3"\nrun/main_scene="res://scenes/MainMenu.tscn"\n'
  );
  fs.writeFileSync(path.join(game, "scenes", "A.tscn"), "[gd_scene format=3]\n");
  fs.writeFileSync(path.join(game, "scenes", "B.tscn"), "[gd_scene format=3]\n");
  fs.writeFileSync(path.join(game, "nodes", "P.cs"), "using Godot;\n");
  fs.writeFileSync(path.join(game, "nodes", "Q.gd"), "extends Node\n");
  fs.writeFileSync(path.join(game, "T.tres"), "[gd_resource type=\"Resource\" format=3]\n");
  // A file inside .godot must not be counted.
  fs.writeFileSync(path.join(game, ".godot", "cached.tscn"), "[gd_scene format=3]\n");

  const other = path.join(root, "other");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, "project.godot"), "config_version=5\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("listProjectsUnder", () => {
  it("finds every project directory", () => {
    const found = listProjectsUnder(root).map((p) => path.basename(p)).sort();
    expect(found).toEqual(["game", "other"]);
  });

  it("returns an empty list when there are none", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-empty-"));
    expect(listProjectsUnder(empty)).toEqual([]);
    fs.rmSync(empty, { recursive: true, force: true });
  });
});

describe("describeProject", () => {
  it("reports name and main scene from project settings", async () => {
    const info = await describeProject(path.join(root, "game"));
    expect(info.name).toBe("Pyro3");
    expect(info.mainScene).toBe("res://scenes/MainMenu.tscn");
  });

  it("counts scenes, scripts by language, and resources", async () => {
    const info = await describeProject(path.join(root, "game"));
    expect(info.counts).toEqual({
      scenes: 2,
      scripts: { gdscript: 1, csharp: 1 },
      resources: 1,
    });
  });

  it("reports null name and mainScene for a project.godot lacking them", async () => {
    const bareRoot = path.join(root, "other");
    expect(await describeProject(bareRoot)).toMatchObject({ name: null, mainScene: null });
  });
});
