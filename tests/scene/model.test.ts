import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  parseSceneFile, serializeSceneFile, getAttr, setAttr, getEntry, setEntry, removeEntry, quote, unquote,
  entriesOf, makeBlock,
  type SceneBlock,
} from "../../src/scene/model.js";
import { GodotMcpError } from "../../src/core/errors.js";

const FIXTURES = path.join(import.meta.dirname, "../fixtures/scenes");

const SAMPLE = `[gd_scene load_steps=2 format=3 uid="uid://c2kuk5yuiage8"]

[ext_resource type="Script" path="res://ui/panel.gd" id="1_3cbiu"]

[node name="Panel" type="Control"]
layout_mode = 3
script = ExtResource("1_3cbiu")

[node name="Box" type="VBoxContainer" parent="."]
layout_mode = 2
`;

describe("parseSceneFile", () => {
  it("keeps a first heading that has no entries and no trailing lines", () => {
    const text = '[gd_scene format=3]\n[node name="A" type="Node"]\n';
    expect(serializeSceneFile(parseSceneFile(text))).toBe(text);
    expect(parseSceneFile(text).map((b) => b.type)).toEqual(["gd_scene", "node"]);
  });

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
  it("setAttr quotes the value and splices it into the verbatim heading", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setAttr(panel, "name", "Renamed");
    expect(panel.raw).toBe('[node name="Renamed" type="Control"]');
    expect(getAttr(panel, "name")).toBe("Renamed");
    expect(serializeSceneFile(blocks)).toContain('[node name="Renamed" type="Control"]');
  });

  it("setAttr preserves attribute values containing unquoted spaces", () => {
    const text =
      '[node name="Btn" type="Button" parent="." groups=["ui", "hud"]]\n' +
      '[connection signal="pressed" from="Btn" to="." method="_on_p" binds= [1, 2]]\n';
    const blocks = parseSceneFile(text);
    setAttr(blocks[0], "name", "Button2");
    setAttr(blocks[1], "from", "Button2");
    expect(serializeSceneFile(blocks)).toBe(
      '[node name="Button2" type="Button" parent="." groups=["ui", "hud"]]\n' +
        '[connection signal="pressed" from="Button2" to="." method="_on_p" binds= [1, 2]]\n'
    );
  });

  it("parseAttrs reads a bracketed value with spaces as one token", () => {
    const [block] = parseSceneFile('[node name="Btn" groups=["ui", "hud"]]\n');
    expect(block.attrs.groups).toBe('["ui", "hud"]');
  });

  it("setAttr appends an attribute the heading does not have", () => {
    const blocks = parseSceneFile('[node name="Btn" type="Button"]\n');
    setAttr(blocks[0], "parent", "Root");
    expect(blocks[0].raw).toBe('[node name="Btn" type="Button" parent="Root"]');
  });

  it("setAttr survives a value containing an escaped quote", () => {
    const blocks = parseSceneFile('[node name="a\\"b" type="Node" parent="."]\n');
    expect(getAttr(blocks[0], "name")).toBe('a"b');
    setAttr(blocks[0], "parent", "Up");
    expect(blocks[0].raw).toBe('[node name="a\\"b" type="Node" parent="Up"]');
  });

  it("setAttr on a from-scratch block renders from attrs", () => {
    const block: SceneBlock = { raw: null, type: "node", attrs: {}, items: [] };
    setAttr(block, "name", "Fresh");
    expect(serializeSceneFile([block])).toBe('[node name="Fresh"]');
  });

  it("setEntry replaces in place and preserves entry order", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setEntry(panel, "layout_mode", "1");
    expect(entriesOf(panel).map((e) => e.key)).toEqual(["layout_mode", "script"]);
    expect(getEntry(panel, "layout_mode")).toBe("1");
  });

  it("setEntry appends a key that did not exist, before the trailing blank line", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setEntry(panel, "modulate", "Color(1, 1, 1, 1)");
    expect(entriesOf(panel).at(-1)).toEqual({ kind: "entry", key: "modulate", sep: " = ", value: "Color(1, 1, 1, 1)" });
    // The trailing blank line moved to sit after the new last entry, not after "script".
    expect(panel.items.at(-1)).toEqual({ kind: "raw", text: "" });
    expect(panel.items.at(-2)).toMatchObject({ kind: "entry", key: "modulate" });
  });

  it("removeEntry drops the key", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    removeEntry(panel, "layout_mode");
    expect(getEntry(panel, "layout_mode")).toBeUndefined();
  });

  it("leaves attrs and raw untouched when the heading fails to tokenise (residual 1)", () => {
    const text = '[node name="A" broken]\n';
    const [block] = parseSceneFile(text);
    const originalRaw = block.raw;
    expect(() => setAttr(block, "name", "B")).toThrow(GodotMcpError);
    expect(getAttr(block, "name")).toBe("A");
    expect(block.raw).toBe(originalRaw);
  });

  it("setAttr throws PARSE_FAILED naming the key on a duplicate-key heading (residual 2)", () => {
    const text = '[node name="A" name="B" type="Node"]\n';
    const [block] = parseSceneFile(text);
    let caught: unknown;
    try {
      setAttr(block, "name", "NEW");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(GodotMcpError);
    expect((caught as GodotMcpError).code).toBe("PARSE_FAILED");
    expect((caught as GodotMcpError).message).toContain("name");
    // The refused write must not have mutated anything either.
    expect(block.raw).toBe(text.slice(0, -1));
  });

  it("round-trips a duplicate-key heading byte-exactly when nothing is modified", () => {
    const text = '[node name="A" name="B" type="Node"]\nfoo = 1\n';
    const blocks = parseSceneFile(text);
    expect(serializeSceneFile(blocks)).toBe(text);
  });

  it("getAttr on a duplicate-key heading still returns a value and does not throw", () => {
    const text = '[node name="A" name="B" type="Node"]\n';
    const [block] = parseSceneFile(text);
    expect(() => getAttr(block, "name")).not.toThrow();
    expect(getAttr(block, "name")).toBe("B");
  });

  it("does not false-flag a distinct key (class_name) or a value containing name= as a duplicate of name", () => {
    const text =
      '[node name="A" class_name="Foo" type="Node" tooltip="see name=1 for details"]\n';
    const [block] = parseSceneFile(text);
    expect(() => setAttr(block, "name", "B")).not.toThrow();
    expect(block.raw).toBe(
      '[node name="B" class_name="Foo" type="Node" tooltip="see name=1 for details"]'
    );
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

describe("no-space key=value (project.godot style)", () => {
  it("parses config_version from a project.godot-shaped string", () => {
    const text = `config_version=5\n\n[application]\n\nconfig/name="Pyro3"\n`;
    const blocks = parseSceneFile(text);
    const preamble = blocks.find((b) => getEntry(b, "config_version") !== undefined)!;
    expect(getEntry(preamble, "config_version")).toBe("5");
    const app = blocks.find((b) => b.type === "application")!;
    expect(getEntry(app, "config/name")).toBe('"Pyro3"');
  });

  it("parses config_version and config/name from the real project.godot fixture", () => {
    const text = fs.readFileSync(path.join(FIXTURES, "project.godot.txt"), "utf8");
    const blocks = parseSceneFile(text);
    const preamble = blocks.find((b) => getEntry(b, "config_version") !== undefined)!;
    expect(getEntry(preamble, "config_version")).toBe("5");
    const app = blocks.find((b) => b.type === "application")!;
    expect(getEntry(app, "config/name")).toBe('"Pyro III"');
  });

  it("reads digit-leading TileSet keys from the real tiles.tres fixture", () => {
    const text = fs.readFileSync(path.join(FIXTURES, "tiles.tres"), "utf8");
    const blocks = parseSceneFile(text);
    const atlas = blocks.find((b) => b.type === "sub_resource")!;
    expect(getEntry(atlas, "0:0/0")).toBe("0");
    expect(getEntry(atlas, "3:0/0")).toBe("0");
    expect(entriesOf(atlas).map((e) => e.key)).toEqual([
      "texture", "0:0/0", "1:0/0", "2:0/0", "3:0/0",
    ]);
  });
});

describe("interleaved non-entry lines", () => {
  it("keeps a blank line between two entries in place on round-trip", () => {
    const text = '[node name="A" type="Node"]\na = 1\n\nb = 2\n';
    expect(serializeSceneFile(parseSceneFile(text))).toBe(text);
  });

  it("keeps a comment line between two entries in place on round-trip", () => {
    const text = '[node name="A" type="Node"]\na = 1\n; a comment\nb = 2\n';
    expect(serializeSceneFile(parseSceneFile(text))).toBe(text);
  });
});

describe("CRLF files", () => {
  const CRLF_TEXT = '[gd_scene load_steps=1 format=3]\r\n\r\n[node name="A" type="Node"]\r\nx = 1\r\n';

  it("round-trips a uniformly-CRLF file and still parses headings and entries", () => {
    const blocks = parseSceneFile(CRLF_TEXT);
    expect(serializeSceneFile(blocks)).toBe(CRLF_TEXT);
    const header = blocks.find((b) => b.type === "gd_scene")!;
    expect(getAttr(header, "load_steps")).toBe("1");
    const node = blocks.find((b) => b.type === "node")!;
    expect(getEntry(node, "x")).toBe("1");
  });

  it("survives blocks.filter(() => true) and still serializes with CRLF", () => {
    const blocks = parseSceneFile(CRLF_TEXT);
    const filtered = blocks.filter(() => true);
    expect(serializeSceneFile(filtered)).toBe(CRLF_TEXT);
  });

  it("survives [...blocks] and still serializes with CRLF", () => {
    const blocks = parseSceneFile(CRLF_TEXT);
    const spread = [...blocks];
    expect(serializeSceneFile(spread)).toBe(CRLF_TEXT);
  });

  it("still serializes remaining blocks with CRLF after some blocks are filtered out", () => {
    const blocks = parseSceneFile(CRLF_TEXT);
    const onlyNode = blocks.filter((b) => b.type === "node");
    expect(serializeSceneFile(onlyNode)).toBe('[node name="A" type="Node"]\r\nx = 1\r\n');
  });

  it("serializes an array of blocks built entirely from scratch with LF", () => {
    const blocks: ReturnType<typeof parseSceneFile> = [
      { raw: '[node name="A" type="Node"]', type: "node", attrs: {}, items: [{ kind: "entry", key: "x", sep: " = ", value: "1" }] },
    ];
    expect(serializeSceneFile(blocks)).toBe('[node name="A" type="Node"]\nx = 1');
  });
});

describe("setEntry separator inference", () => {
  it("infers a no-space separator on a project.godot-style block", () => {
    const blocks = parseSceneFile("[application]\nconfig_version=5\n");
    const app = blocks.find((b) => b.type === "application")!;
    setEntry(app, "new_key", "1");
    expect(entriesOf(app).find((e) => e.key === "new_key")?.sep).toBe("=");
  });

  it("infers ' = ' separator on a .tscn-style block", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setEntry(panel, "new_key", "1");
    expect(entriesOf(panel).find((e) => e.key === "new_key")?.sep).toBe(" = ");
  });

  it("updating an existing entry preserves its original separator even if a sep is passed", () => {
    const blocks = parseSceneFile("[application]\nconfig_version=5\n");
    const app = blocks.find((b) => b.type === "application")!;
    setEntry(app, "config_version", "6", { sep: " = " });
    expect(entriesOf(app).find((e) => e.key === "config_version")?.sep).toBe("=");
    expect(getEntry(app, "config_version")).toBe("6");
  });
});

describe("setEntry append layout preservation", () => {
  it("appends the new entry before the block's trailing blank line", () => {
    const text = '[node name="A" type="Node"]\nz_index = 1\n\n[node name="B" type="Node"]\n';
    const blocks = parseSceneFile(text);
    const a = blocks.find((b) => getAttr(b, "name") === "A")!;
    setEntry(a, "modulate", "Color(1,0,0,1)");
    expect(serializeSceneFile(blocks)).toBe(
      '[node name="A" type="Node"]\nz_index = 1\nmodulate = Color(1,0,0,1)\n\n[node name="B" type="Node"]\n'
    );
  });

  it("insert:'at-end' keeps a heading-to-first-entry blank line in place, as project.godot requires", () => {
    // A project.godot section's blank line between its heading and its first key belongs to the
    // section's own layout, not to a separator — the CALLER opts into that placement explicitly
    // via insert:"at-end" (see setEntry's project.godot caller in project-config.ts). This is no
    // longer inferred from the block having zero entries; see the "before-trailing-blank" policy
    // test above for the (now fixed) counterpart on a .tscn node with no properties yet.
    const text = "[application]\n\n[display]\n";
    const blocks = parseSceneFile(text);
    const app = blocks.find((b) => b.type === "application")!;
    setEntry(app, "config/name", '"Pyro3"', { sep: "=", insert: "at-end" });
    expect(serializeSceneFile(blocks)).toBe('[application]\n\nconfig/name="Pyro3"\n[display]\n');
  });

  it("does not move a trailing comment line — it stays attached to the entry above it", () => {
    const text = '[node name="A" type="Node"]\nkey = 1\n; note\n';
    const blocks = parseSceneFile(text);
    const a = blocks[0];
    setEntry(a, "extra", "2");
    expect(serializeSceneFile(blocks)).toBe('[node name="A" type="Node"]\nkey = 1\n; note\nextra = 2\n');
  });

  it("moves multiple trailing blank lines, preserving their original order", () => {
    const text = '[node name="A" type="Node"]\nkey = 1\n\n\n[node name="B" type="Node"]\n';
    const blocks = parseSceneFile(text);
    const a = blocks.find((b) => getAttr(b, "name") === "A")!;
    setEntry(a, "extra", "2");
    expect(serializeSceneFile(blocks)).toBe(
      '[node name="A" type="Node"]\nkey = 1\nextra = 2\n\n\n[node name="B" type="Node"]\n'
    );
  });

  it("updating an existing entry does not move any trailing lines", () => {
    const text = '[node name="A" type="Node"]\nkey = 1\n\n[node name="B" type="Node"]\n';
    const blocks = parseSceneFile(text);
    const a = blocks.find((b) => getAttr(b, "name") === "A")!;
    setEntry(a, "key", "2");
    expect(serializeSceneFile(blocks)).toBe('[node name="A" type="Node"]\nkey = 2\n\n[node name="B" type="Node"]\n');
  });
});

describe("setEntry insert policy", () => {
  it("insert:'before-trailing-blank' keeps the block separator last, even on a block with no entries", () => {
    // NOTE: the brief's draft of this test indexed blocks[1] ("B"); that block has no separator
    // of its own to protect (it is the last block in the file). blocks[0] ("A") is the block
    // with zero entries immediately followed by another heading, which is the scenario this
    // policy exists for — and the only index whose output matches the expected string below
    // (verified empirically before making this correction).
    const text = `[node name="A" type="Node"]\n\n[node name="B" type="Node" parent="."]\n`;
    const blocks = parseSceneFile(text);
    setEntry(blocks[0], "x", "1", { insert: "before-trailing-blank" });
    expect(serializeSceneFile(blocks)).toBe(
      `[node name="A" type="Node"]\nx = 1\n\n[node name="B" type="Node" parent="."]\n`
    );
  });

  it("insert:'at-end' keeps a heading-to-first-key blank line, as project.godot requires", () => {
    const text = `[display]\n\n[input]\n`;
    const blocks = parseSceneFile(text);
    setEntry(blocks[0], "window/size/viewport_width", "640", { sep: "=", insert: "at-end" });
    expect(serializeSceneFile(blocks)).toBe(`[display]\n\nwindow/size/viewport_width=640\n[input]\n`);
  });

  it("defaults to before-trailing-blank when no policy is given", () => {
    const blocks = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n\n`);
    setEntry(blocks[0], "y", "2");
    expect(serializeSceneFile(blocks)).toBe(`[node name="A" type="Node"]\nx = 1\ny = 2\n\n`);
  });
});

describe("ordered items model", () => {
  it("stores heading-adjacent raw lines and entries in one document-ordered sequence", () => {
    // parseSceneFile drops an entirely empty preamble (see "keeps a first heading" above), so a
    // text starting directly with a heading and nothing before it yields exactly one block.
    const text = `[node name="A" type="Node"]\n; leading note\nx = 1\n\ny = 2\n`;
    const [block] = parseSceneFile(text);
    // The final "raw:" is the empty line produced by the text's trailing "\n" — necessary for
    // the file to round-trip byte-exactly (see the CRLF and interleaved-lines tests above).
    expect(block.items.map((i) => (i.kind === "entry" ? `entry:${i.key}` : `raw:${i.text}`))).toEqual([
      "raw:; leading note",
      "entry:x",
      "raw:",
      "entry:y",
      "raw:",
    ]);
  });

  it("entriesOf returns entries in document order and excludes raw lines", () => {
    const [block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n\ny = 2\n`);
    expect(entriesOf(block).map((e) => e.key)).toEqual(["x", "y"]);
  });

  it("entriesOf returns a fresh array that does not alias block state", () => {
    const [block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n`);
    entriesOf(block).push({ kind: "entry", key: "ghost", sep: " = ", value: "1" });
    expect(entriesOf(block).map((e) => e.key)).toEqual(["x"]);
  });

  it("appending an entry places it before a trailing blank line", () => {
    const text = `[node name="A" type="Node"]\nx = 1\n\n[node name="B" type="Node" parent="."]\n`;
    const blocks = parseSceneFile(text);
    setEntry(blocks[0], "y", "2");
    expect(serializeSceneFile(blocks)).toBe(
      `[node name="A" type="Node"]\nx = 1\ny = 2\n\n[node name="B" type="Node" parent="."]\n`
    );
  });

  it("appending an entry does not move a trailing comment", () => {
    const blocks = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n; note\n`);
    setEntry(blocks[0], "y", "2");
    expect(serializeSceneFile(blocks)).toBe(`[node name="A" type="Node"]\nx = 1\n; note\ny = 2\n`);
  });

  it("removeEntry drops the entry and keeps the raw lines that followed it", () => {
    const blocks = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n\ny = 2\n`);
    removeEntry(blocks[0], "x");
    expect(serializeSceneFile(blocks)).toBe(`[node name="A" type="Node"]\n\ny = 2\n`);
  });

  it("makeBlock produces a block that serializes to just its heading", () => {
    const block = makeBlock({ type: "ext_resource", attrs: { type: quote("Script"), path: quote("res://a.gd") } });
    expect(serializeSceneFile([block])).toBe('[ext_resource type="Script" path="res://a.gd"]');
  });
});

describe("entriesOf aliasing contract", () => {
  it("entriesOf's declared type matches what it returns — items carry their kind tag", () => {
    const [block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n`);
    const [entry] = entriesOf(block);
    expect(entry.kind).toBe("entry");
    expect(JSON.parse(JSON.stringify(entry))).toEqual({ kind: "entry", key: "x", sep: " = ", value: "1" });
  });

  it("entriesOf returns live elements, which rewriteNodeReferences depends on", () => {
    const [block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n`);
    entriesOf(block)[0].value = "2";
    expect(getEntry(block, "x")).toBe("2");
  });

  it("entriesOf returns a fresh array, so pushing to it does not add an entry", () => {
    const [block] = parseSceneFile(`[node name="A" type="Node"]\nx = 1\n`);
    entriesOf(block).push({ kind: "entry", key: "ghost", sep: " = ", value: "1" });
    expect(entriesOf(block).map((e) => e.key)).toEqual(["x"]);
  });
});
