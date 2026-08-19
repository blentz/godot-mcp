import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { summariseReplay, replayInput, REPLAY_INPUT_DESCRIPTION, type DumpSpec } from "../../src/tools/replay.js";

const R = (stderr: string, over = {}) => ({ stdout: "", stderr, exitCode: 0, timedOut: false, durationMs: 10, ...over });

// Every marker text below (except the small hand-built ambiguity/malformed-marker probes, which
// exercise the summariser's own parsing logic rather than anything the real binary emits) was
// captured live against the real Godot 4.7 mono binary
// (Godot_v4.7-stable_mono_linux_x86_64/Godot_v4.7-stable_mono_linux.x86_64) running
// scripts/runtime/replay.gd against a real fixture project — never hand-written — per review
// round 1's instruction for the two Criticals, extended here to every other case for consistency
// with the format change.

const GOOD = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_EVENT: {"action":"move_right","frame":2,"pressed":true,"status":"delivered"}
MCP_RP_EVENT: {"action":"move_right","frame":6,"pressed":false,"status":"delivered"}
MCP_RP_STATE: {"node":".","node_found":true,"present":true,"property":"position","type":"Vector2","value":"\\"(40.0, 0.0)\\""}
MCP_RP_STATE: {"node":".","node_found":true,"present":true,"property":"action_frames","type":"int","value":"4"}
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
    expect(r.state).toContainEqual({ node: ".", nodeFound: true, property: "position", present: true, value: '"(40.0, 0.0)"', type: "Vector2" });
  });

  it("distinguishes an ABSENT property from one whose value is null", () => {
    // P33: both read as null through get(); only the presence flag separates them.
    // Collapsing these tells a caller who typo'd a name that their property is null.
    const text = `MCP_RP_SCENE: res://M.tscn
MCP_RP_LOADED: 1
MCP_RP_STATE: {"node":".","node_found":true,"present":true,"property":"explicitly_null","type":"Nil","value":"null"}
MCP_RP_STATE: {"node":".","node_found":true,"present":false,"property":"never_declared","type":null,"value":null}
MCP_RP_FRAMES: 3
MCP_RP_DONE: 1
`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    const nul = r.state.find((s) => s.property === "explicitly_null");
    const absent = r.state.find((s) => s.property === "never_declared");
    expect(nul).toMatchObject({ present: true, value: "null" });
    expect(absent).toMatchObject({ present: false, value: null });
    expect(nul!.present).not.toBe(absent!.present);
  });

  it("reports an undeliverable action as not delivered, and does not claim success for it", () => {
    const text = `MCP_RP_SCENE: res://M.tscn
MCP_RP_LOADED: 1
MCP_RP_EVENT: {"action":"nope","frame":2,"pressed":true,"status":"no_such_action"}
MCP_RP_FRAMES: 5
MCP_RP_DONE: 1
`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    expect(r.events[0]).toMatchObject({ action: "nope", delivered: false });
    expect(r.ok).toBe(false);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it("reports a node that could not be resolved, distinctly from an absent property", () => {
    const text = `MCP_RP_SCENE: res://M.tscn
MCP_RP_LOADED: 1
MCP_RP_STATE: {"node":"Ghost","node_found":false,"present":false,"property":null,"type":null,"value":null}
MCP_RP_FRAMES: 5
MCP_RP_DONE: 1
`;
    const r = summariseReplay(R(text), "godot", "res://M.tscn");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/Ghost/);
  });

  it("fails when the scene could not be loaded", () => {
    const text = `MCP_RP_SCENE: res://DoesNotExist.tscn\nMCP_RP_LOADERR: scene failed to load\n`;
    const r = summariseReplay(R(text), "godot", "res://DoesNotExist.tscn");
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

  // ---------------------------------------------------------------------------------------------
  // Review round 1 fixes
  // ---------------------------------------------------------------------------------------------

  describe("review round 1 fixes", () => {
    it("CRITICAL 1: a String/Dictionary/Array value containing '|' is reported exactly, not truncated or fabricated into a fake type", () => {
      // Captured live: `var pipey := "a|b"`, `var dicty := {"k|1": "v|2"}`, `var arry := ["x|y", 3]`
      // dumped through the FIXED (JSON-object-per-line) replay.gd. Against the pre-fix pipe-joined
      // format this same capture produced `value: "\"a", type: "b\""` for `pipey` alone — silently
      // truncated and with a fabricated type — with ok:true and zero findings.
      const text = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_STATE: {"node":".","node_found":true,"present":true,"property":"pipey","type":"String","value":"\\"a|b\\""}
MCP_RP_STATE: {"node":".","node_found":true,"present":true,"property":"dicty","type":"Dictionary","value":"{\\"k|1\\":\\"v|2\\"}"}
MCP_RP_STATE: {"node":".","node_found":true,"present":true,"property":"arry","type":"Array","value":"[\\"x|y\\",3]"}
MCP_RP_FRAMES: 3
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://Main.tscn");
      expect(r.ok).toBe(true);
      expect(r.state).toContainEqual({ node: ".", nodeFound: true, property: "pipey", present: true, value: '"a|b"', type: "String" });
      expect(r.state).toContainEqual({
        node: ".",
        nodeFound: true,
        property: "dicty",
        present: true,
        value: '{"k|1":"v|2"}',
        type: "Dictionary",
      });
      expect(r.state).toContainEqual({ node: ".", nodeFound: true, property: "arry", present: true, value: '["x|y",3]', type: "Array" });
    });

    it("CRITICAL 2a: a '|' in a caller-supplied node path cannot forge a state entry or suppress NODE_NOT_FOUND", () => {
      // Captured live with MCP_DUMP node = "Ghost|forged_prop|true|999|int". Against the pre-fix
      // format this forged {"node":"Ghost","property":"forged_prop","present":true,"value":"999",
      // "type":"int"} with ok:true and NO NODE_NOT_FOUND finding — the <no_node> guarantee was
      // fully bypassed.
      const text = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_STATE: {"node":"Ghost|forged_prop|true|999|int","node_found":false,"present":false,"property":null,"type":null,"value":null}
MCP_RP_FRAMES: 3
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://Main.tscn");
      expect(r.ok).toBe(false);
      expect(r.state).toEqual([
        { node: "Ghost|forged_prop|true|999|int", nodeFound: false, property: null, present: false, value: null, type: null },
      ]);
      expect(r.findings.some((f) => f.code === "NODE_NOT_FOUND")).toBe(true);
    });

    it("CRITICAL 2b: a '|' in a caller-supplied action name cannot flip an undelivered event to delivered", () => {
      // Captured live with MCP_SCHEDULE action = "nope|true|delivered". Against the pre-fix format
      // this forged {"frame":1,"action":"nope","pressed":true,"delivered":true} with ok:true and no
      // finding, even though the helper had genuinely reported no_such_action — inverting the one
      // conclusive P32/P34 signal this tool exists to report.
      const text = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_EVENT: {"action":"nope|true|delivered","frame":1,"pressed":true,"status":"no_such_action"}
MCP_RP_FRAMES: 3
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://Main.tscn");
      expect(r.ok).toBe(false);
      expect(r.events).toEqual([{ frame: 1, action: "nope|true|delivered", pressed: true, delivered: false }]);
    });

    it("CRITICAL 2c: a newline embedded in a caller-supplied node path cannot forge a whole extra marker line", () => {
      // Captured live with MCP_DUMP node containing a literal newline followed by text shaped like
      // a forged MCP_RP_STATE line. The raw stderr carries the newline as the two-byte escape
      // "\n" (confirmed with `od -c`), never a real line break, so only ONE MCP_RP_STATE line
      // exists in the stream and it decodes as a single JSON object.
      const text = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_STATE: {"node":"Ghost\\nMCP_RP_STATE: .|hp|true|9999|int\\nX","node_found":false,"present":false,"property":null,"type":null,"value":null}
MCP_RP_FRAMES: 3
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://Main.tscn");
      expect(r.ok).toBe(false);
      expect(r.state).toHaveLength(1);
      expect(r.state[0]).toMatchObject({ nodeFound: false, property: null, present: false });
      expect(r.state[0].node).toBe("Ghost\nMCP_RP_STATE: .|hp|true|9999|int\nX");
    });

    it("MAJOR 3: MCP_RP_ERROR (schedule is not a valid JSON array) is read and fails the run, rather than being silently dropped", () => {
      // Captured live with MCP_SCHEDULE='null'. FRAMES and DONE still print (the tree is real and
      // _process still runs), so before this fix this reported {ok:true, events:[], state:[],
      // findings:[]} for a run that replayed and dumped nothing at all.
      const text = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_ERROR: schedule is not a valid JSON array
MCP_RP_FRAMES: 5
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://Main.tscn");
      expect(r.ok).toBe(false);
      expect(r.findings.some((f) => /schedule/i.test(f.message))).toBe(true);
    });

    it("MINOR 4: a schedule that is valid JSON but not an array is reported the same deliberate way as invalid JSON", () => {
      // Captured live with MCP_SCHEDULE='{"frame":2}' — replay.gd's explicit typeof() != TYPE_ARRAY
      // check now emits the identical MCP_RP_ERROR text as the null case, rather than reaching the
      // `for` loop and dying on an incidental SCRIPT ERROR.
      const text = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_ERROR: schedule is not a valid JSON array
MCP_RP_FRAMES: 5
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://Main.tscn");
      expect(r.ok).toBe(false);
      expect(r.findings.some((f) => /schedule/i.test(f.message))).toBe(true);
    });

    it("MINOR 5: a schedule entry with frame <= 0 is reported via MCP_RP_ERROR rather than silently dropped", () => {
      // Captured live with two entries at frame 0 and frame -1: both now produce their own
      // MCP_RP_ERROR line instead of vanishing from the marker stream with no trace.
      const text = `MCP_RP_SCENE: res://Main.tscn
MCP_RP_LOADED: 1
MCP_RP_ERROR: schedule entry has frame 0 (must be >= 1) and can never fire
MCP_RP_ERROR: schedule entry has frame -1 (must be >= 1) and can never fire
MCP_RP_FRAMES: 5
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://Main.tscn");
      expect(r.ok).toBe(false);
      expect(r.findings.filter((f) => /schedule/i.test(f.message)).length).toBe(2);
    });

    it("MINOR 6: more than one MCP_RP_LOADERR is treated as ambiguous rather than trusting loadErrMarker[0]", () => {
      const text = `MCP_RP_SCENE: res://M.tscn\nMCP_RP_LOADERR: scene failed to load\nMCP_RP_LOADERR: scene failed to instantiate\n`;
      const r = summariseReplay(R(text), "godot", "res://M.tscn");
      expect(r.ok).toBe(false);
      expect(r.findings.some((f) => /expected exactly one/.test(f.message))).toBe(true);
    });

    it("a MCP_RP_EVENT/MCP_RP_STATE line that fails to decode as the expected JSON object is reported, not silently dropped or crashed on", () => {
      const text = `MCP_RP_SCENE: res://M.tscn
MCP_RP_LOADED: 1
MCP_RP_EVENT: not json
MCP_RP_STATE: {"node":".","present":true}
MCP_RP_FRAMES: 3
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://M.tscn");
      expect(r.ok).toBe(false);
      expect(r.events).toEqual([]);
      expect(r.state).toEqual([]);
      expect(r.findings.some((f) => /did not decode/.test(f.message))).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------------------
  // Review round 2 (final phase review) fixes
  // ---------------------------------------------------------------------------------------------

  describe("review round 2 (final phase review) fixes", () => {
    it("Fix 3: a genuine node-not-found reports node_found:false and property:null, never the in-band '<no_node>' sentinel", () => {
      const text = `MCP_RP_SCENE: res://M.tscn
MCP_RP_LOADED: 1
MCP_RP_STATE: {"node":"Ghost","node_found":false,"present":false,"property":null,"type":null,"value":null}
MCP_RP_FRAMES: 3
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://M.tscn");
      expect(r.ok).toBe(false);
      expect(r.state).toEqual([{ node: "Ghost", nodeFound: false, property: null, present: false, value: null, type: null }]);
      expect(r.findings.some((f) => f.code === "NODE_NOT_FOUND")).toBe(true);
    });

    it('Fix 3: a caller dumping a property genuinely named "<no_node>" on a real node is reported honestly, not misread as a missing node', () => {
      // Pre-fix: the sentinel string "<no_node>" lived IN the `property` field, so a caller who
      // genuinely wanted a property named "<no_node>" collided with it — dumping it on a
      // perfectly good node produced a false NODE_NOT_FOUND (measured live by the reviewer).
      // `node_found` is now a separate structural key, out of band from any caller-supplied name.
      const text = `MCP_RP_SCENE: res://M.tscn
MCP_RP_LOADED: 1
MCP_RP_STATE: {"node":".","node_found":true,"present":true,"property":"<no_node>","type":"int","value":"1"}
MCP_RP_FRAMES: 3
MCP_RP_DONE: 1
`;
      const r = summariseReplay(R(text), "godot", "res://M.tscn");
      expect(r.ok).toBe(true);
      expect(r.state).toEqual([{ node: ".", nodeFound: true, property: "<no_node>", present: true, value: "1", type: "int" }]);
      expect(r.findings.some((f) => f.code === "NODE_NOT_FOUND")).toBe(false);
    });
  });
});

// -------------------------------------------------------------------------------------------
// replayInput — input handling (Task 2)
// -------------------------------------------------------------------------------------------

let ROOT: string;

beforeEach(() => {
  ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-replay-"));
  fs.writeFileSync(path.join(ROOT, "project.godot"), "config_version=5\n");
});

afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe("replayInput input handling", () => {
  it("refuses a non-integer or sub-1 frame", async () => {
    for (const f of [0, -1, 2.5, NaN, Infinity]) {
      await expect(replayInput(ROOT, { schedule: [{ frame: f, action: "ui_accept", pressed: true }] }))
        .rejects.toMatchObject({ code: "PARSE_FAILED" });
    }
  });

  it("refuses a schedule entry that would never fire", async () => {
    await expect(replayInput(ROOT, { frames: 3, schedule: [{ frame: 9, action: "ui_accept", pressed: true }] }))
      .rejects.toThrow(/never/i);
  });

  it("refuses an empty schedule", async () => {
    await expect(replayInput(ROOT, { schedule: [] })).rejects.toThrow();
  });

  it("refuses newlines in an action name, a node path, and a property name", async () => {
    await expect(replayInput(ROOT, { schedule: [{ frame: 1, action: "a\nMCP_RP_DONE: 1", pressed: true }] })).rejects.toThrow();
    await expect(replayInput(ROOT, { schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
      dump: [{ node: ".\nx", properties: ["y"] }] })).rejects.toThrow();
    await expect(replayInput(ROOT, { schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
      dump: [{ node: ".", properties: ["y\nz"] }] })).rejects.toThrow();
  });

  // -----------------------------------------------------------------------------------------
  // Review round 1 fixes
  // -----------------------------------------------------------------------------------------

  it("Major: rejects frames === the last scheduled frame — replay.gd dumps state in the same _process iteration the input is delivered in, so its effect could never be observed", async () => {
    // Measured: {frames:3, schedule:[{frame:3}]} -> delivered:true, input_events:0, ok:true, zero
    // findings — the caller is told the input was delivered while the dump shows nothing happened.
    // {frames:4, schedule:[{frame:3}]} -> input_events:1 (this is what the default, max+1, already
    // gives), so only an explicit equal-or-lower `frames` slips past the old `>` guard.
    await expect(replayInput(ROOT, { frames: 3, schedule: [{ frame: 3, action: "ui_accept", pressed: true }] }))
      .rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("Minor 2: rejects a non-array dump with PARSE_FAILED, not a raw TypeError", async () => {
    await expect(
      replayInput(ROOT, {
        schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
        dump: "nope" as unknown as DumpSpec[],
      })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("Minor 2: rejects a dump entry missing `properties` with PARSE_FAILED, not a raw TypeError", async () => {
    await expect(
      replayInput(ROOT, {
        schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
        dump: [{ node: "." } as unknown as DumpSpec],
      })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("Minor 3: rejects a dump entry missing `node` rather than silently retargeting the scene root", async () => {
    await expect(
      replayInput(ROOT, {
        schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
        dump: [{ properties: ["x"] } as unknown as DumpSpec],
      })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("Info 4: the newline/CR-rejection message escapes the offending value rather than printing the CR-stripped string", async () => {
    // A raw `"a\rb"` interpolated straight into a template string renders (on a terminal, or via
    // toEqual on the raw JS string) with the \r consumed — the message would name a value ("ab")
    // the caller never sent. JSON.stringify()-ing the value before interpolation keeps the \r
    // visible as the two-character escape.
    await expect(replayInput(ROOT, { schedule: [{ frame: 1, action: "a\rb", pressed: true }] }))
      .rejects.toThrow(/a\\rb/);
  });

  it("Info 5: rejects an empty dump[].properties array as a caller mistake, not a silent no-op", async () => {
    await expect(
      replayInput(ROOT, {
        schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
        dump: [{ node: ".", properties: [] }],
      })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  // -----------------------------------------------------------------------------------------
  // Review round 2 (final phase review) fixes
  // -----------------------------------------------------------------------------------------

  it("Fix 1: rejects a schedule entry with a missing `pressed`, rather than letting replay.gd silently default it to a press", async () => {
    // Live (pre-fix): omitting `pressed` reached replay.gd's entry.get("pressed", true), which
    // silently supplied a PRESS — ok:true, delivered:true, zero findings, for a caller who never
    // said what they wanted delivered.
    await expect(
      replayInput(ROOT, { schedule: [{ frame: 1, action: "ui_accept" } as unknown as { frame: number; action: string; pressed: boolean }] })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("Fix 1/2: rejects a non-boolean `pressed` (e.g. the string \"false\", or 0) rather than letting it reach replay.gd as a raw type error", async () => {
    // Live (pre-fix): `pressed: "false"` died in replay.gd as a raw `Nonexistent 'bool' constructor`
    // GDScript error (code: null) instead of a clean PARSE_FAILED — and `pressed: 0` is falsy but
    // not a JS `false`, so a loose truthiness check would silently coerce it into a press/release
    // ambiguity rather than reject it outright.
    await expect(
      replayInput(ROOT, { schedule: [{ frame: 1, action: "ui_accept", pressed: "false" as unknown as boolean }] })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
    await expect(
      replayInput(ROOT, { schedule: [{ frame: 1, action: "ui_accept", pressed: 0 as unknown as boolean }] })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("Fix 2: rejects a non-string schedule action (e.g. a number) rather than letting it reach replay.gd as a raw type error", async () => {
    await expect(
      replayInput(ROOT, { schedule: [{ frame: 1, action: 123 as unknown as string, pressed: true }] })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("Fix 1 (third sibling): rejects a non-string dump property name, the same class of gap as the missing dump.node guard and the missing schedule.pressed guard", async () => {
    await expect(
      replayInput(ROOT, {
        schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
        dump: [{ node: ".", properties: [123 as unknown as string] }],
      })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });

  it("rejects a non-string scene, the same class of gap as action/property/pressed", async () => {
    await expect(
      replayInput(ROOT, {
        scene: 123 as unknown as string,
        schedule: [{ frame: 1, action: "ui_accept", pressed: true }],
      })
    ).rejects.toMatchObject({ code: "PARSE_FAILED" });
  });
});

// -------------------------------------------------------------------------------------------
// REPLAY_INPUT_DESCRIPTION — Info 4 (final phase review): exported "so its wording is directly
// testable", but nothing tested it. Sibling tools (CAPTURE_SCREENSHOT_DESCRIPTION,
// CSHARP_SCRIPT_INFO_DESCRIPTION) pin theirs; this pins the two claims most likely to drift from
// the code — the `frames` boundary rule (Info 5) and the fail-safe verdict rule.
// -------------------------------------------------------------------------------------------

describe("REPLAY_INPUT_DESCRIPTION", () => {
  it("Info 5: describes the frames boundary as 'at or after' (>=), matching the code's guard — not the old, weaker 'beyond' wording", () => {
    expect(REPLAY_INPUT_DESCRIPTION).toMatch(/at or after/i);
    expect(REPLAY_INPUT_DESCRIPTION).not.toMatch(/scheduled frame beyond/i);
  });

  it("names the fail-safe verdict rule and the specific failure modes that set it", () => {
    expect(REPLAY_INPUT_DESCRIPTION).toMatch(/ok: false/);
    expect(REPLAY_INPUT_DESCRIPTION).toMatch(/missing dump node/i);
  });
});
