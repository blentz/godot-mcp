import { describe, it, expect } from "vitest";
import { languageForPath, classNameForPath, renderTemplate } from "../../src/scripts/templates.js";
import { GodotMcpError } from "../../src/core/errors.js";

describe("languageForPath", () => {
  it("recognises C#", () => expect(languageForPath("res://a/B.cs")).toBe("csharp"));
  it("recognises GDScript", () => expect(languageForPath("res://a/b.gd")).toBe("gdscript"));
});

describe("classNameForPath", () => {
  it("uses the file stem as written when already PascalCase", () => {
    expect(classNameForPath("res://nodes/FireGridNode.cs")).toBe("FireGridNode");
  });
  it("converts snake_case to PascalCase", () => {
    expect(classNameForPath("res://nodes/fire_grid_node.gd")).toBe("FireGridNode");
  });

  // classNameForPath must never emit an invalid C# identifier
  it("refuses a file stem that cannot be a C# identifier", () => {
    expect(() => classNameForPath("res://nodes/3d_thing.cs")).toThrow(/identifier/i);
    expect(() => classNameForPath("res://nodes/.cs")).toThrow(/identifier/i);
  });
  it("refuses with a PARSE_FAILED error naming the file", () => {
    try {
      classNameForPath("res://nodes/3d_thing.cs");
      expect.unreachable("expected classNameForPath to throw");
    } catch (e) {
      expect(e).toBeInstanceOf(GodotMcpError);
      expect((e as GodotMcpError).code).toBe("PARSE_FAILED");
      expect((e as GodotMcpError).message).toContain("res://nodes/3d_thing.cs");
      expect((e as GodotMcpError).message).toContain("class_name");
    }
  });
  it("accepts a stem that is already a valid identifier", () => {
    expect(classNameForPath("res://nodes/FireGridNode.cs")).toBe("FireGridNode");
  });
});

describe("renderTemplate — C#", () => {
  const out = renderTemplate({ language: "csharp", className: "Player", baseType: "CharacterBody2D", ready: true });

  it("declares a partial class, which Godot's source generators require", () => {
    expect(out).toContain("public partial class Player : CharacterBody2D");
  });
  it("imports Godot", () => expect(out).toContain("using Godot;"));
  it("emits _Ready with the override keyword", () => expect(out).toContain("public override void _Ready()"));
  it("omits _Process when not requested", () => expect(out).not.toContain("_Process"));

  it("wraps in a namespace when asked", () => {
    const ns = renderTemplate({ language: "csharp", className: "P", baseType: "Node", namespace: "Pyro3.Nodes" });
    expect(ns).toContain("namespace Pyro3.Nodes;");
  });

  it("emits _Process with a double delta, matching the C# binding", () => {
    const p = renderTemplate({ language: "csharp", className: "P", baseType: "Node", process: true });
    expect(p).toContain("public override void _Process(double delta)");
  });
});

describe("renderTemplate — GDScript", () => {
  const out = renderTemplate({ language: "gdscript", className: "Player", baseType: "CharacterBody2D", ready: true });

  it("extends the base type", () => expect(out).toContain("extends CharacterBody2D"));
  it("emits a typed _ready", () => expect(out).toContain("func _ready() -> void:"));
  it("uses tabs, which is Godot's own convention", () => expect(out).toContain("\n\tpass"));
  it("emits _physics_process with a float delta when asked", () => {
    const p = renderTemplate({ language: "gdscript", className: "P", baseType: "Node", physicsProcess: true });
    expect(p).toContain("func _physics_process(delta: float) -> void:");
  });
});
