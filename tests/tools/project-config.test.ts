import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getProjectSettings, setProjectSetting, listAutoloads, setAutoload, listInputActions, setInputAction,
} from "../../src/tools/project-config.js";
import { parseSceneFile, serializeSceneFile } from "../../src/scene/model.js";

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

describe("setInputAction", () => {
  // P35 (docs/capability-matrix.md): Godot's ConfigFile parser does NOT rebuild an InputEventKey
  // from a JSON-style dict like `{"class": "InputEventKey", "physical_keycode": 87}` — that shape
  // loads with InputMap.has_action() true but action_get_events().size() == 0, i.e. it can never
  // fire. The only shape Godot reads back is the Variant `Object(InputEventKey,...)` literal,
  // confirmed against a real Godot 4.7-stable binary from both directions: probing
  // `ConfigFile.set_value("input", "move_up", {"deadzone": 0.5, "events": [InputEventKey.new()]})
  // .save(...)` directly, and loading a project written in this exact shape into a live InputMap
  // (action_get_events()[0].physical_keycode matched, .device == -1). Field order and the literal
  // "device":-1 (not the probe's ambient default, which was environment-dependent and NOT a
  // stable Godot default) are both taken from that probe verbatim.
  const EXACT = `{
"deadzone": 0.5,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":87,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}`;

  it("emits Godot's exact ConfigFile layout for a new action, character for character", async () => {
    await setInputAction(root, "move_up", { events: [{ class: "InputEventKey", physical_keycode: 87 }] }, false);
    const text = fs.readFileSync(path.join(root, "project.godot"), "utf8");
    expect(text).toContain(`move_up=${EXACT}\n`);
  });

  // Same real Godot 4.7-stable binary, probed with a two-event action
  // (`ConfigFile.set_value("input", "move_up", {"deadzone": 0.5, "events": [ev1, ev2]}).save(...)`
  // with ev1.physical_keycode = 87, ev2.physical_keycode = 265, both device = -1) produced:
  //
  //   move_up={
  //   "deadzone": 0.5,
  //   "events": [Object(InputEventKey,...,"physical_keycode":87,...,"script":null)
  //   , Object(InputEventKey,...,"physical_keycode":265,...,"script":null)
  //   ]
  //   }
  //
  // The FIRST event's Object(...) opens on the same line as `"events": [`. Each SUBSEQUENT event
  // gets its OWN line starting with ", " immediately followed by its Object(...) — not a trailing
  // comma on the previous line. The closing "]" sits alone on its own final line. This is pinned
  // below character for character; loading this exact project back into a live InputMap confirmed
  // both events' physical_keycode and device round-trip.
  //
  // A three-or-more-event case was never probed. Do not assume this two-event shape generalizes
  // past two without probing it for real.
  const TWO_EVENT_EXACT = `{
"deadzone": 0.5,
"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":87,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
, Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":265,"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)
]
}`;

  it("emits the exact multi-event layout probed from the real Godot 4.7.1 binary, character for character", async () => {
    await setInputAction(
      root,
      "move_up",
      {
        events: [
          { class: "InputEventKey", physical_keycode: 87 },
          { class: "InputEventKey", physical_keycode: 265 },
        ],
      },
      false
    );
    const text = fs.readFileSync(path.join(root, "project.godot"), "utf8");
    expect(text).toContain(`move_up=${TWO_EVENT_EXACT}\n`);
  });

  it("a two-event action round-trips byte-identically through parse/serialize", async () => {
    await setInputAction(
      root,
      "move_up",
      {
        events: [
          { class: "InputEventKey", physical_keycode: 87 },
          { class: "InputEventKey", physical_keycode: 265 },
        ],
      },
      false
    );
    const text = fs.readFileSync(path.join(root, "project.godot"), "utf8");
    expect(serializeSceneFile(parseSceneFile(text))).toBe(text);
  });

  it("list_input_actions reads back a two-event action exactly", async () => {
    await setInputAction(
      root,
      "move_up",
      {
        events: [
          { class: "InputEventKey", physical_keycode: 87 },
          { class: "InputEventKey", physical_keycode: 265 },
        ],
      },
      false
    );
    const actions = await listInputActions(root);
    const moveUp = actions.find((a) => a.name === "move_up");
    expect(moveUp?.raw).toBe(TWO_EVENT_EXACT);
  });

  it("creates a new action in a project that already has an [input] section", async () => {
    await setInputAction(root, "jump", { events: [{ class: "InputEventKey", physical_keycode: 32 }] }, false);
    const actions = await listInputActions(root);
    expect(actions.map((a) => a.name)).toEqual(["move_left", "jump"]);
  });

  it("creates a new action in a project with no [input] section at all", async () => {
    const bareRoot = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cfg-noinput-"));
    try {
      fs.writeFileSync(path.join(bareRoot, "project.godot"), "config_version=5\n\n[application]\n\nconfig/name=\"X\"\n");
      await setInputAction(bareRoot, "jump", { events: [{ class: "InputEventKey", physical_keycode: 32 }] }, false);
      const actions = await listInputActions(bareRoot);
      expect(actions.map((a) => a.name)).toEqual(["jump"]);
      expect(actions[0].raw).toContain('"physical_keycode":32');
      const text = fs.readFileSync(path.join(bareRoot, "project.godot"), "utf8");
      expect(text).toContain("[input]");
    } finally {
      fs.rmSync(bareRoot, { recursive: true, force: true });
    }
  });

  it("replaces an existing action's definition", async () => {
    await setInputAction(root, "move_left", { deadzone: 0.7, events: [{ class: "InputEventKey", physical_keycode: 65 }] }, false);
    const actions = await listInputActions(root);
    expect(actions.map((a) => a.name)).toEqual(["move_left"]);
    expect(actions[0].raw).toContain('"deadzone": 0.7');
    expect(actions[0].raw).toContain('"physical_keycode":65');
  });

  it("includes caller-supplied keycode and modifier booleans in the written event (previously dropped)", async () => {
    // Regression for the P35 defect: the old code's InputEventSpec had no `keycode` field at
    // all, so a caller-supplied keycode was silently dropped from the output no matter what was
    // asked for. Modifiers were never supported either.
    await setInputAction(
      root,
      "shifted_a",
      {
        events: [
          { class: "InputEventKey", keycode: 65, shift_pressed: true, ctrl_pressed: true },
        ],
      },
      false
    );
    const actions = await listInputActions(root);
    const shiftedA = actions.find((a) => a.name === "shifted_a");
    expect(shiftedA?.raw).toContain('"keycode":65');
    expect(shiftedA?.raw).toContain('"shift_pressed":true');
    expect(shiftedA?.raw).toContain('"ctrl_pressed":true');
    // Unspecified physical_keycode and other modifiers default to Godot's own defaults.
    expect(shiftedA?.raw).toContain('"physical_keycode":0');
    expect(shiftedA?.raw).toContain('"alt_pressed":false');
    expect(shiftedA?.raw).toContain('"meta_pressed":false');
  });

  it("removes an action by passing null", async () => {
    const r = await setInputAction(root, "move_left", null, false);
    expect(r.changed).toBe(true);
    expect(await listInputActions(root)).toEqual([]);
  });

  it("removing an action that does not exist is a no-op", async () => {
    const r = await setInputAction(root, "does_not_exist", null, false);
    expect(r.changed).toBe(false);
  });

  it("removing a nonexistent action from a project with no [input] section does not create one", async () => {
    const bareRoot = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cfg-noinput2-"));
    try {
      fs.writeFileSync(path.join(bareRoot, "project.godot"), "config_version=5\n");
      const r = await setInputAction(bareRoot, "jump", null, false);
      expect(r.changed).toBe(false);
      expect(fs.readFileSync(path.join(bareRoot, "project.godot"), "utf8")).toBe("config_version=5\n");
    } finally {
      fs.rmSync(bareRoot, { recursive: true, force: true });
    }
  });

  it("refuses an unsupported event class, naming it, without writing", async () => {
    await expect(
      setInputAction(root, "shoot", { events: [{ class: "InputEventMouseButton" as any, physical_keycode: 1 }] }, false)
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
    await expect(
      setInputAction(root, "shoot", { events: [{ class: "InputEventMouseButton" as any, physical_keycode: 1 }] }, false)
    ).rejects.toThrow(/InputEventMouseButton/);
    expect(await listInputActions(root)).not.toContainEqual(expect.objectContaining({ name: "shoot" }));
  });

  it("honours dry_run: writes nothing", async () => {
    const before = fs.readFileSync(path.join(root, "project.godot"), "utf8");
    const r = await setInputAction(root, "jump", { events: [{ class: "InputEventKey", physical_keycode: 32 }] }, true);
    expect(r.written).toBe(false);
    expect(fs.readFileSync(path.join(root, "project.godot"), "utf8")).toBe(before);
  });

  it("a written action round-trips byte-identically through parse/serialize", async () => {
    await setInputAction(root, "jump", { events: [{ class: "InputEventKey", physical_keycode: 32 }] }, false);
    const text = fs.readFileSync(path.join(root, "project.godot"), "utf8");
    expect(serializeSceneFile(parseSceneFile(text))).toBe(text);
  });

  it("list_input_actions reads back exactly what was written", async () => {
    await setInputAction(root, "jump", { deadzone: 0.5, events: [{ class: "InputEventKey", physical_keycode: 32 }] }, false);
    const actions = await listInputActions(root);
    const jump = actions.find((a) => a.name === "jump");
    expect(jump?.raw).toBe(EXACT.replace("87", "32"));
  });

  describe("against the real corpus fixture", () => {
    const FIXTURE = path.join(import.meta.dirname, "../fixtures/scenes/project.godot.txt");

    it("leaves pre-existing actions byte-identical after adding a new one", async () => {
      const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cfg-fixture-"));
      try {
        const original = fs.readFileSync(FIXTURE, "utf8");
        fs.writeFileSync(path.join(fixtureRoot, "project.godot"), original);
        const before = await listInputActions(fixtureRoot);

        await setInputAction(
          fixtureRoot, "brand_new_action", { events: [{ class: "InputEventKey", physical_keycode: 66 }] }, false
        );

        const after = await listInputActions(fixtureRoot);
        for (const a of before) {
          expect(after.find((x) => x.name === a.name)?.raw).toBe(a.raw);
        }
        expect(after.map((a) => a.name)).toContain("brand_new_action");

        const text = fs.readFileSync(path.join(fixtureRoot, "project.godot"), "utf8");
        expect(serializeSceneFile(parseSceneFile(text))).toBe(text);
      } finally {
        fs.rmSync(fixtureRoot, { recursive: true, force: true });
      }
    });
  });
});
