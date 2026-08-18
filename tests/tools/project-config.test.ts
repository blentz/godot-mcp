import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getProjectSettings, setProjectSetting, listAutoloads, setAutoload, listInputActions,
} from "../../src/tools/project-config.js";

const PROJECT = `config_version=5

[application]

config/name="Pyro3"
run/main_scene="res://scenes/MainMenu.tscn"

[autoload]

GameState="*res://autoload/GameState.cs"
Settings="res://autoload/Settings.cs"

[input]

move_left={
"deadzone": 0.2,
"events": []
}
`;

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cfg-"));
  fs.writeFileSync(path.join(root, "project.godot"), PROJECT);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("getProjectSettings", () => {
  it("flattens section and key into Godot's setting names", async () => {
    const settings = await getProjectSettings(root);
    expect(settings["application/config/name"]).toBe('"Pyro3"');
    expect(settings["application/run/main_scene"]).toBe('"res://scenes/MainMenu.tscn"');
  });

  it("keeps top-level keys unprefixed", async () => {
    expect((await getProjectSettings(root))["config_version"]).toBe("5");
  });
});

describe("setProjectSetting", () => {
  it("updates an existing setting", async () => {
    await setProjectSetting(root, "application/config/name", '"Renamed"', false);
    expect((await getProjectSettings(root))["application/config/name"]).toBe('"Renamed"');
  });

  it("adds a key to an existing section", async () => {
    await setProjectSetting(root, "application/config/version", '"1.0"', false);
    expect((await getProjectSettings(root))["application/config/version"]).toBe('"1.0"');
  });

  it("creates a section that did not exist", async () => {
    await setProjectSetting(root, "display/window/size/viewport_width", "640", false);
    expect(fs.readFileSync(path.join(root, "project.godot"), "utf8")).toContain("[display]");
    expect((await getProjectSettings(root))["display/window/size/viewport_width"]).toBe("640");
  });

  it("writes a brand-new section with project.godot-style separators (no spaces)", async () => {
    await setProjectSetting(root, "display/window/size/viewport_width", "640", false);
    const lines = fs.readFileSync(path.join(root, "project.godot"), "utf8").split("\n");
    expect(lines).toContain("window/size/viewport_width=640");
  });

  it("keeps '=' when adding a key to a section that already uses '='", async () => {
    await setProjectSetting(root, "application/config/version", '"1.0"', false);
    const lines = fs.readFileSync(path.join(root, "project.godot"), "utf8").split("\n");
    expect(lines).toContain('config/version="1.0"');
  });

  it("updating an existing entry does not change its separator", async () => {
    await setProjectSetting(root, "application/config/name", '"Renamed"', false);
    const lines = fs.readFileSync(path.join(root, "project.godot"), "utf8").split("\n");
    expect(lines).toContain('config/name="Renamed"');
    expect(lines).not.toContain('config/name = "Renamed"');
  });

  it("honours dry_run", async () => {
    const result = await setProjectSetting(root, "application/config/name", '"X"', true);
    expect(result.written).toBe(false);
    expect(fs.readFileSync(path.join(root, "project.godot"), "utf8")).toBe(PROJECT);
  });

  it("removing a setting that does not exist reports changed:false", async () => {
    const r = await setProjectSetting(root, "application/config/nope", null, false);
    expect(r.changed).toBe(false);
  });

  it("removing a setting that exists reports changed:true", async () => {
    const r = await setProjectSetting(root, "application/config/name", null, false);
    expect(r.changed).toBe(true);
  });

  it("writes the exact bytes Godot would for a brand-new section's first key (regression)", async () => {
    // Godot writes a blank line between a fresh section heading and its first key. That blank
    // belongs to the section's own layout, not to a separator between blocks, so it must stay
    // put rather than being treated like the block-trailing blank line moved in the cases above.
    const bareRoot = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cfg-newsection-"));
    try {
      fs.writeFileSync(path.join(bareRoot, "project.godot"), "config_version=5\n");
      await setProjectSetting(bareRoot, "display/window/size/viewport_width", "640", false);
      const text = fs.readFileSync(path.join(bareRoot, "project.godot"), "utf8");
      expect(text).toBe('config_version=5\n\n[display]\n\nwindow/size/viewport_width=640');
    } finally {
      fs.rmSync(bareRoot, { recursive: true, force: true });
    }
  });

  it("keeps a blank line before the next [section] heading when adding a setting (regression)", async () => {
    const PROJECT2 = `[application]

config/name="Pyro3"

[display]
`;
    const r = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cfg-layout-"));
    try {
      fs.writeFileSync(path.join(r, "project.godot"), PROJECT2);
      await setProjectSetting(r, "application/config/version", '"1.0"', false);
      const text = fs.readFileSync(path.join(r, "project.godot"), "utf8");
      expect(text).toBe(`[application]

config/name="Pyro3"
config/version="1.0"

[display]
`);
    } finally {
      fs.rmSync(r, { recursive: true, force: true });
    }
  });
});

describe("autoloads", () => {
  it("lists autoloads and flags singletons", async () => {
    expect(await listAutoloads(root)).toEqual([
      { name: "GameState", path: "res://autoload/GameState.cs", singleton: true },
      { name: "Settings", path: "res://autoload/Settings.cs", singleton: false },
    ]);
  });

  it("adds an autoload as a singleton by default", async () => {
    await setAutoload(root, "Audio", "res://autoload/Audio.cs", false);
    const found = (await listAutoloads(root)).find((a) => a.name === "Audio");
    expect(found).toEqual({ name: "Audio", path: "res://autoload/Audio.cs", singleton: true });
  });

  it("removes an autoload when path is null", async () => {
    await setAutoload(root, "Settings", null, false);
    expect((await listAutoloads(root)).map((a) => a.name)).toEqual(["GameState"]);
  });

  it("writes a brand-new [autoload] section with project.godot-style separators (no spaces)", async () => {
    const NO_AUTOLOAD = `config_version=5

[application]

config/name="Pyro3"
`;
    const bareRoot = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cfg-bare-"));
    try {
      fs.writeFileSync(path.join(bareRoot, "project.godot"), NO_AUTOLOAD);
      await setAutoload(bareRoot, "Audio", "res://autoload/Audio.cs", false);
      const lines = fs.readFileSync(path.join(bareRoot, "project.godot"), "utf8").split("\n");
      expect(lines).toContain('Audio="*res://autoload/Audio.cs"');
    } finally {
      fs.rmSync(bareRoot, { recursive: true, force: true });
    }
  });
});

describe("listInputActions", () => {
  it("lists action names with their raw definitions", async () => {
    const actions = await listInputActions(root);
    expect(actions.map((a) => a.name)).toEqual(["move_left"]);
    expect(actions[0].raw).toContain('"deadzone": 0.2');
  });
});
