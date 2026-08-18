import { quote, setEntry, getAttr, setAttr, entriesOf, makeBlock, appendBlankLine, type SceneBlock } from "./model.js";
import { buildNodeTree, descendantsOf, findNode, childrenOf, joinNodePath } from "./tree.js";
import { GodotMcpError } from "../core/errors.js";

export function makeNodeBlock(args: {
  name: string;
  type?: string;
  parent: string;
  properties?: Record<string, string>;
}): SceneBlock {
  const attrs: Record<string, string> = { name: quote(args.name) };
  if (args.type) attrs.type = quote(args.type);
  attrs.parent = quote(args.parent);

  const block = makeBlock({ type: "node", attrs });
  // setEntry builds a well-formed entry item and picks the right separator.
  for (const [key, value] of Object.entries(args.properties ?? {})) setEntry(block, key, value);
  appendBlankLine(block);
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
  if (previous) appendBlankLine(previous);

  blocks.splice(at, 0, block);
}

export interface RemoveNodeResult {
  /** Count of node blocks removed: the target plus every descendant. */
  blocksRemoved: number;
  /** Count of [connection] blocks removed because their `from` or `to` named the deleted
   * subtree — matching what Godot's own editor does when a node is deleted. */
  connectionsRemoved: number;
  /** NodePath("…") values (in blocks that survive) that named the deleted subtree. These are
   * left untouched — blanking a property is a data decision this function has no basis to
   * make — and reported instead so the caller can act on them. */
  danglingNodePaths: string[];
}

export function removeNodeAndDescendants(blocks: SceneBlock[], nodePath: string): RemoveNodeResult {
  const tree = buildNodeTree(blocks);
  const target = findNode(tree, nodePath);
  if (!target) return { blocksRemoved: 0, connectionsRemoved: 0, danglingNodePaths: [] };

  const doomed = new Set([target.blockIndex, ...descendantsOf(tree, nodePath).map((n) => n.blockIndex)]);
  const blocksRemoved = doomed.size;

  let connectionsRemoved = 0;
  blocks.forEach((block, i) => {
    if (doomed.has(i) || block.type !== "connection") return;
    const from = getAttr(block, "from");
    const to = getAttr(block, "to");
    if ((from !== null && matchesPath(from, nodePath)) || (to !== null && matchesPath(to, nodePath))) {
      doomed.add(i);
      connectionsRemoved++;
    }
  });

  const danglingNodePaths = new Set<string>();
  blocks.forEach((block, i) => {
    if (doomed.has(i)) return;
    for (const entry of entriesOf(block)) {
      for (const m of entry.value.matchAll(NODE_PATH)) {
        if (matchesPath(m[1], nodePath)) danglingNodePaths.add(m[1]);
      }
    }
  });

  for (const i of [...doomed].sort((a, b) => b - a)) blocks.splice(i, 1);
  return { blocksRemoved, connectionsRemoved, danglingNodePaths: [...danglingNodePaths] };
}

/**
 * True when `candidate` is `base` itself, lives beneath it (`/` boundary), or names a
 * subresource/property on it (`:` boundary, e.g. `NodePath("Walls/Brick:position")`).
 * Only `/` and `:` count as boundaries — a bare shared prefix like `Wall` vs. `Walls` does not
 * match, since neither `"Walls".startsWith("Wall/")` nor `"Walls".startsWith("Wall:")` holds.
 *
 * Deliberately out of scope: absolute NodePaths such as `NodePath("/root/Main/Walls")`. Those
 * address the live scene tree at runtime relative to wherever the scene is instantiated, not a
 * path within this file, so rewriting them statically here could be actively wrong.
 */
function matchesPath(candidate: string, base: string): boolean {
  return candidate === base || candidate.startsWith(`${base}/`) || candidate.startsWith(`${base}:`);
}

function replacePrefix(candidate: string, oldPath: string, newPath: string): string {
  return candidate === oldPath ? newPath : `${newPath}${candidate.slice(oldPath.length)}`;
}

const NODE_PATH = /NodePath\("([^"]*)"\)/g;

export function rewriteNodeReferences(
  blocks: SceneBlock[],
  oldPath: string,
  newPath: string
): number {
  if (oldPath === newPath) return 0;
  let changed = 0;

  for (const block of blocks) {
    if (block.type === "node") {
      const parent = getAttr(block, "parent");
      if (parent !== null && matchesPath(parent, oldPath)) {
        setAttr(block, "parent", replacePrefix(parent, oldPath, newPath));
        changed++;
      }
    }

    if (block.type === "connection") {
      for (const key of ["from", "to"] as const) {
        const value = getAttr(block, key);
        if (value !== null && matchesPath(value, oldPath)) {
          setAttr(block, key, replacePrefix(value, oldPath, newPath));
          changed++;
        }
      }
    }

    for (const entry of entriesOf(block)) {
      entry.value = entry.value.replace(NODE_PATH, (whole, inner: string) => {
        if (!matchesPath(inner, oldPath)) return whole;
        changed++;
        return `NodePath("${replacePrefix(inner, oldPath, newPath)}")`;
      });
    }
  }

  return changed;
}

export function renameNode(blocks: SceneBlock[], nodePath: string, newName: string): string {
  const tree = buildNodeTree(blocks);
  const target = findNode(tree, nodePath);
  if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${nodePath}".`);

  const parent = target.parent;
  const newPath = parent === null ? "." : joinNodePath(parent, newName);

  if (parent !== null) {
    const clash = childrenOf(tree, parent).find(
      (n) => n.name === newName && n.path !== target.path
    );
    if (clash) {
      // ALREADY_EXISTS, not NODE_NOT_FOUND: a DIFFERENT node holds the name. Reporting the
      // node as missing would tell an agent to create it, the opposite of what is needed.
      throw new GodotMcpError("ALREADY_EXISTS", `"${parent}" already has a child named "${newName}".`);
    }
    rewriteNodeReferences(blocks, nodePath, newPath);
  }

  setAttr(blocks[target.blockIndex], "name", newName);
  return newPath;
}

export function reparentNode(blocks: SceneBlock[], nodePath: string, newParentPath: string): string {
  const tree = buildNodeTree(blocks);

  const target = findNode(tree, nodePath);
  if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${nodePath}".`);
  if (target.parent === null) {
    throw new GodotMcpError("NODE_NOT_FOUND", "Cannot reparent the scene root; it has no parent.");
  }

  const destination = findNode(tree, newParentPath);
  if (!destination) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${newParentPath}".`);

  if (matchesPath(newParentPath, nodePath)) {
    throw new GodotMcpError(
      "NODE_NOT_FOUND",
      `Cannot move "${nodePath}" into itself or one of its own descendants.`
    );
  }

  if (childrenOf(tree, newParentPath).some((n) => n.name === target.name)) {
    throw new GodotMcpError(
      "ALREADY_EXISTS",
      `"${newParentPath}" already has a child named "${target.name}".`
    );
  }

  const newPath = joinNodePath(newParentPath, target.name);

  // Lift the subtree out, preserving document order within it.
  const subtreeIndices = [target.blockIndex, ...descendantsOf(tree, nodePath).map((n) => n.blockIndex)].sort(
    (a, b) => a - b
  );
  const subtree = subtreeIndices.map((i) => blocks[i]);
  for (const i of [...subtreeIndices].reverse()) blocks.splice(i, 1);

  // Descendant parent attrs and every outside reference move with it.
  rewriteNodeReferences(subtree, nodePath, newPath);
  rewriteNodeReferences(blocks, nodePath, newPath);
  setAttr(subtree[0], "parent", newParentPath);

  // Re-insert after the destination's own subtree so parents precede children.
  const after = buildNodeTree(blocks);
  const destinationNow = findNode(after, newParentPath)!;
  const destinationSubtree = [
    destinationNow.blockIndex,
    ...descendantsOf(after, newParentPath).map((n) => n.blockIndex),
  ];
  const insertAt = Math.max(...destinationSubtree) + 1;

  const previous = blocks[insertAt - 1];
  if (previous) appendBlankLine(previous);
  blocks.splice(insertAt, 0, ...subtree);

  return newPath;
}
