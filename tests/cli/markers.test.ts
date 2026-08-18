import { describe, it, expect } from "vitest";
import { collectMarkers } from "../../src/cli/markers.js";

describe("collectMarkers", () => {
  it("collects markers in document order", () => {
    const text = `MCP_X: one\nnoise\nMCP_X: two\n`;
    expect(collectMarkers(text, "MCP_X:")).toEqual(["one", "two"]);
  });

  it("ignores a marker that is not at line start", () => {
    expect(collectMarkers(`prefix MCP_X: sneaky\n`, "MCP_X:")).toEqual([]);
  });

  it("trims surrounding whitespace from the value", () => {
    expect(collectMarkers(`MCP_X:    padded   \n`, "MCP_X:")).toEqual(["padded"]);
  });

  it("returns an empty array when the text has none", () => {
    expect(collectMarkers("nothing here\n", "MCP_X:")).toEqual([]);
  });

  it("handles CRLF line endings", () => {
    expect(collectMarkers(`MCP_X: one\r\nMCP_X: two\r\n`, "MCP_X:")).toEqual(["one", "two"]);
  });
});
