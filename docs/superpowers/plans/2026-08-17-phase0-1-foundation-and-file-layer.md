# Godot MCP — Phase 0 + Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working Godot MCP server whose entire Tier A file layer — scenes, nodes, scripts, resources, project configuration — operates correctly with no Godot process running.

**Architecture:** An MCP stdio server in TypeScript. All risky logic lives in pure modules that take strings and return values: `scene/model.ts` parses and re-serializes Godot's `.tscn`/`.tres`/`project.godot` format byte-exactly, and `scene/tree.ts` derives a node tree from the parsed blocks. Filesystem and process access sit at the edges. Tools are thin registration wrappers that delegate to these modules.

**Tech Stack:** TypeScript, Node ≥20, `@modelcontextprotocol/sdk`, `zod` for tool schemas, `diff` for dry-run patches, `vitest` for tests.

**Spec:** `docs/superpowers/specs/2026-08-17-godot-mcp-design.md`

## Global Constraints

- Target Godot **4.x only**. Godot 3.x is out of scope.
- Node **≥20**. TypeScript strict mode on.
- **Byte-exact round-trip is a hard gate.** Any parsed scene file that is re-serialized without modification must be byte-identical to its input. This is enforced by a corpus test that must never be weakened.
- **Path jail.** Every write path resolves inside the project root or the operation fails with `PATH_OUTSIDE_PROJECT`.
- **`dry_run` on every mutating tool.** When true, return a unified diff and write nothing.
- **No backup store.** Version control is the undo system.
- **No silent degradation.** A tool that cannot deliver what it promises returns an error envelope with a `code` and, where a next action exists, a `remedy`.
- **Error envelope codes** (fixed set): `NOT_MONO_BINARY`, `DISPLAY_REQUIRED`, `ASSEMBLY_NOT_BUILT`, `TIER_UNAVAILABLE`, `PATH_OUTSIDE_PROJECT`, `PROJECT_NOT_FOUND`, `NODE_NOT_FOUND`, `PARSE_FAILED`, `BUILD_FAILED`.
- **Tier A only in this plan.** No task here may spawn a Godot or dotnet process. `godot_status` (Task 5) is the sole exception and is explicitly Tier B.
- **TDD.** Every task writes a failing test first, watches it fail, then implements.

## Deviation from the spec

`set_input_action` is **removed from Phase 1** and deferred. Godot serializes input events as `Object(InputEventKey,"resource_local_to_scene":false,…,"keycode":65,…)` inside a dictionary value, and that exact serialization has not been probed. Writing a generator against an unverified format contradicts the project's own rule that no tool is built on an assumption. `list_input_actions` (read-only) ships in Phase 1; the writer ships in a later plan after a probe records the real format.

## File Structure

| File | Responsibility |
|---|---|
| `package.json`, `tsconfig.json`, `vitest.config.ts` | Toolchain |
| `src/server.ts` | MCP wiring only: transport, tool registration list |
| `src/core/errors.ts` | Error codes, `GodotMcpError`, envelope serialization |
| `src/core/paths.ts` | Path jail, `res://` ↔ filesystem mapping |
| `src/core/config.ts` | Project root and binary discovery, version string parsing |
| `src/core/capability.ts` | Runtime environment probe backing `godot_status` |
| `src/core/diff.ts` | Unified diff rendering for `dry_run` |
| `src/scene/model.ts` | **Pure.** Parse and serialize Godot's section format |
| `src/scene/tree.ts` | **Pure.** Node tree derivation, lookup, path arithmetic |
| `src/scene/io.ts` | Filesystem read/write around the pure model, honouring `dry_run` |
| `src/tools/*.ts` | One file per catalog group; schema + handler, no logic |
| `tests/fixtures/scenes/` | Round-trip corpus |

---

## Task 1: Server scaffold that boots and lists a tool

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `src/server.ts`
- Test: `tests/server.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `createServer(): McpServer` from `src/server.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/server.test.ts
import { describe, it, expect } from "vitest";
import { createServer } from "../src/server.js";

describe("server", () => {
  it("registers at least one tool and is named godot-mcp", async () => {
    const server = createServer();
    expect(server).toBeDefined();
    // The SDK exposes registered tools on the underlying registry.
    const names = Object.keys((server as any)._registeredTools ?? {});
    expect(names).toContain("godot_status");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server.test.ts`
Expected: FAIL — cannot resolve `../src/server.js`

- [ ] **Step 3: Write minimal implementation**

```json
// package.json
{
  "name": "godot-mcp",
  "version": "0.1.0",
  "type": "module",
  "bin": { "godot-mcp": "dist/server.js" },
  "engines": { "node": ">=20" },
  "scripts": {
    "build": "tsc",
    "test": "vitest run",
    "start": "node dist/server.js"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0",
    "diff": "^5.2.0",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@types/diff": "^5.2.0",
    "@types/node": "^20.14.0",
    "typescript": "^5.5.0",
    "vitest": "^2.0.0"
  }
}
```

```json
// tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```

```ts
// vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { environment: "node", include: ["tests/**/*.test.ts"] } });
```

```ts
// src/server.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export function createServer(): McpServer {
  const server = new McpServer({ name: "godot-mcp", version: "0.1.0" });

  server.registerTool(
    "godot_status",
    {
      description: "Report the resolved Godot environment: binary, version, mono, display, project root.",
      inputSchema: { project: z.string().optional() },
    },
    async () => ({ content: [{ type: "text", text: JSON.stringify({ ok: true }) }] })
  );

  return server;
}

export async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm install && npx vitest run tests/server.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts src/server.ts tests/server.test.ts
git commit -m "feat: MCP server scaffold that boots and registers godot_status"
```

---

## Task 2: Error envelope

**Files:**
- Create: `src/core/errors.ts`
- Test: `tests/core/errors.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `type ErrorCode` — the nine codes from Global Constraints
  - `class GodotMcpError extends Error { code: ErrorCode; remedy?: Remedy }`
  - `interface Remedy { tool: string; args?: Record<string, unknown> }`
  - `function toErrorPayload(e: unknown): { code: ErrorCode; message: string; remedy?: Remedy }`

- [ ] **Step 1: Write the failing test**

```ts
// tests/core/errors.test.ts
import { describe, it, expect } from "vitest";
import { GodotMcpError, toErrorPayload } from "../../src/core/errors.js";

describe("error envelope", () => {
  it("carries code, message and remedy", () => {
    const e = new GodotMcpError("ASSEMBLY_NOT_BUILT", "no assembly at bin/Debug", { tool: "build_csharp" });
    expect(toErrorPayload(e)).toEqual({
      code: "ASSEMBLY_NOT_BUILT",
      message: "no assembly at bin/Debug",
      remedy: { tool: "build_csharp" },
    });
  });

  it("omits remedy when there is no next action", () => {
    const e = new GodotMcpError("PARSE_FAILED", "unbalanced bracket at line 12");
    expect(toErrorPayload(e)).toEqual({ code: "PARSE_FAILED", message: "unbalanced bracket at line 12" });
  });

  it("wraps unknown throwables rather than leaking them", () => {
    expect(toErrorPayload(new Error("boom"))).toEqual({ code: "PARSE_FAILED", message: "boom" });
    expect(toErrorPayload("boom")).toEqual({ code: "PARSE_FAILED", message: "boom" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core/errors.test.ts`
Expected: FAIL — cannot resolve `../../src/core/errors.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/core/errors.ts
export type ErrorCode =
  | "NOT_MONO_BINARY"
  | "DISPLAY_REQUIRED"
  | "ASSEMBLY_NOT_BUILT"
  | "TIER_UNAVAILABLE"
  | "PATH_OUTSIDE_PROJECT"
  | "PROJECT_NOT_FOUND"
  | "NODE_NOT_FOUND"
  | "PARSE_FAILED"
  | "BUILD_FAILED";

export interface Remedy {
  tool: string;
  args?: Record<string, unknown>;
}

export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  remedy?: Remedy;
}

export class GodotMcpError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly remedy?: Remedy
  ) {
    super(message);
    this.name = "GodotMcpError";
  }
}

export function toErrorPayload(e: unknown): ErrorPayload {
  if (e instanceof GodotMcpError) {
    return e.remedy
      ? { code: e.code, message: e.message, remedy: e.remedy }
      : { code: e.code, message: e.message };
  }
  const message = e instanceof Error ? e.message : String(e);
  return { code: "PARSE_FAILED", message };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/errors.test.ts`
Expected: PASS — 3 tests

- [ ] **Step 5: Commit**

```bash
git add src/core/errors.ts tests/core/errors.test.ts
git commit -m "feat: error envelope with codes and remedies"
```

---

## Task 3: Path jail and res:// mapping

**Files:**
- Create: `src/core/paths.ts`
- Test: `tests/core/paths.test.ts`

**Interfaces:**
- Consumes: `GodotMcpError` from Task 2
- Produces:
  - `function resolveInProject(projectRoot: string, p: string): string` — accepts `res://foo/bar.tscn`, a project-relative path, or an absolute path; returns an absolute path; throws `GodotMcpError("PATH_OUTSIDE_PROJECT", …)` if the result escapes the root
  - `function toResPath(projectRoot: string, absPath: string): string` — inverse, always returns a `res://` path

- [ ] **Step 1: Write the failing test**

```ts
// tests/core/paths.test.ts
import { describe, it, expect } from "vitest";
import { resolveInProject, toResPath } from "../../src/core/paths.js";
import { GodotMcpError } from "../../src/core/errors.js";

const ROOT = "/home/user/game";

describe("resolveInProject", () => {
  it("resolves res:// paths", () => {
    expect(resolveInProject(ROOT, "res://actors/Player.tscn")).toBe("/home/user/game/actors/Player.tscn");
  });

  it("resolves project-relative paths", () => {
    expect(resolveInProject(ROOT, "actors/Player.tscn")).toBe("/home/user/game/actors/Player.tscn");
  });

  it("accepts absolute paths inside the project", () => {
    expect(resolveInProject(ROOT, "/home/user/game/actors/Player.tscn")).toBe("/home/user/game/actors/Player.tscn");
  });

  it("rejects traversal out of the project", () => {
    expect(() => resolveInProject(ROOT, "res://../secrets.txt")).toThrow(GodotMcpError);
    expect(() => resolveInProject(ROOT, "../../etc/passwd")).toThrow(/PATH_OUTSIDE_PROJECT|outside/);
  });

  it("rejects absolute paths outside the project", () => {
    expect(() => resolveInProject(ROOT, "/etc/passwd")).toThrow(GodotMcpError);
  });

  it("rejects a sibling directory sharing a name prefix", () => {
    expect(() => resolveInProject(ROOT, "/home/user/game-backup/x.tscn")).toThrow(GodotMcpError);
  });
});

describe("toResPath", () => {
  it("maps an absolute path back to res://", () => {
    expect(toResPath(ROOT, "/home/user/game/ui/HUD.tscn")).toBe("res://ui/HUD.tscn");
  });

  it("normalises the project root itself", () => {
    expect(toResPath(ROOT, "/home/user/game")).toBe("res://");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core/paths.test.ts`
Expected: FAIL — cannot resolve `../../src/core/paths.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/core/paths.ts
import path from "node:path";
import { GodotMcpError } from "./errors.js";

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveInProject(projectRoot: string, p: string): string {
  const root = path.resolve(projectRoot);
  const stripped = p.startsWith("res://") ? p.slice("res://".length) : p;
  const abs = path.isAbsolute(stripped) ? path.resolve(stripped) : path.resolve(root, stripped);

  if (!isInside(root, abs)) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `Refusing to touch ${abs}: it is outside the project root ${root}.`
    );
  }
  return abs;
}

export function toResPath(projectRoot: string, absPath: string): string {
  const root = path.resolve(projectRoot);
  const abs = path.resolve(absPath);
  if (!isInside(root, abs)) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `Cannot express ${abs} as a res:// path: it is outside ${root}.`
    );
  }
  const rel = path.relative(root, abs);
  return "res://" + rel.split(path.sep).join("/");
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/paths.test.ts`
Expected: PASS — 8 tests

- [ ] **Step 5: Commit**

```bash
git add src/core/paths.ts tests/core/paths.test.ts
git commit -m "feat: path jail and res:// mapping"
```

---

## Task 4: Project and binary discovery

**Files:**
- Create: `src/core/config.ts`
- Test: `tests/core/config.test.ts`

**Interfaces:**
- Consumes: `GodotMcpError` from Task 2
- Produces:
  - `function parseVersionString(s: string): { version: string; isMono: boolean }` — pure; `"4.7.stable.mono.official.5b4e0cb0f"` → `{ version: "4.7.stable.mono.official.5b4e0cb0f", isMono: true }`
  - `function findProjectRoot(startDir: string): string | null` — walks upward for `project.godot`
  - `function findVendoredBinary(projectRoot: string): string | null` — scans `vendor/**` for an executable matching `Godot*`, preferring names containing `mono`
  - `function resolveBinaryPath(opts: { explicit?: string; env?: NodeJS.ProcessEnv; projectRoot?: string | null }): string | null` — applies the documented order: explicit → `GODOT_PATH` → vendored → `PATH`

- [ ] **Step 1: Write the failing test**

```ts
// tests/core/config.test.ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseVersionString, findProjectRoot, findVendoredBinary, resolveBinaryPath } from "../../src/core/config.js";

describe("parseVersionString", () => {
  it("detects a mono build", () => {
    expect(parseVersionString("4.7.stable.mono.official.5b4e0cb0f")).toEqual({
      version: "4.7.stable.mono.official.5b4e0cb0f",
      isMono: true,
    });
  });

  it("detects a non-mono build", () => {
    expect(parseVersionString("4.7.1.stable.fedora.a13da4feb")).toEqual({
      version: "4.7.1.stable.fedora.a13da4feb",
      isMono: false,
    });
  });

  it("trims surrounding whitespace and newlines", () => {
    expect(parseVersionString("  4.7.stable.mono.official.x \n").isMono).toBe(true);
  });
});

describe("filesystem discovery", () => {
  let tmp: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-test-"));
    fs.mkdirSync(path.join(tmp, "game", "actors"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "game", "project.godot"), "config_version=5\n");
    fs.mkdirSync(path.join(tmp, "game", "vendor", "Godot_v4.7-stable_mono_linux_x86_64"), { recursive: true });
    const bin = path.join(tmp, "game", "vendor", "Godot_v4.7-stable_mono_linux_x86_64", "Godot_v4.7-stable_mono_linux.x86_64");
    fs.writeFileSync(bin, "#!/bin/sh\n");
    fs.chmodSync(bin, 0o755);
  });

  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("walks upward to find project.godot", () => {
    expect(findProjectRoot(path.join(tmp, "game", "actors"))).toBe(path.join(tmp, "game"));
  });

  it("returns null when there is no project above", () => {
    expect(findProjectRoot(os.tmpdir())).toBe(null);
  });

  it("finds a vendored binary", () => {
    const found = findVendoredBinary(path.join(tmp, "game"));
    expect(found).toContain("Godot_v4.7-stable_mono_linux.x86_64");
  });

  it("prefers an explicit path over everything else", () => {
    expect(resolveBinaryPath({ explicit: "/custom/godot", projectRoot: path.join(tmp, "game") })).toBe("/custom/godot");
  });

  it("prefers GODOT_PATH over the vendored binary", () => {
    const got = resolveBinaryPath({ env: { GODOT_PATH: "/env/godot" }, projectRoot: path.join(tmp, "game") });
    expect(got).toBe("/env/godot");
  });

  it("falls back to the vendored binary", () => {
    const got = resolveBinaryPath({ env: {}, projectRoot: path.join(tmp, "game") });
    expect(got).toContain("Godot_v4.7-stable_mono_linux.x86_64");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core/config.test.ts`
Expected: FAIL — cannot resolve `../../src/core/config.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/core/config.ts
import fs from "node:fs";
import path from "node:path";

export function parseVersionString(s: string): { version: string; isMono: boolean } {
  const version = s.trim();
  return { version, isMono: version.includes(".mono.") };
}

export function findProjectRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, "project.godot"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function isExecutableFile(p: string): boolean {
  try {
    const st = fs.statSync(p);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export function findVendoredBinary(projectRoot: string): string | null {
  const vendor = path.join(projectRoot, "vendor");
  if (!fs.existsSync(vendor)) return null;

  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.startsWith("Godot") && isExecutableFile(p)) found.push(p);
    }
  };
  walk(vendor, 0);
  if (found.length === 0) return null;

  const mono = found.find((p) => p.toLowerCase().includes("mono"));
  return mono ?? found[0];
}

function findOnPath(env: NodeJS.ProcessEnv): string | null {
  const dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const name of ["godot", "godot4", "godot-mono"]) {
    for (const d of dirs) {
      const p = path.join(d, name);
      if (isExecutableFile(p)) return p;
    }
  }
  return null;
}

export function resolveBinaryPath(opts: {
  explicit?: string;
  env?: NodeJS.ProcessEnv;
  projectRoot?: string | null;
}): string | null {
  if (opts.explicit) return opts.explicit;
  const env = opts.env ?? {};
  if (env.GODOT_PATH) return env.GODOT_PATH;
  if (opts.projectRoot) {
    const vendored = findVendoredBinary(opts.projectRoot);
    if (vendored) return vendored;
  }
  return findOnPath(env);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/config.test.ts`
Expected: PASS — 10 tests

- [ ] **Step 5: Commit**

```bash
git add src/core/config.ts tests/core/config.test.ts
git commit -m "feat: project root and Godot binary discovery"
```

---

## Task 5: Capability probe and the real godot_status tool

**Files:**
- Create: `src/core/capability.ts`, `src/tools/status.ts`
- Modify: `src/server.ts` (replace the stub registration with the real tool)
- Test: `tests/core/capability.test.ts`

**Interfaces:**
- Consumes: `parseVersionString`, `findProjectRoot`, `resolveBinaryPath` (Task 4); `GodotMcpError` (Task 2)
- Produces:
  - `interface Environment { projectRoot: string | null; binaryPath: string | null; version: string | null; isMono: boolean; hasCsproj: boolean; displayAvailable: boolean; assemblyBuilt: boolean }`
  - `function detectDisplay(env: NodeJS.ProcessEnv): boolean`
  - `function detectCsproj(projectRoot: string | null): boolean`
  - `function detectAssembly(projectRoot: string | null): boolean`
  - `function requireMonoForCsharp(env: Environment): void` — throws `NOT_MONO_BINARY` when the project has a `.csproj` but the binary is not a mono build
  - `async function describeEnvironment(opts): Promise<Environment>`

This is the one Tier B task in the plan: `describeEnvironment` spawns the binary with `--version`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/core/capability.test.ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectDisplay, detectCsproj, detectAssembly, requireMonoForCsharp } from "../../src/core/capability.js";
import { GodotMcpError } from "../../src/core/errors.js";

describe("detectDisplay", () => {
  it("is true when DISPLAY is set", () => {
    expect(detectDisplay({ DISPLAY: ":0" })).toBe(true);
  });
  it("is true when WAYLAND_DISPLAY is set", () => {
    expect(detectDisplay({ WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
  });
  it("is false when neither is set", () => {
    expect(detectDisplay({})).toBe(false);
  });
});

describe("project shape detection", () => {
  let tmp: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cap-"));
    fs.writeFileSync(path.join(tmp, "project.godot"), "config_version=5\n");
    fs.writeFileSync(path.join(tmp, "Game.csproj"), "<Project/>\n");
    fs.mkdirSync(path.join(tmp, ".godot", "mono", "temp", "bin", "Debug"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".godot", "mono", "temp", "bin", "Debug", "Game.dll"), "");
  });

  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("detects a csproj", () => {
    expect(detectCsproj(tmp)).toBe(true);
  });

  it("detects a built assembly", () => {
    expect(detectAssembly(tmp)).toBe(true);
  });

  it("reports no assembly when the bin directory is absent", () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-bare-"));
    expect(detectAssembly(bare)).toBe(false);
    fs.rmSync(bare, { recursive: true, force: true });
  });
});

describe("requireMonoForCsharp", () => {
  const base = {
    projectRoot: "/p",
    binaryPath: "/bin/godot",
    version: "4.7.1.stable.fedora.x",
    displayAvailable: false,
    assemblyBuilt: false,
  };

  it("throws NOT_MONO_BINARY for a C# project on a non-mono binary", () => {
    expect(() => requireMonoForCsharp({ ...base, isMono: false, hasCsproj: true })).toThrow(GodotMcpError);
    try {
      requireMonoForCsharp({ ...base, isMono: false, hasCsproj: true });
    } catch (e) {
      expect((e as GodotMcpError).code).toBe("NOT_MONO_BINARY");
    }
  });

  it("permits a C# project on a mono binary", () => {
    expect(() => requireMonoForCsharp({ ...base, isMono: true, hasCsproj: true })).not.toThrow();
  });

  it("permits a GDScript-only project on any binary", () => {
    expect(() => requireMonoForCsharp({ ...base, isMono: false, hasCsproj: false })).not.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/core/capability.test.ts`
Expected: FAIL — cannot resolve `../../src/core/capability.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/core/capability.ts
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { GodotMcpError } from "./errors.js";
import { findProjectRoot, parseVersionString, resolveBinaryPath } from "./config.js";

const execFileAsync = promisify(execFile);

export interface Environment {
  projectRoot: string | null;
  binaryPath: string | null;
  version: string | null;
  isMono: boolean;
  hasCsproj: boolean;
  displayAvailable: boolean;
  assemblyBuilt: boolean;
}

export function detectDisplay(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export function detectCsproj(projectRoot: string | null): boolean {
  if (!projectRoot) return false;
  try {
    return fs.readdirSync(projectRoot).some((f) => f.endsWith(".csproj"));
  } catch {
    return false;
  }
}

export function detectAssembly(projectRoot: string | null): boolean {
  if (!projectRoot) return false;
  const binDir = path.join(projectRoot, ".godot", "mono", "temp", "bin", "Debug");
  try {
    return fs.readdirSync(binDir).some((f) => f.endsWith(".dll"));
  } catch {
    return false;
  }
}

export function requireMonoForCsharp(env: Environment): void {
  if (env.hasCsproj && !env.isMono) {
    throw new GodotMcpError(
      "NOT_MONO_BINARY",
      `This project contains a .csproj, but ${env.binaryPath ?? "the resolved binary"} ` +
        `reports "${env.version ?? "unknown"}", which is not a .NET (mono) build. ` +
        `C# operations cannot work with it. Point GODOT_PATH at a "Godot … (.NET)" build.`
    );
  }
}

export async function describeEnvironment(opts: {
  explicitBinary?: string;
  explicitProject?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<Environment> {
  const env = opts.env ?? process.env;
  const projectRoot =
    opts.explicitProject ?? env.GODOT_PROJECT ?? findProjectRoot(opts.cwd ?? process.cwd());
  const binaryPath = resolveBinaryPath({ explicit: opts.explicitBinary, env, projectRoot });

  let version: string | null = null;
  let isMono = false;
  if (binaryPath) {
    try {
      const { stdout } = await execFileAsync(binaryPath, ["--version"], { timeout: 20_000 });
      const parsed = parseVersionString(stdout.split("\n").filter(Boolean).pop() ?? "");
      version = parsed.version;
      isMono = parsed.isMono;
    } catch {
      version = null;
    }
  }

  return {
    projectRoot,
    binaryPath,
    version,
    isMono,
    hasCsproj: detectCsproj(projectRoot),
    displayAvailable: detectDisplay(env),
    assemblyBuilt: detectAssembly(projectRoot),
  };
}
```

```ts
// src/tools/status.ts
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describeEnvironment } from "../core/capability.js";
import { toErrorPayload } from "../core/errors.js";

export function registerStatusTools(server: McpServer): void {
  server.registerTool(
    "godot_status",
    {
      description:
        "Report the resolved Godot environment: binary path, version, whether it is a .NET (mono) build, " +
        "display availability, project root, and whether the C# assembly is built. Call this first to " +
        "learn which operations are possible.",
      inputSchema: {
        project: z.string().optional().describe("Project root; defaults to discovery from the working directory."),
        binary: z.string().optional().describe("Godot binary path; overrides discovery."),
      },
    },
    async ({ project, binary }) => {
      try {
        const environment = await describeEnvironment({
          explicitProject: project,
          explicitBinary: binary,
        });
        return { content: [{ type: "text", text: JSON.stringify(environment, null, 2) }] };
      } catch (e) {
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify(toErrorPayload(e), null, 2) }],
        };
      }
    }
  );
}
```

Replace the stub in `src/server.ts` — remove the inline `registerTool` call and the now-unused `z` import, and wire the module instead:

```ts
// src/server.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerStatusTools } from "./tools/status.js";

export function createServer(): McpServer {
  const server = new McpServer({ name: "godot-mcp", version: "0.1.0" });
  registerStatusTools(server);
  return server;
}

export async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — Task 1's server test still passes because `godot_status` remains registered

- [ ] **Step 5: Commit**

```bash
git add src/core/capability.ts src/tools/status.ts src/server.ts tests/core/capability.test.ts
git commit -m "feat: environment capability detection and godot_status tool"
```

---

## Task 6: Scene format parser and serializer

This is the highest-risk module in the project. Godot's `.tscn`, `.tres`, and `project.godot` share one
format: an optional preamble, then sections headed by `[type key=value …]`, each followed by `key = value`
entries whose values may span multiple lines when they contain brackets.

The design that makes byte-exact round-trip possible: **every block keeps its original heading line
verbatim in `raw`**, and `raw` is only discarded when a caller edits that block's attributes. Untouched
regions are therefore reproduced exactly, character for character, rather than regenerated from a model.

**Files:**
- Create: `src/scene/model.ts`
- Test: `tests/scene/model.test.ts`, `tests/scene/roundtrip.test.ts`
- Create: `tests/fixtures/scenes/` (corpus)

> **Amended after review.** The interfaces below were corrected during Task 6's review, which found three
> defects in the original draft: `project.godot`'s no-space `key=value` lines were never parsed; raw lines
> sitting between two entries were hoisted to the end of the block, breaking byte-exactness; and CRLF files
> collapsed into one untyped block. The shape below is what actually shipped, and Tasks 10, 12, 13, 15 and
> 16 have been amended to match. **Construction pattern for every task that builds a block: create it with
> `trailing: []`, add entries with `setEntry`, then call `ensureTrailingBlankLine`.** Never write
> `trailing: [""]` on a block that has entries — under the corrected semantics that puts the blank line
> between the heading and the first entry.

**Interfaces:**
- Consumes: nothing (pure module — no imports from `core/`)
- Produces:
  - `interface SceneEntry { key: string; sep: string; value: string; after: string[] }` — `sep` is the literal key/value separator preserved verbatim (`" = "` in scenes, `"="` in `project.godot`); `after` holds the raw lines following that entry
  - `interface SceneBlock { raw: string | null; type: string | null; attrs: Record<string, string>; entries: SceneEntry[]; trailing: string[]; lineEnding?: "\n" | "\r\n" }` — `trailing` means the non-entry lines between the heading and the FIRST entry, or all non-entry lines when the block has none; `lineEnding` is stamped on every parsed block and absent on blocks built from scratch
  - `function blockTail(block: SceneBlock): string[]` — the array a line appended at the very end of the block belongs to
  - `function ensureTrailingBlankLine(block: SceneBlock): void`
  - `function parseSceneFile(text: string): SceneBlock[]`
  - `function serializeSceneFile(blocks: SceneBlock[]): string`
  - `function quote(v: string): string` / `function unquote(v: string | undefined): string | null`
  - `function getAttr(block: SceneBlock, name: string): string | null` — unquoted value
  - `function setAttr(block: SceneBlock, name: string, value: string): void` — quotes the value and clears `raw`
  - `function getEntry(block: SceneBlock, key: string): string | undefined`
  - `function setEntry(block: SceneBlock, key: string, value: string): void`
  - `function removeEntry(block: SceneBlock, key: string): void`

- [ ] **Step 1: Build the round-trip corpus**

```bash
mkdir -p tests/fixtures/scenes
for f in /home/blentz/git/pyro3/game/actors/*.tscn \
         /home/blentz/git/pyro3/game/scenes/*.tscn \
         /home/blentz/git/pyro3/game/ui/*.tscn \
         /home/blentz/git/pyro3/game/fx/*.tscn; do
  cp "$f" "tests/fixtures/scenes/$(basename "$f")"
done
cp /home/blentz/git/pyro3/game/project.godot tests/fixtures/scenes/project.godot.txt
find /home/blentz/git/pyro3/game -name '*.tres' -exec cp {} tests/fixtures/scenes/ \;
ls tests/fixtures/scenes
```

Expected: at least 11 files. The corpus grows whenever a new format construct is encountered.

- [ ] **Step 2: Write the failing tests**

```ts
// tests/scene/model.test.ts
import { describe, it, expect } from "vitest";
import {
  parseSceneFile, serializeSceneFile, getAttr, setAttr, getEntry, setEntry, removeEntry, quote, unquote,
} from "../../src/scene/model.js";

const SAMPLE = `[gd_scene load_steps=2 format=3 uid="uid://c2kuk5yuiage8"]

[ext_resource type="Script" path="res://ui/panel.gd" id="1_3cbiu"]

[node name="Panel" type="Control"]
layout_mode = 3
script = ExtResource("1_3cbiu")

[node name="Box" type="VBoxContainer" parent="."]
layout_mode = 2
`;

describe("parseSceneFile", () => {
  it("splits into typed blocks", () => {
    const blocks = parseSceneFile(SAMPLE);
    const types = blocks.map((b) => b.type).filter(Boolean);
    expect(types).toEqual(["gd_scene", "ext_resource", "node", "node"]);
  });

  it("parses heading attributes, keeping raw tokens", () => {
    const [header] = parseSceneFile(SAMPLE);
    expect(header.attrs.load_steps).toBe("2");
    expect(header.attrs.uid).toBe('"uid://c2kuk5yuiage8"');
    expect(getAttr(header, "uid")).toBe("uid://c2kuk5yuiage8");
  });

  it("parses entries", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    expect(getEntry(panel, "layout_mode")).toBe("3");
    expect(getEntry(panel, "script")).toBe('ExtResource("1_3cbiu")');
  });

  it("keeps a multi-line bracketed value as one entry", () => {
    const text = `[node name="A" type="Node"]\npoints = PackedVector2Array(\n0, 0,\n1, 1\n)\nz = 4\n`;
    const blocks = parseSceneFile(text);
    const node = blocks.find((b) => b.type === "node")!;
    expect(getEntry(node, "points")).toBe("PackedVector2Array(\n0, 0,\n1, 1\n)");
    expect(getEntry(node, "z")).toBe("4");
  });

  it("does not treat a bracket inside a string as nesting", () => {
    const text = `[node name="A" type="Node"]\ntext = "a ) b"\nz = 4\n`;
    const blocks = parseSceneFile(text);
    expect(getEntry(blocks.find((b) => b.type === "node")!, "z")).toBe("4");
  });
});

describe("mutation helpers", () => {
  it("setAttr quotes the value and clears raw so the heading regenerates", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setAttr(panel, "name", "Renamed");
    expect(panel.raw).toBe(null);
    expect(serializeSceneFile(blocks)).toContain('[node name="Renamed" type="Control"]');
  });

  it("setEntry replaces in place and preserves entry order", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setEntry(panel, "layout_mode", "1");
    expect(panel.entries.map((e) => e.key)).toEqual(["layout_mode", "script"]);
    expect(getEntry(panel, "layout_mode")).toBe("1");
  });

  it("setEntry appends a key that did not exist", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    setEntry(panel, "modulate", "Color(1, 1, 1, 1)");
    expect(panel.entries.at(-1)).toEqual({ key: "modulate", value: "Color(1, 1, 1, 1)" });
  });

  it("removeEntry drops the key", () => {
    const blocks = parseSceneFile(SAMPLE);
    const panel = blocks.find((b) => getAttr(b, "name") === "Panel")!;
    removeEntry(panel, "layout_mode");
    expect(getEntry(panel, "layout_mode")).toBeUndefined();
  });
});

describe("quote helpers", () => {
  it("round-trips embedded quotes", () => {
    expect(unquote(quote('say "hi"'))).toBe('say "hi"');
  });
  it("leaves unquoted tokens alone", () => {
    expect(unquote("3")).toBe("3");
  });
});
```

```ts
// tests/scene/roundtrip.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseSceneFile, serializeSceneFile } from "../../src/scene/model.js";

const DIR = path.join(import.meta.dirname, "../fixtures/scenes");
const files = fs.readdirSync(DIR);

describe("round-trip corpus", () => {
  it("has a non-trivial corpus", () => {
    expect(files.length).toBeGreaterThanOrEqual(11);
  });

  for (const name of files) {
    it(`re-serializes ${name} byte-identically`, () => {
      const original = fs.readFileSync(path.join(DIR, name), "utf8");
      expect(serializeSceneFile(parseSceneFile(original))).toBe(original);
    });
  }
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run tests/scene/`
Expected: FAIL — cannot resolve `../../src/scene/model.js`

- [ ] **Step 4: Write the implementation**

```ts
// src/scene/model.ts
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
      blocks.push(current);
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
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/scene/`
Expected: PASS — every corpus file byte-identical. If any file fails, the reported first differing line
identifies an unhandled construct: add a focused unit test for it in `model.test.ts`, fix the parser, and
keep the file in the corpus.

- [ ] **Step 6: Commit**

```bash
git add src/scene/model.ts tests/scene/ tests/fixtures/scenes/
git commit -m "feat: byte-exact Godot scene format parser and serializer"
```

---

## Task 7: Node tree derivation

In `.tscn` a node's identity is its `name` plus a `parent` attribute holding a path string. The root node
has no `parent`; a direct child of the root has `parent="."`; deeper nodes have `parent="Foo/Bar"`. This
task turns the flat block list into an addressable tree.

**Files:**
- Create: `src/scene/tree.ts`
- Test: `tests/scene/tree.test.ts`

**Interfaces:**
- Consumes: `SceneBlock`, `getAttr`, `getEntry` (Task 6)
- Produces:
  - `interface SceneNode { name: string; type: string | null; instancePath: string | null; parent: string | null; path: string; blockIndex: number }`
  - `function buildNodeTree(blocks: SceneBlock[]): SceneNode[]` — document order
  - `function findNode(nodes: SceneNode[], path: string): SceneNode | undefined`
  - `function childrenOf(nodes: SceneNode[], path: string): SceneNode[]` — direct children only
  - `function descendantsOf(nodes: SceneNode[], path: string): SceneNode[]`
  - `function joinNodePath(parent: string, name: string): string` — `(".", "A")` → `"A"`; `("A", "B")` → `"A/B"`
  - `function resolveExtResource(blocks: SceneBlock[], id: string): string | null` — ExtResource id → `res://` path

- [ ] **Step 1: Write the failing test**

```ts
// tests/scene/tree.test.ts
import { describe, it, expect } from "vitest";
import { parseSceneFile } from "../../src/scene/model.js";
import {
  buildNodeTree, findNode, childrenOf, descendantsOf, joinNodePath, resolveExtResource,
} from "../../src/scene/tree.js";

const SCENE = `[gd_scene load_steps=3 format=3 uid="uid://abc"]

[ext_resource type="PackedScene" path="res://actors/GasCan.tscn" id="1_can"]

[node name="Floor" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[node name="Shape" type="CollisionShape2D" parent="Walls/Brick"]

[node name="Can" parent="." instance=ExtResource("1_can")]
position = Vector2(10, 20)
`;

const nodes = buildNodeTree(parseSceneFile(SCENE));

describe("buildNodeTree", () => {
  it("gives the root the path '.'", () => {
    expect(nodes[0]).toMatchObject({ name: "Floor", type: "Node2D", parent: null, path: "." });
  });

  it("computes nested paths", () => {
    expect(nodes.map((n) => n.path)).toEqual([".", "Walls", "Walls/Brick", "Walls/Brick/Shape", "Can"]);
  });

  it("resolves an instanced node to its scene path and leaves type null", () => {
    const can = findNode(nodes, "Can")!;
    expect(can.type).toBe(null);
    expect(can.instancePath).toBe("res://actors/GasCan.tscn");
  });
});

describe("lookup", () => {
  it("finds by path", () => {
    expect(findNode(nodes, "Walls/Brick")!.type).toBe("StaticBody2D");
  });

  it("returns undefined for a missing path", () => {
    expect(findNode(nodes, "Nope/Nothing")).toBeUndefined();
  });

  it("lists direct children only", () => {
    expect(childrenOf(nodes, "Walls").map((n) => n.name)).toEqual(["Brick"]);
    expect(childrenOf(nodes, ".").map((n) => n.name)).toEqual(["Walls", "Can"]);
  });

  it("lists all descendants", () => {
    expect(descendantsOf(nodes, "Walls").map((n) => n.path)).toEqual(["Walls/Brick", "Walls/Brick/Shape"]);
  });
});

describe("joinNodePath", () => {
  it("treats '.' as the root", () => {
    expect(joinNodePath(".", "A")).toBe("A");
  });
  it("joins nested paths", () => {
    expect(joinNodePath("A/B", "C")).toBe("A/B/C");
  });
});

describe("resolveExtResource", () => {
  it("maps an id to its res:// path", () => {
    expect(resolveExtResource(parseSceneFile(SCENE), "1_can")).toBe("res://actors/GasCan.tscn");
  });
  it("returns null for an unknown id", () => {
    expect(resolveExtResource(parseSceneFile(SCENE), "9_nope")).toBe(null);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scene/tree.test.ts`
Expected: FAIL — cannot resolve `../../src/scene/tree.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/scene/tree.ts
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

    const instanceEntry = getEntry(block, "instance") ?? block.attrs.instance ?? "";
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
```

Note on the instance lookup: Godot writes `instance=ExtResource("1_can")` as a heading attribute, so the
regex is applied to the attribute first and the entry second. Both are checked because `.tscn` files
written by older editor versions place it in either position.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/scene/tree.test.ts`
Expected: PASS — 10 tests

- [ ] **Step 5: Commit**

```bash
git add src/scene/tree.ts tests/scene/tree.test.ts
git commit -m "feat: node tree derivation and path arithmetic"
```

---

## Task 8: Dry-run diffs and scene file I/O

Every mutating tool in this plan routes its write through `writeSceneFile`, which is where `dry_run` is
honoured. Putting the decision in one place means no tool can forget it.

**Files:**
- Create: `src/core/diff.ts`, `src/scene/io.ts`
- Test: `tests/core/diff.test.ts`, `tests/scene/io.test.ts`

**Interfaces:**
- Consumes: `resolveInProject`, `toResPath` (Task 3); `GodotMcpError` (Task 2); `parseSceneFile`, `serializeSceneFile`, `SceneBlock` (Task 6)
- Produces:
  - `function renderDiff(resPath: string, before: string, after: string): string`
  - `interface WriteResult { path: string; written: boolean; diff: string | null }`
  - `async function readSceneFile(projectRoot: string, resPath: string): Promise<SceneBlock[]>`
  - `async function writeSceneFile(projectRoot: string, resPath: string, blocks: SceneBlock[], dryRun: boolean): Promise<WriteResult>`
  - `async function writeTextFile(projectRoot: string, resPath: string, text: string, dryRun: boolean): Promise<WriteResult>`

- [ ] **Step 1: Write the failing tests**

```ts
// tests/core/diff.test.ts
import { describe, it, expect } from "vitest";
import { renderDiff } from "../../src/core/diff.js";

describe("renderDiff", () => {
  it("shows changed lines with the res path as the label", () => {
    const out = renderDiff("res://ui/HUD.tscn", "a\nb\n", "a\nc\n");
    expect(out).toContain("res://ui/HUD.tscn");
    expect(out).toContain("-b");
    expect(out).toContain("+c");
  });

  it("returns an empty string when nothing changed", () => {
    expect(renderDiff("res://x.tscn", "same\n", "same\n")).toBe("");
  });
});
```

```ts
// tests/scene/io.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSceneFile, writeSceneFile, writeTextFile } from "../../src/scene/io.js";
import { setEntry } from "../../src/scene/model.js";
import { GodotMcpError } from "../../src/core/errors.js";

const SCENE = `[gd_scene format=3]\n\n[node name="Root" type="Node2D"]\nz_index = 1\n`;
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-io-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.mkdirSync(path.join(root, "scenes"));
  fs.writeFileSync(path.join(root, "scenes", "Floor.tscn"), SCENE);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("readSceneFile", () => {
  it("reads and parses", async () => {
    const blocks = await readSceneFile(root, "res://scenes/Floor.tscn");
    expect(blocks.some((b) => b.type === "node")).toBe(true);
  });

  it("raises PROJECT_NOT_FOUND style error for a missing file", async () => {
    await expect(readSceneFile(root, "res://scenes/Nope.tscn")).rejects.toThrow(GodotMcpError);
  });
});

describe("writeSceneFile", () => {
  it("writes when dryRun is false", async () => {
    const blocks = await readSceneFile(root, "res://scenes/Floor.tscn");
    setEntry(blocks.find((b) => b.type === "node")!, "z_index", "5");
    const result = await writeSceneFile(root, "res://scenes/Floor.tscn", blocks, false);

    expect(result.written).toBe(true);
    expect(result.diff).toBe(null);
    expect(fs.readFileSync(path.join(root, "scenes", "Floor.tscn"), "utf8")).toContain("z_index = 5");
  });

  it("writes nothing and returns a diff when dryRun is true", async () => {
    const blocks = await readSceneFile(root, "res://scenes/Floor.tscn");
    setEntry(blocks.find((b) => b.type === "node")!, "z_index", "5");
    const result = await writeSceneFile(root, "res://scenes/Floor.tscn", blocks, true);

    expect(result.written).toBe(false);
    expect(result.diff).toContain("+z_index = 5");
    expect(fs.readFileSync(path.join(root, "scenes", "Floor.tscn"), "utf8")).toBe(SCENE);
  });

  it("refuses to write outside the project", async () => {
    const blocks = await readSceneFile(root, "res://scenes/Floor.tscn");
    await expect(writeSceneFile(root, "res://../escape.tscn", blocks, false)).rejects.toThrow(GodotMcpError);
  });
});

describe("writeTextFile", () => {
  it("creates missing parent directories", async () => {
    const result = await writeTextFile(root, "res://deep/nested/New.gd", "extends Node\n", false);
    expect(result.written).toBe(true);
    expect(fs.readFileSync(path.join(root, "deep", "nested", "New.gd"), "utf8")).toBe("extends Node\n");
  });

  it("diffs against an empty file when creating under dryRun", async () => {
    const result = await writeTextFile(root, "res://deep/New.gd", "extends Node\n", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+extends Node");
    expect(fs.existsSync(path.join(root, "deep", "New.gd"))).toBe(false);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/core/diff.test.ts tests/scene/io.test.ts`
Expected: FAIL — cannot resolve `../../src/core/diff.js`

- [ ] **Step 3: Write the implementation**

```ts
// src/core/diff.ts
import { createTwoFilesPatch } from "diff";

export function renderDiff(resPath: string, before: string, after: string): string {
  if (before === after) return "";
  return createTwoFilesPatch(resPath, resPath, before, after, "before", "after", { context: 3 });
}
```

```ts
// src/scene/io.ts
import fs from "node:fs/promises";
import path from "node:path";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { renderDiff } from "../core/diff.js";
import { parseSceneFile, serializeSceneFile, type SceneBlock } from "./model.js";

export interface WriteResult {
  path: string;
  written: boolean;
  /** Unified diff when dryRun was requested; null when the write actually happened. */
  diff: string | null;
}

async function readOrEmpty(abs: string): Promise<string> {
  try {
    return await fs.readFile(abs, "utf8");
  } catch {
    return "";
  }
}

export async function readSceneFile(projectRoot: string, resPath: string): Promise<SceneBlock[]> {
  const abs = resolveInProject(projectRoot, resPath);
  let text: string;
  try {
    text = await fs.readFile(abs, "utf8");
  } catch {
    throw new GodotMcpError("PROJECT_NOT_FOUND", `No such file: ${resPath} (looked at ${abs}).`);
  }
  return parseSceneFile(text);
}

export async function writeTextFile(
  projectRoot: string,
  resPath: string,
  text: string,
  dryRun: boolean
): Promise<WriteResult> {
  const abs = resolveInProject(projectRoot, resPath);
  if (dryRun) {
    const before = await readOrEmpty(abs);
    return { path: resPath, written: false, diff: renderDiff(resPath, before, text) };
  }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text, "utf8");
  return { path: resPath, written: true, diff: null };
}

export async function writeSceneFile(
  projectRoot: string,
  resPath: string,
  blocks: SceneBlock[],
  dryRun: boolean
): Promise<WriteResult> {
  return writeTextFile(projectRoot, resPath, serializeSceneFile(blocks), dryRun);
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/core/diff.test.ts tests/scene/io.test.ts`
Expected: PASS — 9 tests

- [ ] **Step 5: Commit**

```bash
git add src/core/diff.ts src/scene/io.ts tests/core/diff.test.ts tests/scene/io.test.ts
git commit -m "feat: scene file I/O with dry-run diffs"
```

---

## Task 9: Scene reading tools

First user-facing Tier A tools. This task also establishes the tool-handler pattern every later tool
follows: resolve the project, do the work in pure modules, catch and serialize errors.

**Files:**
- Create: `src/tools/shared.ts`, `src/tools/scene-read.ts`
- Modify: `src/server.ts` (register the new group)
- Test: `tests/tools/scene-read.test.ts`

**Interfaces:**
- Consumes: `readSceneFile` (Task 8); `buildNodeTree`, `childrenOf` (Task 7); `getAttr`, `getEntry` (Task 6); `findProjectRoot` (Task 4); `GodotMcpError`, `toErrorPayload` (Task 2)
- Produces:
  - `function requireProjectRoot(explicit?: string): string` in `shared.ts` — throws `PROJECT_NOT_FOUND` when discovery fails
  - `function ok(value: unknown): CallToolResult` / `function fail(e: unknown): CallToolResult` in `shared.ts`
  - `function registerSceneReadTools(server: McpServer): void`
  - Tools: `read_scene`, `list_nodes`

- [ ] **Step 1: Write the failing test**

```ts
// tests/tools/scene-read.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSceneSummary, listNodesUnder } from "../../src/tools/scene-read.js";

const SCENE = `[gd_scene load_steps=2 format=3 uid="uid://abc"]

[ext_resource type="Script" path="res://nodes/FireGridNode.cs" id="1_x"]

[node name="Floor" type="Node2D"]
script = ExtResource("1_x")

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]
`;

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-read-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.mkdirSync(path.join(root, "scenes"));
  fs.writeFileSync(path.join(root, "scenes", "Floor.tscn"), SCENE);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("readSceneSummary", () => {
  it("reports the uid and every node with its path", async () => {
    const summary = await readSceneSummary(root, "res://scenes/Floor.tscn");
    expect(summary.uid).toBe("uid://abc");
    expect(summary.nodes.map((n) => n.path)).toEqual([".", "Walls", "Walls/Brick"]);
  });

  it("lists external resources", async () => {
    const summary = await readSceneSummary(root, "res://scenes/Floor.tscn");
    expect(summary.extResources).toEqual([
      { id: "1_x", type: "Script", path: "res://nodes/FireGridNode.cs" },
    ]);
  });

  it("reports the script attached to a node", async () => {
    const summary = await readSceneSummary(root, "res://scenes/Floor.tscn");
    expect(summary.nodes[0].script).toBe("res://nodes/FireGridNode.cs");
    expect(summary.nodes[1].script).toBe(null);
  });
});

describe("listNodesUnder", () => {
  it("lists direct children of a parent path", async () => {
    const children = await listNodesUnder(root, "res://scenes/Floor.tscn", "Walls");
    expect(children.map((n) => n.name)).toEqual(["Brick"]);
  });

  it("lists the root's children for '.'", async () => {
    const children = await listNodesUnder(root, "res://scenes/Floor.tscn", ".");
    expect(children.map((n) => n.name)).toEqual(["Walls"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/tools/scene-read.test.ts`
Expected: FAIL — cannot resolve `../../src/tools/scene-read.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/tools/shared.ts
import { findProjectRoot } from "../core/config.js";
import { GodotMcpError, toErrorPayload } from "../core/errors.js";

export interface CallToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export function requireProjectRoot(explicit?: string): string {
  const root = explicit ?? process.env.GODOT_PROJECT ?? findProjectRoot(process.cwd());
  if (!root) {
    throw new GodotMcpError(
      "PROJECT_NOT_FOUND",
      "No project.godot found. Pass `project`, or set GODOT_PROJECT."
    );
  }
  return root;
}

export function ok(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

export function fail(e: unknown): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify(toErrorPayload(e), null, 2) }] };
}
```

```ts
// src/tools/scene-read.ts
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getAttr, getEntry } from "../scene/model.js";
import { buildNodeTree, childrenOf, resolveExtResource } from "../scene/tree.js";
import { readSceneFile } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export interface ExtResourceSummary {
  id: string | null;
  type: string | null;
  path: string | null;
}

export interface NodeSummary {
  name: string;
  path: string;
  type: string | null;
  instancePath: string | null;
  script: string | null;
}

export interface SceneSummary {
  path: string;
  uid: string | null;
  format: string | null;
  extResources: ExtResourceSummary[];
  nodes: NodeSummary[];
}

const SCRIPT_REF = /ExtResource\("([^"]+)"\)/;

export async function readSceneSummary(projectRoot: string, resPath: string): Promise<SceneSummary> {
  const blocks = await readSceneFile(projectRoot, resPath);
  const header = blocks.find((b) => b.type === "gd_scene" || b.type === "gd_resource");

  const extResources = blocks
    .filter((b) => b.type === "ext_resource")
    .map((b) => ({ id: getAttr(b, "id"), type: getAttr(b, "type"), path: getAttr(b, "path") }));

  const nodes = buildNodeTree(blocks).map((n) => {
    const scriptEntry = getEntry(blocks[n.blockIndex], "script");
    const idMatch = scriptEntry ? SCRIPT_REF.exec(scriptEntry) : null;
    return {
      name: n.name,
      path: n.path,
      type: n.type,
      instancePath: n.instancePath,
      script: idMatch ? resolveExtResource(blocks, idMatch[1]) : null,
    };
  });

  return {
    path: resPath,
    uid: header ? getAttr(header, "uid") : null,
    format: header ? getAttr(header, "format") : null,
    extResources,
    nodes,
  };
}

export async function listNodesUnder(
  projectRoot: string,
  resPath: string,
  parentPath: string
): Promise<NodeSummary[]> {
  const summary = await readSceneSummary(projectRoot, resPath);
  const blocks = await readSceneFile(projectRoot, resPath);
  const tree = buildNodeTree(blocks);
  const wanted = new Set(childrenOf(tree, parentPath).map((n) => n.path));
  return summary.nodes.filter((n) => wanted.has(n.path));
}

export function registerSceneReadTools(server: McpServer): void {
  server.registerTool(
    "read_scene",
    {
      description:
        "Read a scene: its uid, format, external resources, and every node with path, type, instance, and script. " +
        "Works without a running Godot process.",
      inputSchema: {
        scene: z.string().describe('Scene path, e.g. "res://scenes/Floor.tscn".'),
        project: z.string().optional(),
      },
    },
    async ({ scene, project }) => {
      try {
        return ok(await readSceneSummary(requireProjectRoot(project), scene));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "list_nodes",
    {
      description: "List the direct children of a node in a scene. Use '.' for the scene root.",
      inputSchema: {
        scene: z.string(),
        parent: z.string().default(".").describe('Parent node path; "." is the root.'),
        project: z.string().optional(),
      },
    },
    async ({ scene, parent, project }) => {
      try {
        return ok(await listNodesUnder(requireProjectRoot(project), scene, parent));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`, after the status registration:

```ts
import { registerSceneReadTools } from "./tools/scene-read.js";
// …inside createServer(), after registerStatusTools(server):
  registerSceneReadTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 5 new tests, everything from Tasks 1–8 still green

- [ ] **Step 5: Commit**

```bash
git add src/tools/shared.ts src/tools/scene-read.ts src/server.ts tests/tools/scene-read.test.ts
git commit -m "feat: read_scene and list_nodes tools"
```

---

## Task 10: Node insertion and deletion

**Files:**
- Create: `src/scene/edit.ts`, `src/tools/scene-edit.ts`
- Modify: `src/server.ts`
- Test: `tests/scene/edit.test.ts`

**Interfaces:**
- Consumes: `SceneBlock`, `quote`, `getAttr` (Task 6); `buildNodeTree`, `findNode`, `descendantsOf`, `joinNodePath` (Task 7); `readSceneFile`, `writeSceneFile` (Task 8)
- Produces, in `src/scene/edit.ts`:
  - `function makeNodeBlock(args: { name: string; type?: string; parent: string; entries?: SceneEntry[] }): SceneBlock`
  - `function insertNodeBlock(blocks: SceneBlock[], block: SceneBlock): void` — inserts after the last node block and before any `connection` blocks
  - `function removeNodeAndDescendants(blocks: SceneBlock[], nodePath: string): number` — returns how many blocks were removed
- Produces, in `src/tools/scene-edit.ts`: `registerSceneEditTools(server)`, tools `add_node` and `delete_node`

Godot requires a node's parent to appear earlier in the file than the node itself, and sibling order in the
file is sibling order in the tree. Inserting after the last existing node block satisfies both: the new node
becomes the last child of its parent.

- [ ] **Step 1: Write the failing test**

```ts
// tests/scene/edit.test.ts
import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile, getAttr } from "../../src/scene/model.js";
import { makeNodeBlock, insertNodeBlock, removeNodeAndDescendants } from "../../src/scene/edit.js";
import { buildNodeTree } from "../../src/scene/tree.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[connection signal="ready" from="." to="." method="_on_ready"]
`;

describe("makeNodeBlock", () => {
  it("builds a heading with quoted attributes", () => {
    const block = makeNodeBlock({ name: "Lamp", type: "Light2D", parent: "." });
    expect(block.raw).toBe(null);
    expect(serializeSceneFile([block])).toBe('[node name="Lamp" type="Light2D" parent="."]\n');
  });

  it("omits type when the node is an instance placeholder", () => {
    const block = makeNodeBlock({ name: "Can", parent: "." });
    expect(serializeSceneFile([block])).toBe('[node name="Can" parent="."]\n');
  });

  it("carries properties as well-formed entries", () => {
    const block = makeNodeBlock({
      name: "Lamp", type: "Light2D", parent: ".",
      properties: { energy: "0.5" },
    });
    expect(serializeSceneFile([block])).toContain("energy = 0.5");
    expect(block.entries[0]).toEqual({ key: "energy", sep: " = ", value: "0.5", after: [] });
  });

  it("puts the trailing blank line after the last entry, not after the heading", () => {
    const block = makeNodeBlock({ name: "Lamp", type: "Light2D", parent: ".", properties: { energy: "0.5" } });
    expect(serializeSceneFile([block])).toBe('[node name="Lamp" type="Light2D" parent="."]\nenergy = 0.5\n');
  });
});

describe("insertNodeBlock", () => {
  it("inserts after the last node and before connections", () => {
    const blocks = parseSceneFile(SCENE);
    insertNodeBlock(blocks, makeNodeBlock({ name: "Lamp", type: "Light2D", parent: "." }));
    const out = serializeSceneFile(blocks);
    expect(out.indexOf('name="Lamp"')).toBeGreaterThan(out.indexOf('name="Brick"'));
    expect(out.indexOf('name="Lamp"')).toBeLessThan(out.indexOf("[connection"));
  });

  it("produces a scene that still parses with the new node in the tree", () => {
    const blocks = parseSceneFile(SCENE);
    insertNodeBlock(blocks, makeNodeBlock({ name: "Lamp", type: "Light2D", parent: "Walls" }));
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toContain("Walls/Lamp");
  });

  it("separates the inserted block from the previous one with a blank line", () => {
    const blocks = parseSceneFile(SCENE);
    insertNodeBlock(blocks, makeNodeBlock({ name: "Lamp", type: "Light2D", parent: "." }));
    expect(serializeSceneFile(blocks)).toContain('\n\n[node name="Lamp"');
  });
});

describe("removeNodeAndDescendants", () => {
  it("removes the node and everything beneath it", () => {
    const blocks = parseSceneFile(SCENE);
    const removed = removeNodeAndDescendants(blocks, "Walls");
    expect(removed).toBe(2);
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toEqual(["."]);
  });

  it("leaves siblings untouched", () => {
    const blocks = parseSceneFile(SCENE);
    removeNodeAndDescendants(blocks, "Walls/Brick");
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toEqual([".", "Walls"]);
  });

  it("returns 0 for an unknown path", () => {
    const blocks = parseSceneFile(SCENE);
    expect(removeNodeAndDescendants(blocks, "Nope")).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scene/edit.test.ts`
Expected: FAIL — cannot resolve `../../src/scene/edit.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/scene/edit.ts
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
```

```ts
// src/tools/scene-edit.ts
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { readSceneFile, writeSceneFile } from "../scene/io.js";
import { buildNodeTree, findNode, joinNodePath } from "../scene/tree.js";
import { insertNodeBlock, makeNodeBlock, removeNodeAndDescendants } from "../scene/edit.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export function registerSceneEditTools(server: McpServer): void {
  server.registerTool(
    "add_node",
    {
      description:
        "Add a node to a scene as the last child of `parent`. Property values are raw Godot literals, " +
        'exactly as they appear in a .tscn file: "3", "Vector2(4, 5)", "\\"some text\\"".',
      inputSchema: {
        scene: z.string(),
        name: z.string(),
        type: z.string().describe('Node class, e.g. "Sprite2D".'),
        parent: z.string().default(".").describe('Parent node path; "." is the root.'),
        properties: z.record(z.string()).optional().describe("Property name to raw Godot literal."),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, name, type, parent, properties, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        const blocks = await readSceneFile(root, scene);
        const tree = buildNodeTree(blocks);

        if (!findNode(tree, parent)) {
          throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${parent}" in ${scene}.`);
        }
        const newPath = joinNodePath(parent, name);
        if (findNode(tree, newPath)) {
          throw new GodotMcpError("NODE_NOT_FOUND", `A node already exists at "${newPath}" in ${scene}.`);
        }

        insertNodeBlock(blocks, makeNodeBlock({ name, type, parent, properties }));

        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({ ...result, node: newPath });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "delete_node",
    {
      description: "Delete a node and all of its descendants from a scene.",
      inputSchema: {
        scene: z.string(),
        node: z.string().describe('Node path, e.g. "Walls/Brick".'),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, node, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        const blocks = await readSceneFile(root, scene);
        const removed = removeNodeAndDescendants(blocks, node);
        if (removed === 0) {
          throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);
        }
        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({ ...result, removedBlocks: removed });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerSceneEditTools } from "./tools/scene-edit.js";
// …inside createServer():
  registerSceneEditTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 9 new tests; the round-trip corpus is still byte-identical

- [ ] **Step 5: Commit**

```bash
git add src/scene/edit.ts src/tools/scene-edit.ts src/server.ts tests/scene/edit.test.ts
git commit -m "feat: add_node and delete_node tools"
```

---

## Task 11: Node property read and write

**Files:**
- Create: `src/tools/node-properties.ts`
- Modify: `src/server.ts`
- Test: `tests/tools/node-properties.test.ts`

**Interfaces:**
- Consumes: `readSceneFile`, `writeSceneFile` (Task 8); `buildNodeTree`, `findNode` (Task 7); `getEntry`, `setEntry`, `removeEntry` (Task 6)
- Produces:
  - `async function getNodeProperties(projectRoot: string, scene: string, node: string): Promise<Record<string, string>>`
  - `async function setNodeProperty(projectRoot, scene, node, key, value: string | null, dryRun): Promise<WriteResult>` — a null value removes the property
  - `function registerNodePropertyTools(server: McpServer): void`

- [ ] **Step 1: Write the failing test**

```ts
// tests/tools/node-properties.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getNodeProperties, setNodeProperty } from "../../src/tools/node-properties.js";
import { GodotMcpError } from "../../src/core/errors.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Lamp" type="PointLight2D" parent="."]
energy = 0.5
position = Vector2(3, 4)
`;

let root: string;
const scenePath = "res://S.tscn";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-prop-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.writeFileSync(path.join(root, "S.tscn"), SCENE);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("getNodeProperties", () => {
  it("returns raw literal values", async () => {
    expect(await getNodeProperties(root, scenePath, "Lamp")).toEqual({
      energy: "0.5",
      position: "Vector2(3, 4)",
    });
  });

  it("returns an empty object for a node with no properties", async () => {
    expect(await getNodeProperties(root, scenePath, ".")).toEqual({});
  });

  it("raises NODE_NOT_FOUND for a missing node", async () => {
    await expect(getNodeProperties(root, scenePath, "Nope")).rejects.toThrow(GodotMcpError);
  });
});

describe("setNodeProperty", () => {
  it("updates an existing property in place", async () => {
    await setNodeProperty(root, scenePath, "Lamp", "energy", "1.25", false);
    expect(await getNodeProperties(root, scenePath, "Lamp")).toEqual({
      energy: "1.25",
      position: "Vector2(3, 4)",
    });
  });

  it("adds a property that did not exist", async () => {
    await setNodeProperty(root, scenePath, "Lamp", "color", "Color(1, 0, 0, 1)", false);
    expect((await getNodeProperties(root, scenePath, "Lamp")).color).toBe("Color(1, 0, 0, 1)");
  });

  it("removes a property when value is null", async () => {
    await setNodeProperty(root, scenePath, "Lamp", "energy", null, false);
    expect(await getNodeProperties(root, scenePath, "Lamp")).toEqual({ position: "Vector2(3, 4)" });
  });

  it("writes nothing under dry_run but reports the diff", async () => {
    const result = await setNodeProperty(root, scenePath, "Lamp", "energy", "9", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+energy = 9");
    expect(fs.readFileSync(path.join(root, "S.tscn"), "utf8")).toBe(SCENE);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/tools/node-properties.test.ts`
Expected: FAIL — cannot resolve `../../src/tools/node-properties.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/tools/node-properties.ts
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { removeEntry, setEntry } from "../scene/model.js";
import { buildNodeTree, findNode } from "../scene/tree.js";
import { readSceneFile, writeSceneFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

async function locate(projectRoot: string, scene: string, node: string) {
  const blocks = await readSceneFile(projectRoot, scene);
  const target = findNode(buildNodeTree(blocks), node);
  if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);
  return { blocks, block: blocks[target.blockIndex] };
}

export async function getNodeProperties(
  projectRoot: string,
  scene: string,
  node: string
): Promise<Record<string, string>> {
  const { block } = await locate(projectRoot, scene, node);
  return Object.fromEntries(block.entries.map((e) => [e.key, e.value]));
}

export async function setNodeProperty(
  projectRoot: string,
  scene: string,
  node: string,
  key: string,
  value: string | null,
  dryRun: boolean
): Promise<WriteResult> {
  const { blocks, block } = await locate(projectRoot, scene, node);
  if (value === null) removeEntry(block, key);
  else setEntry(block, key, value);
  return writeSceneFile(projectRoot, scene, blocks, dryRun);
}

export function registerNodePropertyTools(server: McpServer): void {
  server.registerTool(
    "get_node_properties",
    {
      description: "Read a node's properties as raw Godot literals, exactly as stored in the scene file.",
      inputSchema: { scene: z.string(), node: z.string(), project: z.string().optional() },
    },
    async ({ scene, node, project }) => {
      try {
        return ok(await getNodeProperties(requireProjectRoot(project), scene, node));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "update_node_property",
    {
      description:
        "Set or remove one property on a node. `value` is a raw Godot literal exactly as it appears in a " +
        '.tscn file — "3", "Vector2(4, 5)", "Color(1, 0, 0, 1)", "\\"text\\"". Omit `value` to remove the property. ' +
        "This tool does not validate the property against the node's class; use validate_node_property for that.",
      inputSchema: {
        scene: z.string(),
        node: z.string(),
        property: z.string(),
        value: z.string().optional(),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, node, property, value, project, dry_run }) => {
      try {
        const result = await setNodeProperty(
          requireProjectRoot(project), scene, node, property, value ?? null, dry_run
        );
        return ok(result);
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerNodePropertyTools } from "./tools/node-properties.js";
// …inside createServer():
  registerNodePropertyTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 7 new tests

- [ ] **Step 5: Commit**

```bash
git add src/tools/node-properties.ts src/server.ts tests/tools/node-properties.test.ts
git commit -m "feat: get_node_properties and update_node_property tools"
```

---

## Task 12: Scene creation and save-as

In this server's file layer, edits are written the moment a tool runs — there is no in-memory editor session
to flush. `save_scene` therefore means *save a copy under a new path*, matching Coding-Solo's scene-variant
behaviour, and its `target` argument is required so the name cannot mislead.

**Files:**
- Create: `src/tools/scene-create.ts`
- Modify: `src/server.ts`
- Test: `tests/tools/scene-create.test.ts`

**Interfaces:**
- Consumes: `makeNodeBlock` (Task 10); `writeSceneFile`, `readSceneFile` (Task 8); `quote` (Task 6)
- Produces:
  - `function newSceneBlocks(rootName: string, rootType: string): SceneBlock[]`
  - `async function createScene(projectRoot, scene, rootName, rootType, dryRun): Promise<WriteResult>`
  - `async function saveSceneAs(projectRoot, scene, target, dryRun): Promise<WriteResult>`
  - `function registerSceneCreateTools(server: McpServer): void`

- [ ] **Step 1: Write the failing test**

```ts
// tests/tools/scene-create.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createScene, saveSceneAs, newSceneBlocks } from "../../src/tools/scene-create.js";
import { serializeSceneFile, parseSceneFile } from "../../src/scene/model.js";
import { buildNodeTree } from "../../src/scene/tree.js";
import { GodotMcpError } from "../../src/core/errors.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-create-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("newSceneBlocks", () => {
  it("emits a format 3 header and a root node", () => {
    expect(serializeSceneFile(newSceneBlocks("Level", "Node2D"))).toBe(
      '[gd_scene format=3]\n\n[node name="Level" type="Node2D"]\n'
    );
  });

  it("produces a scene whose root parses at path '.'", () => {
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(newSceneBlocks("Level", "Node2D"))));
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ path: ".", name: "Level", type: "Node2D" });
  });
});

describe("createScene", () => {
  it("writes a new scene file, creating directories", async () => {
    const result = await createScene(root, "res://levels/One.tscn", "Level", "Node2D", false);
    expect(result.written).toBe(true);
    expect(fs.readFileSync(path.join(root, "levels", "One.tscn"), "utf8")).toContain('name="Level"');
  });

  it("refuses to clobber an existing scene", async () => {
    await createScene(root, "res://A.tscn", "A", "Node2D", false);
    await expect(createScene(root, "res://A.tscn", "A", "Node2D", false)).rejects.toThrow(GodotMcpError);
  });

  it("writes nothing under dry_run", async () => {
    const result = await createScene(root, "res://B.tscn", "B", "Node2D", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain('+[node name="B" type="Node2D"]');
    expect(fs.existsSync(path.join(root, "B.tscn"))).toBe(false);
  });
});

describe("saveSceneAs", () => {
  it("copies a scene to a new path byte-for-byte", async () => {
    await createScene(root, "res://A.tscn", "A", "Node2D", false);
    await saveSceneAs(root, "res://A.tscn", "res://variants/A2.tscn", false);
    expect(fs.readFileSync(path.join(root, "variants", "A2.tscn"), "utf8")).toBe(
      fs.readFileSync(path.join(root, "A.tscn"), "utf8")
    );
  });

  it("refuses to overwrite the target", async () => {
    await createScene(root, "res://A.tscn", "A", "Node2D", false);
    await createScene(root, "res://B.tscn", "B", "Node2D", false);
    await expect(saveSceneAs(root, "res://A.tscn", "res://B.tscn", false)).rejects.toThrow(GodotMcpError);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/tools/scene-create.test.ts`
Expected: FAIL — cannot resolve `../../src/tools/scene-create.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/tools/scene-create.ts
import fs from "node:fs";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { serializeSceneFile, type SceneBlock } from "../scene/model.js";
import { makeNodeBlock } from "../scene/edit.js";
import { readSceneFile, writeSceneFile, writeTextFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export function newSceneBlocks(rootName: string, rootType: string): SceneBlock[] {
  const header: SceneBlock = {
    raw: null,
    type: "gd_scene",
    attrs: { format: "3" },
    entries: [],
    trailing: [""],
  };
  const rootNode = makeNodeBlock({ name: rootName, type: rootType, parent: "." });
  // The scene root carries no parent attribute.
  delete rootNode.attrs.parent;
  return [header, rootNode];
}

function refuseIfExists(projectRoot: string, resPath: string): void {
  if (fs.existsSync(resolveInProject(projectRoot, resPath))) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `${resPath} already exists. Refusing to overwrite it; delete it first or choose another path.`
    );
  }
}

export async function createScene(
  projectRoot: string,
  scene: string,
  rootName: string,
  rootType: string,
  dryRun: boolean
): Promise<WriteResult> {
  refuseIfExists(projectRoot, scene);
  return writeTextFile(projectRoot, scene, serializeSceneFile(newSceneBlocks(rootName, rootType)), dryRun);
}

export async function saveSceneAs(
  projectRoot: string,
  scene: string,
  target: string,
  dryRun: boolean
): Promise<WriteResult> {
  refuseIfExists(projectRoot, target);
  const blocks = await readSceneFile(projectRoot, scene);
  return writeSceneFile(projectRoot, target, blocks, dryRun);
}

export function registerSceneCreateTools(server: McpServer): void {
  server.registerTool(
    "create_scene",
    {
      description: "Create a new scene file with a single root node. Refuses to overwrite an existing file.",
      inputSchema: {
        scene: z.string().describe('Target path, e.g. "res://levels/One.tscn".'),
        root_name: z.string(),
        root_type: z.string().default("Node2D").describe('Root node class, e.g. "Node2D", "Control".'),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, root_name, root_type, project, dry_run }) => {
      try {
        return ok(await createScene(requireProjectRoot(project), scene, root_name, root_type, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "save_scene",
    {
      description:
        "Save a copy of a scene under a new path (a scene variant). Edits made by other tools are written " +
        "immediately, so this tool exists only to branch a scene, and it refuses to overwrite the target.",
      inputSchema: {
        scene: z.string(),
        target: z.string().describe("New path for the copy."),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, target, project, dry_run }) => {
      try {
        return ok(await saveSceneAs(requireProjectRoot(project), scene, target, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerSceneCreateTools } from "./tools/scene-create.js";
// …inside createServer():
  registerSceneCreateTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 7 new tests

- [ ] **Step 5: Commit**

```bash
git add src/tools/scene-create.ts src/server.ts tests/tools/scene-create.test.ts
git commit -m "feat: create_scene and save_scene tools"
```

---

## Task 13: External resource references — attach_script, instance_scene, load_sprite

All three tools share one mechanism: ensure an `ext_resource` block exists for a file, then reference its id
from a node.

**On UIDs:** this server never invents a `uid://` value. Godot derives UIDs from its own generator, and a
fabricated one would collide or dangle. When a `.uid` sidecar exists next to the referenced file — Godot
writes `Player.cs.uid` beside `Player.cs` — its contents are reused. Otherwise the `ext_resource` carries
only `path`, which Godot accepts and resolves. Running `update_project_uids` (Tier B, a later plan) makes
Godot fill in what it wants.

**Files:**
- Create: `src/scene/resources.ts`, `src/tools/resource-refs.ts`
- Modify: `src/server.ts`
- Test: `tests/scene/resources.test.ts`

**Interfaces:**
- Consumes: `SceneBlock`, `getAttr`, `setEntry`, `quote` (Task 6); `buildNodeTree`, `findNode` (Task 7); `readSceneFile`, `writeSceneFile` (Task 8)
- Produces, in `src/scene/resources.ts`:
  - `function makeExtResourceId(blocks: SceneBlock[], resPath: string): string` — deterministic, collision-free within the file
  - `function ensureExtResource(blocks: SceneBlock[], args: { type: string; path: string; uid?: string | null }): string` — returns the id, reusing an existing block when the path already appears
- Produces, in `src/tools/resource-refs.ts`: `registerResourceRefTools(server)`, tools `attach_script`, `instance_scene`, `load_sprite`

- [ ] **Step 1: Write the failing test**

```ts
// tests/scene/resources.test.ts
import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile, getAttr } from "../../src/scene/model.js";
import { ensureExtResource, makeExtResourceId } from "../../src/scene/resources.js";

const SCENE = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://a.gd" id="1_aaa"]

[node name="Root" type="Node2D"]
`;

describe("makeExtResourceId", () => {
  it("is deterministic for the same file and path", () => {
    const blocks = parseSceneFile(SCENE);
    expect(makeExtResourceId(blocks, "res://actors/Player.cs")).toBe(
      makeExtResourceId(blocks, "res://actors/Player.cs")
    );
  });

  it("does not collide with an existing id", () => {
    const blocks = parseSceneFile(SCENE);
    expect(makeExtResourceId(blocks, "res://a.gd")).not.toBe("1_aaa");
  });

  it("derives a readable id from the file name", () => {
    const blocks = parseSceneFile(SCENE);
    expect(makeExtResourceId(blocks, "res://actors/Player.cs")).toMatch(/^\d+_player$/);
  });
});

describe("ensureExtResource", () => {
  it("adds a new ext_resource block and returns its id", () => {
    const blocks = parseSceneFile(SCENE);
    const id = ensureExtResource(blocks, { type: "PackedScene", path: "res://actors/GasCan.tscn" });
    const out = serializeSceneFile(blocks);
    expect(out).toContain(`[ext_resource type="PackedScene" path="res://actors/GasCan.tscn" id="${id}"]`);
  });

  it("reuses the existing block when the path is already referenced", () => {
    const blocks = parseSceneFile(SCENE);
    const before = blocks.filter((b) => b.type === "ext_resource").length;
    expect(ensureExtResource(blocks, { type: "Script", path: "res://a.gd" })).toBe("1_aaa");
    expect(blocks.filter((b) => b.type === "ext_resource").length).toBe(before);
  });

  it("includes uid when one is supplied", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://b.cs", uid: "uid://xyz" });
    expect(serializeSceneFile(blocks)).toContain('uid="uid://xyz"');
  });

  it("omits uid entirely when none is supplied", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://b.cs" });
    const line = serializeSceneFile(blocks).split("\n").find((l) => l.includes("res://b.cs"))!;
    expect(line).not.toContain("uid=");
  });

  it("increments load_steps on the scene header", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://b.cs" });
    expect(getAttr(blocks.find((b) => b.type === "gd_scene")!, "load_steps")).toBe("3");
  });

  it("inserts the new block after existing ext_resources and before the first node", () => {
    const blocks = parseSceneFile(SCENE);
    ensureExtResource(blocks, { type: "Script", path: "res://b.cs" });
    const out = serializeSceneFile(blocks);
    expect(out.indexOf("res://b.cs")).toBeGreaterThan(out.indexOf("res://a.gd"));
    expect(out.indexOf("res://b.cs")).toBeLessThan(out.indexOf("[node"));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scene/resources.test.ts`
Expected: FAIL — cannot resolve `../../src/scene/resources.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/scene/resources.ts
import { getAttr, quote, type SceneBlock } from "./model.js";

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

  const block: SceneBlock = { raw: null, type: "ext_resource", attrs, entries: [], trailing: [""] };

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
    header.attrs.load_steps = String(Number.isFinite(current) ? current + 1 : 2);
    header.raw = null;
  }

  return id;
}
```

```ts
// src/tools/resource-refs.ts
import fs from "node:fs";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { setEntry, quote } from "../scene/model.js";
import { buildNodeTree, findNode, joinNodePath } from "../scene/tree.js";
import { ensureExtResource } from "../scene/resources.js";
import { makeNodeBlock, insertNodeBlock } from "../scene/edit.js";
import { readSceneFile, writeSceneFile } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

/** Godot writes "Player.cs.uid" beside "Player.cs". Reuse it; never invent one. */
function readSidecarUid(projectRoot: string, resPath: string): string | null {
  try {
    const text = fs.readFileSync(resolveInProject(projectRoot, `${resPath}.uid`), "utf8").trim();
    return text.startsWith("uid://") ? text : null;
  } catch {
    return null;
  }
}

function requireFile(projectRoot: string, resPath: string, what: string): void {
  if (!fs.existsSync(resolveInProject(projectRoot, resPath))) {
    throw new GodotMcpError("PROJECT_NOT_FOUND", `${what} not found: ${resPath}.`);
  }
}

export function registerResourceRefTools(server: McpServer): void {
  server.registerTool(
    "attach_script",
    {
      description:
        "Attach a C# or GDScript file to a node. Reuses the script's .uid sidecar when Godot has written " +
        "one; otherwise references it by path, which Godot resolves.",
      inputSchema: {
        scene: z.string(),
        node: z.string(),
        script: z.string().describe('Script path, e.g. "res://nodes/Player.cs".'),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, node, script, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        requireFile(root, script, "Script");

        const blocks = await readSceneFile(root, scene);
        const target = findNode(buildNodeTree(blocks), node);
        if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);

        const id = ensureExtResource(blocks, {
          type: "Script",
          path: script,
          uid: readSidecarUid(root, script),
        });
        setEntry(blocks[target.blockIndex], "script", `ExtResource(${quote(id)})`);

        return ok(await writeSceneFile(root, scene, blocks, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "instance_scene",
    {
      description: "Add an instance of another scene as a child node.",
      inputSchema: {
        scene: z.string().describe("Scene to edit."),
        instance: z.string().describe("Scene to instance, e.g. \"res://actors/GasCan.tscn\"."),
        name: z.string().describe("Name for the new child node."),
        parent: z.string().default("."),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, instance, name, parent, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        requireFile(root, instance, "Scene to instance");

        const blocks = await readSceneFile(root, scene);
        const tree = buildNodeTree(blocks);
        if (!findNode(tree, parent)) {
          throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${parent}" in ${scene}.`);
        }
        const newPath = joinNodePath(parent, name);
        if (findNode(tree, newPath)) {
          throw new GodotMcpError("NODE_NOT_FOUND", `A node already exists at "${newPath}" in ${scene}.`);
        }

        const id = ensureExtResource(blocks, {
          type: "PackedScene",
          path: instance,
          uid: readSidecarUid(root, instance),
        });

        const block = makeNodeBlock({ name, parent });
        block.attrs.instance = `ExtResource(${quote(id)})`;
        insertNodeBlock(blocks, block);

        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({ ...result, node: newPath });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "load_sprite",
    {
      description: "Set the texture of a Sprite2D (or any node with a `texture` property) to an image file.",
      inputSchema: {
        scene: z.string(),
        node: z.string(),
        texture: z.string().describe('Image path, e.g. "res://art/player.png".'),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, node, texture, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        requireFile(root, texture, "Texture");

        const blocks = await readSceneFile(root, scene);
        const target = findNode(buildNodeTree(blocks), node);
        if (!target) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);

        const id = ensureExtResource(blocks, {
          type: "Texture2D",
          path: texture,
          uid: readSidecarUid(root, texture),
        });
        setEntry(blocks[target.blockIndex], "texture", `ExtResource(${quote(id)})`);

        return ok(await writeSceneFile(root, scene, blocks, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerResourceRefTools } from "./tools/resource-refs.js";
// …inside createServer():
  registerResourceRefTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 10 new tests

- [ ] **Step 5: Commit**

```bash
git add src/scene/resources.ts src/tools/resource-refs.ts src/server.ts tests/scene/resources.test.ts
git commit -m "feat: attach_script, instance_scene and load_sprite tools"
```

---

## Task 14: Script tools

**Files:**
- Create: `src/scripts/templates.ts`, `src/tools/scripts.ts`
- Modify: `src/server.ts`
- Test: `tests/scripts/templates.test.ts`, `tests/tools/scripts.test.ts`

**Interfaces:**
- Consumes: `writeTextFile` (Task 8); `resolveInProject` (Task 3); `readSceneSummary` (Task 9)
- Produces, in `src/scripts/templates.ts` (pure):
  - `type ScriptLanguage = "csharp" | "gdscript"`
  - `function languageForPath(resPath: string): ScriptLanguage` — by extension
  - `function classNameForPath(resPath: string): string` — `res://nodes/fire_grid.cs` → `FireGrid`
  - `function renderTemplate(args: { language: ScriptLanguage; className: string; baseType: string; namespace?: string; ready?: boolean; process?: boolean; physicsProcess?: boolean; input?: boolean }): string`
- Produces, in `src/tools/scripts.ts`: `registerScriptTools(server)`, tools `read_script`, `write_script`, `script_template`

C# templates must emit `partial` — Godot's source generators add a second half of every script class, and a
non-partial class fails to compile with an error that does not mention the missing keyword.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/scripts/templates.test.ts
import { describe, it, expect } from "vitest";
import { languageForPath, classNameForPath, renderTemplate } from "../../src/scripts/templates.js";

describe("languageForPath", () => {
  it("recognises C#", () => expect(languageForPath("res://a/B.cs")).toBe("csharp"));
  it("recognises GDScript", () => expect(languageForPath("res://a/b.gd")).toBe("gdscript"));
});

describe("classNameForPath", () => {
  it("uses the file stem as written when already PascalCase", () => {
    expect(classNameForPath("res://nodes/FireGridNode.cs")).toBe("FireGridNode");
  });
  it("converts snake_case to PascalCase", () => {
    expect(classNameForPath("res://nodes/fire_grid_node.gd")).toBe("FireGridNode");
  });
});

describe("renderTemplate — C#", () => {
  const out = renderTemplate({ language: "csharp", className: "Player", baseType: "CharacterBody2D", ready: true });

  it("declares a partial class, which Godot's source generators require", () => {
    expect(out).toContain("public partial class Player : CharacterBody2D");
  });
  it("imports Godot", () => expect(out).toContain("using Godot;"));
  it("emits _Ready with the override keyword", () => expect(out).toContain("public override void _Ready()"));
  it("omits _Process when not requested", () => expect(out).not.toContain("_Process"));

  it("wraps in a namespace when asked", () => {
    const ns = renderTemplate({ language: "csharp", className: "P", baseType: "Node", namespace: "Pyro3.Nodes" });
    expect(ns).toContain("namespace Pyro3.Nodes;");
  });

  it("emits _Process with a double delta, matching the C# binding", () => {
    const p = renderTemplate({ language: "csharp", className: "P", baseType: "Node", process: true });
    expect(p).toContain("public override void _Process(double delta)");
  });
});

describe("renderTemplate — GDScript", () => {
  const out = renderTemplate({ language: "gdscript", className: "Player", baseType: "CharacterBody2D", ready: true });

  it("extends the base type", () => expect(out).toContain("extends CharacterBody2D"));
  it("emits a typed _ready", () => expect(out).toContain("func _ready() -> void:"));
  it("uses tabs, which is Godot's own convention", () => expect(out).toContain("\n\tpass"));
  it("emits _physics_process with a float delta when asked", () => {
    const p = renderTemplate({ language: "gdscript", className: "P", baseType: "Node", physicsProcess: true });
    expect(p).toContain("func _physics_process(delta: float) -> void:");
  });
});
```

```ts
// tests/tools/scripts.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readScriptText, writeScriptText } from "../../src/tools/scripts.js";
import { GodotMcpError } from "../../src/core/errors.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-script-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.mkdirSync(path.join(root, "nodes"));
  fs.writeFileSync(path.join(root, "nodes", "Player.cs"), "using Godot;\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("readScriptText", () => {
  it("reads a script", async () => {
    expect(await readScriptText(root, "res://nodes/Player.cs")).toBe("using Godot;\n");
  });
  it("raises for a missing script", async () => {
    await expect(readScriptText(root, "res://nodes/Nope.cs")).rejects.toThrow(GodotMcpError);
  });
});

describe("writeScriptText", () => {
  it("overwrites an existing script", async () => {
    const result = await writeScriptText(root, "res://nodes/Player.cs", "// new\n", false);
    expect(result.written).toBe(true);
    expect(fs.readFileSync(path.join(root, "nodes", "Player.cs"), "utf8")).toBe("// new\n");
  });

  it("creates a new script in a new directory", async () => {
    await writeScriptText(root, "res://deep/New.gd", "extends Node\n", false);
    expect(fs.existsSync(path.join(root, "deep", "New.gd"))).toBe(true);
  });

  it("honours dry_run", async () => {
    const result = await writeScriptText(root, "res://nodes/Player.cs", "// new\n", true);
    expect(result.written).toBe(false);
    expect(result.diff).toContain("+// new");
    expect(fs.readFileSync(path.join(root, "nodes", "Player.cs"), "utf8")).toBe("using Godot;\n");
  });

  it("rejects a path outside the project", async () => {
    await expect(writeScriptText(root, "res://../evil.gd", "x", false)).rejects.toThrow(GodotMcpError);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/scripts/ tests/tools/scripts.test.ts`
Expected: FAIL — cannot resolve `../../src/scripts/templates.js`

- [ ] **Step 3: Write the implementation**

```ts
// src/scripts/templates.ts
export type ScriptLanguage = "csharp" | "gdscript";

export function languageForPath(resPath: string): ScriptLanguage {
  return resPath.toLowerCase().endsWith(".cs") ? "csharp" : "gdscript";
}

export function classNameForPath(resPath: string): string {
  const file = resPath.split("/").pop() ?? resPath;
  const stem = file.replace(/\.[^.]+$/, "");
  if (!stem.includes("_") && /^[A-Z]/.test(stem)) return stem;
  return stem
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

export interface TemplateArgs {
  language: ScriptLanguage;
  className: string;
  baseType: string;
  namespace?: string;
  ready?: boolean;
  process?: boolean;
  physicsProcess?: boolean;
  input?: boolean;
}

function renderCsharp(a: TemplateArgs): string {
  const body: string[] = [];
  if (a.ready) body.push("    public override void _Ready()\n    {\n    }");
  if (a.process) body.push("    public override void _Process(double delta)\n    {\n    }");
  if (a.physicsProcess) body.push("    public override void _PhysicsProcess(double delta)\n    {\n    }");
  if (a.input) body.push("    public override void _Input(InputEvent @event)\n    {\n    }");

  const head = a.namespace ? `using Godot;\n\nnamespace ${a.namespace};\n\n` : "using Godot;\n\n";
  const inner = body.length > 0 ? `\n${body.join("\n\n")}\n` : "\n";
  return `${head}public partial class ${a.className} : ${a.baseType}\n{${inner}}\n`;
}

function renderGdscript(a: TemplateArgs): string {
  const body: string[] = [];
  if (a.ready) body.push("func _ready() -> void:\n\tpass");
  if (a.process) body.push("func _process(delta: float) -> void:\n\tpass");
  if (a.physicsProcess) body.push("func _physics_process(delta: float) -> void:\n\tpass");
  if (a.input) body.push("func _input(event: InputEvent) -> void:\n\tpass");

  const head = `extends ${a.baseType}\n`;
  return body.length > 0 ? `${head}\n\n${body.join("\n\n\n")}\n` : head;
}

export function renderTemplate(args: TemplateArgs): string {
  return args.language === "csharp" ? renderCsharp(args) : renderGdscript(args);
}
```

```ts
// src/tools/scripts.ts
import fs from "node:fs/promises";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import { writeTextFile, type WriteResult } from "../scene/io.js";
import { classNameForPath, languageForPath, renderTemplate } from "../scripts/templates.js";
import { readSceneSummary } from "./scene-read.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export async function readScriptText(projectRoot: string, script: string): Promise<string> {
  const abs = resolveInProject(projectRoot, script);
  try {
    return await fs.readFile(abs, "utf8");
  } catch {
    throw new GodotMcpError("PROJECT_NOT_FOUND", `No such script: ${script} (looked at ${abs}).`);
  }
}

export async function writeScriptText(
  projectRoot: string,
  script: string,
  text: string,
  dryRun: boolean
): Promise<WriteResult> {
  return writeTextFile(projectRoot, script, text, dryRun);
}

export function registerScriptTools(server: McpServer): void {
  server.registerTool(
    "read_script",
    {
      description:
        "Read a script by path, or by the node it is attached to. Supply either `script`, or both `scene` and `node`.",
      inputSchema: {
        script: z.string().optional(),
        scene: z.string().optional(),
        node: z.string().optional(),
        project: z.string().optional(),
      },
    },
    async ({ script, scene, node, project }) => {
      try {
        const root = requireProjectRoot(project);
        let target = script ?? null;

        if (!target) {
          if (!scene || !node) {
            throw new GodotMcpError(
              "NODE_NOT_FOUND",
              "Supply `script`, or both `scene` and `node` to locate the attached script."
            );
          }
          const summary = await readSceneSummary(root, scene);
          const found = summary.nodes.find((n) => n.path === node);
          if (!found) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);
          if (!found.script) {
            throw new GodotMcpError("NODE_NOT_FOUND", `Node "${node}" in ${scene} has no script attached.`);
          }
          target = found.script;
        }

        return ok({ path: target, text: await readScriptText(root, target) });
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "write_script",
    {
      description: "Create or overwrite a script file. Works for both C# and GDScript.",
      inputSchema: {
        script: z.string(),
        text: z.string(),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ script, text, project, dry_run }) => {
      try {
        return ok(await writeScriptText(requireProjectRoot(project), script, text, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "script_template",
    {
      description:
        "Generate idiomatic script boilerplate. C# output is a `partial` class, which Godot's source " +
        "generators require. Returns the text; pass `script` to also write it.",
      inputSchema: {
        script: z.string().describe("Target path; its extension selects C# or GDScript."),
        base_type: z.string().default("Node").describe('Base class, e.g. "Node2D", "CharacterBody2D".'),
        class_name: z.string().optional().describe("Defaults to the file stem in PascalCase."),
        namespace: z.string().optional().describe("C# only."),
        ready: z.boolean().default(true),
        process: z.boolean().default(false),
        physics_process: z.boolean().default(false),
        input: z.boolean().default(false),
        write: z.boolean().default(false).describe("Write the file as well as returning the text."),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async (args) => {
      try {
        const root = requireProjectRoot(args.project);
        const text = renderTemplate({
          language: languageForPath(args.script),
          className: args.class_name ?? classNameForPath(args.script),
          baseType: args.base_type,
          namespace: args.namespace,
          ready: args.ready,
          process: args.process,
          physicsProcess: args.physics_process,
          input: args.input,
        });

        if (!args.write) return ok({ path: args.script, text });
        const result = await writeScriptText(root, args.script, text, args.dry_run);
        return ok({ ...result, text });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerScriptTools } from "./tools/scripts.js";
// …inside createServer():
  registerScriptTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 18 new tests

- [ ] **Step 5: Commit**

```bash
git add src/scripts/templates.ts src/tools/scripts.ts src/server.ts tests/scripts/ tests/tools/scripts.test.ts
git commit -m "feat: read_script, write_script and script_template tools"
```

---

## Task 15: Project configuration tools

`project.godot` uses the same section format as scenes, so the Task 6 parser handles it unchanged. A setting
is addressed as `section/key`, e.g. `application/config/name`, matching how Godot itself names settings.

`set_input_action` is **not** in this task — see "Deviation from the spec" above.

**Files:**
- Create: `src/tools/project-config.ts`
- Modify: `src/server.ts`
- Test: `tests/tools/project-config.test.ts`

**Interfaces:**
- Consumes: `parseSceneFile`, `serializeSceneFile`, `getEntry`, `setEntry`, `removeEntry`, `quote` (Task 6); `writeTextFile` (Task 8)
- Produces:
  - `async function getProjectSettings(projectRoot: string): Promise<Record<string, string>>`
  - `async function setProjectSetting(projectRoot, key: string, value: string | null, dryRun): Promise<WriteResult>`
  - `async function listAutoloads(projectRoot): Promise<Array<{ name: string; path: string; singleton: boolean }>>`
  - `async function setAutoload(projectRoot, name, path: string | null, dryRun): Promise<WriteResult>` — null removes
  - `async function listInputActions(projectRoot): Promise<Array<{ name: string; raw: string }>>`
  - `function registerProjectConfigTools(server: McpServer): void`

- [ ] **Step 1: Write the failing test**

```ts
// tests/tools/project-config.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getProjectSettings, setProjectSetting, listAutoloads, setAutoload, listInputActions,
} from "../../src/tools/project-config.js";

const PROJECT = `config_version=5

[application]

config/name="Pyro3"
run/main_scene="res://scenes/MainMenu.tscn"

[autoload]

GameState="*res://autoload/GameState.cs"
Settings="res://autoload/Settings.cs"

[input]

move_left={
"deadzone": 0.2,
"events": []
}
`;

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-cfg-"));
  fs.writeFileSync(path.join(root, "project.godot"), PROJECT);
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("getProjectSettings", () => {
  it("flattens section and key into Godot's setting names", async () => {
    const settings = await getProjectSettings(root);
    expect(settings["application/config/name"]).toBe('"Pyro3"');
    expect(settings["application/run/main_scene"]).toBe('"res://scenes/MainMenu.tscn"');
  });

  it("keeps top-level keys unprefixed", async () => {
    expect((await getProjectSettings(root))["config_version"]).toBe("5");
  });
});

describe("setProjectSetting", () => {
  it("updates an existing setting", async () => {
    await setProjectSetting(root, "application/config/name", '"Renamed"', false);
    expect((await getProjectSettings(root))["application/config/name"]).toBe('"Renamed"');
  });

  it("adds a key to an existing section", async () => {
    await setProjectSetting(root, "application/config/version", '"1.0"', false);
    expect((await getProjectSettings(root))["application/config/version"]).toBe('"1.0"');
  });

  it("creates a section that did not exist", async () => {
    await setProjectSetting(root, "display/window/size/viewport_width", "640", false);
    expect(fs.readFileSync(path.join(root, "project.godot"), "utf8")).toContain("[display]");
    expect((await getProjectSettings(root))["display/window/size/viewport_width"]).toBe("640");
  });

  it("honours dry_run", async () => {
    const result = await setProjectSetting(root, "application/config/name", '"X"', true);
    expect(result.written).toBe(false);
    expect(fs.readFileSync(path.join(root, "project.godot"), "utf8")).toBe(PROJECT);
  });
});

describe("autoloads", () => {
  it("lists autoloads and flags singletons", async () => {
    expect(await listAutoloads(root)).toEqual([
      { name: "GameState", path: "res://autoload/GameState.cs", singleton: true },
      { name: "Settings", path: "res://autoload/Settings.cs", singleton: false },
    ]);
  });

  it("adds an autoload as a singleton by default", async () => {
    await setAutoload(root, "Audio", "res://autoload/Audio.cs", false);
    const found = (await listAutoloads(root)).find((a) => a.name === "Audio");
    expect(found).toEqual({ name: "Audio", path: "res://autoload/Audio.cs", singleton: true });
  });

  it("removes an autoload when path is null", async () => {
    await setAutoload(root, "Settings", null, false);
    expect((await listAutoloads(root)).map((a) => a.name)).toEqual(["GameState"]);
  });
});

describe("listInputActions", () => {
  it("lists action names with their raw definitions", async () => {
    const actions = await listInputActions(root);
    expect(actions.map((a) => a.name)).toEqual(["move_left"]);
    expect(actions[0].raw).toContain('"deadzone": 0.2');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/tools/project-config.test.ts`
Expected: FAIL — cannot resolve `../../src/tools/project-config.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/tools/project-config.ts
import fs from "node:fs/promises";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import {
  parseSceneFile, serializeSceneFile, setEntry, removeEntry, ensureTrailingBlankLine, quote, unquote,
  type SceneBlock,
} from "../scene/model.js";
import { writeTextFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

const FILE = "res://project.godot";

async function readProjectBlocks(projectRoot: string): Promise<SceneBlock[]> {
  const abs = resolveInProject(projectRoot, FILE);
  try {
    return parseSceneFile(await fs.readFile(abs, "utf8"));
  } catch {
    throw new GodotMcpError("PROJECT_NOT_FOUND", `No project.godot at ${abs}.`);
  }
}

function sectionOf(block: SceneBlock): string | null {
  return block.type;
}

export async function getProjectSettings(projectRoot: string): Promise<Record<string, string>> {
  const blocks = await readProjectBlocks(projectRoot);
  const out: Record<string, string> = {};
  for (const block of blocks) {
    const section = sectionOf(block);
    for (const e of block.entries) out[section ? `${section}/${e.key}` : e.key] = e.value;
  }
  return out;
}

function splitSetting(key: string): { section: string | null; entryKey: string } {
  const i = key.indexOf("/");
  if (i === -1) return { section: null, entryKey: key };
  return { section: key.slice(0, i), entryKey: key.slice(i + 1) };
}

function findOrCreateSection(blocks: SceneBlock[], section: string | null): SceneBlock {
  // Top-level keys live in the preamble: the leading block with no heading. A real project.godot
  // always opens with `config_version=N`, so its preamble is non-empty and is retained by the
  // parser. Guard anyway rather than trusting blocks[0] to be headingless.
  if (section === null) {
    const preamble = blocks[0];
    if (preamble && preamble.type === null) return preamble;
    const fresh: SceneBlock = { raw: null, type: null, attrs: {}, entries: [], trailing: [] };
    blocks.unshift(fresh);
    return fresh;
  }

  const existing = blocks.find((b) => b.type === section);
  if (existing) return existing;

  // Godot writes a blank line between a section heading and its first key, so this block keeps
  // `trailing: [""]` — under the corrected model, `trailing` is exactly the lines that sit
  // between the heading and the first entry.
  const block: SceneBlock = { raw: null, type: section, attrs: {}, entries: [], trailing: [""] };
  const previous = blocks.at(-1);
  if (previous) ensureTrailingBlankLine(previous);
  blocks.push(block);
  return block;
}

async function writeProjectBlocks(
  projectRoot: string,
  blocks: SceneBlock[],
  dryRun: boolean
): Promise<WriteResult> {
  return writeTextFile(projectRoot, FILE, serializeSceneFile(blocks), dryRun);
}

export async function setProjectSetting(
  projectRoot: string,
  key: string,
  value: string | null,
  dryRun: boolean
): Promise<WriteResult> {
  const blocks = await readProjectBlocks(projectRoot);
  const { section, entryKey } = splitSetting(key);
  const block = findOrCreateSection(blocks, section);
  if (value === null) removeEntry(block, entryKey);
  else setEntry(block, entryKey, value);
  return writeProjectBlocks(projectRoot, blocks, dryRun);
}

export async function listAutoloads(
  projectRoot: string
): Promise<Array<{ name: string; path: string; singleton: boolean }>> {
  const blocks = await readProjectBlocks(projectRoot);
  const section = blocks.find((b) => b.type === "autoload");
  if (!section) return [];

  return section.entries.map((e) => {
    const raw = unquote(e.value) ?? "";
    const singleton = raw.startsWith("*");
    return { name: e.key, path: singleton ? raw.slice(1) : raw, singleton };
  });
}

export async function setAutoload(
  projectRoot: string,
  name: string,
  scriptPath: string | null,
  dryRun: boolean,
  singleton = true
): Promise<WriteResult> {
  const blocks = await readProjectBlocks(projectRoot);
  const section = findOrCreateSection(blocks, "autoload");
  if (scriptPath === null) removeEntry(section, name);
  else setEntry(section, name, quote(`${singleton ? "*" : ""}${scriptPath}`));
  return writeProjectBlocks(projectRoot, blocks, dryRun);
}

export async function listInputActions(
  projectRoot: string
): Promise<Array<{ name: string; raw: string }>> {
  const blocks = await readProjectBlocks(projectRoot);
  const section = blocks.find((b) => b.type === "input");
  return section ? section.entries.map((e) => ({ name: e.key, raw: e.value })) : [];
}

export function registerProjectConfigTools(server: McpServer): void {
  server.registerTool(
    "get_project_settings",
    {
      description: 'Read every project setting, keyed the way Godot names them, e.g. "application/config/name".',
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      try {
        return ok(await getProjectSettings(requireProjectRoot(project)));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "set_project_setting",
    {
      description:
        'Set or remove one project setting. `value` is a raw literal as stored in project.godot — ' +
        '"640", "\\"Pyro3\\"". Omit `value` to remove the setting. Creates the section if needed.',
      inputSchema: {
        key: z.string().describe('e.g. "display/window/size/viewport_width".'),
        value: z.string().optional(),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ key, value, project, dry_run }) => {
      try {
        return ok(await setProjectSetting(requireProjectRoot(project), key, value ?? null, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "list_autoloads",
    {
      description: "List autoload singletons: name, script path, and whether it is registered as a singleton.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      try {
        return ok(await listAutoloads(requireProjectRoot(project)));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "add_autoload",
    {
      description: "Register an autoload. Registers it as a singleton unless `singleton` is false.",
      inputSchema: {
        name: z.string(),
        path: z.string().describe('Script or scene path, e.g. "res://autoload/GameState.cs".'),
        singleton: z.boolean().default(true),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ name, path: scriptPath, singleton, project, dry_run }) => {
      try {
        return ok(await setAutoload(requireProjectRoot(project), name, scriptPath, dry_run, singleton));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "remove_autoload",
    {
      description: "Remove an autoload registration.",
      inputSchema: {
        name: z.string(),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ name, project, dry_run }) => {
      try {
        return ok(await setAutoload(requireProjectRoot(project), name, null, dry_run));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "list_input_actions",
    {
      description:
        "List input actions with their raw definitions. Read-only: writing input events is deferred until " +
        "Godot's InputEvent serialization has been probed rather than guessed.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      try {
        return ok(await listInputActions(requireProjectRoot(project)));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerProjectConfigTools } from "./tools/project-config.js";
// …inside createServer():
  registerProjectConfigTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 10 new tests

- [ ] **Step 5: Commit**

```bash
git add src/tools/project-config.ts src/server.ts tests/tools/project-config.test.ts
git commit -m "feat: project settings, autoload and input action tools"
```

---

## Task 16: Resource creation and UID reading

**Files:**
- Create: `src/tools/resources.ts`
- Modify: `src/server.ts`
- Test: `tests/tools/resources.test.ts`

**Interfaces:**
- Consumes: `parseSceneFile`, `serializeSceneFile`, `getAttr` (Task 6); `writeTextFile` (Task 8); `resolveInProject` (Task 3)
- Produces:
  - `async function createResource(projectRoot, resPath, type, properties: Record<string,string>, dryRun): Promise<WriteResult>`
  - `async function readUid(projectRoot, resPath): Promise<{ path: string; uid: string | null; source: "sidecar" | "header" | "none" }>`
  - `function registerResourceTools(server: McpServer): void`

`get_uid` reads a UID; it never generates one. Scripts and imported assets carry a `.uid` sidecar written by
Godot; scenes and resources carry `uid=` in their header. When neither exists the tool reports `none` rather
than inventing a value.

- [ ] **Step 1: Write the failing test**

```ts
// tests/tools/resources.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createResource, readUid } from "../../src/tools/resources.js";
import { GodotMcpError } from "../../src/core/errors.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-res-"));
  fs.writeFileSync(path.join(root, "project.godot"), "config_version=5\n");
  fs.writeFileSync(path.join(root, "Player.cs"), "using Godot;\n");
  fs.writeFileSync(path.join(root, "Player.cs.uid"), "uid://bxyz123\n");
  fs.writeFileSync(path.join(root, "Level.tscn"), '[gd_scene format=3 uid="uid://cabc456"]\n');
  fs.writeFileSync(path.join(root, "Plain.gd"), "extends Node\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("createResource", () => {
  it("writes a gd_resource header and a resource section", async () => {
    await createResource(root, "res://Tuning.tres", "Resource", { speed: "4.5" }, false);
    expect(fs.readFileSync(path.join(root, "Tuning.tres"), "utf8")).toBe(
      '[gd_resource type="Resource" format=3]\n\n[resource]\nspeed = 4.5\n'
    );
  });

  it("writes an empty resource section when there are no properties", async () => {
    await createResource(root, "res://Empty.tres", "Resource", {}, false);
    expect(fs.readFileSync(path.join(root, "Empty.tres"), "utf8")).toBe(
      '[gd_resource type="Resource" format=3]\n\n[resource]\n'
    );
  });

  it("refuses to overwrite", async () => {
    await createResource(root, "res://A.tres", "Resource", {}, false);
    await expect(createResource(root, "res://A.tres", "Resource", {}, false)).rejects.toThrow(GodotMcpError);
  });

  it("honours dry_run", async () => {
    const result = await createResource(root, "res://B.tres", "Resource", {}, true);
    expect(result.written).toBe(false);
    expect(fs.existsSync(path.join(root, "B.tres"))).toBe(false);
  });
});

describe("readUid", () => {
  it("reads a .uid sidecar", async () => {
    expect(await readUid(root, "res://Player.cs")).toEqual({
      path: "res://Player.cs", uid: "uid://bxyz123", source: "sidecar",
    });
  });

  it("reads a uid from a scene header", async () => {
    expect(await readUid(root, "res://Level.tscn")).toEqual({
      path: "res://Level.tscn", uid: "uid://cabc456", source: "header",
    });
  });

  it("reports none rather than inventing a uid", async () => {
    expect(await readUid(root, "res://Plain.gd")).toEqual({
      path: "res://Plain.gd", uid: null, source: "none",
    });
  });

  it("raises for a file that does not exist", async () => {
    await expect(readUid(root, "res://Nope.gd")).rejects.toThrow(GodotMcpError);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/tools/resources.test.ts`
Expected: FAIL — cannot resolve `../../src/tools/resources.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/tools/resources.ts
import fs from "node:fs";
import fsp from "node:fs/promises";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { resolveInProject } from "../core/paths.js";
import {
  parseSceneFile, serializeSceneFile, getAttr, setEntry, ensureTrailingBlankLine, quote, type SceneBlock,
} from "../scene/model.js";
import { writeTextFile, type WriteResult } from "../scene/io.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export async function createResource(
  projectRoot: string,
  resPath: string,
  type: string,
  properties: Record<string, string>,
  dryRun: boolean
): Promise<WriteResult> {
  if (fs.existsSync(resolveInProject(projectRoot, resPath))) {
    throw new GodotMcpError(
      "PATH_OUTSIDE_PROJECT",
      `${resPath} already exists. Refusing to overwrite it.`
    );
  }

  const header: SceneBlock = {
    raw: null,
    type: "gd_resource",
    attrs: { type: quote(type), format: "3" },
    entries: [],
    trailing: [""],
  };
  // Build the body with setEntry so each entry is well-formed, then put the file's final
  // newline after the last entry rather than between the heading and the first entry.
  const body: SceneBlock = { raw: null, type: "resource", attrs: {}, entries: [], trailing: [] };
  for (const [key, value] of Object.entries(properties)) setEntry(body, key, value);
  ensureTrailingBlankLine(body);

  return writeTextFile(projectRoot, resPath, serializeSceneFile([header, body]), dryRun);
}

export async function readUid(
  projectRoot: string,
  resPath: string
): Promise<{ path: string; uid: string | null; source: "sidecar" | "header" | "none" }> {
  const abs = resolveInProject(projectRoot, resPath);
  if (!fs.existsSync(abs)) {
    throw new GodotMcpError("PROJECT_NOT_FOUND", `No such file: ${resPath} (looked at ${abs}).`);
  }

  try {
    const sidecar = (await fsp.readFile(`${abs}.uid`, "utf8")).trim();
    if (sidecar.startsWith("uid://")) return { path: resPath, uid: sidecar, source: "sidecar" };
  } catch {
    // No sidecar; fall through to the header.
  }

  if (/\.(tscn|tres)$/i.test(resPath)) {
    const blocks = parseSceneFile(await fsp.readFile(abs, "utf8"));
    const header = blocks.find((b) => b.type === "gd_scene" || b.type === "gd_resource");
    const uid = header ? getAttr(header, "uid") : null;
    if (uid) return { path: resPath, uid, source: "header" };
  }

  return { path: resPath, uid: null, source: "none" };
}

export function registerResourceTools(server: McpServer): void {
  server.registerTool(
    "create_resource",
    {
      description:
        "Create a .tres resource file of a given type. Property values are raw Godot literals. " +
        "Refuses to overwrite an existing file.",
      inputSchema: {
        path: z.string().describe('Target path, e.g. "res://data/Tuning.tres".'),
        type: z.string().describe('Resource class, e.g. "Resource", "Environment".'),
        properties: z.record(z.string()).optional(),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ path: resPath, type, properties, project, dry_run }) => {
      try {
        const result = await createResource(
          requireProjectRoot(project), resPath, type, properties ?? {}, dry_run
        );
        return ok(result);
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "get_uid",
    {
      description:
        "Read a file's Godot UID from its .uid sidecar or its resource header. Reports source \"none\" when " +
        "the file has no UID; this tool never generates one.",
      inputSchema: { path: z.string(), project: z.string().optional() },
    },
    async ({ path: resPath, project }) => {
      try {
        return ok(await readUid(requireProjectRoot(project), resPath));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerResourceTools } from "./tools/resources.js";
// …inside createServer():
  registerResourceTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 8 new tests

- [ ] **Step 5: Commit**

```bash
git add src/tools/resources.ts src/server.ts tests/tools/resources.test.ts
git commit -m "feat: create_resource and get_uid tools"
```

---

## Task 17: Project discovery tools

**Files:**
- Create: `src/tools/projects.ts`
- Modify: `src/server.ts`
- Test: `tests/tools/projects.test.ts`

**Interfaces:**
- Consumes: `getProjectSettings` (Task 15); `findProjectRoot` (Task 4)
- Produces:
  - `function listProjectsUnder(dir: string, maxDepth?: number): string[]`
  - `async function describeProject(projectRoot: string): Promise<ProjectInfo>` where `interface ProjectInfo { root: string; name: string | null; mainScene: string | null; features: string | null; counts: { scenes: number; scripts: { gdscript: number; csharp: number }; resources: number } }`
  - `function registerProjectTools(server: McpServer): void`

- [ ] **Step 1: Write the failing test**

```ts
// tests/tools/projects.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listProjectsUnder, describeProject } from "../../src/tools/projects.js";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-proj-"));

  const game = path.join(root, "game");
  fs.mkdirSync(path.join(game, "scenes"), { recursive: true });
  fs.mkdirSync(path.join(game, "nodes"), { recursive: true });
  fs.mkdirSync(path.join(game, ".godot"), { recursive: true });
  fs.writeFileSync(
    path.join(game, "project.godot"),
    'config_version=5\n\n[application]\n\nconfig/name="Pyro3"\nrun/main_scene="res://scenes/MainMenu.tscn"\n'
  );
  fs.writeFileSync(path.join(game, "scenes", "A.tscn"), "[gd_scene format=3]\n");
  fs.writeFileSync(path.join(game, "scenes", "B.tscn"), "[gd_scene format=3]\n");
  fs.writeFileSync(path.join(game, "nodes", "P.cs"), "using Godot;\n");
  fs.writeFileSync(path.join(game, "nodes", "Q.gd"), "extends Node\n");
  fs.writeFileSync(path.join(game, "T.tres"), "[gd_resource type=\"Resource\" format=3]\n");
  // A file inside .godot must not be counted.
  fs.writeFileSync(path.join(game, ".godot", "cached.tscn"), "[gd_scene format=3]\n");

  const other = path.join(root, "other");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, "project.godot"), "config_version=5\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("listProjectsUnder", () => {
  it("finds every project directory", () => {
    const found = listProjectsUnder(root).map((p) => path.basename(p)).sort();
    expect(found).toEqual(["game", "other"]);
  });

  it("returns an empty list when there are none", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "godot-mcp-empty-"));
    expect(listProjectsUnder(empty)).toEqual([]);
    fs.rmSync(empty, { recursive: true, force: true });
  });
});

describe("describeProject", () => {
  it("reports name and main scene from project settings", async () => {
    const info = await describeProject(path.join(root, "game"));
    expect(info.name).toBe("Pyro3");
    expect(info.mainScene).toBe("res://scenes/MainMenu.tscn");
  });

  it("counts scenes, scripts by language, and resources", async () => {
    const info = await describeProject(path.join(root, "game"));
    expect(info.counts).toEqual({
      scenes: 2,
      scripts: { gdscript: 1, csharp: 1 },
      resources: 1,
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/tools/projects.test.ts`
Expected: FAIL — cannot resolve `../../src/tools/projects.js`

- [ ] **Step 3: Write minimal implementation**

```ts
// src/tools/projects.ts
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { unquote } from "../scene/model.js";
import { getProjectSettings } from "./project-config.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

const SKIP_DIRS = new Set([".godot", ".git", "node_modules", "obj", "bin", "vendor", "addons"]);

export function listProjectsUnder(dir: string, maxDepth = 4): string[] {
  const found: string[] = [];

  const walk = (current: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.isFile() && e.name === "project.godot")) {
      found.push(current);
      return; // Godot projects do not nest.
    }
    for (const e of entries) {
      if (e.isDirectory() && !SKIP_DIRS.has(e.name)) walk(path.join(current, e.name), depth + 1);
    }
  };

  walk(path.resolve(dir), 0);
  return found;
}

export interface ProjectInfo {
  root: string;
  name: string | null;
  mainScene: string | null;
  features: string | null;
  counts: { scenes: number; scripts: { gdscript: number; csharp: number }; resources: number };
}

function countFiles(root: string): ProjectInfo["counts"] {
  const counts = { scenes: 0, scripts: { gdscript: 0, csharp: 0 }, resources: 0 };

  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
        continue;
      }
      if (e.name.endsWith(".tscn")) counts.scenes++;
      else if (e.name.endsWith(".tres")) counts.resources++;
      else if (e.name.endsWith(".gd")) counts.scripts.gdscript++;
      else if (e.name.endsWith(".cs")) counts.scripts.csharp++;
    }
  };

  walk(root);
  return counts;
}

export async function describeProject(projectRoot: string): Promise<ProjectInfo> {
  const settings = await getProjectSettings(projectRoot);
  return {
    root: projectRoot,
    name: unquote(settings["application/config/name"]),
    mainScene: unquote(settings["application/run/main_scene"]),
    features: settings["application/config/features"] ?? null,
    counts: countFiles(projectRoot),
  };
}

export function registerProjectTools(server: McpServer): void {
  server.registerTool(
    "list_projects",
    {
      description: "Find Godot projects (directories containing project.godot) beneath a directory.",
      inputSchema: {
        directory: z.string(),
        max_depth: z.number().int().min(1).max(8).default(4),
      },
    },
    async ({ directory, max_depth }) => {
      try {
        return ok(listProjectsUnder(directory, max_depth));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    "get_project_info",
    {
      description: "Report a project's name, main scene, feature tags, and file counts by kind.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      try {
        return ok(await describeProject(requireProjectRoot(project)));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerProjectTools } from "./tools/projects.js";
// …inside createServer():
  registerProjectTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 4 new tests

- [ ] **Step 5: Commit**

```bash
git add src/tools/projects.ts src/server.ts tests/tools/projects.test.ts
git commit -m "feat: list_projects and get_project_info tools"
```

---

## Task 18: rename_node and reference rewriting

Renaming a node changes its path, and a path is how everything else in the file refers to it: descendants
carry it in their `parent` attribute, `[connection]` blocks name it in `from` and `to`, and properties store
it inside `NodePath("…")`. Missing any one of these produces a scene that loads with silently broken wiring.

**Files:**
- Modify: `src/scene/edit.ts` (add reference rewriting)
- Create: `src/tools/node-move.ts`
- Modify: `src/server.ts`
- Test: `tests/scene/references.test.ts`

**Interfaces:**
- Consumes: `SceneBlock`, `getAttr`, `setAttr` (Task 6); `buildNodeTree`, `findNode`, `descendantsOf`, `joinNodePath` (Task 7)
- Produces, added to `src/scene/edit.ts`:
  - `function rewriteNodeReferences(blocks: SceneBlock[], oldPath: string, newPath: string): number` — returns how many references changed; rewrites `parent` attrs, connection `from`/`to`, and `NodePath("…")` values, matching the path itself and any path beneath it
  - `function renameNode(blocks: SceneBlock[], nodePath: string, newName: string): string` — returns the node's new path
- Produces, in `src/tools/node-move.ts`: `registerNodeMoveTools(server)`, tool `rename_node`

- [ ] **Step 1: Write the failing test**

```ts
// tests/scene/references.test.ts
import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile } from "../../src/scene/model.js";
import { rewriteNodeReferences, renameNode } from "../../src/scene/edit.js";
import { buildNodeTree } from "../../src/scene/tree.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[node name="Cam" type="Camera2D" parent="."]
target = NodePath("Walls/Brick")
other = NodePath("Cam")

[connection signal="hit" from="Walls/Brick" to="Cam" method="_on_hit"]
`;

describe("rewriteNodeReferences", () => {
  it("rewrites descendant parent attributes", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toContain("Barriers/Brick");
  });

  it("rewrites NodePath values, including nested paths", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    expect(serializeSceneFile(blocks)).toContain('target = NodePath("Barriers/Brick")');
  });

  it("rewrites connection endpoints", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    expect(serializeSceneFile(blocks)).toContain('from="Barriers/Brick"');
  });

  it("does not touch an unrelated path that merely shares a prefix", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Wall", "Barrier");
    const out = serializeSceneFile(blocks);
    expect(out).toContain('name="Walls"');
    expect(out).toContain('NodePath("Walls/Brick")');
  });

  it("leaves an unrelated NodePath alone", () => {
    const blocks = parseSceneFile(SCENE);
    rewriteNodeReferences(blocks, "Walls", "Barriers");
    expect(serializeSceneFile(blocks)).toContain('other = NodePath("Cam")');
  });

  it("reports how many references it changed", () => {
    const blocks = parseSceneFile(SCENE);
    // Brick's parent attr, the NodePath, and the connection `from`.
    expect(rewriteNodeReferences(blocks, "Walls", "Barriers")).toBe(3);
  });
});

describe("renameNode", () => {
  it("renames the node and returns its new path", () => {
    const blocks = parseSceneFile(SCENE);
    expect(renameNode(blocks, "Walls", "Barriers")).toBe("Barriers");
    const tree = buildNodeTree(parseSceneFile(serializeSceneFile(blocks)));
    expect(tree.map((n) => n.path)).toEqual([".", "Barriers", "Barriers/Brick", "Cam"]);
  });

  it("renames a nested node", () => {
    const blocks = parseSceneFile(SCENE);
    expect(renameNode(blocks, "Walls/Brick", "Block")).toBe("Walls/Block");
    expect(serializeSceneFile(blocks)).toContain('from="Walls/Block"');
  });

  it("renames the root, whose path stays '.'", () => {
    const blocks = parseSceneFile(SCENE);
    expect(renameNode(blocks, ".", "Level")).toBe(".");
    expect(serializeSceneFile(blocks)).toContain('[node name="Level" type="Node2D"]');
  });

  it("throws when the node does not exist", () => {
    expect(() => renameNode(parseSceneFile(SCENE), "Nope", "X")).toThrow();
  });

  it("throws when a sibling already has the new name", () => {
    expect(() => renameNode(parseSceneFile(SCENE), "Walls", "Cam")).toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scene/references.test.ts`
Expected: FAIL — `rewriteNodeReferences` is not exported from `edit.js`

- [ ] **Step 3: Write the implementation**

Append to `src/scene/edit.ts`:

```ts
import { getAttr, setAttr } from "./model.js";
import { childrenOf, joinNodePath } from "./tree.js";
import { GodotMcpError } from "../core/errors.js";

/** True when `candidate` is `base` itself or lives beneath it. */
function matchesPath(candidate: string, base: string): boolean {
  return candidate === base || candidate.startsWith(`${base}/`);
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

    for (const entry of block.entries) {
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

  const isRoot = target.parent === null;
  const newPath = isRoot ? "." : joinNodePath(target.parent, newName);

  if (!isRoot) {
    const clash = childrenOf(tree, target.parent).find(
      (n) => n.name === newName && n.path !== target.path
    );
    if (clash) {
      throw new GodotMcpError("NODE_NOT_FOUND", `"${target.parent}" already has a child named "${newName}".`);
    }
    rewriteNodeReferences(blocks, nodePath, newPath);
  }

  setAttr(blocks[target.blockIndex], "name", newName);
  return newPath;
}
```

Note the ordering inside `renameNode`: references are rewritten *before* the node's own `name` attribute
changes, because `rewriteNodeReferences` matches on the old path, which is still current at that point.

```ts
// src/tools/node-move.ts
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readSceneFile, writeSceneFile } from "../scene/io.js";
import { renameNode } from "../scene/edit.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export function registerNodeMoveTools(server: McpServer): void {
  server.registerTool(
    "rename_node",
    {
      description:
        "Rename a node, updating every reference to it: descendant parent paths, signal connections, and " +
        'NodePath("…") properties.',
      inputSchema: {
        scene: z.string(),
        node: z.string(),
        new_name: z.string(),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, node, new_name, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        const blocks = await readSceneFile(root, scene);
        const newPath = renameNode(blocks, node, new_name);
        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({ ...result, node: newPath });
      } catch (e) {
        return fail(e);
      }
    }
  );
}
```

Add to `src/server.ts`:

```ts
import { registerNodeMoveTools } from "./tools/node-move.js";
// …inside createServer():
  registerNodeMoveTools(server);
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 11 new tests

- [ ] **Step 5: Commit**

```bash
git add src/scene/edit.ts src/tools/node-move.ts src/server.ts tests/scene/references.test.ts
git commit -m "feat: rename_node with full reference rewriting"
```

---

## Task 19: reparent_node

The hardest tool in the catalog, deliberately last. Beyond rewriting references as Task 18 does, moving a
node must also relocate its blocks in the file, because Godot requires a parent to appear before its
children. Three cases must be rejected outright: moving the root, moving a node into its own descendant,
and moving into a parent that already has a child of that name.

**Files:**
- Modify: `src/scene/edit.ts`, `src/tools/node-move.ts`, `src/server.ts` (no new registration needed)
- Test: `tests/scene/reparent.test.ts`

**Interfaces:**
- Consumes: everything from Task 18
- Produces, added to `src/scene/edit.ts`:
  - `function reparentNode(blocks: SceneBlock[], nodePath: string, newParentPath: string): string` — returns the new path

- [ ] **Step 1: Write the failing test**

```ts
// tests/scene/reparent.test.ts
import { describe, it, expect } from "vitest";
import { parseSceneFile, serializeSceneFile } from "../../src/scene/model.js";
import { reparentNode } from "../../src/scene/edit.js";
import { buildNodeTree } from "../../src/scene/tree.js";

const SCENE = `[gd_scene format=3]

[node name="Root" type="Node2D"]

[node name="Walls" type="Node2D" parent="."]

[node name="Brick" type="StaticBody2D" parent="Walls"]

[node name="Shape" type="CollisionShape2D" parent="Walls/Brick"]

[node name="Props" type="Node2D" parent="."]

[node name="Cam" type="Camera2D" parent="."]
target = NodePath("Walls/Brick/Shape")

[connection signal="hit" from="Walls/Brick" to="Cam" method="_on_hit"]
`;

const paths = (blocks: ReturnType<typeof parseSceneFile>) =>
  buildNodeTree(parseSceneFile(serializeSceneFile(blocks))).map((n) => n.path);

describe("reparentNode", () => {
  it("moves a node and its whole subtree", () => {
    const blocks = parseSceneFile(SCENE);
    expect(reparentNode(blocks, "Walls/Brick", "Props")).toBe("Props/Brick");
    expect(paths(blocks)).toEqual([".", "Walls", "Props", "Props/Brick", "Props/Brick/Shape", "Cam"]);
  });

  it("keeps the parent ahead of its children in the file", () => {
    const blocks = parseSceneFile(SCENE);
    reparentNode(blocks, "Walls/Brick", "Props");
    const out = serializeSceneFile(blocks);
    expect(out.indexOf('name="Props"')).toBeLessThan(out.indexOf('name="Brick"'));
    expect(out.indexOf('name="Brick"')).toBeLessThan(out.indexOf('name="Shape"'));
  });

  it("rewrites NodePath references to the moved subtree", () => {
    const blocks = parseSceneFile(SCENE);
    reparentNode(blocks, "Walls/Brick", "Props");
    expect(serializeSceneFile(blocks)).toContain('target = NodePath("Props/Brick/Shape")');
  });

  it("rewrites connection endpoints", () => {
    const blocks = parseSceneFile(SCENE);
    reparentNode(blocks, "Walls/Brick", "Props");
    expect(serializeSceneFile(blocks)).toContain('from="Props/Brick"');
  });

  it("moves a node to the scene root", () => {
    const blocks = parseSceneFile(SCENE);
    expect(reparentNode(blocks, "Walls/Brick", ".")).toBe("Brick");
    expect(paths(blocks)).toContain("Brick/Shape");
  });

  it("refuses to move the root", () => {
    expect(() => reparentNode(parseSceneFile(SCENE), ".", "Props")).toThrow(/root/i);
  });

  it("refuses to move a node into its own descendant", () => {
    expect(() => reparentNode(parseSceneFile(SCENE), "Walls", "Walls/Brick")).toThrow(/descendant/i);
  });

  it("refuses to move a node into itself", () => {
    expect(() => reparentNode(parseSceneFile(SCENE), "Walls", "Walls")).toThrow(/descendant|itself/i);
  });

  it("refuses when the destination already has a child of that name", () => {
    const scene = SCENE.replace(
      '[node name="Props" type="Node2D" parent="."]',
      '[node name="Props" type="Node2D" parent="."]\n\n[node name="Brick" type="Node2D" parent="Props"]'
    );
    expect(() => reparentNode(parseSceneFile(scene), "Walls/Brick", "Props")).toThrow(/already has a child/i);
  });

  it("throws for an unknown destination", () => {
    expect(() => reparentNode(parseSceneFile(SCENE), "Walls/Brick", "Nope")).toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scene/reparent.test.ts`
Expected: FAIL — `reparentNode` is not exported from `edit.js`

- [ ] **Step 3: Write the implementation**

Append to `src/scene/edit.ts`. It needs no new imports — `descendantsOf` arrived with Task 10, and
`matchesPath`, `childrenOf`, `joinNodePath`, and `setAttr` with Task 18:

```ts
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
      "NODE_NOT_FOUND",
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
  if (previous && previous.trailing.at(-1) !== "") previous.trailing.push("");
  blocks.splice(insertAt, 0, ...subtree);

  return newPath;
}
```

Register the tool in `src/tools/node-move.ts`, inside `registerNodeMoveTools`:

```ts
import { renameNode, reparentNode } from "../scene/edit.js";

  server.registerTool(
    "reparent_node",
    {
      description:
        "Move a node and its whole subtree under a different parent, rewriting descendant paths, signal " +
        'connections, and NodePath("…") properties, and reordering the file so parents precede children. ' +
        "Refuses to move the scene root, to move a node into its own descendant, or to collide with an " +
        "existing sibling name.",
      inputSchema: {
        scene: z.string(),
        node: z.string(),
        new_parent: z.string().describe('Destination parent path; "." is the scene root.'),
        project: z.string().optional(),
        dry_run: z.boolean().default(false),
      },
    },
    async ({ scene, node, new_parent, project, dry_run }) => {
      try {
        const root = requireProjectRoot(project);
        const blocks = await readSceneFile(root, scene);
        const newPath = reparentNode(blocks, node, new_parent);
        const result = await writeSceneFile(root, scene, blocks, dry_run);
        return ok({ ...result, node: newPath });
      } catch (e) {
        return fail(e);
      }
    }
  );
```

- [ ] **Step 4: Run the full suite to verify it passes**

Run: `npx vitest run`
Expected: PASS — 10 new tests, and the round-trip corpus still byte-identical

- [ ] **Step 5: Commit**

```bash
git add src/scene/edit.ts src/tools/node-move.ts tests/scene/reparent.test.ts
git commit -m "feat: reparent_node with subtree relocation and reference rewriting"
```

---

## Done criteria

Phase 0 + Phase 1 are complete when:

- `npx vitest run` is green, including the byte-exact round-trip corpus.
- `npm run build` produces `dist/server.js` and the server starts over stdio.
- The server registers these 27 tools: `godot_status`, `read_scene`, `list_nodes`, `add_node`,
  `delete_node`, `get_node_properties`, `update_node_property`, `create_scene`, `save_scene`,
  `attach_script`, `instance_scene`, `load_sprite`, `read_script`, `write_script`, `script_template`,
  `get_project_settings`, `set_project_setting`, `list_autoloads`, `add_autoload`, `remove_autoload`,
  `list_input_actions`, `create_resource`, `get_uid`, `list_projects`, `get_project_info`, `rename_node`,
  `reparent_node`.
- Pointed at pyro3 (`GODOT_PROJECT=/home/blentz/git/pyro3/game`), `read_scene` on each of the project's
  scenes succeeds, and a `dry_run` edit of one of them produces a diff touching only the intended lines.

## What this plan does not cover

Everything requiring a Godot or dotnet process, which is Phase 2 and beyond: `build_csharp`, `run_tests`,
`build_godot_artifacts`, `check_shaders`, `run_project`, `stop_project`, `get_debug_output`,
`update_project_uids`, `export_mesh_library`, `validate_script`, `godot_class_doc`, `search_classes`,
`csharp_script_info`, `validate_node_property`, `capture_screenshot`, `replay_input`, and the Tier C editor
bridge tools. Each gets its own plan.

