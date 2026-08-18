# godot-mcp

An MCP server exposing Godot 4 project tooling (scene editing, script validation, shader
checking, running projects, C# builds/tests, and the offline API doc reference) to MCP clients.

## Testing

```sh
npm test
```

Runs `tsc --noEmit` against both `tsconfig.json` and `tsconfig.test.json`, then the full Vitest
suite. Nearly every test is parser-level: it feeds canned Godot/MSBuild output through the parsers
and asserts on the structured result, so the suite runs with no Godot install and no .NET
toolchain, and stays fast and portable (CI, containers, a laptop with neither installed).

### `GODOT_TEST_BINARY`

One block, `tests/integration/tier-b.test.ts`, is different: it drives a **real** Godot binary —
building temp projects on disk and invoking `validate_script`, `check_shaders`, `run_project`, and
`godot_class_doc` against it — because a parser can be tested against canned text forever without
ever proving the tool's own process-spawning, argument-building, and stream-reading code actually
works against the real engine.

- **Unset** (the default): that block reports as `SKIPPED`. Nothing else in `npm test` is
  affected.
- **Set** to the path of a Godot 4.7+ binary: the block actually executes end-to-end against it.

```sh
GODOT_TEST_BINARY=/path/to/Godot_v4.7-stable_linux.x86_64 npm test
```

A mono/.NET build is not required for this block. If you're also working on the C#-facing tools
(`build_csharp`, `run_tests`), you'll separately want a `dotnet` on `PATH`; there's currently no
equivalent gate variable for that since none of the `GODOT_TEST_BINARY` block's tests need it.
