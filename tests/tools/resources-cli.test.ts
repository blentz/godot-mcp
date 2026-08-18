import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findMissingUidSidecars, updateProjectUids, exportMeshLibrary } from "../../src/tools/resources-cli.js";

function writeFakeGodot(dir: string, body: string): string {
  const p = path.join(dir, "fake-godot.sh");
  fs.writeFileSync(
    p,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "4.7.0.stable"
  exit 0
fi
${body}
`
  );
  fs.chmodSync(p, 0o755);
  return p;
}

let root: string;

function freshRoot(): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-rescli-"));
  fs.writeFileSync(path.join(r, "project.godot"), "config_version=5\n");
  return r;
}

describe("findMissingUidSidecars", () => {
  it("finds .gd/.shader/.gdshader files with no sibling .uid file", () => {
    root = freshRoot();
    fs.mkdirSync(path.join(root, "nodes"));
    fs.writeFileSync(path.join(root, "nodes", "A.gd"), "extends Node\n");
    fs.writeFileSync(path.join(root, "nodes", "B.gd"), "extends Node\n");
    fs.writeFileSync(path.join(root, "nodes", "B.gd.uid"), "uid://abc\n");
    fs.writeFileSync(path.join(root, "nodes", "C.gdshader"), "shader_type canvas_item;\n");

    const missing = findMissingUidSidecars(root).sort();
    expect(missing).toEqual(["res://nodes/A.gd", "res://nodes/C.gdshader"]);
  });

  it("ignores the .godot cache directory", () => {
    root = freshRoot();
    fs.mkdirSync(path.join(root, ".godot"), { recursive: true });
    fs.writeFileSync(path.join(root, ".godot", "generated.gd"), "extends Node\n");
    expect(findMissingUidSidecars(root)).toEqual([]);
  });
});

describe("updateProjectUids", () => {
  it("reports newly created UID sidecars after the editor scan, from a fresh scan snapshot", async () => {
    root = freshRoot();
    fs.writeFileSync(path.join(root, "A.gd"), "extends Node\n");
    // Simulates the real editor's filesystem scan generating the sidecar as a side effect.
    const binary = writeFakeGodot(root, `touch "${path.join(root, "A.gd.uid")}"\nexit 0`);
    const report = await updateProjectUids(root, { binary });
    expect(report.ok).toBe(true);
    expect(report.created).toEqual(["res://A.gd"]);
    expect(report.stillMissing).toEqual([]);
  });

  // `stillMissing` IS this tool's ground truth — the before/after filesystem scan it is documented
  // as resting on instead of scraping output. Measured against a real Godot binary with `scripts/`
  // read-only, it returned ok:true created:[] stillMissing:['res://scripts/A.gd',
  // 'res://scripts/B.gd']: the tool computed the answer and then ignored it. Godot prints no error
  // in that case, so findings alone can never see the failure.
  it("reports a still-missing sidecar as a FAILURE, not a success with a caveat", async () => {
    root = freshRoot();
    fs.writeFileSync(path.join(root, "A.gd"), "extends Node\n");
    const binary = writeFakeGodot(root, "exit 0");
    const report = await updateProjectUids(root, { binary });
    expect(report.created).toEqual([]);
    expect(report.stillMissing).toEqual(["res://A.gd"]);
    expect(report.ok).toBe(false);
  });

  it("reports ok only when nothing is left missing", async () => {
    root = freshRoot();
    fs.writeFileSync(path.join(root, "A.gd"), "extends Node\n");
    fs.writeFileSync(path.join(root, "B.gd"), "extends Node\n");
    const binary = writeFakeGodot(
      root,
      `touch "${path.join(root, "A.gd.uid")}"\nexit 0`
    );
    const partial = await updateProjectUids(root, { binary });
    expect(partial.created).toEqual(["res://A.gd"]);
    expect(partial.stillMissing).toEqual(["res://B.gd"]);
    expect(partial.ok).toBe(false);

    fs.writeFileSync(path.join(root, "B.gd.uid"), "uid://x\n");
    const complete = await updateProjectUids(root, { binary });
    expect(complete.stillMissing).toEqual([]);
    expect(complete.ok).toBe(true);
  });

  it("parses findings from both stdout and stderr (P16)", async () => {
    root = freshRoot();
    const binary = writeFakeGodot(
      root,
      `echo "Error: Can't run project: no main scene defined in the project." \nexit 1`
    );
    const report = await updateProjectUids(root, { binary });
    expect(report.ok).toBe(false);
    expect(report.findings.some((f) => /no main scene/.test(f.message))).toBe(true);
  });

  it("invokes the editor headlessly with --quit-after under --headless --path", async () => {
    root = freshRoot();
    const binary = writeFakeGodot(
      root,
      'echo "$*" | grep -q -- --headless && echo "$*" | grep -q -- --editor && echo "$*" | grep -q -- --quit-after && exit 0 || exit 9'
    );
    const report = await updateProjectUids(root, { binary });
    expect(report.ok).toBe(true);
  });

  it("reports a timeout as failure", async () => {
    root = freshRoot();
    const binary = writeFakeGodot(root, "exec sleep 5");
    const report = await updateProjectUids(root, { binary, timeoutMs: 100 });
    expect(report.ok).toBe(false);
    expect(report.timedOut).toBe(true);
  });
});

describe("exportMeshLibrary", () => {
  it("rejects a scene path that does not exist in the project", async () => {
    root = freshRoot();
    const binary = writeFakeGodot(root, "exit 0");
    await expect(
      exportMeshLibrary(root, "res://scenes/Absent.tscn", "res://out/lib.res", { binary })
    ).rejects.toMatchObject({ code: "FILE_NOT_FOUND" });
  });

  it("reports items and the saved path on success, parsed from stdout markers", async () => {
    root = freshRoot();
    fs.mkdirSync(path.join(root, "scenes"));
    fs.writeFileSync(path.join(root, "scenes", "Lib.tscn"), "[gd_scene format=3]\n");
    const binary = writeFakeGodot(
      root,
      `echo "MCP_MESH_ITEM: Rock"\necho "MCP_MESH_ITEM: Tree"\necho "MCP_MESH_SAVED: res://out/lib.res"\necho "MCP_MESH_TOTAL: 2"\nexit 0`
    );
    const report = await exportMeshLibrary(root, "res://scenes/Lib.tscn", "res://out/lib.res", { binary });
    expect(report.ok).toBe(true);
    expect(report.items).toEqual(["Rock", "Tree"]);
    expect(report.outputPath).toBe("res://out/lib.res");
  });

  it("reports failure with the helper's own error when the scene has no meshes", async () => {
    root = freshRoot();
    fs.mkdirSync(path.join(root, "scenes"));
    fs.writeFileSync(path.join(root, "scenes", "Empty.tscn"), "[gd_scene format=3]\n");
    const binary = writeFakeGodot(
      root,
      `echo "MCP_MESH_ERROR: no meshes found in scene: res://scenes/Empty.tscn" 1>&2\nexit 1`
    );
    const report = await exportMeshLibrary(root, "res://scenes/Empty.tscn", "res://out/lib.res", { binary });
    expect(report.ok).toBe(false);
    expect(report.error).toContain("no meshes found");
  });

  it("passes the scene, output path and item names to the helper script under --", async () => {
    root = freshRoot();
    fs.mkdirSync(path.join(root, "scenes"));
    fs.writeFileSync(path.join(root, "scenes", "Lib.tscn"), "[gd_scene format=3]\n");
    const binary = writeFakeGodot(
      root,
      'echo "$*" | grep -q -- "--script" && echo "$*" | grep -q -- "export_mesh_library.gd" && ' +
        'echo "$*" | grep -q -- "res://scenes/Lib.tscn res://out/lib.res Rock" && ' +
        'echo "MCP_MESH_ITEM: Rock" && echo "MCP_MESH_SAVED: res://out/lib.res" && echo "MCP_MESH_TOTAL: 1" && exit 0 || exit 9'
    );
    const report = await exportMeshLibrary(root, "res://scenes/Lib.tscn", "res://out/lib.res", {
      binary,
      meshItemNames: ["Rock"],
    });
    expect(report.ok).toBe(true);
  });

  it("parses engine-level findings from both streams alongside the helper's own markers", async () => {
    root = freshRoot();
    fs.mkdirSync(path.join(root, "scenes"));
    fs.writeFileSync(path.join(root, "scenes", "Lib.tscn"), "[gd_scene format=3]\n");
    const binary = writeFakeGodot(
      root,
      `echo "SCRIPT ERROR: Parse Error: bad syntax" 1>&2\necho "          at: GDScript::reload (res://scenes/Lib.tscn:1)" 1>&2\nexit 1`
    );
    const report = await exportMeshLibrary(root, "res://scenes/Lib.tscn", "res://out/lib.res", { binary });
    expect(report.ok).toBe(false);
    expect(report.findings.length).toBeGreaterThan(0);
  });
});
