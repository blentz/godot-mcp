import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseSceneFile, serializeSceneFile, setEntry } from "../../src/scene/model.js";
import { buildNodeTree } from "../../src/scene/tree.js";
import { renameNode, reparentNode, makeNodeBlock, insertNodeBlock, removeNodeAndDescendants } from "../../src/scene/edit.js";

const DIR = path.join(import.meta.dirname, "../fixtures/scenes");
const sceneFiles = fs.readdirSync(DIR).filter((f) => f.endsWith(".tscn"));

/** Lines present in `a` but not `b`, and vice versa — order-insensitive. */
function lineDelta(before: string, after: string): { removed: string[]; added: string[] } {
  const b = before.split("\n");
  const a = after.split("\n");
  const bCount = new Map<string, number>();
  for (const l of b) bCount.set(l, (bCount.get(l) ?? 0) + 1);
  const added: string[] = [];
  for (const l of a) {
    const n = bCount.get(l) ?? 0;
    if (n > 0) bCount.set(l, n - 1);
    else added.push(l);
  }
  const removed: string[] = [];
  for (const [l, n] of bCount) for (let i = 0; i < n; i++) removed.push(l);
  return { removed, added };
}

/**
 * The property the old corpus gate could not express: whatever a mutation
 * writes must itself be a file this parser reproduces byte-exactly. Any
 * output that does not survive its own round-trip is malformed, whether or
 * not it happens to look right.
 */
function expectStableOutput(output: string): void {
  expect(serializeSceneFile(parseSceneFile(output))).toBe(output);
}

/** Every non-blank, non-heading line that vanished must be accounted for. */
function expectNoUnexplainedLoss(before: string, after: string, allowedToVanish: RegExp[]): void {
  const { removed } = lineDelta(before, after);
  const unexplained = removed.filter(
    (l) => l.trim() !== "" && !allowedToVanish.some((re) => re.test(l))
  );
  expect(unexplained).toEqual([]);
}

describe("mutate gate: every fixture survives every mutation", () => {
  it("covers the whole corpus", () => {
    // Corrected floor: sceneFiles filters to .tscn only, of which the corpus holds 12
    // (tiles.tres and project.godot.txt are excluded by the filter above).
    expect(sceneFiles.length).toBeGreaterThanOrEqual(12);
  });

  for (const name of sceneFiles) {
    const original = fs.readFileSync(path.join(DIR, name), "utf8");

    it(`${name}: setting a property on every node keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      for (const node of buildNodeTree(blocks)) {
        setEntry(blocks[node.blockIndex], "mcp_probe", "1");
      }
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectNoUnexplainedLoss(original, out, []);
      // Every node gained exactly one line, and nothing else changed.
      const { added } = lineDelta(original, out);
      expect(added.filter((l) => l.trim() !== "").every((l) => l.includes("mcp_probe"))).toBe(true);
    });

    it(`${name}: renaming every node keeps output stable and loses nothing`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      for (const node of tree) {
        if (node.parent === null) continue; // root rename is covered separately
        // Renaming an ancestor earlier in this same loop shifts every descendant's path
        // (renameNode rewrites their `parent` attrs), so `node.path` captured from the
        // pre-mutation `tree` above can already be stale by the time we get here — e.g.
        // renaming "Margin" to "Margin_r" invalidates the original path "Margin/Label".
        // Re-resolve the node by its blockIndex (stable across renames) to get its
        // *current* path immediately before mutating it. This is a correction to the
        // gate's selection of what to rename, not a weakening of any assertion below.
        const current = buildNodeTree(blocks).find((n) => n.blockIndex === node.blockIndex);
        if (!current) continue;
        renameNode(blocks, current.path, `${current.name}_r`);
      }
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      // A renamed node's own heading and any line naming its path legitimately change.
      expectNoUnexplainedLoss(original, out, [/^\[node /, /^\[connection /, /^\[editable /, /NodePath\(/]);
      expect(() => buildNodeTree(parseSceneFile(out))).not.toThrow();
    });

    it(`${name}: adding a node keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      if (tree.length === 0) return;
      insertNodeBlock(blocks, makeNodeBlock({ name: "McpProbe", type: "Node", parent: "." }));
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectNoUnexplainedLoss(original, out, []);
      expect(buildNodeTree(parseSceneFile(out)).some((n) => n.name === "McpProbe")).toBe(true);
    });

    it(`${name}: deleting a leaf keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      const leaf = [...tree].reverse().find((n) => n.parent !== null);
      if (!leaf) return;
      removeNodeAndDescendants(blocks, leaf.path);
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expect(buildNodeTree(parseSceneFile(out)).some((n) => n.path === leaf.path)).toBe(false);
    });

    it(`${name}: reparenting a leaf to the root keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      const leaf = [...tree].reverse().find((n) => n.parent !== null && n.parent !== ".");
      if (!leaf) return;
      reparentNode(blocks, leaf.path, ".");
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectNoUnexplainedLoss(original, out, [/^\[node /, /^\[connection /, /^\[editable /, /NodePath\(/]);
      expect(() => buildNodeTree(parseSceneFile(out))).not.toThrow();
    });
  }
});
