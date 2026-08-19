/**
 * Tier C integration coverage: the editor bridge (addon/godot_mcp) against a REAL, launched Godot
 * editor. Distinct gate from Tier B (a binary alone, no editor) and Tier D (a binary plus a real
 * display) — Tier C needs a launched `--headless --editor` process with the addon enabled and
 * listening, which is why it lives in its own file per the task brief.
 *
 * Gated on `GODOT_TEST_BINARY` alone (same convention as tier-b.test.ts): unset, or pointing at a
 * path that does not exist, skips the whole file so `npm test` stays green and fast with no
 * toolchain present. No display is required — `--headless --editor` is enough to run the editor's
 * main loop and the addon's TCP bridge (capability matrix P36).
 *
 * THE HARNESS IS THE HARD PART. Every editor this file launches is:
 *   1. spawned directly from Node (`spawn(..., { detached: true })`), never through a shell —
 *      Node's own detached child IS its own process group leader (pgid === pid), so
 *      `process.kill(-child.pid, "SIGKILL")` reliably kills the whole group. The shell idiom
 *      `setsid cmd & kill -- -$!` was tried while probing this task and leaked two editor
 *      processes: `setsid` forks, so `$!` captures setsid's OWN pid (which exits immediately once
 *      it has forked the real child), and the kill targets a process group that no longer exists.
 *   2. waited on by POLLING for `.godot/mcp_bridge.json` to appear, never a fixed sleep — editor
 *      startup time varies.
 *   3. killed as a process GROUP in an `afterAll` that runs even when a test in the block fails
 *      (P20/P21: editors never exit on their own; a leaked editor per run is not acceptable), and
 *      that termination is itself verified by polling `kill(pid, 0)` until it throws ESRCH — never
 *      assumed instantaneous, and never checked with `pgrep -f`, which self-matches this test
 *      process's own command line (bit two separate implementers of this task).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeRequest, readHandshake } from "../../src/bridge/client.js";
import {
  getEditorState,
  getSelectedNode,
  getLiveSceneTree,
  openSceneInEditor,
  executeEditorScript,
} from "../../src/tools/editor.js";

const GODOT = process.env.GODOT_TEST_BINARY ?? "";
const hasGodot = GODOT !== "" && fs.existsSync(GODOT);
const d = hasGodot ? describe : describe.skip;

if (!hasGodot) {
  // eslint-disable-next-line no-console
  console.log(
    "[tier-c integration] GODOT_TEST_BINARY not set (or does not exist) — skipping. Set it to a " +
      "real Godot 4.7+ binary to run this block; see README.md. No display is required — this " +
      "file only ever launches `--headless --editor`."
  );
}

const ADDON_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "addon", "godot_mcp");

function freshProject(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `godot-mcp-it-tier-c-${prefix}-`));
}

/** Copies the real addon into `<root>/addons/godot_mcp` and enables it in project.godot — exactly
 * what a user would do by hand, since this file is the only coverage exercising the addon as a
 * genuinely installed plugin rather than as GDScript source read by another tool. */
function installAddon(root: string, name: string): void {
  const dest = path.join(root, "addons", "godot_mcp");
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(ADDON_SRC, dest, { recursive: true });
  fs.writeFileSync(
    path.join(root, "project.godot"),
    `config_version=5\n\n[application]\n\nconfig/name="${name}"\n\n` +
      `[editor_plugins]\n\nenabled=PackedStringArray("res://addons/godot_mcp/plugin.cfg")\n`
  );
}

/** Matches the measured live tree exactly (module doc / task brief): a Node2D root named "Demo"
 * with one Sprite2D child named "Child". */
function writeDemoScene(root: string): void {
  fs.writeFileSync(
    path.join(root, "Demo.tscn"),
    '[gd_scene load_steps=1 format=3]\n\n[node name="Demo" type="Node2D"]\n\n' +
      '[node name="Child" type="Sprite2D" parent="."]\n'
  );
}

function handshakePath(root: string): string {
  return path.join(root, ".godot", "mcp_bridge.json");
}

/** Polls for a condition rather than sleeping a fixed time — editor startup and shutdown speed
 * both vary by machine and by how loaded it is at the moment. */
async function pollUntil(check: () => boolean, timeoutMs: number, description: string, intervalMs = 250): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (check()) return;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${description}`);
    }
    await new Promise((res) => setTimeout(res, intervalMs));
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface LaunchedEditor {
  proc: ChildProcess;
  pid: number;
}

/** Launches `--headless --editor` for `root`, detached in its own process group (pgid === pid),
 * and waits for the addon's handshake file to appear before resolving. Never uses a shell. */
async function launchEditor(root: string, timeoutMs = 90_000): Promise<LaunchedEditor> {
  const proc = spawn(GODOT, ["--headless", "--editor", "--path", root], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  if (proc.pid === undefined) {
    throw new Error("Failed to spawn Godot: no pid assigned.");
  }
  const pid = proc.pid;

  let exited = false;
  proc.on("exit", () => {
    exited = true;
  });

  try {
    await pollUntil(
      () => fs.existsSync(handshakePath(root)) || exited,
      timeoutMs,
      `handshake file at ${handshakePath(root)}`
    );
  } catch (e) {
    killGroup(pid);
    throw new Error(`${(e as Error).message}\nGodot stderr so far:\n${stderr}`);
  }

  if (exited) {
    throw new Error(`Godot exited before writing a handshake file. stderr:\n${stderr}`);
  }

  return { proc, pid };
}

/** Kills the whole process group (SIGKILL) started by `launchEditor`. Safe to call on an
 * already-dead group. */
function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** Kills the group and waits (by polling `kill(pid, 0)`, never `pgrep -f` — which self-matches
 * this very test process's own command line, a mistake that bit two separate implementers of this
 * task) until it is actually gone, so `afterAll` never returns while an editor still lingers. */
async function killAndWait(pid: number, timeoutMs = 15_000): Promise<void> {
  killGroup(pid);
  await pollUntil(() => !pidAlive(pid), timeoutMs, `pid ${pid} to exit after SIGKILL`);
}

// -------------------------------------------------------------------------------------------
// Main block: one shared editor instance, reused across every case that does not need to kill it.
// -------------------------------------------------------------------------------------------

d("Tier C — editor bridge against a real, launched Godot editor", () => {
  let root: string;
  let editor: LaunchedEditor;

  beforeAll(async () => {
    root = freshProject("main");
    installAddon(root, "tier-c-main");
    writeDemoScene(root);
    editor = await launchEditor(root);
  }, 120_000);

  afterAll(async () => {
    // Runs even if a test above failed. P20/P21: this editor will not exit on its own.
    if (editor?.pid !== undefined) {
      await killAndWait(editor.pid);
    }
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }, 30_000);

  it(
    "editor_state -> open_scene_in_editor -> editor_state -> live_scene_tree: the full pre/post workflow, matching the measured live values exactly",
    async () => {
      // PRE: nothing opened yet. This assertion is only valid because this is the one and only
      // test in this file that opens a scene on the shared editor — everything else in this
      // describe block (selection, eval) leaves scene state untouched, so this holds under any
      // test order or shuffle.
      const pre = await getEditorState(root);
      expect(pre.ok).toBe(true);
      expect(pre.edited).toBeNull();
      expect(pre.openScenes).toEqual([""]);
      expect(pre.godot).toBe("4.7-stable (official)");

      const treePre = await getLiveSceneTree(root);
      expect(treePre.ok).toBe(false);
      expect(treePre.findings.some((f) => f.code === "no_scene_open")).toBe(true);

      const opened = await openSceneInEditor(root, "res://Demo.tscn");
      expect(opened.ok).toBe(true);
      expect(opened.opened).toBe("res://Demo.tscn");

      // open_scene_in_editor needs a settle delay before editor_state reflects it — poll for
      // `edited` to flip non-null rather than a fixed sleep (which is what a first pass measured
      // at ~2s, but that is not a bound worth hard-coding). Each poll attempt re-fetches state
      // from the live editor (not merely re-checking a value captured once before the loop
      // started), since editor_state is itself async and its result is what changes over time.
      let post = await getEditorState(root);
      const deadline = Date.now() + 30_000;
      while (post.edited === null) {
        if (Date.now() >= deadline) {
          throw new Error("Timed out waiting for editor_state.edited to become non-null after open_scene_in_editor");
        }
        await new Promise((res) => setTimeout(res, 300));
        post = await getEditorState(root);
      }

      expect(post.ok).toBe(true);
      expect(post.edited).toBe("Demo");
      expect(post.openScenes).toEqual(["res://Demo.tscn"]);

      const treePost = await getLiveSceneTree(root);
      expect(treePost.ok).toBe(true);
      expect(treePost.tree).toEqual([
        { name: "Demo", class: "Node2D", depth: 0 },
        { name: "Child", class: "Sprite2D", depth: 1 },
      ]);
    },
    60_000
  );

  it(
    "get_selected_node reports an empty selection as ok:true (P38) — empty is success, not failure",
    async () => {
      const report = await getSelectedNode(root);
      expect(report.ok).toBe(true);
      expect(report.selected).toEqual([]);
    },
    30_000
  );

  it(
    "execute_editor_script runs real GDScript in-process and returns its value",
    async () => {
      const report = await executeEditorScript(root, "return 6*7");
      expect(report.ok).toBe(true);
      expect(report.result).toBe("42");
    },
    30_000
  );

  it(
    "execute_editor_script reports a real GDScript syntax error as compile_failed, ok:false",
    async () => {
      const report = await executeEditorScript(root, "return (((");
      expect(report.ok).toBe(false);
      expect(report.findings.some((f) => f.code === "compile_failed")).toBe(true);
    },
    30_000
  );

  it(
    "open_scene_in_editor refuses a path outside the project root before ever reaching the bridge",
    async () => {
      await expect(openSceneInEditor(root, "/etc/passwd")).rejects.toMatchObject({
        code: "PATH_OUTSIDE_PROJECT",
      });
    },
    30_000
  );

  it(
    "a bad token is rejected as unauthorized — the bridge refuses unauthenticated commands",
    async () => {
      const real = readHandshake(root);
      expect(real).not.toBeNull();

      // A separate project directory whose handshake points at the SAME real, listening port but
      // carries a deliberately wrong token — bridgeRequest sends whatever token is in the
      // handshake it reads, so this is the only way to drive a genuine wrong-token round trip
      // against the real editor rather than a stub.
      const bogusRoot = freshProject("bad-token");
      try {
        fs.mkdirSync(path.join(bogusRoot, ".godot"), { recursive: true });
        fs.writeFileSync(
          handshakePath(bogusRoot),
          JSON.stringify({ port: real!.port, token: "not-the-real-token", pid: real!.pid, godot: real!.godot })
        );

        const resp = await bridgeRequest(bogusRoot, "editor_state");
        expect(resp.ok).toBe(false);
        expect(resp.code).toBe("unauthorized");
      } finally {
        fs.rmSync(bogusRoot, { recursive: true, force: true });
      }
    },
    30_000
  );

  it(
    "any tool fails with TIER_UNAVAILABLE when no editor is running for the target project (no handshake at all)",
    async () => {
      const noEditorRoot = freshProject("no-editor");
      try {
        await expect(getEditorState(noEditorRoot)).rejects.toMatchObject({ code: "TIER_UNAVAILABLE" });
      } finally {
        fs.rmSync(noEditorRoot, { recursive: true, force: true });
      }
    },
    30_000
  );
});

// -------------------------------------------------------------------------------------------
// Stale-handshake block: needs its OWN dedicated editor instance, because the test SIGKILLs it —
// doing that to the shared editor above would break every other case in this file. Fully
// self-contained: launches, kills, and asserts within one test, cleans up its own temp dir, and
// never touches the main block's state.
// -------------------------------------------------------------------------------------------

d("Tier C — stale handshake after a SIGKILLed editor", () => {
  it(
    "SIGKILL skips _exit_tree, so the handshake file survives — the client must say 'found but refused', distinct from 'no handshake found'",
    async () => {
      const root = freshProject("stale");
      installAddon(root, "tier-c-stale");
      const editor = await launchEditor(root);
      try {
        // Sanity: a fresh editor answers normally before it is killed.
        const before = await getEditorState(root);
        expect(before.ok).toBe(true);

        // SIGKILL, not a group-terminate-then-wait: the whole point is that _exit_tree (which
        // deletes the handshake file on a clean shutdown) never runs, so the file is left behind
        // advertising a port nothing is listening on any more.
        await killAndWait(editor.pid);
        expect(fs.existsSync(handshakePath(root))).toBe(true);

        // Named to avoid the substrings "refused"/"stale" appearing anywhere in this path — the
        // message assertions below match against those words, and the handshake-missing error
        // message embeds this very path, so a prefix containing either word would produce a false
        // match purely from the directory name (caught live: "stale-comparison" as a prefix did
        // exactly this).
        const noHandshakeRoot = freshProject("comparison-no-handshake");
        try {
          await expect(getEditorState(root)).rejects.toMatchObject({ code: "TIER_UNAVAILABLE" });
          await expect(getEditorState(noHandshakeRoot)).rejects.toMatchObject({ code: "TIER_UNAVAILABLE" });

          async function rejectionMessage(p: Promise<unknown>): Promise<string> {
            try {
              await p;
              throw new Error("expected rejection, got a resolved value");
            } catch (e) {
              return (e as Error).message;
            }
          }
          const staleMessage = await rejectionMessage(getEditorState(root));
          const noHandshakeMessage = await rejectionMessage(getEditorState(noHandshakeRoot));

          // Both are TIER_UNAVAILABLE, but the messages must be distinguishable: one says no
          // handshake was found at all, the other says a handshake WAS found but the port refused
          // the connection (a stale file left by a killed, not cleanly-closed, editor).
          expect(staleMessage).toMatch(/refused|stale/i);
          expect(noHandshakeMessage).not.toMatch(/refused|stale/i);
          expect(staleMessage).not.toBe(noHandshakeMessage);
        } finally {
          fs.rmSync(noHandshakeRoot, { recursive: true, force: true });
        }
      } finally {
        // Best-effort: the editor is already dead by this point in the normal run, but this must
        // still run (and be safe) if an assertion above throws first.
        await killAndWait(editor.pid).catch(() => {});
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
    120_000
  );
});
