/**
 * Extract marker values from text.
 * Markers must be at line start, and their values are trimmed.
 * Handles both LF and CRLF line endings.
 *
 * @param text - The text to search
 * @param prefix - The marker prefix to match (e.g., "MCP_SHADER_CHECK:")
 * @returns Array of marker values in document order
 */
export function collectMarkers(text: string, prefix: string): string[] {
  const out: string[] = [];
  // Use /gm to match at line start and handle CRLF properly
  const re = new RegExp(`^${prefix}(.*)$`, "gm");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    // Trim whitespace from the captured value
    out.push(m[1].trim());
  }
  return out;
}
