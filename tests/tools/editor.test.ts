import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GodotMcpError } from "../../src/core/errors.js";
import { BridgeTimeoutError } from "../../src/bridge/client.js";

// These tools work against a stubbed bridge client — the tier-c integration suite does the live
// coverage. This is a deliberate seam: these tools must be testable without launching an editor.
vi.mock("../../src/bridge/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/bridge/client.js")>();
  return { ...actual, bridgeRequest: vi.fn() };
});

import { bridgeRequest } from "../../src/bridge/client.js";
import {
  getEditorState,
  getSelectedNode,
  getLiveSceneTree,
  openSceneInEditor,
  executeEditorScript,
} from "../../src/tools/editor.js";

const mockBridgeRequest = bridgeRequest as unknown as ReturnType<typeof vi.fn>;

let ROOT: string;

beforeEach(() => {
  mockBridgeRequest.mockReset();
  ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-editor-tool-"));
});

describe("getEditorState", () => {
  it("reports open scenes, edited scene, godot version, and bridge pid — no scene open", async () => {
    mockBridgeRequest.mockResolvedValueOnce({
      ok: true,
      open_scenes: [""],
      edited: null,
      godot: "4.7-stable (official)",
      pid: 378506,
    });
    const report = await getEditorState(ROOT);
    expect(report.ok).toBe(true);
    expect(report.openScenes).toEqual([""]);
    expect(report.edited).toBeNull();
    expect(report.godot).toBe("4.7-stable (official)");
    expect(report.pid).toBe(378506);
    expect(mockBridgeRequest).toHaveBeenCalledWith(ROOT, "editor_state", undefined, { timeoutMs: undefined });
  });

  it("reports the edited scene after open_scene", async () => {
    mockBridgeRequest.mockResolvedValueOnce({
      ok: true,
      open_scenes: ["res://Demo.tscn"],
      edited: "Demo",
      godot: "4.7-stable (official)",
      pid: 378506,
    });
    const report = await getEditorState(ROOT);
    expect(report.edited).toBe("Demo");
    expect(report.openScenes).toEqual(["res://Demo.tscn"]);
  });

  it("propagates TIER_UNAVAILABLE verbatim when there is no editor bridge", async () => {
    const err = new GodotMcpError(
      "TIER_UNAVAILABLE",
      `No editor bridge handshake found at ${path.join(ROOT, ".godot", "mcp_bridge.json")}. Launch the Godot editor ` +
        `with the godot_mcp addon enabled for this project — it writes this file on startup.`
    );
    mockBridgeRequest.mockRejectedValueOnce(err);
    await expect(getEditorState(ROOT)).rejects.toMatchObject({
      code: "TIER_UNAVAILABLE",
      message: expect.stringContaining("No editor bridge handshake found at"),
    });
  });

  it("propagates the DISTINCT stale-handshake TIER_UNAVAILABLE message verbatim", async () => {
    const err = new GodotMcpError(
      "TIER_UNAVAILABLE",
      `Found a bridge handshake file at ${path.join(ROOT, ".godot", "mcp_bridge.json")}, but the port refused the ` +
        `connection. This is a stale handshake left by an editor that exited without cleaning up ` +
        `(e.g. killed rather than closed normally), not a missing editor — start (or restart) the ` +
        `Godot editor with the godot_mcp addon enabled for this project.`
    );
    mockBridgeRequest.mockRejectedValueOnce(err);
    await expect(getEditorState(ROOT)).rejects.toMatchObject({
      code: "TIER_UNAVAILABLE",
      message: expect.stringContaining("Found a bridge handshake file at"),
    });
  });

  it("M3 regression: a bridge timeout is a REAL report (ok:false, timedOut:true), never a discarded/rejected call", async () => {
    mockBridgeRequest.mockRejectedValueOnce(new BridgeTimeoutError("editor_state", 5000));
    const report = await getEditorState(ROOT);
    expect(report.ok).toBe(false);
    expect(report.timedOut).toBe(true);
    expect(report.openScenes).toEqual([]);
    expect(report.edited).toBeNull();
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: "bridge_timeout", message: expect.stringMatching(/timed out/i) })
    );
  });

  it("still propagates a NON-timeout error (e.g. TIER_UNAVAILABLE) as a rejection, not a fabricated report", async () => {
    mockBridgeRequest.mockRejectedValueOnce(new GodotMcpError("TIER_UNAVAILABLE", "no editor"));
    await expect(getEditorState(ROOT)).rejects.toMatchObject({ code: "TIER_UNAVAILABLE" });
  });
});

describe("getSelectedNode — P38", () => {
  it("reports an EMPTY selection as a SUCCESSFUL result, never a failure", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: true, selected: [] });
    const report = await getSelectedNode(ROOT);
    expect(report.ok).toBe(true);
    expect(report.selected).toEqual([]);
    expect(report.findings).toEqual([]);
    expect(mockBridgeRequest).toHaveBeenCalledWith(ROOT, "selection", undefined, { timeoutMs: undefined });
  });

  it("reports a non-empty selection", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: true, selected: ["Player", "Enemy"] });
    const report = await getSelectedNode(ROOT);
    expect(report.ok).toBe(true);
    expect(report.selected).toEqual(["Player", "Enemy"]);
  });

  it("still propagates TIER_UNAVAILABLE distinctly from an empty selection", async () => {
    mockBridgeRequest.mockRejectedValueOnce(new GodotMcpError("TIER_UNAVAILABLE", "No editor bridge handshake found at X."));
    await expect(getSelectedNode(ROOT)).rejects.toMatchObject({ code: "TIER_UNAVAILABLE" });
  });
});

describe("getLiveSceneTree", () => {
  it("reports name, class, depth for each node", async () => {
    mockBridgeRequest.mockResolvedValueOnce({
      ok: true,
      tree: [
        { name: "Demo", class: "Node2D", depth: 0 },
        { name: "Child", class: "Sprite2D", depth: 1 },
      ],
    });
    const report = await getLiveSceneTree(ROOT);
    expect(report.ok).toBe(true);
    expect(report.tree).toEqual([
      { name: "Demo", class: "Node2D", depth: 0 },
      { name: "Child", class: "Sprite2D", depth: 1 },
    ]);
    expect(mockBridgeRequest).toHaveBeenCalledWith(ROOT, "scene_tree", undefined, { timeoutMs: undefined });
  });

  it("fails clearly, surfacing the addon's code/error verbatim, when no scene is open", async () => {
    mockBridgeRequest.mockResolvedValueOnce({
      ok: false,
      code: "no_scene_open",
      error: "no scene is open in the editor",
    });
    const report = await getLiveSceneTree(ROOT);
    expect(report.ok).toBe(false);
    expect(report.tree).toEqual([]);
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: "no_scene_open", message: "no scene is open in the editor" })
    );
  });
});

describe("openSceneInEditor", () => {
  it("opens a scene and reports the addon's opened path verbatim", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: true, opened: "res://Demo.tscn" });
    const report = await openSceneInEditor(ROOT, "res://Demo.tscn");
    expect(report.ok).toBe(true);
    expect(report.opened).toBe("res://Demo.tscn");
    expect(mockBridgeRequest).toHaveBeenCalledWith(ROOT, "open_scene", { path: "res://Demo.tscn" }, { timeoutMs: undefined });
  });

  it("normalises a bare relative path to res:// before sending it to the bridge", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: true, opened: "res://Demo.tscn" });
    await openSceneInEditor(ROOT, "Demo.tscn");
    expect(mockBridgeRequest).toHaveBeenCalledWith(ROOT, "open_scene", { path: "res://Demo.tscn" }, { timeoutMs: undefined });
  });

  it("surfaces the addon's no_such_scene failure verbatim", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: false, code: "no_such_scene", error: "no scene at res://Nope.tscn" });
    const report = await openSceneInEditor(ROOT, "res://Nope.tscn");
    expect(report.ok).toBe(false);
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: "no_such_scene", message: "no scene at res://Nope.tscn" })
    );
  });

  it("refuses a scene path outside the project root, before ever calling the bridge", async () => {
    await expect(openSceneInEditor(ROOT, "../../etc/passwd")).rejects.toMatchObject({
      code: "PATH_OUTSIDE_PROJECT",
    });
    expect(mockBridgeRequest).not.toHaveBeenCalled();
  });

  it("rejects a newline in the scene path before ever calling the bridge", async () => {
    await expect(openSceneInEditor(ROOT, "res://Demo.tscn\nMCP_INJECTED: true")).rejects.toMatchObject({
      code: "PARSE_FAILED",
    });
    expect(mockBridgeRequest).not.toHaveBeenCalled();
  });

  it("type-checks scene rather than silently coercing a non-string", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(openSceneInEditor(ROOT, 12345 as any)).rejects.toMatchObject({ code: "PARSE_FAILED" });
    expect(mockBridgeRequest).not.toHaveBeenCalled();
  });
});

describe("executeEditorScript", () => {
  it("must be honest: it executes arbitrary GDScript in the user's editor process and reports the result", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: true, result: "42" });
    const report = await executeEditorScript(ROOT, "return 42");
    expect(report.ok).toBe(true);
    expect(report.result).toBe("42");
    expect(mockBridgeRequest).toHaveBeenCalledWith(
      ROOT,
      "eval",
      { code: "return 42" },
      { timeoutMs: undefined, allowNewlinesIn: ["code"] }
    );
  });

  it("reports a compile failure as a normal result, NOT a tool crash, carrying code and godot_error", async () => {
    mockBridgeRequest.mockResolvedValueOnce({
      ok: false,
      code: "compile_failed",
      error: "compile failed",
      godot_error: 43,
    });
    const report = await executeEditorScript(ROOT, "this is not valid gdscript(((");
    expect(report.ok).toBe(false);
    expect(report.godotError).toBe(43);
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: "compile_failed", message: "compile failed" })
    );
  });

  it("M2 regression: ALLOWS a newline in code and passes it through to the bridge verbatim, unlike the old newline ban", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: true, result: "42" });
    const report = await executeEditorScript(ROOT, "var x = 20\n\tvar y = 22\n\treturn x + y");
    expect(report.ok).toBe(true);
    expect(mockBridgeRequest).toHaveBeenCalledWith(
      ROOT,
      "eval",
      { code: "var x = 20\n\tvar y = 22\n\treturn x + y" },
      { timeoutMs: undefined, allowNewlinesIn: ["code"] }
    );
  });

  it("type-checks code rather than silently coercing a non-string", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(executeEditorScript(ROOT, { toString: () => "return 1" } as any)).rejects.toMatchObject({
      code: "PARSE_FAILED",
    });
    expect(mockBridgeRequest).not.toHaveBeenCalled();
  });

  it("M3 regression: a BridgeTimeoutError produces a real report (ok:false, timedOut:true), not a rejected/discarded call", async () => {
    mockBridgeRequest.mockRejectedValueOnce(new BridgeTimeoutError("eval", 5000));
    const report = await executeEditorScript(ROOT, "return 42");
    expect(report.ok).toBe(false);
    expect(report.timedOut).toBe(true);
    expect(report.result).toBeNull();
    expect(report.findings).toContainEqual(expect.objectContaining({ code: "bridge_timeout" }));
  });

  it("threads timeout_ms through to bridgeRequest's opts", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: true, result: "1" });
    await executeEditorScript(ROOT, "return 1", 12_345);
    expect(mockBridgeRequest).toHaveBeenCalledWith(
      ROOT,
      "eval",
      { code: "return 1" },
      { timeoutMs: 12_345, allowNewlinesIn: ["code"] }
    );
  });
});

describe("ToolReport shape", () => {
  it("every report carries the base ToolReport fields", async () => {
    mockBridgeRequest.mockResolvedValueOnce({ ok: true, selected: [] });
    const report = await getSelectedNode(ROOT);
    expect(typeof report.durationMs).toBe("number");
    expect(report.timedOut).toBe(false);
    expect(typeof report.command).toBe("string");
    expect(Array.isArray(report.findings)).toBe(true);
  });
});
