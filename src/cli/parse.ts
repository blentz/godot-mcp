/**
 * Pure output parsers for Godot and .NET toolchain runs. String in, structured findings out — no
 * filesystem access, no child processes. This is what lets the parser tests run with no Godot
 * and no .NET installed.
 */

export interface Finding {
  severity: "error" | "warning";
  source: "godot" | "gdscript" | "shader" | "csharp" | "msbuild";
  message: string;
  file: string | null;
  line: number | null;
  column: number | null;
  code: string | null;
}

export interface TestResults {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  durationMs: number | null;
  failures: Array<{ test: string; message: string; file: string | null; line: number | null }>;
}

/** A C# stack frame line inside Godot's own source tree, not the user's project. */
const GODOT_SOURCE_TREE = "/root/godot/modules/";

/**
 * Godot writes each diagnostic as a headline line (SCRIPT ERROR / SHADER ERROR / ERROR / WARNING)
 * that may be followed by an `at:` continuation line carrying its source location. Engine-level
 * `at:` lines point into Godot's own C++ sources (e.g. `main/main.cpp:4535`) rather than the
 * user's project; those are discarded rather than reported as the finding's file.
 *
 * The parameter is named `text`, not `stderr`, deliberately: per capability matrix P16 Godot
 * splits its diagnostics across BOTH streams, so this function must never be thought of as
 * stderr-only. Use `parseBothStreams` below rather than calling this once per stream by hand.
 */
export function parseGodotOutput(text: string): Finding[] {
  const lines = text.split("\n");
  const findings: Finding[] = [];

  // A C# unhandled exception looks like:
  //   ERROR: System.InvalidOperationException: probe-boom
  //      at ProbeThrow._Ready() in /home/u/game/nodes/ProbeThrow.cs:line 16
  //      at Godot.Node.InvokeGodotClassMethod(...) in /root/godot/modules/.../Node.cs:line 2660
  //      at: void Godot...ExceptionUtils.LogException(...) (/root/godot/modules/.../ExceptionUtils.cs:113)
  // The first frame whose path is not inside Godot's own source tree is the user's code.
  const csharpExceptionRe = /^ERROR: (System\.\S+Exception: .*)$/;
  const csharpFrameRe = /^\s*at\s.*\sin\s(.+):line (\d+)\s*$/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const csharpMatch = line.match(csharpExceptionRe);
    if (csharpMatch) {
      let file: string | null = null;
      let frameLine: number | null = null;
      for (let j = i + 1; j < lines.length; j++) {
        const frameMatch = lines[j].match(csharpFrameRe);
        if (!frameMatch) break;
        const [, framePath, frameLineStr] = frameMatch;
        if (!framePath.startsWith(GODOT_SOURCE_TREE)) {
          file = framePath;
          frameLine = Number(frameLineStr);
          break;
        }
      }
      findings.push({
        severity: "error",
        source: "csharp",
        message: csharpMatch[1],
        file,
        line: frameLine,
        column: null,
        code: null,
      });
      continue;
    }

    const scriptErrorMatch = line.match(/^SCRIPT ERROR: (.*)$/);
    const shaderErrorMatch = line.match(/^SHADER ERROR: (.*)$/);
    const engineErrorMatch = line.match(/^ERROR: (.*)$/);
    // A second, unrelated Godot error shape: `Error: <message>` (note the case — distinct from
    // `ERROR:` above) with no `at:` continuation line at all. Anchored to line start so it never
    // matches a line that merely contains the word "Error" elsewhere.
    const bareErrorMatch = line.match(/^Error: (.*)$/);
    // Godot's non-fatal diagnostics take the same headline + `at:` shape as its errors — measured
    // against a real 4.7 binary: `push_warning("…")` emits `WARNING: …` followed by
    // `   at: push_warning (core/variant/variant_utility.cpp:1033)` on stderr. Left unparsed,
    // `Finding.severity: "warning"` was unreachable from Godot output entirely.
    const scriptWarningMatch = line.match(/^SCRIPT WARNING: (.*)$/);
    const shaderWarningMatch = line.match(/^SHADER WARNING: (.*)$/);
    const engineWarningMatch = line.match(/^WARNING: (.*)$/);

    const warningMatch = scriptWarningMatch ?? shaderWarningMatch ?? engineWarningMatch;

    if (scriptErrorMatch || shaderErrorMatch || engineErrorMatch || bareErrorMatch || warningMatch) {
      const source: Finding["source"] =
        scriptErrorMatch || scriptWarningMatch
          ? "gdscript"
          : shaderErrorMatch || shaderWarningMatch
            ? "shader"
            : "godot";
      const severity: Finding["severity"] = warningMatch ? "warning" : "error";
      const message = (scriptErrorMatch ?? shaderErrorMatch ?? engineErrorMatch ?? bareErrorMatch ?? warningMatch)![1];

      let file: string | null = null;
      let atLine: number | null = null;
      const next = lines[i + 1];
      // The location portion before the trailing `:<line>)` is empty in headless shader output
      // (`at: (null) (:3)`) rather than absent, so it must be allowed to match zero characters.
      const atMatch = next?.match(/^\s*at:\s*(?:\(null\)|\S+)?\s*\(([^)]*):(\d+)\)\s*$/);
      if (atMatch) {
        const [, atPath, atLineStr] = atMatch;
        if (atPath.startsWith("res://")) {
          // A user-project path: report both file and line.
          file = atPath;
          atLine = Number(atLineStr);
        } else if (atPath === "") {
          // Headless shader errors omit the res:// path entirely, leaving an empty location
          // portion — `at: (null) (:3)`. The line number is still the useful half; keep it.
          atLine = Number(atLineStr);
        }
        // Else: a non-empty, non-res:// path is Godot's own C++ source location (e.g.
        // main/main.cpp:4535) — discarded entirely, not reported as the user's file.
      }

      findings.push({
        severity,
        source,
        message,
        file,
        line: atLine,
        column: null,
        code: null,
      });
    }
  }

  return findings;
}

/**
 * The P16 idiom, as a function rather than a convention: Godot splits its diagnostics across BOTH
 * stdout and stderr (`Error: Can't run project…` on stdout; `ERROR:`/`SCRIPT ERROR:`/`SHADER
 * ERROR:` on stderr), so every caller that parses engine output must parse both and merge. This
 * was copy-pasted at five call sites; sharing it means a thirteenth tool cannot forget half of it.
 *
 * Order matters to callers that correlate findings positionally, so it is fixed: stdout findings
 * first, then stderr findings.
 */
export function parseBothStreams(result: { stdout: string; stderr: string }): Finding[] {
  return [...parseGodotOutput(result.stdout), ...parseGodotOutput(result.stderr)];
}

/**
 * MSBuild diagnostics look like:
 *   /path/to/File.cs(7,17): error CS0029: message [/path/to/Project.csproj]
 * MSBuild prints each diagnostic twice — once inline as it compiles, once again in the summary
 * block — so results are deduplicated on file+line+column+code.
 */
export function parseMsbuildDiagnostics(text: string): Finding[] {
  const diagnosticRe =
    /^(.+?)\((\d+),(\d+)\): (error|warning) (\S+?): (.*?)(?: \[.*\])?$/;

  const findings: Finding[] = [];
  const seen = new Set<string>();

  for (const line of text.split("\n")) {
    const match = line.match(diagnosticRe);
    if (!match) continue;
    const [, file, lineStr, columnStr, severity, code, message] = match;
    const key = `${file}:${lineStr}:${columnStr}:${code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({
      severity: severity as "error" | "warning",
      source: "msbuild",
      message,
      file,
      line: Number(lineStr),
      column: Number(columnStr),
      code,
    });
  }

  return findings;
}

/**
 * Parses `dotnet test` output (xUnit runner). Returns null when there is no `Passed!`/`Failed!`
 * summary line — that means the run never got as far as testing (e.g. the build failed), which
 * is a very different fact from "zero tests passed".
 */
export function parseDotnetTestOutput(text: string): TestResults | null {
  const summaryMatch = text.match(
    /^(?:Passed|Failed)!\s+- Failed:\s*(\d+), Passed:\s*(\d+), Skipped:\s*(\d+), Total:\s*(\d+), Duration: (\d+) ms/m
  );
  if (!summaryMatch) return null;

  const [, failedStr, passedStr, skippedStr, totalStr, durationStr] = summaryMatch;

  const failures: TestResults["failures"] = [];
  const failLineRe = /^\s*Failed (\S+) \[/;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const failMatch = lines[i].match(failLineRe);
    if (!failMatch) continue;
    const test = failMatch[1];

    let message = "";
    let file: string | null = null;
    let failLine: number | null = null;

    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (/^\s*Failed \S+ \[/.test(l) || /^(Passed|Failed)!\s+-/.test(l)) break;

      const errorMessageHeader = /^\s*Error Message:\s*$/;
      const stackTraceHeader = /^\s*Stack Trace:\s*$/;
      const stackFrameRe = /^\s*at\s.*\sin\s(.+):line (\d+)\s*$/;

      if (errorMessageHeader.test(l)) {
        const msgLine = lines[j + 1];
        if (msgLine !== undefined) message = msgLine.trim();
        continue;
      }
      if (stackTraceHeader.test(l)) continue;

      const frameMatch = l.match(stackFrameRe);
      if (frameMatch && file === null) {
        file = frameMatch[1];
        failLine = Number(frameMatch[2]);
      }
    }

    failures.push({ test, message, file, line: failLine });
  }

  return {
    passed: Number(passedStr),
    failed: Number(failedStr),
    skipped: Number(skippedStr),
    total: Number(totalStr),
    durationMs: Number(durationStr),
    failures,
  };
}
