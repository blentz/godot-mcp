import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseVersionString, findProjectRoot, findVendoredBinary, resolveBinaryPath } from "../../src/core/config.js";

describe("parseVersionString", () => {
  it("detects a mono build", () => {
    expect(parseVersionString("4.7.stable.mono.official.5b4e0cb0f")).toEqual({
      version: "4.7.stable.mono.official.5b4e0cb0f",
      isMono: true,
    });
  });

  it("detects a non-mono build", () => {
    expect(parseVersionString("4.7.1.stable.fedora.a13da4feb")).toEqual({
      version: "4.7.1.stable.fedora.a13da4feb",
      isMono: false,
    });
  });

  it("trims surrounding whitespace and newlines", () => {
    expect(parseVersionString("  4.7.stable.mono.official.x \n").isMono).toBe(true);
  });

  it("reports a null version for empty output, not an empty string", () => {
    expect(parseVersionString("")).toEqual({ version: null, isMono: false });
    expect(parseVersionString("  \n ")).toEqual({ version: null, isMono: false });
  });
});

describe("filesystem discovery", () => {
  let tmp: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-test-"));
    fs.mkdirSync(path.join(tmp, "game", "actors"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "game", "project.godot"), "config_version=5\n");
    fs.mkdirSync(path.join(tmp, "game", "vendor", "Godot_v4.7-stable_mono_linux_x86_64"), { recursive: true });
    const bin = path.join(tmp, "game", "vendor", "Godot_v4.7-stable_mono_linux_x86_64", "Godot_v4.7-stable_mono_linux.x86_64");
    fs.writeFileSync(bin, "#!/bin/sh\n");
    fs.chmodSync(bin, 0o755);
  });

  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("walks upward to find project.godot", () => {
    expect(findProjectRoot(path.join(tmp, "game", "actors"))).toBe(path.join(tmp, "game"));
  });

  it("returns null when there is no project above", () => {
    expect(findProjectRoot(os.tmpdir())).toBe(null);
  });

  it("finds a vendored binary", () => {
    const found = findVendoredBinary(path.join(tmp, "game"));
    expect(found).toContain("Godot_v4.7-stable_mono_linux.x86_64");
  });

  it("prefers an explicit path over everything else", () => {
    expect(resolveBinaryPath({ explicit: "/custom/godot", projectRoot: path.join(tmp, "game") })).toBe("/custom/godot");
  });

  it("prefers GODOT_PATH over the vendored binary", () => {
    const got = resolveBinaryPath({ env: { GODOT_PATH: "/env/godot" }, projectRoot: path.join(tmp, "game") });
    expect(got).toBe("/env/godot");
  });

  it("falls back to the vendored binary", () => {
    const got = resolveBinaryPath({ env: {}, projectRoot: path.join(tmp, "game") });
    expect(got).toContain("Godot_v4.7-stable_mono_linux.x86_64");
  });

  it("falls back to PATH when no explicit, env, or vendored binary exists", () => {
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-test-bin-"));
    try {
      const bin = path.join(binDir, "godot");
      fs.writeFileSync(bin, "#!/bin/sh\n");
      fs.chmodSync(bin, 0o755);

      expect(resolveBinaryPath({ env: { PATH: binDir }, projectRoot: null })).toBe(path.join(binDir, "godot"));
    } finally {
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });

  it("skips unreadable directories and continues discovery", () => {
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-test-unreadable-"));
    try {
      fs.mkdirSync(path.join(tmp2, "game", "vendor", "readable"), { recursive: true });
      fs.mkdirSync(path.join(tmp2, "game", "vendor", "unreadable"), { recursive: true });
      fs.writeFileSync(path.join(tmp2, "game", "project.godot"), "config_version=5\n");

      const bin = path.join(tmp2, "game", "vendor", "readable", "Godot_v4.7-stable_mono_linux.x86_64");
      fs.writeFileSync(bin, "#!/bin/sh\n");
      fs.chmodSync(bin, 0o755);

      const unreachable = path.join(tmp2, "game", "vendor", "unreadable");
      fs.chmodSync(unreachable, 0o000);

      const found = findVendoredBinary(path.join(tmp2, "game"));
      expect(found).toContain("Godot_v4.7-stable_mono_linux.x86_64");

      fs.chmodSync(unreachable, 0o755);
    } finally {
      fs.rmSync(tmp2, { recursive: true, force: true });
    }
  });
});
