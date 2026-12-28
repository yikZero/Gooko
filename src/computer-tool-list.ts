// The driver's tools as an agent is told of them (`computer_list_tools`). The driver says far more than a call needs: the
// schemas of its answers, hints and risks for hosts, and each long parameter again with every tool that takes it.
import { record } from "./computer-errors.ts";
import type { McpToolSchema } from "./cua-client.ts";
import { opening } from "./shared/message-format.ts";

/** A parameter written alike with an earlier tool is worth pointing there from this many characters on. */
const LONG_PARAMETER = 120;

/** Every tool in a line: which there are. How one is called comes with its name (`toolSchemas`). */
export const toolLines = (tools: readonly McpToolSchema[]) => tools.map(({ name, description = "" }) => ({ name, description: opening(description, 160) }));

/** What a call of each tool takes. */
export function toolSchemas(tools: readonly McpToolSchema[]): McpToolSchema[] {
  /** The tool that has a parameter first, by the parameter's name and schema. */
  const first = new Map<string, string>();
  return tools.map(({ name, description, inputSchema }) => {
    const schema = record(inputSchema) ?? {};
    // Gooko gives every call its session (src/computer-sessions.ts).
    const { session: _session, ...properties } = record(schema.properties) ?? {};
    for (const [key, value] of Object.entries(properties)) {
      const written = `${key} ${JSON.stringify(value)}`;
      const before = first.get(written);
      if (before) properties[key] = { description: `As in ${before}.` };
      else if (written.length >= LONG_PARAMETER) first.set(written, name);
    }
    return { name, ...(description ? { description } : {}), inputSchema: { ...schema, properties } };
  });
}
