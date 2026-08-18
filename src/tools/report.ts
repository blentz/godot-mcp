import type { RunResult } from "../cli/process.js";
import type { Finding } from "../cli/parse.js";

export type { Finding };

/**
 * Fields every tool report in this codebase carries, so a caller can write one handler across all
 * twelve tools instead of special-casing each one's shape (the drift this module fixes: eight
 * reports carried overlapping but inconsistent subsets of these same five fields).
 *
 * `ok` is always computed from positive evidence — parsed findings, timeouts, and each tool's own
 * markers — with the process exit code used only as corroboration, never as the decision by
 * itself. See each summariser's own doc comment for what its `ok` specifically rests on; that
 * reasoning is tool-specific and is not repeated here.
 */
export interface ToolReport {
  ok: boolean;
  findings: Finding[];
  timedOut: boolean;
  durationMs: number;
  command: string;
}

/**
 * Assembles the base fields shared by every ToolReport from a RunResult plus the already-decided
 * findings and verdict. Every summariser in tools/ builds its report by spreading this and adding
 * only what is genuinely specific to it (RunReport.exitCode, TestReport.ranTests/.results, and so
 * on) — never re-deciding `ok` here, since that decision is specific to each tool's own evidence.
 */
export function baseReport(result: RunResult, command: string, findings: Finding[], ok: boolean): ToolReport {
  return {
    ok,
    findings,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    command,
  };
}
