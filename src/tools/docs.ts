import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  buildDocsIndex,
  isDocsIndexBuilt,
  lookupClass,
  listClassDocs,
  parseDoctoolXml,
  findCsharpApiXml,
  parseCsharpApiXmlForClass,
  type ClassDoc,
  type CsharpApiMember,
} from "../docs/index.js";
import { requireGodot } from "../cli/godot.js";
import { GodotMcpError } from "../core/errors.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export type DocsLanguage = "gdscript" | "csharp";

export interface DocsIndexOptions {
  timeoutMs?: number;
  binary?: string;
  /** Overrides the base directory under which per-version doc caches live. Mainly for tests —
   * production callers rely on the default (or GODOT_MCP_DOCS_CACHE). */
  cacheRoot?: string;
}

function defaultCacheRoot(): string {
  return path.join(os.tmpdir(), "godot-mcp-docs-cache");
}

/** Directory names must not contain a version string's dots or other path-unsafe characters
 * verbatim being the problem — they don't, `4.7.1.stable.fedora.a13da4feb` is a fine directory
 * name — but this guards any future version string shape that isn't. */
function sanitizeForPath(s: string): string {
  return s.replace(/[^a-zA-Z0-9.\-_]/g, "_");
}

/**
 * Resolves (building if necessary) the on-disk doctool cache for the project's current Godot
 * version. The cache is keyed by version string — a different Godot build gets its own cache dir
 * — and built exactly once: isDocsIndexBuilt short-circuits every call after the first for a given
 * version, which is what makes godot_class_doc/search_classes usable at all (capability matrix P5:
 * building it is a ~1037-file doctool run).
 */
export async function ensureDocsIndex(
  projectRoot: string,
  opts: DocsIndexOptions = {}
): Promise<{ binary: string; cacheDir: string }> {
  const { binary, env } = await requireGodot(projectRoot, opts.binary);
  const version = env.version ?? "unknown";
  const base = opts.cacheRoot ?? process.env.GODOT_MCP_DOCS_CACHE ?? defaultCacheRoot();
  const cacheDir = path.join(base, sanitizeForPath(version));

  if (!(await isDocsIndexBuilt(cacheDir))) {
    await buildDocsIndex(binary, cacheDir, { timeoutMs: opts.timeoutMs });
  }

  return { binary, cacheDir };
}

export interface GetClassDocOptions extends DocsIndexOptions {
  member?: string;
  language?: DocsLanguage;
}

export interface CsharpClassDocResult {
  className: string;
  language: "csharp";
  members: CsharpApiMember[];
}

function normalizeForMatch(s: string): string {
  return s.toLowerCase().replace(/_/g, "");
}

async function getClassDocCsharp(
  projectRoot: string,
  className: string,
  member: string | undefined,
  opts: GetClassDocOptions
): Promise<CsharpClassDocResult> {
  const { binary, env } = await requireGodot(projectRoot, opts.binary);

  if (!env.isMono) {
    throw new GodotMcpError(
      "NOT_MONO_BINARY",
      `${binary} reports "${env.version ?? "unknown"}", which is not a .NET (mono) build. ` +
        `The C# API reference (GodotSharp/Api/Release/GodotSharp.xml) only ships with mono builds. ` +
        `Point GODOT_PATH at a "Godot … (.NET)" build, or omit language to get the GDScript reference.`
    );
  }

  const apiXmlPath = findCsharpApiXml(binary);
  if (!apiXmlPath) {
    throw new GodotMcpError(
      "FILE_NOT_FOUND",
      `No shipped C# API reference found next to ${binary} (expected ` +
        `GodotSharp/Api/Release/GodotSharp.xml or .../Debug/GodotSharp.xml). Cannot answer a C# ` +
        `doc query without it — this project refuses to guess C# names by transforming GDScript ones.`
    );
  }

  const xml = await fs.promises.readFile(apiXmlPath, "utf8");
  const all = parseCsharpApiXmlForClass(xml, className);
  if (all.length === 0) {
    throw new GodotMcpError(
      "FILE_NOT_FOUND",
      `No C# class "${className}" found in ${apiXmlPath}.`
    );
  }

  const members = member ? all.filter((m) => normalizeForMatch(m.memberName).includes(normalizeForMatch(member))) : all;
  if (member && members.length === 0) {
    throw new GodotMcpError(
      "FILE_NOT_FOUND",
      `Class "${className}" has no C# member matching "${member}" in ${apiXmlPath}.`
    );
  }

  return { className, language: "csharp", members };
}

/**
 * Looks up one Godot class's API reference. GDScript (the default) reads the doctool-generated
 * index (building it on first use). C# reads the shipped GodotSharp.xml instead of transforming
 * GDScript names by rule (capability matrix P5b) — a mechanical snake_case→PascalCase rename does
 * not hold for every Godot API member, and a wrong guess is worse than an honest failure.
 */
export async function getClassDoc(
  projectRoot: string,
  className: string,
  opts: GetClassDocOptions = {}
): Promise<ClassDoc | CsharpClassDocResult> {
  const language = opts.language ?? "gdscript";
  if (language === "csharp") {
    return getClassDocCsharp(projectRoot, className, opts.member, opts);
  }

  const { cacheDir } = await ensureDocsIndex(projectRoot, opts);
  const doc = await lookupClass(cacheDir, className);
  if (!doc) {
    throw new GodotMcpError("FILE_NOT_FOUND", `No such class "${className}" in the Godot API reference.`);
  }
  if (!opts.member) return doc;

  const member = opts.member;
  const methods = doc.methods.filter((m) => m.name === member);
  const properties = doc.properties.filter((p) => p.name === member);
  const signals = doc.signals.filter((s) => s.name === member);
  if (methods.length === 0 && properties.length === 0 && signals.length === 0) {
    throw new GodotMcpError("FILE_NOT_FOUND", `Class "${className}" has no member named "${member}".`);
  }
  return { ...doc, methods, properties, signals };
}

export interface SearchClassesResult {
  classes: string[];
  members: Array<{ class: string; member: string; kind: "method" | "property" | "signal" }>;
}

/**
 * Substring search (case-insensitive) over every class name and every method/property/signal name
 * in the doctool index — the reason this tool exists is an agent that half-remembers a name and
 * needs candidates, not an exact key it can already look up with godot_class_doc.
 */
export async function searchClasses(
  projectRoot: string,
  query: string,
  opts: DocsIndexOptions = {}
): Promise<SearchClassesResult> {
  const { cacheDir } = await ensureDocsIndex(projectRoot, opts);
  const q = query.toLowerCase();
  const files = await listClassDocs(cacheDir);

  const classes: string[] = [];
  const members: SearchClassesResult["members"] = [];

  for (const { name, path: filePath } of files) {
    if (name.toLowerCase().includes(q)) classes.push(name);

    const xml = await fs.promises.readFile(filePath, "utf8");
    const doc = parseDoctoolXml(xml);
    for (const m of doc.methods) {
      if (m.name.toLowerCase().includes(q)) members.push({ class: name, member: m.name, kind: "method" });
    }
    for (const p of doc.properties) {
      if (p.name.toLowerCase().includes(q)) members.push({ class: name, member: p.name, kind: "property" });
    }
    for (const s of doc.signals) {
      if (s.name.toLowerCase().includes(q)) members.push({ class: name, member: s.name, kind: "signal" });
    }
  }

  classes.sort();
  return { classes, members };
}

export function registerDocsTools(server: McpServer): void {
  server.registerTool(
    "godot_class_doc",
    {
      description:
        "Look up a Godot class's own API reference offline, so you stop guessing method/property " +
        "names. Builds a doctool-generated index on first use per Godot version (capability matrix " +
        "P5: ~1037 class files, cached afterwards — later calls are fast). Unknown class name is " +
        "FILE_NOT_FOUND, not an empty result. `language: \"csharp\"` reads the shipped " +
        "GodotSharp/Api/Release/GodotSharp.xml for exact PascalCase C# signatures instead of " +
        "guessing a snake_case→PascalCase rename (P5b) — fails honestly if that file, or a mono " +
        "build to find it next to, isn't available.",
      inputSchema: {
        class_name: z.string().describe(
          'Exact, case-sensitive Godot class name, e.g. "Node2D" or "CharacterBody3D".'
        ),
        member: z.string().optional().describe(
          "Narrow the result to a single method, property, or signal name on the class. " +
            "Omit to get the whole class doc."
        ),
        language: z.enum(["gdscript", "csharp"]).default("gdscript").describe(
          'API view to return. "gdscript" (default) reads the offline doctool index; "csharp" ' +
            "reads the shipped GodotSharp.xml for exact C# names and requires a mono/.NET Godot build."
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for index generation when it hasn't been built yet for this " +
            "Godot version; default 300000 (5 minutes). Not consulted once the index is cached. " +
            "Generating it runs Godot and writes over a thousand files, so give it a generous, " +
            "overridable budget rather than assume it's instant."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ class_name, member, language, project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const doc = await getClassDoc(root, class_name, { member, language, timeoutMs: timeout_ms, binary });
        return ok(doc);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "search_classes",
    {
      description:
        "Search the offline Godot API reference for class and member (method/property/signal) " +
        "names matching a substring query — for when you half-remember a name rather than know it " +
        "exactly. Builds the doctool-generated index on first use per Godot version (capability " +
        "matrix P5), then reuses the cache.",
      inputSchema: {
        query: z.string().min(1).describe(
          'Case-insensitive substring to match against class names and method/property/signal ' +
            'names, e.g. "raycast" or "get_angle".'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        timeout_ms: z.number().int().min(1000).max(3600000).optional().describe(
          "Maximum milliseconds to wait for index generation when it hasn't been built yet for this " +
            "Godot version; default 300000 (5 minutes). Not consulted once the index is cached."
        ),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ query, project, timeout_ms, binary }) => {
      try {
        const root = requireProjectRoot(project);
        const result = await searchClasses(root, query, { timeoutMs: timeout_ms, binary });
        return ok(result);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
