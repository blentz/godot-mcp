import { getAttr, quote, setAttrToken, makeBlock, appendBlankLine, type SceneBlock } from "./model.js";

function baseSlug(resPath: string): string {
  const file = resPath.split("/").pop() ?? resPath;
  const stem = file.replace(/\.[^.]+$/, "");
  const slug = stem.toLowerCase().replace(/[^a-z0-9]/g, "");
  return slug.length > 0 ? slug.slice(0, 12) : "res";
}

export function makeExtResourceId(blocks: SceneBlock[], resPath: string): string {
  const taken = new Set(
    blocks.filter((b) => b.type === "ext_resource").map((b) => getAttr(b, "id") ?? "")
  );
  const slug = baseSlug(resPath);
  for (let n = 1; ; n++) {
    const candidate = `${n}_${slug}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function ensureExtResource(
  blocks: SceneBlock[],
  args: { type: string; path: string; uid?: string | null }
): string {
  const existing = blocks.find((b) => b.type === "ext_resource" && getAttr(b, "path") === args.path);
  if (existing) return getAttr(existing, "id") ?? "";

  const id = makeExtResourceId(blocks, args.path);
  const attrs: Record<string, string> = { type: quote(args.type), path: quote(args.path) };
  if (args.uid) attrs.uid = quote(args.uid);
  attrs.id = quote(id);

  const block: SceneBlock = makeBlock({ type: "ext_resource", attrs });
  appendBlankLine(block);

  let at = blocks.length;
  let lastExt = -1;
  blocks.forEach((b, i) => {
    if (b.type === "ext_resource") lastExt = i;
  });
  if (lastExt !== -1) at = lastExt + 1;
  else {
    const firstNode = blocks.findIndex((b) => b.type === "node" || b.type === "sub_resource");
    if (firstNode !== -1) at = firstNode;
  }
  blocks.splice(at, 0, block);

  const header = blocks.find((b) => b.type === "gd_scene" || b.type === "gd_resource");
  if (header) {
    const current = Number(getAttr(header, "load_steps") ?? "1");
    // setAttrToken, not a bare attrs write plus `raw = null`: the header must keep its verbatim
    // line so its uid and any attribute this parser cannot read survive the edit.
    setAttrToken(header, "load_steps", String(Number.isFinite(current) ? current + 1 : 2));
  }

  return id;
}
