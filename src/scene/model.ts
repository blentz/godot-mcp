export interface SceneEntry {
  key: string;
  /** Raw source text of the value, exactly as written. May span multiple lines. */
  value: string;
}

export interface SceneBlock {
  /** Original heading line, verbatim. null for the preamble and for blocks whose attrs were edited. */
  raw: string | null;
  /** Section type: "gd_scene", "ext_resource", "node", "sub_resource", "connection", … null for preamble. */
  type: string | null;
  /** Heading attributes. Values keep their raw source token, including any surrounding quotes. */
  attrs: Record<string, string>;
  entries: SceneEntry[];
  /** Lines belonging to this block that are neither heading nor entry (blank lines, comments). Verbatim. */
  trailing: string[];
}

const HEADING = /^\[([a-z_]+)(?:\s+(.*))?\]$/;
const KV = /^([A-Za-z_][A-Za-z0-9_/.:]*)\s=\s(.*)$/;
const ATTR = /([A-Za-z_][A-Za-z0-9_]*)=("(?:[^"\\]|\\.)*"|\S+)/g;

/** Net bracket depth of a line, ignoring brackets inside double-quoted strings. */
function bracketDelta(s: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const c of s) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (c === "\\") {
      escaped = true;
      continue;
    }
    if (c === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
  }
  return depth;
}

export function parseAttrs(source: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!source) return out;
  ATTR.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR.exec(source)) !== null) out[m[1]] = m[2];
  return out;
}

export function quote(v: string): string {
  return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

export function unquote(v: string | undefined): string | null {
  if (v === undefined) return null;
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return v;
}

export function parseSceneFile(text: string): SceneBlock[] {
  const blocks: SceneBlock[] = [];
  let current: SceneBlock = { raw: null, type: null, attrs: {}, entries: [], trailing: [] };
  let pending: SceneEntry | null = null;
  let depth = 0;

  for (const line of text.split("\n")) {
    if (pending !== null) {
      pending.value += "\n" + line;
      depth += bracketDelta(line);
      if (depth <= 0) {
        pending = null;
        depth = 0;
      }
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      // Omit an entirely empty preamble block (no headings seen yet, and the
      // block has accumulated no entries or trailing lines) so that a file
      // beginning directly with a heading yields that heading as blocks[0].
      // It contributes nothing to serialization either way, so dropping it
      // is round-trip-safe.
      if (blocks.length > 0 || current.entries.length > 0 || current.trailing.length > 0) {
        blocks.push(current);
      }
      current = { raw: line, type: heading[1], attrs: parseAttrs(heading[2]), entries: [], trailing: [] };
      continue;
    }

    const kv = KV.exec(line);
    if (kv) {
      const entry: SceneEntry = { key: kv[1], value: kv[2] };
      current.entries.push(entry);
      depth = bracketDelta(kv[2]);
      if (depth > 0) pending = entry;
      continue;
    }

    current.trailing.push(line);
  }

  blocks.push(current);
  return blocks;
}

function renderHeading(block: SceneBlock): string {
  if (block.raw !== null) return block.raw;
  const attrs = Object.entries(block.attrs)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  return attrs ? `[${block.type} ${attrs}]` : `[${block.type}]`;
}

export function serializeSceneFile(blocks: SceneBlock[]): string {
  const out: string[] = [];
  for (const block of blocks) {
    if (block.type !== null || block.raw !== null) out.push(renderHeading(block));
    for (const e of block.entries) out.push(`${e.key} = ${e.value}`);
    out.push(...block.trailing);
  }
  return out.join("\n");
}

export function getAttr(block: SceneBlock, name: string): string | null {
  return unquote(block.attrs[name]);
}

export function setAttr(block: SceneBlock, name: string, value: string): void {
  block.attrs[name] = quote(value);
  block.raw = null;
}

export function getEntry(block: SceneBlock, key: string): string | undefined {
  return block.entries.find((e) => e.key === key)?.value;
}

export function setEntry(block: SceneBlock, key: string, value: string): void {
  const existing = block.entries.find((e) => e.key === key);
  if (existing) existing.value = value;
  else block.entries.push({ key, value });
}

export function removeEntry(block: SceneBlock, key: string): void {
  const i = block.entries.findIndex((e) => e.key === key);
  if (i >= 0) block.entries.splice(i, 1);
}
