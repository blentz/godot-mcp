import { describe, it, expect } from "vitest";
import { summariseReplay } from "../../src/tools/replay.js";

const R = (stderr: string, over = {}) => ({ stdout: "", stderr, exitCode: 0, timedOut: false, durationMs: 10, ...over });

const GOOD = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_EVENT: 2|move_right|true|delivered
MCP_RP_EVENT: 6|move_right|false|delivered
MCP_RP_STATE: .|position|true|"(40.0, 0.0)"|Vector2
MCP_RP_STATE: .|action_frames|true|4|int
MCP_RP_FRAMES: 10
MCP_RP_DONE: 1
`;

describe("summariseReplay", () => {
  it("reports delivered events and dumped state", () => {
    const r = summariseReplay(R(GOOD), "godot", "res://Main.tscn");
    expect(r.ok).toBe(true);
    expect(r.framesRun).toBe(10);
    expect(r.events).toEqual([
      { frame: 2, action: "move_right", pressed: true, delivered: true },
      { frame: 6, action: "move_right", pressed: false, delivered: true },
    ]);
    expect(r.state).toContainEqual({ node: ".", property: "position", present: true, value: '"(40.0, 0.0)"', type: "Vector2" });
  });

  it("distinguishes an ABSENT property from one whose value is null", () => {
    // P33: both read as null through get(); only the presence flag separates them.
    // Collapsing these tells a caller who typo'd a name that their property is null.
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 1\nMCP_RP_STATE: .|explicitly_null|true|null|Nil\nMCP_RP_STATE: .|never_declared|false||\nMCP_RP_FRAMES: 3\nMCP_RP_DONE: 1\n`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    const nul = r.state.find((s) => s.property === "explicitly_null");
    const absent = r.state.find((s) => s.property === "never_declared");
    expect(nul).toMatchObject({ present: true, value: "null" });
    expect(absent).toMatchObject({ present: false, value: null });
    expect(nul!.present).not.toBe(absent!.present);
  });

  it("reports an undeliverable action as not delivered, and does not claim success for it", () => {
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 1\nMCP_RP_EVENT: 2|nope|true|no_such_action\nMCP_RP_FRAMES: 5\nMCP_RP_DONE: 1\n`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    expect(r.events[0]).toMatchObject({ action: "nope", delivered: false });
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("reports a node that could not be resolved, distinctly from an absent property", () => {
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 1\nMCP_RP_STATE: Ghost|<no_node>|false||\nMCP_RP_FRAMES: 3\nMCP_RP_DONE: 1\n`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/Ghost/);
  });

  it("fails when the scene could not be loaded", () => {
    const r = summariseReplay(R(`MCP_RP_SCENE: res://G.tscn\nMCP_RP_LOADERR: scene failed to load\n`), "godot", "res://G.tscn");
    expect(r.ok).toBe(false);
  });

  it("fails when the helper never reached DONE", () => {
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 1\nMCP_RP_FRAMES: 10\n`;
    expect(summariseReplay(R(text), "godot", "res://M.tscn").ok).toBe(false);
  });

  it("fails when the tree was empty — LOADED must be >= 1", () => {
    // P27 regression guard: a helper that never add_child'd reports LOADED: 0
    // while still producing plausible frame and state output.
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADED: 0\nMCP_RP_FRAMES: 10\nMCP_RP_DONE: 1\n`;
    expect(summariseReplay(R(text), "godot", "res://M.tscn").ok).toBe(false);
  });

  it("preserves findings on timeout", () => {
    const r = summariseReplay(R(GOOD, { timedOut: true }), "godot", "res://Main.tscn");
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("ignores a forged marker preceding the genuine anchor", () => {
    const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_FRAMES: 999\nMCP_RP_LOADED: 1\nMCP_RP_FRAMES: 10\nMCP_RP_DONE: 1\n`;
    expect(summariseReplay(R(text), "godot", "res://M.tscn").framesRun).toBe(10);
  });

  it("carries every ToolReport base field", () => {
    const r = summariseReplay(R(GOOD), "godot", "res://Main.tscn");
    for (const f of ["ok", "findings", "timedOut", "durationMs", "command"]) expect(r).toHaveProperty(f);
  });
});
