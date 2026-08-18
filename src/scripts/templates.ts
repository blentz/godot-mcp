import { GodotMcpError } from "../core/errors.js";

export type ScriptLanguage = "csharp" | "gdscript";

export function languageForPath(resPath: string): ScriptLanguage {
  return resPath.toLowerCase().endsWith(".cs") ? "csharp" : "gdscript";
}

const VALID_CSHARP_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Derive a C# class name from a script's file stem. A stem that begins with a digit or is empty
 * (e.g. "3d_thing.cs", ".cs") cannot be turned into a valid identifier, and mangling it into one
 * would silently hand back a name the caller never asked for. Refuse instead: the caller must
 * pass `class_name` explicitly.
 */
export function classNameForPath(resPath: string): string {
  const file = resPath.split("/").pop() ?? resPath;
  const stem = file.replace(/\.[^.]+$/, "");
  const name = !stem.includes("_") && /^[A-Z]/.test(stem)
    ? stem
    : stem
        .split("_")
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("");

  if (!VALID_CSHARP_IDENTIFIER.test(name)) {
    throw new GodotMcpError(
      "PARSE_FAILED",
      `Cannot derive a valid C# identifier from the file stem of "${resPath}". Pass \`class_name\` explicitly.`
    );
  }
  return name;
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
