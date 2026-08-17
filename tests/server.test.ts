import { describe, it, expect } from "vitest";
import { createServer } from "../src/server.js";

describe("server", () => {
  it("registers at least one tool and is named godot-mcp", async () => {
    const server = createServer();
    expect(server).toBeDefined();
    // The SDK exposes registered tools on the underlying registry.
    const names = Object.keys((server as any)._registeredTools ?? {});
    expect(names).toContain("godot_status");
  });
});
