import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseSceneFile, serializeSceneFile, setEntry, entriesOf } from "../../src/scene/model.js";
import { buildNodeTree } from "../../src/scene/tree.js";
import { renameNode, reparentNode, makeNodeBlock, insertNodeBlock, removeNodeAndDescendants } from "../../src/scene/edit.js";

const DIR = path.join(import.meta.dirname, "../fixtures/scenes");
const sceneFiles = fs.readdirSync(DIR).filter((f) => f.endsWith(".tscn"));
// The corpus also holds fixtures in formats that share the .tscn grammar but are not scenes
// (no [node] blocks): project.godot.txt and tiles.tres. project.godot in particular is exactly
// the format whose separator and blank-line rules produced two of the three Phase 0+1 defects,
// so it belongs under this gate too — see the "non-.tscn corpus fixtures" describe block below.
const nonSceneFiles = fs.readdirSync(DIR).filter((f) => !f.endsWith(".tscn"));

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
 * Parser-independent (pure string operations on `output`; no call into `parseSceneFile`
 * anywhere in this function). Catches the Phase 0+1 defect the other checks in this file are
 * structurally blind to: an appended entry landing AFTER the blank line that separates its
 * block from the next one. That corruption changes neither the file's line multiset (nothing
 * vanished, a line just moved to the wrong side of the blank — `expectNoUnexplainedLoss` cannot
 * see this) nor its self-consistency (the corrupted layout still re-parses and re-serializes
 * identically to itself — `expectStableOutput` cannot see this either). Verified empirically:
 * see the report's "Fix round 3" section for the reintroduced-defect run this was built against.
 *
 * SCOPING NOTE, found while wiring this in, worth stating precisely because the literal rule
 * the check was specified against ("every heading must be preceded by a blank line") is FALSE
 * for real files in this corpus even with no mutation at all: Godot legitimately stacks
 * content-free `[ext_resource ]`/`[sub_resource ]` headings back-to-back with no blank line
 * between them — see the untouched originals of Floor.tscn, GasCan.tscn, and Player.tscn. I
 * checked this by running the literal rule against every fixture's ORIGINAL bytes before
 * wiring the check into any test; it reported 7 violations in Floor.tscn and 1 each in
 * GasCan.tscn and Player.tscn, none of which are defects. So this function checks a rule that
 * is narrower than "every heading needs a blank line before it" but exactly targets the defect
 * under test and has zero false positives anywhere in the corpus (verified the same way): no
 * ENTRY (`key=value`-shaped) line may be immediately followed by a heading with no blank line
 * between them. A heading following another heading with no body between them is untouched by
 * this rule, since that is legitimate Godot layout, not the defect this gate exists to catch.
 *
 * `expectedGaps`, a second and much narrower exception: pass the exact raw text of a heading
 * that is KNOWN and ALREADY ACCEPTED to directly follow an entry with no blank line, so a
 * violation there is not reported. There is exactly one real reason to use this, found while
 * wiring this check into the "setting a property on every node" test below: `setEntry`
 * deliberately does NOT scan back over trailing blank lines when the block it is appending to
 * had ZERO entries before the call (see the comment on `setEntry` in model.ts, and the pinned
 * unit test `"leaves block.trailing untouched when the block has no entries yet"` in
 * model.test.ts, whose own expected output — `config/name="Pyro3"\n[display]` — is this exact
 * shape). That choice exists to keep a project.godot section's own heading-to-first-entry
 * blank line in place when the section's first key is added; it is a genuine, deliberate,
 * already-tested design trade-off from prior work, not an oversight this task should silently
 * "fix" by changing `setEntry`. It does mean that appending the FIRST-EVER entry to a `.tscn`
 * node that currently has zero properties can, if another node immediately follows it in the
 * file, land that entry touching the next heading with no blank line — which is real, and
 * which I would otherwise be reporting here as a defect, except a previous phase already
 * decided (and pinned with a test) that the alternative behavior is what's wanted for
 * project.godot. Rather than silently narrowing this whole check to dodge that one case, every
 * caller must name exactly which pre-mutation-entryless block's following heading it is
 * choosing to exempt, and why — see the property-set test below for the one place this is used.
 */
function expectBlockSeparationIntact(output: string, expectedGaps: string[] = []): void {
  const HEADING_LINE = /^\[[a-z_]+(?:\s.*)?\]$/;
  const ENTRY_LINE = /^[A-Za-z0-9_][A-Za-z0-9_/.:]*\s*=/;
  const lines = output.split("\n");
  const violations: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (HEADING_LINE.test(lines[i]) && ENTRY_LINE.test(lines[i - 1])) {
      if (expectedGaps.includes(lines[i])) continue;
      violations.push(`line ${i}: ${JSON.stringify(lines[i - 1])} directly precedes ${JSON.stringify(lines[i])}`);
    }
  }
  expect(violations).toEqual([]);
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
 *
 * LIMITATION (structural, shared with the unordered variant below): this function re-parses
 * both `before` and `after` with `parseSceneFile`/`parseAttrs`. If the PARSER ITSELF loses
 * information on read (e.g. its lossy fallback regex mis-tokenising a bracketed value), both
 * sides of this comparison lose the same information the same way and the check passes despite
 * real corruption — verified in Fix round 2 by reproducing the original historical bug (the
 * lossy `ATTR` regex restored inside `parseAttrs`, plus `setAttr` nulling `raw`): this check
 * stayed green while `expectHeadingsTextuallyPreserved` (parser-independent) caught it. That is
 * why the rename test below runs both checks rather than either alone.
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
 * already share an identical non-changeable-attribute signature before the mutation, a
 * corruption of one that happens to produce a value already present on the other would not be
 * caught.
 *
 * CORRECTED LIMITATION — a prior version of this comment claimed no corpus fixture hits this;
 * that claim was checked and found false. `changeableAttrs` includes `parent`, so for a plain
 * `[node ]` with no other heading attributes the signature reduces to just `type=...`, and
 * several fixtures have multiple sibling nodes that share a bare type with nothing else to
 * distinguish them: MainMenu.tscn has three `node|type="Button"` blocks (NewGame, Settings,
 * Quit), GameOver.tscn has two (Retry, Menu), and Settings.tscn has two `VBoxContainer` blocks
 * (VBox, Rebinds) and two `CheckButton` blocks (Fullscreen, Vsync) — all verified directly
 * against the fixture files, not assumed. So this check's blind spot is real and present in
 * this corpus today, not merely hypothetical: a corruption confined to one member of one of
 * those groups that happens to still read as a value already held by a sibling of the same
 * type would slip past this check. It is not the only check reparent's output goes through —
 * `expectStableOutput`, `expectNoUnexplainedLoss`, and the reparented node's own reachability
 * assertion (see the reparent test below) all still run — but this specific check's coverage on
 * such a fixture is weaker than it looks, which is why `expectHeadingAttrsPreserved` (exact
 * positional pairing, immune to this particular collision) is used instead everywhere a
 * mutation does not move blocks.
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
 *
 * No equivalent exists for reparent — block motion defeats this function's positional pairing,
 * and sorting lines to fake an "unordered textual" check back would be dishonest: an unordered
 * multiset of raw lines could match by accident far more easily than the already-approximate
 * multiset of parsed attribute signatures `expectHeadingAttrsPreservedUnordered` uses. So
 * reparent's fidelity check keeps the parser-blindness limitation documented above — a defect
 * in the parser itself, mirrored identically on both sides of a re-parse, would not be caught
 * there. Stated plainly rather than concealed with a check that looks stronger than it is.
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
      const tree = buildNodeTree(blocks);
      if (tree.length === 0) {
        // Explicit, named expectation rather than a silent skip: this branch means
        // parseSceneFile found no [node ] blocks at all. Not currently reachable for any
        // fixture in `sceneFiles` (every corpus scene has at least a root node) — kept as a
        // guarded, checkable statement of why zero mutations would be correct, not a bare
        // early return.
        expect(blocks.every((b) => b.type !== "node")).toBe(true);
        return;
      }
      // Capture, BEFORE mutating, the heading of whatever block immediately follows any node
      // that currently has zero entries. setEntry deliberately does not scan back over
      // trailing blanks for such a block (see the comment on expectBlockSeparationIntact
      // above), so appending its first-ever entry can legitimately leave it touching the next
      // heading with no blank line — a known, already-accepted design trade-off (pinned by a
      // model.test.ts unit test), not the append-after-separator defect this gate targets.
      const expectedGaps = tree
        .filter((node) => entriesOf(blocks[node.blockIndex]).length === 0)
        .map((node) => blocks[node.blockIndex + 1]?.raw)
        .filter((raw): raw is string => raw !== null && raw !== undefined);
      let applied = 0;
      for (const node of tree) {
        setEntry(blocks[node.blockIndex], "mcp_probe", "1");
        applied++;
      }
      expect(applied).toBeGreaterThan(0);
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectBlockSeparationIntact(out, expectedGaps);
      expectNoUnexplainedLoss(original, out, []);
      // Every node gained exactly one line, and nothing else changed.
      const { added } = lineDelta(original, out);
      expect(added.filter((l) => l.trim() !== "").every((l) => l.includes("mcp_probe"))).toBe(true);
    });

    it(`${name}: renaming every node keeps output stable and loses nothing`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      const renamedPaths: string[] = [];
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
        renamedPaths.push(renameNode(blocks, current.path, `${current.name}_r`));
      }
      if (renamedPaths.length === 0) {
        // Explicit, named expectation: the only fixture this hits is Flame.tscn, whose tree
        // is a single root node with no children — there is genuinely no non-root node to
        // rename. Checked directly rather than trusted by inference from the empty loop.
        expect(tree.every((n) => n.parent === null)).toBe(true);
      }
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectBlockSeparationIntact(out);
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
      const afterTree = buildNodeTree(parseSceneFile(out));
      // Semantic outcome, not merely "did not throw": buildNodeTree does not validate that a
      // node's declared parent actually exists (Phase 0+1 ruling), so an orphaned node would
      // still parse without throwing. Assert every renamed node is actually reachable at the
      // new path renameNode itself returned.
      for (const p of renamedPaths) {
        expect(afterTree.some((n) => n.path === p)).toBe(true);
      }
    });

    it(`${name}: adding a node keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      if (tree.length === 0) {
        // Explicit, named expectation — see the property-set test above for why this branch
        // is not currently reachable for any fixture in `sceneFiles`.
        expect(blocks.every((b) => b.type !== "node")).toBe(true);
        return;
      }
      insertNodeBlock(blocks, makeNodeBlock({ name: "McpProbe", type: "Node", parent: "." }));
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectBlockSeparationIntact(out);
      expectNoUnexplainedLoss(original, out, []);
      expect(buildNodeTree(parseSceneFile(out)).some((n) => n.name === "McpProbe")).toBe(true);
    });

    it(`${name}: deleting a leaf keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      const leaf = [...tree].reverse().find((n) => n.parent !== null);
      if (!leaf) {
        // Explicit, named expectation: only Flame.tscn hits this — a single root node with no
        // children, so there is genuinely no non-root node to delete.
        expect(tree.every((n) => n.parent === null)).toBe(true);
        return;
      }
      removeNodeAndDescendants(blocks, leaf.path);
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectBlockSeparationIntact(out);
      expect(buildNodeTree(parseSceneFile(out)).some((n) => n.path === leaf.path)).toBe(false);
    });

    it(`${name}: reparenting a leaf to the root keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      const tree = buildNodeTree(blocks);
      const leaf = [...tree].reverse().find((n) => n.parent !== null && n.parent !== ".");
      if (!leaf) {
        // Explicit, named expectation, not a silent skip: no node in this fixture is nested
        // two levels deep (a node whose PARENT is itself non-root) — every non-root node here
        // is a direct child of root, so there is genuinely nothing eligible to move. True for
        // Fireball.tscn, Flame.tscn, Floor.tscn, GasCan.tscn, and Player.tscn. Constructs.tscn
        // and Wiring.tscn — the two Task 1 fixtures carrying groups=/binds=/[editable]/
        // multi-line values, previously also skipped here — were each given a nested child
        // (Grid/Label; Can/Nozzle, a child of the node that owns the binds= connection)
        // specifically so this mutation reaches them. See the fixture diffs.
        expect(tree.every((n) => n.parent === null || n.parent === ".")).toBe(true);
        return;
      }
      const newPath = reparentNode(blocks, leaf.path, ".");
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectBlockSeparationIntact(out);
      expectNoUnexplainedLoss(original, out, [/^\[node /, /^\[connection /, /^\[editable /, /NodePath\(/]);
      // Reparent moves the leaf's block(s) elsewhere in the file, so positional pairing does
      // not apply — see the doc comment on expectHeadingAttrsPreservedUnordered, including its
      // corrected, checked account of exactly which fixtures hit that check's blind spot.
      expectHeadingAttrsPreservedUnordered(original, out, ["name", "parent", "from", "to", "path"]);
      const afterTree = buildNodeTree(parseSceneFile(out));
      // Semantic outcome, not merely "did not throw": buildNodeTree does not validate that a
      // node's declared parent actually exists (Phase 0+1 ruling), so an orphaned node would
      // still parse without throwing. Assert the reparented node is actually reachable at the
      // new path reparentNode itself returned.
      expect(afterTree.some((n) => n.path === newPath)).toBe(true);
    });
  }
});

/**
 * project.godot.txt and tiles.tres share the same key=value/heading grammar as the .tscn
 * fixtures above but are not scenes — neither has a single [node ] block, so buildNodeTree
 * returns an empty tree for both and none of the node-oriented mutations above (rename, add,
 * delete, reparent) has anything to act on. That is stated here as a checked fact, not a
 * silent omission: the corpus test below asserts it directly for both files.
 *
 * What IS meaningful for both — and, per the coordinator's review, was previously never
 * exercised at all for either — is the property-set/append mutation: `setEntry` on a block
 * that already has an entry is exactly the precondition under which the Phase 0+1 append-
 * after-separator defect fires, and project.godot.txt is explicitly the format that produced
 * two of the three Phase 0+1 defects. tiles.tres exercises the same append path on a .tres
 * resource file's [sub_resource ]/[resource] blocks.
 */
describe("mutate gate: non-.tscn corpus fixtures", () => {
  it("covers project.godot.txt and tiles.tres", () => {
    expect(nonSceneFiles.sort()).toEqual(["project.godot.txt", "tiles.tres"]);
  });

  for (const name of nonSceneFiles) {
    const original = fs.readFileSync(path.join(DIR, name), "utf8");

    it(`${name}: has no [node ] blocks, so node-oriented mutations do not apply`, () => {
      expect(buildNodeTree(parseSceneFile(original))).toEqual([]);
    });

    it(`${name}: appending a property to every block that already has one keeps output stable`, () => {
      const blocks = parseSceneFile(original);
      // Mirrors the precondition under which the Phase 0+1 append-after-separator defect
      // fires: setEntry's insertion scan-back only runs when the block already has at least
      // one entry (see the comment on setEntry in model.ts) — a block with zero entries has
      // nothing to append after in the first place.
      const eligible = blocks.filter((b) => entriesOf(b).length > 0);
      let applied = 0;
      for (const block of eligible) {
        setEntry(block, "mcp_probe", "1");
        applied++;
      }
      // Explicit, named expectation instead of trusting the loop count by inference: both
      // project.godot.txt and tiles.tres have at least one block with an existing entry
      // (project.godot's preamble alone has config_version=5; tiles.tres's [sub_resource ]
      // has texture=... and four tile entries), so this must be nonzero for both files in
      // this corpus.
      expect(applied).toBeGreaterThan(0);
      const out = serializeSceneFile(blocks);
      expectStableOutput(out);
      expectBlockSeparationIntact(out);
      expectNoUnexplainedLoss(original, out, []);
      const { added } = lineDelta(original, out);
      expect(added.filter((l) => l.trim() !== "").every((l) => l.includes("mcp_probe"))).toBe(true);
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
