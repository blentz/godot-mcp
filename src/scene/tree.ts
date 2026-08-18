import { getAttr, getEntry, type SceneBlock } from "./model.js";

export interface SceneNode {
  name: string;
  /** Declared type, or null when the node is an instance of another scene. */
  type: string | null;
  /** res:// path of the instanced scene, or null for a plain node. */
  instancePath: string | null;
  /** Raw parent attribute: null for the root, "." for a direct child of the root. */
  parent: string | null;
  /** Addressable path: "." for the root, otherwise "Parent/Child". */
  path: string;
  blockIndex: number;
}

export function joinNodePath(parent: string, name: string): string {
  return parent === "." ? name : `${parent}/${name}`;
}

export function resolveExtResource(blocks: SceneBlock[], id: string): string | null {
  for (const b of blocks) {
    if (b.type === "ext_resource" && getAttr(b, "id") === id) return getAttr(b, "path");
  }
  return null;
}

const INSTANCE = /ExtResource\("([^"]+)"\)/;

export function buildNodeTree(blocks: SceneBlock[]): SceneNode[] {
  const nodes: SceneNode[] = [];

  blocks.forEach((block, blockIndex) => {
    if (block.type !== "node") return;
    const name = getAttr(block, "name");
    if (name === null) return;

    const parent = getAttr(block, "parent");
    const path = parent === null ? "." : joinNodePath(parent, name);

    const instanceEntry = getEntry(block, "instance") ?? getAttr(block, "instance") ?? "";
    const idMatch = INSTANCE.exec(instanceEntry);
    const instancePath = idMatch ? resolveExtResource(blocks, idMatch[1]) : null;

    nodes.push({ name, type: getAttr(block, "type"), instancePath, parent, path, blockIndex });
  });

  return nodes;
}

export function findNode(nodes: SceneNode[], path: string): SceneNode | undefined {
  return nodes.find((n) => n.path === path);
}

export function childrenOf(nodes: SceneNode[], path: string): SceneNode[] {
  return nodes.filter((n) => n.parent === path);
}

export function descendantsOf(nodes: SceneNode[], path: string): SceneNode[] {
  const prefix = path === "." ? "" : `${path}/`;
  return nodes.filter((n) => n.path !== path && n.path !== "." && n.path.startsWith(prefix));
}
