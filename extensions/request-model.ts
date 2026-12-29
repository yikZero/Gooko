// Which model a small request beside a run goes to (extensions/one-request.ts), and how hard it thinks.
// Imports only from `@earendil-works/pi-coding-agent` (never `@earendil-works/pi-ai`, which server-bundle drops).

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { supportedThinkingLevels, THINKING_LEVELS, type ThinkingLevel } from "../src/shared/thinking.ts";

export type RequestModel = NonNullable<ExtensionContext["model"]>;

/** Clamps a requested thinking level to the closest supported level on `model` (stepping down, never up). */
export function clampThinkingLevel(
  model: { readonly reasoning?: boolean; readonly thinkingLevelMap?: Readonly<Record<string, string | null>> },
  requested: ThinkingLevel,
): ThinkingLevel {
  const supported = supportedThinkingLevels(model);
  if (supported.includes(requested)) return requested;
  const idx = THINKING_LEVELS.indexOf(requested);
  for (let i = idx - 1; i >= 0; i -= 1) {
    const candidate = THINKING_LEVELS[i]!;
    if (supported.includes(candidate)) return candidate;
  }
  return supported[0] ?? "off";
}

/** Value for `streamSimple(..., { reasoning })`: omit (`undefined`) when thinking is `"off"`. */
export function reasoningOptionFor(level: ThinkingLevel): Exclude<ThinkingLevel, "off"> | undefined {
  return level === "off" ? undefined : level;
}

export function formatModelRef(model: Pick<RequestModel, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

export function resolveModel(
  registry: Pick<ExtensionContext["modelRegistry"], "find" | "getAvailable" | "hasConfiguredAuth">,
  requested: string,
): { readonly ok: true; readonly model: RequestModel } | { readonly ok: false; readonly error: string } {
  const available = registry.getAvailable();
  const formatAvailable = () => {
    const refs = available.map(formatModelRef).sort();
    if (refs.length === 0) return "(no authenticated models available)";
    return refs.length <= 25 ? refs.join(", ") : `${refs.slice(0, 25).join(", ")} (+${refs.length - 25} more)`;
  };

  const trimmed = requested.trim();
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    const found = registry.find(trimmed.slice(0, slash), trimmed.slice(slash + 1));
    if (!found) {
      return { ok: false, error: `Model "${trimmed}" not found. Available models: ${formatAvailable()}` };
    }
    if (!registry.hasConfiguredAuth(found)) {
      return { ok: false, error: `Model "${trimmed}" is not authenticated on this host. Available models: ${formatAvailable()}` };
    }
    return { ok: true, model: found };
  }

  // Unqualified model id: match exact id (case-insensitive) among authenticated models.
  const lower = trimmed.toLowerCase();
  const matches = available.filter((m) => m.id.toLowerCase() === lower);
  if (matches.length === 1) return { ok: true, model: matches[0]! };
  if (matches.length > 1) {
    return {
      ok: false,
      error: `Model "${trimmed}" is ambiguous across providers (${matches.map(formatModelRef).join(", ")}). Pass full provider/id.`,
    };
  }
  return { ok: false, error: `Model "${trimmed}" not found among authenticated models. Available models: ${formatAvailable()}` };
}
