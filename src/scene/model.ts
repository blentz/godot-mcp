export interface SceneEntry {
  key: string;
  /** The literal separator between key and value, e.g. " = " or "=". Preserved for byte-exactness. */
  sep: string;
  /** Raw source text of the value, exactly as written. May span multiple lines. */
  value: string;
  /** Non-entry lines (blank lines, comments) immediately following this entry, verbatim. */
  after: string[];
}

export interface SceneBlock {
  /** Original heading line, verbatim. null for the preamble and for blocks whose attrs were edited. */
  raw: string | null;
  /** Section type: "gd_scene", "ext_resource", "node", "sub_resource", "connection", … null for preamble. */
  type: string | null;
  /** Heading attributes. Values keep their raw source token, including any surrounding quotes. */
  attrs: Record<string, string>;
  entries: SceneEntry[];
  /**
   * Non-entry lines (blank lines, comments), verbatim. Holds the lines between the heading
   * and the first entry; if the block has no entries at all, it holds every non-entry line
   * in the block. Lines that follow a later entry live on that entry's `after` array instead
   * — see `blockTail` for the array that currently represents "the end of this block".
   */
  trailing: string[];
  /**
   * Line ending detected when this block was parsed ("\n" or "\r\n"). Set by parseSceneFile
   * on every block it produces, so it survives even if a caller keeps only some blocks.
   * Absent on blocks built from scratch (a later task constructing a SceneBlock by hand);
   * serializeSceneFile treats a missing value as "\n".
   */
  lineEnding?: "\n" | "\r\n";
}

const HEADING = /^\[([a-z_]+)(?:\s+(.*))?\]$/;
// Separator is captured verbatim (group 2) so any amount of surrounding whitespace —
// including none, as Godot writes project.godot ("config_version=5") — round-trips exactly.
const KV = /^([A-Za-z_][A-Za-z0-9_/.:]*)(\s*=\s*)(.*)$/;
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

/**
 * Determine the file's line ending and split it into content lines with that ending
 * stripped. A file round-trips exactly under three regimes:
 *  - every line terminator is "\n"                    -> ending "\n", lines untouched
 *  - every line terminator is "\r\n"                   -> ending "\r\n", trailing \r stripped
 *  - anything else (mixed, or stray \r not before \n)  -> treated as "\n"; any stray \r stays
 *    embedded in line content verbatim (bytes still round-trip; structure may degrade for
 *    just those lines, per the accepted scope for mixed files).
 */
function analyzeLineEndings(text: string): { ending: "\n" | "\r\n"; lines: string[] } {
  if (!text.includes("\n")) return { ending: "\n", lines: text.split("\n") };
  const hasLoneLF = /(^|[^\r])\n/.test(text);
  if (hasLoneLF) return { ending: "\n", lines: text.split("\n") };
  const rawLines = text.split("\n");
  const lines = rawLines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  return { ending: "\r\n", lines };
}

export function parseSceneFile(text: string): SceneBlock[] {
  const { ending, lines } = analyzeLineEndings(text);
  const blocks: SceneBlock[] = [];
  let current: SceneBlock = { raw: null, type: null, attrs: {}, entries: [], trailing: [], lineEnding: ending };
  let pending: SceneEntry | null = null;
  let depth = 0;

  const pushNonEntryLine = (line: string) => {
    if (current.entries.length > 0) current.entries[current.entries.length - 1].after.push(line);
    else current.trailing.push(line);
  };

  for (const line of lines) {
    if (pending !== null) {
      pending.value += ending + line;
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
      current = { raw: line, type: heading[1], attrs: parseAttrs(heading[2]), entries: [], trailing: [], lineEnding: ending };
      continue;
    }

    const kv = KV.exec(line);
    if (kv) {
      const entry: SceneEntry = { key: kv[1], sep: kv[2], value: kv[3], after: [] };
      current.entries.push(entry);
      depth = bracketDelta(kv[3]);
      if (depth > 0) pending = entry;
      continue;
    }

    pushNonEntryLine(line);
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
  const ending = blocks.find((b) => b.lineEnding)?.lineEnding ?? "\n";
  const out: string[] = [];
  for (const block of blocks) {
    if (block.type !== null || block.raw !== null) out.push(renderHeading(block));
    out.push(...block.trailing);
    for (const e of block.entries) {
      out.push(`${e.key}${e.sep}${e.value}`);
      out.push(...e.after);
    }
  }
  return out.join(ending);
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

/**
 * Update an existing entry's value in place (its separator is left untouched regardless of
 * `sep`), or append a new one. A new entry's separator is `sep` if given, otherwise the first
 * existing entry's separator (so a project.godot-style block stays "=" and a .tscn-style block
 * stays " = "), otherwise " = ".
 */
export function setEntry(block: SceneBlock, key: string, value: string, sep?: string): void {
  const existing = block.entries.find((e) => e.key === key);
  if (existing) {
    existing.value = value;
    return;
  }
  const chosenSep = sep ?? block.entries[0]?.sep ?? " = ";

  // If the block already has entries, the last entry's `after` may end with whitespace-only
  // lines that separate this block from the next one in the file. If we simply pushed the new
  // entry, it would land after that separator instead of before it, eroding the file's layout
  // on every append. Pull any trailing whitespace-only lines off the last entry's `after`
  // first, append the new entry, then move those lines onto the new entry's `after` so they
  // stay at the very end of the block. Comment lines are left in place — they plausibly
  // describe the entry they currently follow, so relocating them would be wrong.
  //
  // When the block has NO entries yet, `block.trailing` is left completely untouched: those
  // lines sit between the heading and the first entry, not between this block and the next.
  // In project.godot, for example, Godot writes a blank line between a section heading and
  // its first key — that blank belongs to the section's own layout, not to a separator, so it
  // must stay right where it is once the first entry is appended.
  const movedTrailer: string[] = [];
  if (block.entries.length > 0) {
    const tail = blockTail(block);
    while (tail.length > 0 && /^\s*$/.test(tail[tail.length - 1])) {
      movedTrailer.unshift(tail.pop()!);
    }
  }

  const newEntry: SceneEntry = { key, sep: chosenSep, value, after: movedTrailer };
  block.entries.push(newEntry);
}

export function removeEntry(block: SceneBlock, key: string): void {
  const i = block.entries.findIndex((e) => e.key === key);
  if (i < 0) return;
  const [removed] = block.entries.splice(i, 1);
  // Reattach the removed entry's trailing lines so no verbatim content is dropped: they move
  // to what is now the new tail of the block (the preceding entry's `after`, or `trailing` if
  // the removed entry was first).
  const target = i > 0 ? block.entries[i - 1].after : block.trailing;
  target.push(...removed.after);
}

/** The array a line appended at the very end of this block belongs to. */
export function blockTail(block: SceneBlock): string[] {
  return block.entries.length > 0 ? block.entries[block.entries.length - 1].after : block.trailing;
}

/** Append a blank line at the end of the block if it does not already end with one. */
export function ensureTrailingBlankLine(block: SceneBlock): void {
  const tail = blockTail(block);
  if (tail.length === 0 || tail[tail.length - 1] !== "") tail.push("");
}
