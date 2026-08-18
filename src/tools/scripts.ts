import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GodotMcpError } from "../core/errors.js";
import { readTextFile, writeTextFile, type WriteResult } from "../scene/io.js";
import { classNameForPath, languageForPath, renderTemplate } from "../scripts/templates.js";
import { readSceneSummary } from "./scene-read.js";
import { ok, fail, requireProjectRoot } from "./shared.js";

export async function readScriptText(projectRoot: string, script: string): Promise<string> {
  // readTextFile, not fs.readFile: the string-level jail cannot see symlinks, so reading
  // directly would return the contents of an in-project link pointing outside the project.
  return readTextFile(projectRoot, script);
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
        script: z.string().optional().describe(
          'Script path, e.g. "res://nodes/Player.cs". Alternative to `scene`+`node`.'
        ),
        scene: z.string().optional().describe(
          'Scene the node lives in, e.g. "res://scenes/Floor.tscn". Requires `node`; used instead of `script`.'
        ),
        node: z.string().optional().describe(
          'Node path within `scene` whose attached script to read, e.g. "Walls/Brick".'
        ),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
      },
    },
    async ({ script, scene, node, project }) => {
      try {
        const root = requireProjectRoot(project);
        let target = script ?? null;

        if (!target) {
          if (!scene || !node) {
            // FILE_NOT_FOUND, not NODE_NOT_FOUND: this tool's job is to locate a script FILE,
            // and with neither `script` nor `scene`+`node` supplied no file was identified.
            // Nothing here is a claim about a node, so NODE_NOT_FOUND would misdirect the
            // caller into creating one.
            throw new GodotMcpError(
              "FILE_NOT_FOUND",
              "No script identified. Supply `script`, or both `scene` and `node` to locate the attached script."
            );
          }
          const summary = await readSceneSummary(root, scene);
          const found = summary.nodes.find((n) => n.path === node);
          if (!found) throw new GodotMcpError("NODE_NOT_FOUND", `No node at "${node}" in ${scene}.`);
          if (!found.script) {
            // The node WAS found, so NODE_NOT_FOUND is not honest here: it would tell an agent
            // to create the node, when the node is fine and only the script is absent. The
            // missing thing is a script file.
            throw new GodotMcpError(
              "FILE_NOT_FOUND",
              `Node "${node}" in ${scene} exists but has no script attached.`
            );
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
        script: z.string().describe('Target path, e.g. "res://nodes/Player.cs", "res://nodes/player.gd".'),
        text: z.string().describe("Full file contents to write."),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "Return the diff without writing the file when true."
        ),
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
        class_name: z.string().optional().describe(
          "Defaults to the file stem in PascalCase. Required if the stem cannot become a valid C# " +
            'identifier (e.g. it starts with a digit, such as "3d_thing").'
        ),
        namespace: z.string().optional().describe('C# only, e.g. "Pyro3.Nodes".'),
        ready: z.boolean().default(true).describe("Include a `_Ready`/`_ready` override."),
        process: z.boolean().default(false).describe("Include a `_Process`/`_process` override."),
        physics_process: z.boolean().default(false).describe(
          "Include a `_PhysicsProcess`/`_physics_process` override."
        ),
        input: z.boolean().default(false).describe("Include an `_Input`/`_input` override."),
        write: z.boolean().default(false).describe("Write the file as well as returning the text."),
        project: z.string().optional().describe(
          "Project root; defaults to discovery from the working directory. Must itself contain a project.godot."
        ),
        dry_run: z.boolean().default(false).describe(
          "When `write` is true, return the diff without writing the file."
        ),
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
