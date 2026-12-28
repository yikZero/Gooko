// How Gooko defines a tool of its own (docs/tools.md): Pi's `defineTool` without a `label` to write. Pi hands a label on
// and Gooko shows it to nobody: what a person reads of a call is worded by the apps (src/shared/tool-steps.json).

import { defineTool as definePiTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

export function defineTool<TParams extends TSchema, TDetails = unknown>(tool: Omit<ToolDefinition<TParams, TDetails>, "label">) {
  return definePiTool<TParams, TDetails>({ ...tool, label: tool.name });
}
