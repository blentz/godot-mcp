import { describe, it, expect, afterEach, beforeEach } from "vitest";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bridgeRequest, readHandshake, BridgeTimeoutError } from "../../src/bridge/client.js";

let server: net.Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
  // m2: beforeEach mkdtemps two directories per test; nothing removed them (198 stale
  // /tmp/godot-mcp-bridge-* dirs measured after one review run). Remove both, unconditionally.
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.rmSync(EMPTY_ROOT, { recursive: true, force: true });
});

let ROOT: string;
let EMPTY_ROOT: string;

beforeEach(() => {
  ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-bridge-"));
  EMPTY_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-bridge-empty-"));
});

function stub(root: string, onLine: (line: string, sock: net.Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    server = net.createServer((sock) => {
      let buf = "";
      sock.on("data", (d) => {
        buf += d.toString();
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const l = buf.slice(0, i);
          buf = buf.slice(i + 1);
          onLine(l, sock);
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server!.address() as net.AddressInfo).port;
      fs.mkdirSync(path.join(root, ".godot"), { recursive: true });
      fs.writeFileSync(
        path.join(root, ".godot", "mcp_bridge.json"),
        JSON.stringify({ port, token: "tok", pid: 1, godot: "4.7" })
      );
      resolve(port);
    });
  });
}

describe("bridgeRequest", () => {
  it("round-trips a command", async () => {
    await stub(ROOT, (line, sock) => {
      expect(JSON.parse(line).token).toBe("tok");
      sock.write(JSON.stringify({ ok: true, edited: "Demo" }) + "\n");
    });
    await expect(bridgeRequest(ROOT, "editor_state")).resolves.toMatchObject({ ok: true, edited: "Demo" });
  });

  it("buffers a reply split across two packets mid-JSON", async () => {
    // A naive readline implementation parses the first chunk and throws.
    await stub(ROOT, (_l, sock) => {
      const full = JSON.stringify({ ok: true, result: "42" }) + "\n";
      sock.write(full.slice(0, 7));
      setTimeout(() => sock.write(full.slice(7)), 25);
    });
    await expect(bridgeRequest(ROOT, "eval")).resolves.toMatchObject({ ok: true, result: "42" });
  });

  it("times out without leaking the socket when the server never replies", async () => {
    let serverSideSocket: net.Socket | null = null;
    await stub(ROOT, () => {
      /* silence */
    });
    server!.on("connection", (sock) => {
      serverSideSocket = sock;
    });
    await expect(bridgeRequest(ROOT, "editor_state", {}, { timeoutMs: 150 })).rejects.toThrow(/timed out/i);
    // The client must have actually closed its end, not merely rejected the promise while leaving
    // the TCP connection open. Give the FIN a moment to propagate, then check the server saw it.
    await new Promise((res) => setTimeout(res, 100));
    expect(serverSideSocket).not.toBeNull();
    expect(serverSideSocket!.destroyed).toBe(true);
  });

  it("M3: a timeout rejects with the distinguishable BridgeTimeoutError, not a generic/TIER_UNAVAILABLE error — callers must be able to tell 'the editor was there but slow' from 'no editor'", async () => {
    await stub(ROOT, () => {
      /* silence */
    });
    await expect(bridgeRequest(ROOT, "eval", {}, { timeoutMs: 150 })).rejects.toBeInstanceOf(BridgeTimeoutError);
  });

  it("M2: does not reject a newline in a field explicitly named in allowNewlinesIn", async () => {
    await stub(ROOT, (line, sock) => {
      expect(JSON.parse(line).code).toBe("var a = 1\nreturn a");
      sock.write(JSON.stringify({ ok: true }) + "\n");
    });
    await expect(
      bridgeRequest(ROOT, "eval", { code: "var a = 1\nreturn a" }, { allowNewlinesIn: ["code"] })
    ).resolves.toMatchObject({ ok: true });
  });

  it("M2: still rejects a newline in a field NOT named in allowNewlinesIn", async () => {
    await expect(bridgeRequest(ROOT, "open_scene", { path: "res://a\nres://b" })).rejects.toMatchObject({
      code: "PARSE_FAILED",
    });
  });

  it("reports TIER_UNAVAILABLE when no handshake file exists", async () => {
    await expect(bridgeRequest(EMPTY_ROOT, "editor_state")).rejects.toMatchObject({ code: "TIER_UNAVAILABLE" });
  });

  it("distinguishes a STALE handshake from a missing one", async () => {
    // P39: the file exists but nothing is listening — a different fix from
    // "no editor running", so the message must say so.
    await stub(ROOT, () => {});
    server!.close();
    server = null;
    await expect(bridgeRequest(ROOT, "editor_state")).rejects.toThrow(/refused|stale|not accepting/i);
  });

  it("reports a malformed handshake file rather than crashing", () => {
    fs.mkdirSync(path.join(ROOT, ".godot"), { recursive: true });
    fs.writeFileSync(path.join(ROOT, ".godot", "mcp_bridge.json"), "{not json");
    expect(readHandshake(ROOT)).toBeNull();
  });

  it("surfaces ok:false error and code verbatim without rewording", async () => {
    await stub(ROOT, (_l, sock) => {
      sock.write(JSON.stringify({ ok: false, code: "no_scene_open", error: "no scene is open in the editor" }) + "\n");
    });
    await expect(bridgeRequest(ROOT, "scene_tree")).resolves.toMatchObject({
      ok: false,
      code: "no_scene_open",
      error: "no scene is open in the editor",
    });
  });

  it("rejects a newline embedded in the op string before it reaches the wire", async () => {
    await expect(bridgeRequest(ROOT, "editor_state\nop2")).rejects.toThrow();
  });
});

describe("readHandshake", () => {
  it("returns null when the file does not exist", () => {
    expect(readHandshake(EMPTY_ROOT)).toBeNull();
  });
});
