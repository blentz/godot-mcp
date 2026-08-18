import { quote, setEntry, ensureTrailingBlankLine, type SceneBlock } from "./model.js";
import { buildNodeTree, descendantsOf, findNode } from "./tree.js";

export function makeNodeBlock(args: {
  name: string;
  type?: string;
  parent: string;
  properties?: Record<string, string>;
}): SceneBlock {
  const attrs: Record<string, string> = { name: quote(args.name) };
  if (args.type) attrs.type = quote(args.type);
  attrs.parent = quote(args.parent);

  const block: SceneBlock = { raw: null, type: "node", attrs, entries: [], trailing: [] };
  // setEntry builds a well-formed SceneEntry and picks the right separator.
  for (const [key, value] of Object.entries(args.properties ?? {})) setEntry(block, key, value);
  ensureTrailingBlankLine(block);
  return block;
}

export function insertNodeBlock(blocks: SceneBlock[], block: SceneBlock): void {
  let lastNode = -1;
  let firstConnection = -1;
  blocks.forEach((b, i) => {
    if (b.type === "node") lastNode = i;
    if (b.type === "connection" && firstConnection === -1) firstConnection = i;
  });

  const at = firstConnection !== -1 ? firstConnection : lastNode !== -1 ? lastNode + 1 : blocks.length;

  const previous = blocks[at - 1];
  if (previous) ensureTrailingBlankLine(previous);

  blocks.splice(at, 0, block);
}

export function removeNodeAndDescendants(blocks: SceneBlock[], nodePath: string): number {
  const tree = buildNodeTree(blocks);
  const target = findNode(tree, nodePath);
  if (!target) return 0;

  const doomed = new Set([target.blockIndex, ...descendantsOf(tree, nodePath).map((n) => n.blockIndex)]);
  for (const i of [...doomed].sort((a, b) => b - a)) blocks.splice(i, 1);
  return doomed.size;
}
