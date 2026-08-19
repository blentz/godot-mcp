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
 * Reads and parses the editor bridge handshake file written by the godot_mcp addon. Returns null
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
    `No editor bridge handshake found at ${handshakePath(projectRoot)}. Copy addon/godot_mcp/ ` +
      `into this project's addons/ directory, enable it (Project Settings > Plugins, or ` +
      `[editor_plugins] in project.godot), then launch the Godot editor for this project — it ` +
      `writes this file on startup. See README.md for the full install steps.`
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
 * Distinct from every other bridge rejection: the socket connected and the request was written,
 * so the editor was reachable — it simply did not reply within the budget, most likely because
 * it is still executing the caller's own request (e.g. a long `eval`). Callers must NOT treat
 * this the same as "no editor" (TIER_UNAVAILABLE tells an agent to go launch one, which is the
 * wrong remedy here) and must NOT discard whatever the request was trying to accomplish — see
 * `src/tools/editor.ts`, which catches this specifically to build a real report with
 * `timedOut: true` instead of failing the whole tool call.
 */
export class BridgeTimeoutError extends Error {
  constructor(
    public readonly op: string,
    public readonly timeoutMs: number
  ) {
    super(
      `Bridge request "${op}" timed out after ${timeoutMs}ms waiting for a reply. The editor ` +
        `process was reachable and may still be executing the request.`
    );
    this.name = "BridgeTimeoutError";
  }
}

/**
 * Type-checks every string field of an op request before it is JSON-encoded onto the wire, and
 * rejects an embedded newline UNLESS the field is named in `allowNewlines`.
 *
 * M2: a newline inside a request string does NOT corrupt the wire — JSON.stringify escapes it as
 * the two characters `\` `n`, which never reaches the framing layer (one JSON object per line),
 * verified live. The ban still earns its place for fields like `op` and `path`, which have no
 * legitimate reason to contain one and where rejecting it early catches accidental garbage input.
 * `code` (arbitrary multi-line GDScript) is the one field that legitimately needs newlines, and
 * banning it drove callers toward joining statements with `;`, which GDScript folds into the
 * PRECEDING block header and silently produces a wrong answer — see `src/tools/editor.ts`.
 */
function assertWireSafeString(name: string, value: unknown, allowNewlines: boolean): void {
  if (typeof value !== "string") {
    throw new GodotMcpError("PARSE_FAILED", `Bridge request field "${name}" must be a string, got ${typeof value}.`);
  }
  if (!allowNewlines && (value.includes("\n") || value.includes("\r"))) {
    throw new GodotMcpError("PARSE_FAILED", `Bridge request field "${name}" must not contain a newline.`);
  }
}

/**
 * Sends one request to the editor bridge and resolves with its parsed JSON reply. The wire
 * protocol is one JSON object per line in both directions; a reply can arrive split across TCP
 * packets mid-JSON, so data is buffered until a full line (newline-terminated) is seen before
 * parsing.
 */
export function bridgeRequest(
  projectRoot: string,
  op: string,
  args?: Record<string, unknown>,
  opts?: { timeoutMs?: number; allowNewlinesIn?: readonly string[] }
): Promise<Record<string, unknown>> {
  // Validation errors reject the returned promise rather than throwing synchronously, so every
  // failure mode of this function is reachable the same way: `await bridgeRequest(...)` or
  // `.rejects`, never a try/catch around the call site itself.
  try {
    assertWireSafeString("op", op, false);
    if (args) {
      const allowed = new Set(opts?.allowNewlinesIn ?? []);
      for (const [k, v] of Object.entries(args)) {
        if (typeof v === "string") assertWireSafeString(k, v, allowed.has(k));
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
      finish(() => reject(new BridgeTimeoutError(op, timeoutMs)));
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
