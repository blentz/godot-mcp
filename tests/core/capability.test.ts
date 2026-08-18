import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectDisplay, detectCsproj, detectAssembly, requireMonoForCsharp, describeEnvironment,
} from "../../src/core/capability.js";
import { GodotMcpError } from "../../src/core/errors.js";

describe("detectDisplay", () => {
  it("is true when DISPLAY is set", () => {
    expect(detectDisplay({ DISPLAY: ":0" })).toBe(true);
  });
  it("is true when WAYLAND_DISPLAY is set", () => {
    expect(detectDisplay({ WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
  });
  it("is false when neither is set", () => {
    expect(detectDisplay({})).toBe(false);
  });
});

describe("project shape detection", () => {
  let tmp: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cap-"));
    fs.writeFileSync(path.join(tmp, "project.godot"), "config_version=5\n");
    fs.writeFileSync(path.join(tmp, "Game.csproj"), "<Project/>\n");
    fs.mkdirSync(path.join(tmp, ".godot", "mono", "temp", "bin", "Debug"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".godot", "mono", "temp", "bin", "Debug", "Game.dll"), "");
  });

  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("detects a csproj", () => {
    expect(detectCsproj(tmp)).toBe(true);
  });

  it("detects a built assembly", () => {
    expect(detectAssembly(tmp)).toBe(true);
  });

  it("reports no assembly when the bin directory is absent", () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-bare-"));
    expect(detectAssembly(bare)).toBe(false);
    fs.rmSync(bare, { recursive: true, force: true });
  });
});

describe("requireMonoForCsharp", () => {
  const base = {
    projectRoot: "/p",
    binaryPath: "/bin/godot",
    version: "4.7.1.stable.fedora.x",
    displayAvailable: false,
    assemblyBuilt: false,
  };

  it("throws NOT_MONO_BINARY for a C# project on a non-mono binary", () => {
    expect(() => requireMonoForCsharp({ ...base, isMono: false, hasCsproj: true })).toThrow(GodotMcpError);
    try {
      requireMonoForCsharp({ ...base, isMono: false, hasCsproj: true });
    } catch (e) {
      expect((e as GodotMcpError).code).toBe("NOT_MONO_BINARY");
    }
  });

  it("permits a C# project on a mono binary", () => {
    expect(() => requireMonoForCsharp({ ...base, isMono: true, hasCsproj: true })).not.toThrow();
  });

  it("permits a GDScript-only project on any binary", () => {
    expect(() => requireMonoForCsharp({ ...base, isMono: false, hasCsproj: false })).not.toThrow();
  });
});

describe("describeEnvironment", () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cap-env-"));
    fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("reports version null when the binary is not Godot", async () => {
    const env = await describeEnvironment({ explicitBinary: "/bin/echo", explicitProject: root });
    expect(env.version).toBe(null);
  });
});
