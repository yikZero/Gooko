// What kind of tool a call was made to, by its name.

import type { ProjectedNestedCall, ProjectedNestedCalls } from "../../../src/protocol.ts";

export type ToolCategory = "terminal" | "read" | "edit" | "search" | "web" | "generic";

export function classifyToolCategory(name: string): ToolCategory {
  const lower = name.toLowerCase();
  if (
    lower === "bash" ||
    lower === "shell" ||
    lower === "exec" ||
    lower === "run_with_secrets" ||
    lower === "start_job" ||
    lower.endsWith("_bash") ||
    lower.includes("command") ||
    lower.includes("terminal")
  ) {
    return "terminal";
  }
  if (lower === "edit" || lower === "write" || lower.includes("write_") || lower.includes("edit_") || lower.includes("replace") || lower.includes("patch")) {
    return "edit";
  }
  if (lower === "grep" || lower === "find" || lower === "glob" || lower.includes("search")) {
    return "search";
  }
  if (lower === "read" || lower === "ls" || lower.includes("read_") || lower.includes("list_") || lower.includes("file")) {
    return "read";
  }
  if (lower.includes("web") || lower.includes("fetch") || lower.includes("browser") || lower.includes("http") || lower.includes("url")) {
    return "web";
  }
  return "generic";
}

export type NestedCall = ProjectedNestedCall;
export type NestedCalls = ProjectedNestedCalls;
