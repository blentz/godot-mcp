import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { godotArgs, requireGodot, findSolutionOrProject } from "../../src/cli/godot.js";
import { GodotMcpError } from "../../src/core/errors.js";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cli-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("godotArgs", () => {
  it("always runs headless and scopes to the project", () => {
    expect(godotArgs("/p", ["--quit-after", "60"])).toEqual([
      "--headless", "--path", "/p", "--quit-after", "60",
    ]);
  });
});

describe("requireGodot", () => {
  it("throws TIER_UNAVAILABLE when no binary can be found", async () => {
    await expect(
      requireGodot(root, "/definitely/not/a/godot/binary")
    ).rejects.toMatchObject({ code: "TIER_UNAVAILABLE" });
  });
});

describe("findSolutionOrProject", () => {
  it("prefers a .sln", async () => {
    fs.writeFileSync(path.join(root, "Game.sln"), "");
    fs.writeFileSync(path.join(root, "Game.csproj"), "<Project/>");
    expect(await findSolutionOrProject(root)).toBe(path.join(root, "Game.sln"));
  });

  it("falls back to a lone .csproj", async () => {
    fs.writeFileSync(path.join(root, "Game.csproj"), "<Project/>");
    expect(await findSolutionOrProject(root)).toBe(path.join(root, "Game.csproj"));
  });

  it("throws FILE_NOT_FOUND when the project has no C# at all", async () => {
    await expect(findSolutionOrProject(root)).rejects.toMatchObject({ code: "FILE_NOT_FOUND" });
  });
});
