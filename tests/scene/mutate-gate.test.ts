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

/**
 * Every attribute present in a heading before a mutation must still be present after it, with
 * a byte-identical value — except attributes the mutation is expected to change. A heading that
 * loses or truncates an attribute is corruption, even when the result still round-trips: a
 * mangled heading is still a heading line the parser echoes verbatim, so `expectStableOutput`
 * cannot see this, and `expectNoUnexplainedLoss` cannot either once `/^\[node /` etc. are
 * allowed to vanish wholesale to accommodate a legitimately renamed heading. This is what
 * actually distinguishes a correctly-renamed heading from a corrupted one: it re-parses both
 * texts (so the check tracks whatever the parser actually understands, not a regex over the
 * line) and compares `attrs` key-by-key.
 *
 * Pairing is POSITIONAL — block i of `before` against block i of `after` — which is only valid
 * for mutations that do not add, remove, or reorder blocks. Rename qualifies: `renameNode` only
 * calls `setAttr` on existing blocks. Reparent does NOT (it splices a subtree to a new position
 * in the file), so the reparent test uses `expectHeadingAttrsPreservedUnordered` instead.
 */
function expectHeadingAttrsPreserved(before: string, after: string, changeableAttrs: string[]): void {
  const beforeBlocks = parseSceneFile(before);
  const afterBlocks = parseSceneFile(after);
  expect(afterBlocks.length).toBe(beforeBlocks.length);
  for (let i = 0; i < beforeBlocks.length; i++) {
    const b = beforeBlocks[i];
    const a = afterBlocks[i];
    expect(a.type).toBe(b.type);
    const beforeKeys = Object.keys(b.attrs).sort();
    const afterKeys = Object.keys(a.attrs).sort();
    expect(afterKeys).toEqual(beforeKeys);
    for (const key of beforeKeys) {
      if (changeableAttrs.includes(key)) continue;
      expect(a.attrs[key]).toBe(b.attrs[key]);
    }
  }
}

/**
 * Same property as `expectHeadingAttrsPreserved`, for mutations (reparent) that move a block's
 * position in the file so positional pairing does not apply.
 *
 * Pairing strategy: for each block, build a signature from its `type` plus its sorted
 * non-changeable `key=value` attribute pairs, and assert the before/after MULTISET of
 * signatures (grouping identical signatures, counting duplicates) is identical. This is
 * strictly weaker than pairing by a stable per-node identity: if two blocks of the same type
 * already share an identical non-changeable-attribute signature before the mutation (e.g. two
 * bare `[node name="X" type="Node2D" parent="."]` headings with no other attributes), a
 * corruption of one that happens to produce a value already present on the other would not be
 * caught. None of the corpus fixtures have two blocks of the same type with an identical
 * non-changeable attribute set, so this check is exact in practice against this corpus, but the
 * limitation is real and is why `expectHeadingAttrsPreserved` (exact positional pairing) is
 * used instead everywhere a mutation does not move blocks.
 */
function expectHeadingAttrsPreservedUnordered(
  before: string,
  after: string,
  changeableAttrs: string[]
): void {
  const signatures = (text: string): string[] => {
    const sigs: string[] = [];
    for (const b of parseSceneFile(text)) {
      if (b.type === null) continue;
      const keys = Object.keys(b.attrs)
        .filter((k) => !changeableAttrs.includes(k))
        .sort();
      sigs.push(`${b.type}|${keys.map((k) => `${k}=${b.attrs[k]}`).join("&")}`);
    }
    return sigs.sort();
  };
  expect(signatures(after)).toEqual(signatures(before));
}

/**
 * Parser-independent. Compares heading lines as raw text, using string operations only — no
 * call into `parseSceneFile`/`parseAttrs` anywhere in this function — so it still sees a
 * defect that causes the PARSER ITSELF to lose information. `expectHeadingAttrsPreserved`
 * cannot: it re-parses both `before` and `after` with the same `parseSceneFile`, so if the
 * parser mis-tokenises a value (e.g. its lossy fallback regex on a bracketed/quoted attribute),
 * BOTH sides of that comparison lose the same information the same way and the check passes.
 * Verified empirically — see the report's "Fix round 2" section: reproducing the original
 * historical bug (restore the lossy `ATTR` regex inside `parseAttrs`, and make `setAttr` null
 * `raw`) makes this check fail while `expectHeadingAttrsPreserved` stays green.
 *
 * Heading lines (matching `/^\[/`) are taken from each text in document order and paired
 * positionally: rename does not add, remove, or move blocks, so index i before and after
 * name the same block. For each pair, every `key="value"` token whose key is in `changeable`
 * is blanked out via a plain regex replace on BOTH lines, then the redacted lines are asserted
 * byte-identical. Any surviving difference is an attribute the rename had no business
 * touching — dropped, truncated, or reformatted, whatever the parser made of it.
 */
function expectHeadingsTextuallyPreserved(before: string, after: string, changeable: string[]): void {
  const headingsOf = (text: string): string[] => text.split("\n").filter((l) => l.startsWith("["));
  const beforeHeadings = headingsOf(before);
  const afterHeadings = headingsOf(after);
  expect(afterHeadings.length).toBe(beforeHeadings.length);

  const redact = (line: string): string => {
    let out = line;
    for (const key of changeable) {
      // Matches `key="..."` with the same escaped-quote handling `quote()`/`unquote()` in
      // model.ts use, so a legitimately re-quoted value of any content redacts cleanly.
      out = out.replace(new RegExp(`\\b${key}="(?:[^"\\\\]|\\\\.)*"`, "g"), `${key}=<redacted>`);
    }
    return out;
  };

  for (let i = 0; i < beforeHeadings.length; i++) {
    expect(redact(afterHeadings[i])).toBe(redact(beforeHeadings[i]));
  }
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
      // The line-level check above permits whole `[node `/`[connection `/`[editable ` headings
      // to vanish to accommodate a legitimate rename — which also hides a corrupted heading
      // behind the same allowance. This is the check that actually distinguishes the two: every
      // attribute other than name/parent/from/to/path must survive byte-identical.
      expectHeadingAttrsPreserved(original, out, ["name", "parent", "from", "to", "path"]);
      // Parser-independent counterpart to the check above: compares heading lines as raw
      // text, so a defect in the parser's own tokenisation (which expectHeadingAttrsPreserved
      // cannot see, since it re-parses both sides with that same parser) still gets caught.
      expectHeadingsTextuallyPreserved(original, out, ["name", "parent", "from", "to", "path"]);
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
      // Reparent moves the leaf's block(s) elsewhere in the file, so positional pairing does
      // not apply — see the doc comment on expectHeadingAttrsPreservedUnordered. No textual,
      // parser-independent counterpart exists for reparent: block motion defeats positional
      // line pairing, and sorting lines to fake one back would be dishonest — an unordered
      // multiset of *lines* could match by accident far more easily than a multiset of
      // *parsed attribute signatures* does. So this check keeps the parser-blindness
      // limitation documented on expectHeadingAttrsPreservedUnordered: a defect in the parser
      // itself, mirrored identically on both sides of the re-parse, would not be caught here.
      expectHeadingAttrsPreservedUnordered(original, out, ["name", "parent", "from", "to", "path"]);
      expect(() => buildNodeTree(parseSceneFile(out))).not.toThrow();
    });
  }
});

/**
 * Direct regression test for the Phase 0+1 Critical: `setAttr` used to regenerate a block's
 * whole heading from the parsed `attrs` map instead of splicing into the verbatim source line,
 * which truncated `groups=["ui", "hud"]` to `groups=["ui",` and silently deleted a connection's
 * `binds` entirely. Pins the exact historical failure with literal expected strings, independent
 * of the corpus and of the generic `expectHeadingAttrsPreserved` property above.
 */
describe("mutate gate: regression — rename must not touch unrelated heading attributes", () => {
  it("preserves groups= and binds= verbatim when renaming the node that owns them", () => {
    const original = [
      '[gd_scene load_steps=1 format=3]',
      "",
      '[node name="Root" type="Node2D"]',
      "",
      '[node name="Btn" type="Button" parent="." groups=["ui", "hud"]]',
      "",
      '[connection signal="pressed" from="Btn" to="." method="_on_p" binds= [1, "two"]]',
      "",
    ].join("\n");

    const blocks = parseSceneFile(original);
    renameNode(blocks, "Btn", "Button2");
    const out = serializeSceneFile(blocks);

    expectStableOutput(out);

    const expected = [
      '[gd_scene load_steps=1 format=3]',
      "",
      '[node name="Root" type="Node2D"]',
      "",
      '[node name="Button2" type="Button" parent="." groups=["ui", "hud"]]',
      "",
      '[connection signal="pressed" from="Button2" to="." method="_on_p" binds= [1, "two"]]',
      "",
    ].join("\n");

    expect(out).toBe(expected);
  });
});
