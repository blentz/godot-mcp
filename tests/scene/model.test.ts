import { describe, it, expect } from "vitest";
import {
  parseSceneFile, serializeSceneFile, getAttr, setAttr, getEntry, setEntry, removeEntry, quote, unquote,
} from "../../src/scene/model.js";

const SAMPLE = `[gd_scene load_steps=2 format=3 uid="uid://c2kuk5yuiage8"]

[ext_resource type="Script" path="res://ui/panel.gd" id="1_3cbiu"]

[node name="Panel" type="Control"]
layout_mode = 3
script = ExtResource("1_3cbiu")

[node name="Box" type="VBoxContainer" parent="."]
layout_mode = 2
`;

describe("parseSceneFile", () => {
  it("splits into typed blocks", () => {
    const blocks = parseSceneFile(SAMPLE);
    const types = blocks.map((b) => b.type).filter(Boolean);
    expect(types).toEqual(["gd_scene", "ext_resource", "node", "node"]);
  });

  it("parses heading attributes, keeping raw tokens", () => {
    const [header] = parseSceneFile(SAMPLE);
    expect(header.attrs.load_steps).toBe("2");
    expect(header.attrs.uid).toBe('"uid://c2kuk5yuiage8"');
    expect(getAttr(header, "uid")).toBe("uid://c2kuk5yuiage8");
  });

  it("parses entries", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    expect(getEntry(panel, "layout_mode")).toBe("3");
    expect(getEntry(panel, "script")).toBe('ExtResource("1_3cbiu")');
  });

  it("keeps a multi-line bracketed value as one entry", () => {
    const text = `[node name="A" type="Node"]\npoints = PackedVector2Array(\n0, 0,\n1, 1\n)\nz = 4\n`;
    const blocks = parseSceneFile(text);
    const node = blocks.find((b) => b.type === "node")!;
    expect(getEntry(node, "points")).toBe("PackedVector2Array(\n0, 0,\n1, 1\n)");
    expect(getEntry(node, "z")).toBe("4");
  });

  it("does not treat a bracket inside a string as nesting", () => {
    const text = `[node name="A" type="Node"]\ntext = "a ) b"\nz = 4\n`;
    const blocks = parseSceneFile(text);
    expect(getEntry(blocks.find((b) => b.type === "node")!, "z")).toBe("4");
  });
});

describe("mutation helpers", () => {
  it("setAttr quotes the value and clears raw so the heading regenerates", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setAttr(panel, "name", "Renamed");
    expect(panel.raw).toBe(null);
    expect(serializeSceneFile(blocks)).toContain('[node name="Renamed" type="Control"]');
  });

  it("setEntry replaces in place and preserves entry order", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setEntry(panel, "layout_mode", "1");
    expect(panel.entries.map((e) => e.key)).toEqual(["layout_mode", "script"]);
    expect(getEntry(panel, "layout_mode")).toBe("1");
  });

  it("setEntry appends a key that did not exist", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setEntry(panel, "modulate", "Color(1, 1, 1, 1)");
    expect(panel.entries.at(-1)).toEqual({ key: "modulate", value: "Color(1, 1, 1, 1)" });
  });

  it("removeEntry drops the key", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    removeEntry(panel, "layout_mode");
    expect(getEntry(panel, "layout_mode")).toBeUndefined();
  });
});

describe("quote helpers", () => {
  it("round-trips embedded quotes", () => {
    expect(unquote(quote('say "hi"'))).toBe('say "hi"');
  });
  it("leaves unquoted tokens alone", () => {
    expect(unquote("3")).toBe("3");
  });
});
