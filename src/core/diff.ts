import { createTwoFilesPatch } from "diff";

export function renderDiff(resPath: string, before: string, after: string): string {
  if (before === after) return "";
  return createTwoFilesPatch(resPath, resPath, before, after, "before", "after", { context: 3 });
}
