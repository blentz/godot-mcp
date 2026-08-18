import fs from "node:fs";
import path from "node:path";
import { runProcess } from "../cli/process.js";
import { GodotMcpError } from "../core/errors.js";

/**
 * A single class's API reference, parsed from `--doctool` output. Mirrors the shape doctool's XML
 * carries (see parseDoctoolXml) rather than any richer model — this is a reference lookup, not a
 * general-purpose docs model.
 */
export interface ClassDoc {
  name: string;
  inherits: string | null;
  brief: string;
  methods: Array<{
    name: string;
    returns: string;
    params: Array<{ name: string; type: string }>;
    description: string;
  }>;
  properties: Array<{ name: string; type: string; description: string }>;
  signals: Array<{ name: string; description: string }>;
}

/** The marker file written into a cache dir once buildDocsIndex has populated it successfully. */
const BUILT_MARKER = ".mcp-docs-built.json";

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Reads `name="value"` out of a captured attribute-list string. Null when the attribute is absent
 * — distinct from an attribute present with an empty value. */
function getAttr(attrs: string, name: string): string | null {
  const m = attrs.match(new RegExp(`${name}="([^"]*)"`));
  return m ? decodeXmlEntities(m[1]) : null;
}

/** First top-level `<tag>...</tag>` block's inner text, or null when the tag is absent entirely —
 * distinct from present-but-empty, though callers here only care about presence for control flow. */
function extractSection(xml: string, tag: string): string | null {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
  return m ? m[1] : null;
}

function parseMethods(xml: string): ClassDoc["methods"] {
  const section = extractSection(xml, "methods");
  if (!section) return [];
  const out: ClassDoc["methods"] = [];
  const methodRe = /<method\s+([^>]*?)>([\s\S]*?)<\/method>/g;
  let m: RegExpExecArray | null;
  while ((m = methodRe.exec(section))) {
    const [, attrs, body] = m;
    const returnMatch = body.match(/<return\s+([^>]*?)\/?>/);
    const returns = returnMatch ? (getAttr(returnMatch[1], "type") ?? "void") : "void";

    const params: Array<{ name: string; type: string }> = [];
    const paramRe = /<param\s+([^>]*?)\/?>/g;
    let pm: RegExpExecArray | null;
    while ((pm = paramRe.exec(body))) {
      params.push({ name: getAttr(pm[1], "name") ?? "", type: getAttr(pm[1], "type") ?? "" });
    }

    out.push({
      name: getAttr(attrs, "name") ?? "",
      returns,
      params,
      description: decodeXmlEntities(extractSection(body, "description") ?? "").trim(),
    });
  }
  return out;
}

function parseMembers(xml: string): ClassDoc["properties"] {
  const section = extractSection(xml, "members");
  if (!section) return [];
  const out: ClassDoc["properties"] = [];
  const memberRe = /<member\s+([^>]*?)>([\s\S]*?)<\/member>/g;
  let m: RegExpExecArray | null;
  while ((m = memberRe.exec(section))) {
    const [, attrs, body] = m;
    out.push({
      name: getAttr(attrs, "name") ?? "",
      type: getAttr(attrs, "type") ?? "",
      description: decodeXmlEntities(body).trim(),
    });
  }
  return out;
}

function parseSignals(xml: string): ClassDoc["signals"] {
  const section = extractSection(xml, "signals");
  if (!section) return [];
  const out: ClassDoc["signals"] = [];
  const signalRe = /<signal\s+([^>]*?)>([\s\S]*?)<\/signal>/g;
  let m: RegExpExecArray | null;
  while ((m = signalRe.exec(section))) {
    const [, attrs, body] = m;
    out.push({
      name: getAttr(attrs, "name") ?? "",
      description: decodeXmlEntities(extractSection(body, "description") ?? "").trim(),
    });
  }
  return out;
}

/**
 * Pure parser for a single `--doctool`-generated class XML file. Hand-rolled rather than pulling
 * in an XML dependency: the doctool schema is shallow (a handful of tag shapes, no namespaces or
 * nesting depth worth a general parser) and regular across all ~1037 files this project generates
 * per version, so a small purpose-built parser costs less than a dependency the whole project
 * would carry for this one file. See docs/capability-matrix.md P5.
 *
 * No filesystem access, no child process — string in, structured doc out, so this is testable with
 * a fixture and no Godot installed.
 */
export function parseDoctoolXml(xml: string): ClassDoc {
  const classTagMatch = xml.match(/<class\s+([^>]*?)\/?>/);
  if (!classTagMatch) {
    throw new Error("Not a doctool class XML: no <class> tag found.");
  }
  const attrs = classTagMatch[1];

  return {
    name: getAttr(attrs, "name") ?? "",
    inherits: getAttr(attrs, "inherits"),
    brief: decodeXmlEntities(extractSection(xml, "brief_description") ?? "").trim(),
    methods: parseMethods(xml),
    properties: parseMembers(xml),
    signals: parseSignals(xml),
  };
}

/** Recursively collects every `<ClassName>.xml` file under `dir`, skipping dotfiles (including
 * this module's own BUILT_MARKER) and non-XML files. doctool spreads its output across `doc/classes`
 * plus one `modules/<name>/doc_classes` and `platform/<name>/doc_classes` per module/platform
 * (verified against a real `--doctool` run), so this cannot assume a flat directory. */
async function walkClassXmlFiles(dir: string): Promise<Array<{ name: string; path: string }>> {
  const out: Array<{ name: string; path: string }> = [];
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...(await walkClassXmlFiles(p)));
    } else if (e.isFile() && e.name.endsWith(".xml")) {
      out.push({ name: e.name.slice(0, -".xml".length), path: p });
    }
  }
  return out;
}

/**
 * Runs `--headless --doctool <cacheDir> --no-docbase` (capability matrix P5) and reports how many
 * class XML files it produced. This is the expensive step — real measurement: 1037 files across
 * `doc/classes` and per-module/per-platform `doc_classes` subdirectories — so callers are expected
 * to do this ONCE per Godot version and reuse cacheDir; see ensureDocsIndex in ../tools/docs.ts for
 * the caching wrapper that actually enforces that.
 *
 * `opts.timeoutMs` exists (rather than a hardcoded wait) precisely because a spawn without a
 * generous, overridable timeout on an operation that writes a thousand-plus files is a hang
 * waiting to happen; default is five minutes, matching the other slow codegen-ish tools in this
 * project (build_csharp, build_godot_artifacts).
 */
export async function buildDocsIndex(
  binary: string,
  cacheDir: string,
  opts: { timeoutMs?: number } = {}
): Promise<{ dir: string; classCount: number }> {
  await fs.promises.mkdir(cacheDir, { recursive: true });

  const result = await runProcess(binary, ["--headless", "--doctool", cacheDir, "--no-docbase"], {
    timeoutMs: opts.timeoutMs ?? 300_000,
  });

  if (result.timedOut || result.exitCode !== 0) {
    throw new GodotMcpError(
      "BUILD_FAILED",
      `Generating the offline API docs index failed (exit ${result.exitCode ?? "null"}` +
        `${result.timedOut ? ", timed out" : ""}). stderr: ${result.stderr.slice(0, 2000)}`
    );
  }

  const files = await walkClassXmlFiles(cacheDir);
  const classCount = files.length;

  // Only mark the cache built when it actually holds classes. Writing the marker unconditionally
  // made a poisoned cache PERMANENT: one doctool run that exits 0 and emits nothing (a partial
  // write, a full disk, a binary that is not really Godot) leaves an empty directory stamped as
  // built, and isDocsIndexBuilt then short-circuits every later lookup forever — so
  // `godot_class_doc Node2D` returns `FILE_NOT_FOUND: No such class "Node2D"` on a perfectly good
  // Godot install, with nothing short of manually deleting the cache to recover. An unmarked empty
  // directory simply gets rebuilt on the next call, which is the correct failure mode.
  if (classCount > 0) {
    await fs.promises.writeFile(
      path.join(cacheDir, BUILT_MARKER),
      JSON.stringify({ classCount, builtAt: new Date().toISOString() }, null, 2)
    );
  }

  return { dir: cacheDir, classCount };
}

/** True once buildDocsIndex has successfully populated cacheDir — checked so a cache is reused
 * rather than the ~1037-file doctool run repeating on every lookup. */
export async function isDocsIndexBuilt(cacheDir: string): Promise<boolean> {
  try {
    await fs.promises.access(path.join(cacheDir, BUILT_MARKER));
    return true;
  } catch {
    return false;
  }
}

/** All class XML files in a built cache dir, as {name, path}. Exported for search_classes, which
 * needs to scan every class rather than look up one by name. */
export async function listClassDocs(cacheDir: string): Promise<Array<{ name: string; path: string }>> {
  return walkClassXmlFiles(cacheDir);
}

/** Looks up one class by exact (case-sensitive, matching Godot's own PascalCase) name. Null when
 * no such class file exists in the cache — the caller (godot_class_doc) turns that into
 * FILE_NOT_FOUND rather than an empty success. */
export async function lookupClass(cacheDir: string, name: string): Promise<ClassDoc | null> {
  const files = await walkClassXmlFiles(cacheDir);
  const hit = files.find((f) => f.name === name);
  if (!hit) return null;
  const xml = await fs.promises.readFile(hit.path, "utf8");
  return parseDoctoolXml(xml);
}

// ---------------------------------------------------------------------------------------------
// C# API reference (capability matrix P5b)
// ---------------------------------------------------------------------------------------------

export type CsharpMemberKind = "type" | "method" | "property" | "field" | "event";

export interface CsharpApiMember {
  /** The raw doc-comment key, e.g. "M:Godot.Node2D.ApplyScale(Godot.Vector2)". */
  key: string;
  kind: CsharpMemberKind;
  className: string;
  /** Empty for the class's own "type" entry. */
  memberName: string;
  summary: string;
}

const KIND_BY_PREFIX: Record<string, CsharpMemberKind> = {
  T: "type",
  M: "method",
  P: "property",
  F: "field",
  E: "event",
};

/**
 * Locates the shipped C# API doc XML next to a Godot (mono/.NET) binary. Per capability matrix
 * P5b, `GodotSharp/Api/Release/GodotSharp.xml` carries the exact PascalCase C# signatures the
 * bindings actually generate — verified against a real mono distribution, where the file sits at
 * `<binary dir>/GodotSharp/Api/Release/GodotSharp.xml`. Godot's C# bindings do not follow a
 * mechanical rename from GDScript names in every case, so this reads the shipped file rather than
 * transforming doctool's snake_case names by rule, which would confidently produce names that do
 * not exist. Checks the Debug variant too (same content, present on some installs when Release
 * isn't); returns null — never a guess — when neither is found.
 */
export function findCsharpApiXml(binaryPath: string): string | null {
  const dir = path.dirname(binaryPath);
  for (const variant of ["Release", "Debug"]) {
    const candidate = path.join(dir, "GodotSharp", "Api", variant, "GodotSharp.xml");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Parses .NET XML doc comments (`<member name="K:Godot.Class.Member">`) for a single class, pure
 * and exported for testing without the real ~16MB shipped file. `className` is matched as the
 * first dotted segment after `Godot.` — exact and case-sensitive, since these are real emitted C#
 * names, not a transformation target.
 */
export function parseCsharpApiXmlForClass(xml: string, className: string): CsharpApiMember[] {
  const out: CsharpApiMember[] = [];
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const memberRe = new RegExp(
    `<member name="([TMPFE]):Godot\\.(${escaped})(\\.[^"]*)?">([\\s\\S]*?)<\\/member>`,
    "g"
  );
  let m: RegExpExecArray | null;
  while ((m = memberRe.exec(xml))) {
    const [, prefix, cls, rest, body] = m;
    const summarySection = extractSection(body, "summary") ?? "";
    const summary = decodeXmlEntities(summarySection.replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    out.push({
      key: `${prefix}:Godot.${cls}${rest ?? ""}`,
      kind: KIND_BY_PREFIX[prefix],
      className: cls,
      memberName: rest ? rest.slice(1) : "",
      summary,
    });
  }
  return out;
}
