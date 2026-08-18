import { describe, it, expect } from "vitest";
import { summariseScriptInfo } from "../../src/tools/csharp.js";

const R = (stderr: string, over = {}) => ({ stdout: "", stderr, exitCode: 0, timedOut: false, durationMs: 10, ...over });

const BUILT = `MCP_INFO_PATH: res://nodes/FireGridNode.cs
MCP_INFO_LOADED: true
MCP_INFO_BASE: Node2D
MCP_INFO_PROP: TickHz|3|0|float
MCP_INFO_SIGNAL: Boom
MCP_INFO_METHODS: 3
MCP_INFO_DONE: 1
`;

const UNBUILT = `MCP_INFO_PATH: res://nodes/FireGridNode.cs
MCP_INFO_LOADED: true
MCP_INFO_BASE:
MCP_INFO_METHODS: 0
MCP_INFO_DONE: 1
`;

describe("summariseScriptInfo", () => {
  it("reports members from a built assembly", () => {
    const r = summariseScriptInfo(R(BUILT), "godot", "res://nodes/FireGridNode.cs");
    expect(r.ok).toBe(true);
    expect(r.assemblyBuilt).toBe(true);
    expect(r.baseType).toBe("Node2D");
    expect(r.properties).toEqual([{ name: "TickHz", type: "float", typeId: 3, hint: 0 }]);
    expect(r.signals).toEqual(["Boom"]);
    expect(r.methodCount).toBe(3);
  });

  it("reports ASSEMBLY_NOT_BUILT rather than 'no exports' when the base type is empty", () => {
    const r = summariseScriptInfo(R(UNBUILT), "godot", "res://nodes/FireGridNode.cs");
    expect(r.ok).toBe(false);
    expect(r.assemblyBuilt).toBe(false);
    expect(r.properties).toEqual([]);
    expect(JSON.stringify(r)).toMatch(/assembly/i);
    expect(r.findings.some((f) => /build_csharp/.test(JSON.stringify(f)) || /assembly/i.test(f.message))).toBe(true);
  });

  it("distinguishes a script that genuinely has no exports from an unbuilt assembly", () => {
    const none = `MCP_INFO_PATH: res://a.gd\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: Node\nMCP_INFO_METHODS: 0\nMCP_INFO_DONE: 1\n`;
    const r = summariseScriptInfo(R(none), "godot", "res://a.gd");
    expect(r.ok).toBe(true);
    expect(r.assemblyBuilt).toBe(true);
    expect(r.baseType).toBe("Node");
    expect(r.properties).toEqual([]);
  });

  it("reports a script that could not be loaded at all", () => {
    const r = summariseScriptInfo(R(`MCP_INFO_PATH: res://x.cs\nMCP_INFO_LOADED: false\n`), "godot", "res://x.cs");
    expect(r.ok).toBe(false);
    expect(r.baseType).toBe(null);
  });

  it("reports failure when the helper never reached its DONE marker", () => {
    const r = summariseScriptInfo(R(`MCP_INFO_PATH: res://x.cs\nMCP_INFO_LOADED: true\nMCP_INFO_BASE: Node\n`), "godot", "res://x.cs");
    expect(r.ok).toBe(false);
  });

  it("carries every ToolReport base field", () => {
    const r = summariseScriptInfo(R(BUILT), "godot", "res://a.cs");
    for (const f of ["ok", "findings", "timedOut", "durationMs", "command"]) expect(r).toHaveProperty(f);
  });
});
