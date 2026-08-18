import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getClassDoc, searchClasses, ensureDocsIndex } from "../../src/tools/docs.js";

const NODE2D_XML = `<?xml version="1.0" encoding="UTF-8" ?>
<class name="Node2D" inherits="CanvasItem" api_type="core">
  <brief_description>A 2D game object, inherited by all 2D-related nodes.</brief_description>
  <methods>
    <method name="apply_scale">
      <return type="void" />
      <param index="0" name="ratio" type="Vector2" />
      <description>Multiplies the current scale by the ratio vector.</description>
    </method>
    <method name="get_angle_to" qualifiers="const">
      <return type="float" />
      <param index="0" name="point" type="Vector2" />
      <description>Returns the angle between the node and the point in radians.</description>
    </method>
  </methods>
  <members>
    <member name="position" type="Vector2" default="Vector2(0, 0)">Position, relative to the parent node.</member>
  </members>
  <signals>
    <signal name="dummy_signal"><description>Not real, present to pin signal parsing.</description></signal>
  </signals>
</class>`;

const NODE3D_XML = `<?xml version="1.0" encoding="UTF-8" ?>
<class name="Node3D" inherits="Node" api_type="core">
  <brief_description>A 3D game object.</brief_description>
  <methods>
    <method name="get_angle_to_target">
      <return type="float" />
      <description>Made up, for search testing only.</description>
    </method>
  </methods>
</class>`;

/**
 * A fake "godot" binary that answers --version like a real build and, for `--doctool <dir>
 * --no-docbase`, drops class XML into a `doc/classes` subdirectory the way real doctool output is
 * actually laid out (verified against a real `--headless --doctool --no-docbase` run — it is NOT a
 * flat directory of xml files; it nests under doc/classes plus one modules subdirectory per
 * module). Also appends a line to invocations.log on every --doctool call, so tests can assert the
 * cache is built at most once.
 */
function writeFakeGodotWithDoctool(dir: string): string {
  const p = path.join(dir, "fake-godot.sh");
  const docClassesDir = path.join(dir, "__doctool_payload__");
  fs.mkdirSync(docClassesDir, { recursive: true });
  fs.writeFileSync(path.join(docClassesDir, "Node2D.xml"), NODE2D_XML);
  fs.writeFileSync(path.join(docClassesDir, "Node3D.xml"), NODE3D_XML);

  fs.writeFileSync(
    p,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "4.7.0.stable"
  exit 0
fi
if [ "$2" = "--doctool" ]; then
  echo "doctool" >> "${path.join(dir, "invocations.log")}"
  mkdir -p "$3/doc/classes"
  cp "${docClassesDir}"/*.xml "$3/doc/classes/"
  exit 0
fi
exit 9
`
  );
  fs.chmodSync(p, 0o755);
  return p;
}

let root: string;

function freshRoot(): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-docs-"));
  fs.writeFileSync(path.join(r, "project.godot"), "config_version=5\n");
  return r;
}

function freshCacheRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-docs-cache-"));
}

describe("getClassDoc", () => {
  it("returns a class's parsed doc, building the index on first use", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    const doc = await getClassDoc(root, "Node2D", { binary, cacheRoot });
    expect(doc).toMatchObject({ name: "Node2D", inherits: "CanvasItem" });
  });

  it("reuses the built index on a second call rather than regenerating it", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    await getClassDoc(root, "Node2D", { binary, cacheRoot });
    await getClassDoc(root, "Node3D", { binary, cacheRoot });
    const log = fs.readFileSync(path.join(root, "invocations.log"), "utf8").trim().split("\n");
    expect(log).toHaveLength(1);
  });

  it("rejects a class that does not exist with FILE_NOT_FOUND, not an empty success", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    await expect(getClassDoc(root, "TotallyNotAClass", { binary, cacheRoot })).rejects.toMatchObject({
      code: "FILE_NOT_FOUND",
    });
  });

  it("narrows to a single member when `member` is given", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    const doc = await getClassDoc(root, "Node2D", { member: "get_angle_to", binary, cacheRoot });
    if (!("methods" in doc)) throw new Error("expected a GDScript ClassDoc");
    expect(doc.methods.map((m) => m.name)).toEqual(["get_angle_to"]);
    expect(doc.properties).toEqual([]);
  });

  it("rejects a member that does not exist on an otherwise real class", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    await expect(
      getClassDoc(root, "Node2D", { member: "not_a_real_member", binary, cacheRoot })
    ).rejects.toMatchObject({ code: "FILE_NOT_FOUND" });
  });

  it("csharp language fails honestly (not a guessed transform) when the binary is not mono", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    await expect(
      getClassDoc(root, "Node2D", { language: "csharp", binary, cacheRoot })
    ).rejects.toMatchObject({ code: "NOT_MONO_BINARY" });
  });
});

describe("ensureDocsIndex", () => {
  it("keys the cache by the reported Godot version", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    const { cacheDir } = await ensureDocsIndex(root, { binary, cacheRoot });
    expect(cacheDir).toContain("4.7.0.stable");
  });
});

describe("searchClasses", () => {
  it("finds matching class names and matching member names", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    const result = await searchClasses(root, "angle", { binary, cacheRoot });
    expect(result.members.map((m) => `${m.class}.${m.member}`).sort()).toEqual([
      "Node2D.get_angle_to",
      "Node3D.get_angle_to_target",
    ]);
  });

  it("finds a class by a substring of its name", async () => {
    root = freshRoot();
    const binary = writeFakeGodotWithDoctool(root);
    const cacheRoot = freshCacheRoot();
    const result = await searchClasses(root, "node2", { binary, cacheRoot });
    expect(result.classes).toEqual(["Node2D"]);
  });
});
