import { GodotMcpError } from "../core/errors.js";

/**
 * One line of a block's body, in document order. An `entry` is a parsed `key = value` line
 * (whose value may span multiple source lines); a `raw` line is anything else — a blank line
 * or a comment — kept verbatim. There is deliberately no separate "trailing lines" concept:
 * a block's body is just `items` read top to bottom, which is what serialization walks.
 */
export type SceneItem =
  | { kind: "entry"; key: string; sep: string; value: string }
  | { kind: "raw"; text: string };

export interface SceneBlock {
  /**
   * Original heading line, verbatim. null only for the preamble and for blocks constructed from
   * scratch (which have no source line to preserve). Editing an attribute does NOT clear it:
   * `setAttr` splices the new value into this string textually so every other byte of the
   * heading survives — see the comment on `setAttrToken`.
   */
  raw: string | null;
  /** Section type: "gd_scene", "ext_resource", "node", "sub_resource", "connection", … null for preamble. */
  type: string | null;
  /** Heading attributes. Values keep their raw source token, including any surrounding quotes. */
  attrs: Record<string, string>;
  /** The block's body: entries and raw (blank/comment) lines, in the order they appear in the file. */
  items: SceneItem[];
  /**
   * Line ending detected when this block was parsed ("\n" or "\r\n"). Set by parseSceneFile
   * on every block it produces, so it survives even if a caller keeps only some blocks.
   * Absent on blocks built from scratch (a later task constructing a SceneBlock by hand);
   * serializeSceneFile treats a missing value as "\n".
   */
  lineEnding?: "\n" | "\r\n";
}

export type EntryItem = Extract<SceneItem, { kind: "entry" }>;

function isEntry(item: SceneItem): item is EntryItem {
  return item.kind === "entry";
}

const HEADING = /^\[([a-z_]+)(?:\s+(.*))?\]$/;
// Separator is captured verbatim (group 2) so any amount of surrounding whitespace —
// including none, as Godot writes project.godot ("config_version=5") — round-trips exactly.
//
// The first character class admits digits: real .tres files use digit-leading keys, e.g. a
// TileSetAtlasSource writes `0:0/0 = 0` for every tile it defines. Requiring a letter filed
// those lines as opaque text on the preceding entry, so `getEntry` could not see them at all —
// bytes still round-tripped, which is precisely why that was invisible.
const KV = /^([A-Za-z0-9_][A-Za-z0-9_/.:]*)(\s*=\s*)(.*)$/;
// Fallback only; see parseAttrs. Cannot represent a value containing an unquoted space.
const ATTR = /([A-Za-z_][A-Za-z0-9_]*)=("(?:[^"\\]|\\.)*"|\S+)/g;
const ATTR_KEY = /^[A-Za-z_][A-Za-z0-9_]*/;

/** One `key=value` token located inside a heading's attribute list, by character offset. */
interface AttrSpan {
  key: string;
  /** Offset of the first character of `key`. */
  start: number;
  /** Offset of the first character of the value token (after `=` and any padding). */
  valueStart: number;
  /** Offset one past the last character of the value token. */
  valueEnd: number;
}

/**
 * Find the end of a heading attribute's value token, starting at `from`.
 *
 * A value is delimited by whitespace at nesting depth zero, so `groups=["ui", "hud"]` and
 * `binds=[1, 2]` — which contain spaces — are scanned as single tokens by tracking bracket
 * depth and quoting, rather than being cut at the first space the way a `\S+` regex would.
 * A `]` at depth zero is the heading's own closing bracket and ends the token.
 */
function scanValueEnd(source: string, from: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let i = from;
  for (; i < source.length; i++) {
    const c = source[i];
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
    else if (c === ")" || c === "}") depth--;
    else if (c === "]") {
      if (depth === 0) break;
      depth--;
    } else if (/\s/.test(c) && depth === 0) break;
  }
  return i;
}

/**
 * Tokenise a heading's attribute list (the text between `[gd_scene ` and the closing `]`).
 * Returns null if the text does not tokenise cleanly as a sequence of `key=value` pairs, so
 * callers can decide whether to fall back or to refuse.
 */
function scanAttrSpans(source: string): AttrSpan[] | null {
  const spans: AttrSpan[] = [];
  let i = 0;
  while (i < source.length) {
    if (/\s/.test(source[i])) {
      i++;
      continue;
    }
    const key = ATTR_KEY.exec(source.slice(i));
    if (!key) return null;
    const start = i;
    i += key[0].length;
    while (i < source.length && /\s/.test(source[i])) i++;
    if (source[i] !== "=") return null;
    i++;
    while (i < source.length && /\s/.test(source[i])) i++;
    const valueStart = i;
    const valueEnd = scanValueEnd(source, i);
    if (valueEnd === valueStart) return null;
    spans.push({ key: key[0], start, valueStart, valueEnd });
    i = valueEnd;
  }
  return spans;
}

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
  const spans = scanAttrSpans(source);
  if (spans) {
    for (const s of spans) out[s.key] = source.slice(s.valueStart, s.valueEnd);
    return out;
  }
  // Heading did not tokenise; fall back to the regex so readers still see what it can find.
  // `raw` is what gets written back, so a partial attrs map here cannot corrupt the file.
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
  let current: SceneBlock = { raw: null, type: null, attrs: {}, items: [], lineEnding: ending };
  let pending: EntryItem | null = null;
  let depth = 0;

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
      // Omit an entirely empty preamble block (no heading of its own, and no items) so that a
      // file beginning directly with a heading yields that heading as blocks[0]. It
      // contributes nothing to serialization, so dropping it is round-trip safe. The test MUST
      // be `current.type !== null`, not `blocks.length > 0`: with the latter, a first block
      // that is a real heading carrying no items — e.g. `[gd_scene format=3]` followed
      // immediately by `[node …]` — was itself dropped, silently deleting the heading from
      // the file.
      if (current.type !== null || current.items.length > 0) {
        blocks.push(current);
      }
      current = { raw: line, type: heading[1], attrs: parseAttrs(heading[2]), items: [], lineEnding: ending };
      continue;
    }

    const kv = KV.exec(line);
    if (kv) {
      const entry: EntryItem = { kind: "entry", key: kv[1], sep: kv[2], value: kv[3] };
      current.items.push(entry);
      depth = bracketDelta(kv[3]);
      if (depth > 0) pending = entry;
      continue;
    }

    current.items.push({ kind: "raw", text: line });
  }

  blocks.push(current);
  return blocks;
}

/**
 * Render a block's heading. A parsed block keeps its verbatim `raw` line — edits are spliced
 * into it by `setAttrToken`, never regenerated — so this only ever builds a heading for a block
 * constructed from scratch, whose attribute values this module quoted itself.
 */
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
    for (const item of block.items) {
      out.push(item.kind === "entry" ? `${item.key}${item.sep}${item.value}` : item.text);
    }
  }
  return out.join(ending);
}

export function getAttr(block: SceneBlock, name: string): string | null {
  return unquote(block.attrs[name]);
}

/**
 * Set one heading attribute to a raw, already-formatted token (no quoting applied).
 *
 * When the block has a `raw` heading, the new token is spliced into that string by textual
 * substitution: the attribute's existing `key=value` token is located by offset and only its
 * value is replaced, so every other byte of the line — including attributes this parser cannot
 * represent — survives untouched. Regenerating the whole heading from `attrs` instead would
 * silently destroy any value the attribute scanner mis-tokenised; the historical bug truncated
 * `groups=["ui", "hud"]` to `groups=["ui",` (an unloadable scene) and dropped a connection's
 * `binds` entirely (a scene that loads and then fires signals with the wrong arity).
 *
 * An attribute absent from `raw` is appended just before the closing `]`.
 *
 * Blocks built from scratch have `raw === null` and are rendered from `attrs` by
 * `renderHeading`. That is safe because every value in such a block was produced by `quote`
 * here in this module, so the lossy tokenisation path is unreachable for them.
 */
export function setAttrToken(block: SceneBlock, name: string, token: string): void {
  if (block.raw === null) {
    block.attrs[name] = token;
    return;
  }

  const heading = HEADING.exec(block.raw);
  const attrText = heading?.[2] ?? "";
  const spans = heading ? scanAttrSpans(attrText) : null;
  if (!heading || !spans) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `Cannot edit attribute "${name}": the heading ${JSON.stringify(block.raw)} does not ` +
        `tokenise as a sequence of key=value attributes, and rewriting it from the parsed ` +
        `attributes would lose whatever this parser could not read. Edit the file by hand.`
    );
  }

  // A heading with the same attribute key twice (never emitted by Godot itself, only possible
  // via hand-editing or corruption) is ambiguous: setAttrToken would splice into the FIRST
  // occurrence while parseAttrs (used by getAttr, and by re-parsing this same raw line later)
  // lets the LAST occurrence win. Writing under that mismatch would silently lose the edit on
  // the next read, so refuse instead of guessing which occurrence the caller meant. Reading
  // such a block (parseAttrs/getAttr/round-trip of an untouched heading) is unaffected — this
  // check only gates writes.
  const seen = new Set<string>();
  for (const s of spans) {
    if (seen.has(s.key)) {
      throw new GodotMcpError(
        "PARSE_FAILED",
        `Cannot edit attribute "${name}": the heading ${JSON.stringify(block.raw)} contains ` +
          `the attribute "${s.key}" more than once, so it is ambiguous which occurrence is ` +
          `authoritative. Edit the file by hand.`
      );
    }
    seen.add(s.key);
  }

  // HEADING anchors the closing "]" at the end of the line and `(.*)` is greedy, so the
  // attribute text occupies exactly the characters just before it.
  const closeIndex = block.raw.length - 1;
  const base = closeIndex - attrText.length;
  const span = spans.find((s) => s.key === name);

  block.raw = span
    ? block.raw.slice(0, base + span.valueStart) + token + block.raw.slice(base + span.valueEnd)
    : block.raw.slice(0, closeIndex) + ` ${name}=${token}` + block.raw.slice(closeIndex);
  block.attrs[name] = token;
}

/** Set one heading attribute to a quoted string value. See `setAttrToken`. */
export function setAttr(block: SceneBlock, name: string, value: string): void {
  setAttrToken(block, name, quote(value));
}

export function getEntry(block: SceneBlock, key: string): string | undefined {
  return block.items.find((i): i is EntryItem => isEntry(i) && i.key === key)?.value;
}

/**
 * Read a block's entries, in document order, excluding raw (blank/comment) lines.
 *
 * **Aliasing contract:** The returned array is fresh (pushing or splicing it never affects
 * the block), but each element is the very object stored in `block.items` (so a caller that
 * mutates an element in place, as `rewriteNodeReferences` does, still writes through to the
 * block). This asymmetry is deliberate: the array is disposable, the elements are live.
 */
export function entriesOf(block: SceneBlock): EntryItem[] {
  return block.items.filter(isEntry);
}

/** Build an empty block from scratch: no items, heading rendered from `type`/`attrs`. */
export function makeBlock(args: { type: string | null; attrs?: Record<string, string> }): SceneBlock {
  return { raw: null, type: args.type, attrs: args.attrs ?? {}, items: [] };
}

export interface SetEntryOptions {
  /** Separator for a newly-created entry. Defaults to the first existing entry's separator, or " = ". */
  sep?: string;
  /**
   * Where a newly-created entry lands, relative to a trailing run of whitespace-only raw lines
   * at the end of `items`.
   *
   * - `"before-trailing-blank"` (default): scan back over that run and insert ahead of it. This
   *   is what every `.tscn` node wants — a blank line separates one block from the next, and a
   *   new property must land before that separator, never after it, regardless of whether the
   *   block already had any entries. Comment lines are left in place — they plausibly describe
   *   the entry they currently follow, so relocating them (or treating them as part of the run)
   *   would be wrong.
   * - `"at-end"` appends at the very end of `items`, after any trailing lines already there. This
   *   is what project.godot wants: Godot writes a blank line between a section heading and its
   *   first key, and that blank belongs to the section's own layout, not to a separator, so it
   *   must stay right where it is — before the first entry — once that entry is appended.
   *
   * The caller decides which policy applies; it is never inferred from whether the block already
   * has entries.
   */
  insert?: "before-trailing-blank" | "at-end";
}

/**
 * Update an existing entry's value in place (its separator is left untouched regardless of
 * `opts.sep`), or append a new one. A new entry's separator is `opts.sep` if given, otherwise the
 * first existing entry's separator (so a project.godot-style block stays "=" and a .tscn-style
 * block stays " = "), otherwise " = ". Placement of a new entry is controlled by `opts.insert`
 * (see `SetEntryOptions`).
 */
export function setEntry(block: SceneBlock, key: string, value: string, opts?: SetEntryOptions): void {
  const existing = block.items.find((i): i is EntryItem => isEntry(i) && i.key === key);
  if (existing) {
    existing.value = value;
    return;
  }
  const firstEntry = block.items.find(isEntry);
  const chosenSep = opts?.sep ?? firstEntry?.sep ?? " = ";
  const insert = opts?.insert ?? "before-trailing-blank";

  let insertAt = block.items.length;
  if (insert === "before-trailing-blank") {
    while (insertAt > 0) {
      const prev = block.items[insertAt - 1];
      if (prev.kind === "raw" && /^\s*$/.test(prev.text)) insertAt--;
      else break;
    }
  }

  const newEntry: EntryItem = { kind: "entry", key, sep: chosenSep, value };
  block.items.splice(insertAt, 0, newEntry);
}

export function removeEntry(block: SceneBlock, key: string): void {
  const i = block.items.findIndex((item) => isEntry(item) && item.key === key);
  if (i < 0) return;
  // Raw lines around the removed entry are not attached to it — they are independent items in
  // the sequence — so splicing out just this one item leaves them exactly where they already were.
  block.items.splice(i, 1);
}

/** Append a blank line at the end of the block if it does not already end with one. */
export function appendBlankLine(block: SceneBlock): void {
  const last = block.items.at(-1);
  if (!last || last.kind !== "raw" || last.text !== "") block.items.push({ kind: "raw", text: "" });
}
