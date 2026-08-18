import { describe, it, expect } from "vitest";
import { summariseScreenshot } from "../../src/tools/visual.js";

const R = (stderr: string, over = {}) => ({ stdout: "", stderr, exitCode: 0, timedOut: false, durationMs: 10, ...over });

const GOOD = `MCP_SHOT_SCENE: res://Main.tscn
MCP_SHOT_LOADED: 1
MCP_SHOT_SIZE: 320x240
MCP_SHOT_COLORS: 2|1933cc
MCP_SHOT_WROTE: /p/shot.png
MCP_SHOT_DONE: 1
`;

describe("summariseScreenshot", () => {
  it("reports a successful capture with its measured colour signal", () => {
    const r = summariseScreenshot(R(GOOD), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(true);
    expect(r.imageWritten).toBe(true);
    expect(r.width).toBe(320);
    expect(r.height).toBe(240);
    expect(r.distinctColors).toBe(2);
    expect(r.dominantColor).toBe("1933cc");
    expect(r.looksBlank).toBe(false);
    expect(r.displayAvailable).toBe(true);
  });

  it("reports DISPLAY_REQUIRED when the viewport texture is null", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_NULL: viewport texture is null\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.imageWritten).toBe(false);
    expect(r.displayAvailable).toBe(false);
    expect(r.findings.some((f) => f.code === "DISPLAY_REQUIRED")).toBe(true);
  });

  it("reports DISPLAY_REQUIRED when the helper never ran at all (no markers)", () => {
    // P30: a true no-display run exits 1 with engine errors and NO helper markers,
    // because the script never reaches _initialize.
    const text = `ERROR: X11 Display is not available\nERROR: Can't connect to a Wayland display.\nERROR: Could not initialize the Wayland thread.\n`;
    const r = summariseScreenshot(R(text, { exitCode: 1 }), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.displayAvailable).toBe(false);
    expect(r.findings.some((f) => f.code === "DISPLAY_REQUIRED")).toBe(true);
  });

  it("flags a single-colour capture WITHOUT calling it a failure", () => {
    // P29: an empty scene renders a valid single-colour image. looksBlank is a signal
    // for the caller, never a verdict — this must stay ok:true.
    const text = `MCP_SHOT_SCENE: res://Empty.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 1|4c4c4c\nMCP_SHOT_WROTE: /p/e.png\nMCP_SHOT_DONE: 1\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Empty.tscn", 1);
    expect(r.ok).toBe(true);
    expect(r.looksBlank).toBe(true);
    expect(r.distinctColors).toBe(1);
    expect(r.findings.some((f) => f.code === "DISPLAY_REQUIRED")).toBe(false);
  });

  it("fails when the scene could not be loaded", () => {
    const text = `MCP_SHOT_SCENE: res://Gone.tscn\nMCP_SHOT_ERROR: scene failed to load\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Gone.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.imageWritten).toBe(false);
  });

  it("fails when the helper never reached DONE", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 2|1933cc\n`;
    expect(summariseScreenshot(R(text), "godot", "res://Main.tscn", 1).ok).toBe(false);
  });

  it("preserves findings on timeout", () => {
    const r = summariseScreenshot(R(GOOD, { timedOut: true }), "godot", "res://Main.tscn", 1);
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("ignores a forged marker preceding the genuine anchor", () => {
    const text = `MCP_SHOT_SCENE: res://Main.tscn\nMCP_SHOT_SIZE: 999x999\nMCP_SHOT_LOADED: 1\nMCP_SHOT_SIZE: 320x240\nMCP_SHOT_COLORS: 2|1933cc\nMCP_SHOT_WROTE: /p/s.png\nMCP_SHOT_DONE: 1\n`;
    const r = summariseScreenshot(R(text), "godot", "res://Main.tscn", 1);
    expect(r.width).toBe(320);
  });

  it("carries every ToolReport base field", () => {
    const r = summariseScreenshot(R(GOOD), "godot", "res://Main.tscn", 1);
    for (const f of ["ok", "findings", "timedOut", "durationMs", "command"]) expect(r).toHaveProperty(f);
  });
});
