import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { GodotMcpError } from "../core/errors.js";

export interface BridgeHandshake {
  port: number;
  token: string;
  pid: number;
  godot: string;
}

const DEFAULT_TIMEOUT_MS = 5_000;

function handshakePath(projectRoot: string): string {
  return path.join(projectRoot, ".godot", "mcp_bridge.json");
}

/**
 * Reads and parses the editor bridge handshake file written by the addon (Task 1). Returns null
 * for anything short of a well-formed handshake — missing file, unreadable file, malformed JSON,
 * or JSON that isn't a handshake object — rather than throwing, so callers get one uniform "not
 * available" signal to build the TIER_UNAVAILABLE error from.
 */
export function readHandshake(projectRoot: string): BridgeHandshake | null {
  const p = handshakePath(projectRoot);
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf-8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  if (
    typeof obj.port !== "number" ||
    typeof obj.token !== "string" ||
    typeof obj.pid !== "number" ||
    typeof obj.godot !== "string"
  ) {
    return null;
  }
  return { port: obj.port, token: obj.token, pid: obj.pid, godot: obj.godot };
}

function noHandshakeError(projectRoot: string): GodotMcpError {
  return new GodotMcpError(
    "TIER_UNAVAILABLE",
    `No editor bridge handshake found at ${handshakePath(projectRoot)}. Launch the Godot editor ` +
      `with the godot_mcp addon enabled for this project — it writes this file on startup.`
  );
}

function staleHandshakeError(projectRoot: string): GodotMcpError {
  return new GodotMcpError(
    "TIER_UNAVAILABLE",
    `Found a bridge handshake file at ${handshakePath(projectRoot)}, but the port refused the ` +
      `connection. This is a stale handshake left by an editor that exited without cleaning up ` +
      `(e.g. killed rather than closed normally), not a missing editor — start (or restart) the ` +
      `Godot editor with the godot_mcp addon enabled for this project.`
  );
}

/**
 * Type-checks and newline-rejects every string field of an op request before it is JSON-encoded
 * onto the wire. A newline inside e.g. the op name or an eval'd code string could otherwise be
 * mistaken by a naive reader for a line boundary; JSON-encoding already prevents that for THIS
 * protocol (the whole request is one JSON object per line), but rejecting embedded newlines up
 * front keeps the caller's intent unambiguous and catches accidental multi-line input early.
 */
function assertWireSafeString(name: string, value: unknown): void {
  if (typeof value !== "string") {
    throw new GodotMcpError("PARSE_FAILED", `Bridge request field "${name}" must be a string, got ${typeof value}.`);
  }
  if (value.includes("\n") || value.includes("\r")) {
    throw new GodotMcpError("PARSE_FAILED", `Bridge request field "${name}" must not contain a newline.`);
  }
}

/**
 * Sends one request to the editor bridge (Task 1's addon) and resolves with its parsed JSON
 * reply. The wire protocol is one JSON object per line in both directions; a reply can arrive
 * split across TCP packets mid-JSON, so data is buffered until a full line (newline-terminated)
 * is seen before parsing.
 */
export function bridgeRequest(
  projectRoot: string,
  op: string,
  args?: Record<string, unknown>,
  opts?: { timeoutMs?: number }
): Promise<Record<string, unknown>> {
  // Validation errors reject the returned promise rather than throwing synchronously, so every
  // failure mode of this function is reachable the same way: `await bridgeRequest(...)` or
  // `.rejects`, never a try/catch around the call site itself.
  try {
    assertWireSafeString("op", op);
    if (args) {
      for (const [k, v] of Object.entries(args)) {
        if (typeof v === "string") assertWireSafeString(k, v);
      }
    }
  } catch (e) {
    return Promise.reject(e);
  }

  const handshake = readHandshake(projectRoot);
  if (handshake === null) {
    return Promise.reject(noHandshakeError(projectRoot));
  }

  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const payload = JSON.stringify({ token: handshake.token, op, ...args }) + "\n";

  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    let buf = "";

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new GodotMcpError("TIER_UNAVAILABLE", `Bridge request "${op}" timed out after ${timeoutMs}ms waiting for a reply.`)));
    }, timeoutMs);

    socket.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ECONNREFUSED") {
        finish(() => reject(staleHandshakeError(projectRoot)));
        return;
      }
      finish(() => reject(new GodotMcpError("TIER_UNAVAILABLE", `Bridge connection error: ${err.message}`)));
    });

    socket.connect(handshake.port, "127.0.0.1", () => {
      socket.write(payload);
    });

    socket.on("data", (d) => {
      buf += d.toString("utf-8");
      const i = buf.indexOf("\n");
      if (i < 0) return; // Partial line — keep buffering, do not parse early.
      const line = buf.slice(0, i);
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (e) {
        finish(() => reject(new GodotMcpError("PARSE_FAILED", `Bridge reply was not valid JSON: ${e instanceof Error ? e.message : String(e)}`)));
        return;
      }
      if (typeof parsed !== "object" || parsed === null) {
        finish(() => reject(new GodotMcpError("PARSE_FAILED", "Bridge reply was not a JSON object.")));
        return;
      }
      finish(() => resolve(parsed as Record<string, unknown>));
    });
  });
}
