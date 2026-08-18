import { describe, it, expect } from "vitest";
import { resolveInProject, toResPath } from "../../src/core/paths.js";
import { GodotMcpError } from "../../src/core/errors.js";

const ROOT = "/home/user/game";

describe("resolveInProject", () => {
  it("resolves res:// paths", () => {
    expect(resolveInProject(ROOT, "res://actors/Player.tscn")).toBe("/home/user/game/actors/Player.tscn");
  });

  it("resolves project-relative paths", () => {
    expect(resolveInProject(ROOT, "actors/Player.tscn")).toBe("/home/user/game/actors/Player.tscn");
  });

  it("accepts absolute paths inside the project", () => {
    expect(resolveInProject(ROOT, "/home/user/game/actors/Player.tscn")).toBe("/home/user/game/actors/Player.tscn");
  });

  it("rejects traversal out of the project", () => {
    expect(() => resolveInProject(ROOT, "res://../secrets.txt")).toThrow(GodotMcpError);
    expect(() => resolveInProject(ROOT, "../../etc/passwd")).toThrow(/PATH_OUTSIDE_PROJECT|outside/);
  });

  it("rejects absolute paths outside the project", () => {
    expect(() => resolveInProject(ROOT, "/etc/passwd")).toThrow(GodotMcpError);
  });

  it("rejects a sibling directory sharing a name prefix", () => {
    expect(() => resolveInProject(ROOT, "/home/user/game-backup/x.tscn")).toThrow(GodotMcpError);
  });

  it("rejects an empty path rather than returning the project directory", () => {
    for (const empty of ["", "res://"]) {
      const error = (() => {
        try {
          resolveInProject(ROOT, empty);
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(error, `resolveInProject(root, ${JSON.stringify(empty)})`).toBeInstanceOf(GodotMcpError);
      expect((error as GodotMcpError).code).toBe("FILE_NOT_FOUND");
    }
  });
});

describe("toResPath", () => {
  it("maps an absolute path back to res://", () => {
    expect(toResPath(ROOT, "/home/user/game/ui/HUD.tscn")).toBe("res://ui/HUD.tscn");
  });

  it("normalises the project root itself", () => {
    expect(toResPath(ROOT, "/home/user/game")).toBe("res://");
  });
});
