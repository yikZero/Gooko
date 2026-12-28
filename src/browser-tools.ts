// The browser tool as the agent sees it (src/browser-control.ts runs it).

export interface BrowserToolDef {
  readonly name: string;
  readonly description: string;
  readonly mutating?: boolean;
  readonly params: Readonly<Record<string, string>>;
}

const TAB = { tab: "string (optional tab id from tabs; default: the tab last used)" };

export const POINTER_ACTIONS = ["hover", "right_click", "double_click", "scroll", "drag"] as const;

export const BROWSER_TOOLS: readonly BrowserToolDef[] = [
  { name: "tabs", description: "List the browser's tabs (tab id, title, url, active).", params: {} },
  {
    name: "open",
    description: "Navigate a tab to an http(s) URL; `snapshot: true` reads the page in the same call.",
    mutating: true,
    params: { url: "string (required, http/https)", snapshot: "boolean", ...TAB },
  },
  {
    name: "snapshot",
    description:
      "Read the page as an outline with a ref per element (`e7`, in a frame `f1e7`) for the actions. A ref lasts as long as its element. Find something with `query` (lines with this text, their parents and children) or `scope_ref`; pass `continuation` for the rest of a long page. `screenshot: true` adds an image.",
    params: { query: "string", scope_ref: "string", continuation: "string", screenshot: "boolean", ...TAB },
  },
  {
    name: "screenshot",
    description: "A screenshot of the tab, returned as an image. `clip` shows only that region of the viewport, at full detail.",
    params: { clip: "{ x, y, width, height } (optional, viewport CSS pixels from the top-left)", ...TAB },
  },
  {
    name: "click",
    description:
      'Click a ref from the latest snapshot. Pass input_route: "dom_event" when something invisible covers a custom dropdown, tab or overlay (`COVERED`).',
    mutating: true,
    params: { ref: "string (required)", input_route: '"trusted" | "dom_event"', ...TAB },
  },
  {
    name: "type",
    description: "Type into an editable ref; `replace: true` sets the field instead of appending. A trailing newline presses Enter on a single-line input.",
    mutating: true,
    params: { ref: "string (required)", text: "string (required)", replace: "boolean", mode: '"insert_text" | "keystrokes"', ...TAB },
  },
  {
    name: "fill_form",
    description: "Fill several fields in one call: text fields (replaced), a <select> by value or label, checkboxes and radio buttons with true or false.",
    mutating: true,
    params: { fields: "{ ref: string, value: string | boolean }[] (required, in this order)", ...TAB },
  },
  {
    name: "wait_for",
    description: "Wait until `text` shows on the page, or until `gone` no longer does.",
    params: { text: "string", gone: "string", timeout_seconds: "number (default 10, at most 60)", ...TAB },
  },
  {
    name: "pointer",
    description:
      "hover, right_click, double_click, scroll (delta_x/delta_y, over a ref or the page) or drag (destination_ref) on a ref. A plain click is the `click` tool.",
    mutating: true,
    params: {
      action: `${POINTER_ACTIONS.map((action) => `"${action}"`).join(" | ")} (required)`,
      ref: "string",
      delta_x: "number",
      delta_y: "number",
      destination_ref: "string",
      ...TAB,
    },
  },
  {
    name: "select",
    description: "Choose an option of a <select> ref by value or label.",
    mutating: true,
    params: { ref: "string (required)", value: "string", label: "string", ...TAB },
  },
  {
    name: "dialog",
    description: "inspect the JavaScript dialog a page shows, then accept or dismiss it.",
    mutating: true,
    params: { action: '"inspect" | "accept" | "dismiss" (required)', prompt_text: "string", ...TAB },
  },
  {
    name: "upload",
    description: "Set files (absolute paths) on a file input, or on a button that opens the file chooser.",
    mutating: true,
    params: { ref: "string (required)", files: "string[] (required)", ...TAB },
  },
  {
    name: "download",
    description: "Click a ref that downloads something and save it into this conversation's folder; returns the saved file's path.",
    mutating: true,
    params: { ref: "string (required)", ...TAB },
  },
  {
    name: "network",
    description:
      "The page's last 100 requests, a line each with an id; `id` gives one whole, with headers and bodies. Images, scripts and styles are left out unless `query` (part of the address, method or type) finds them. Cookies and tokens read `(hidden)`; pass `secrets: true` only when you need them.",
    params: { query: "string", id: "string (r12)", secrets: "boolean", ...TAB },
  },
  {
    name: "console",
    description: "What the page wrote to its console, and its uncaught errors. `errors: true` leaves out the rest. Tokens are hidden as in network.",
    params: { errors: "boolean", query: "string", secrets: "boolean", ...TAB },
  },
  {
    name: "storage",
    description:
      "The cookies, localStorage or sessionStorage of the page's site, with their values. `set` and `remove` change them; a new cookie lasts until the browser quits.",
    mutating: true,
    params: {
      area: '"cookies" | "local" | "session" (required)',
      query: "string (part of a name)",
      set: "{ name: value }",
      remove: "string[] (names)",
      ...TAB,
    },
  },
  {
    name: "run_code",
    description:
      "Run Playwright code (JavaScript) on the tab, for what the other tools cannot do or would take many calls for. `code` is the body of an async function with `page`, `context` and `browser`; what it returns comes back as JSON, what it prints as `output`. Relative paths are in this conversation's folder.",
    mutating: true,
    params: { code: "string (required)", timeout_seconds: "number (default 30, at most 100)", ...TAB },
  },
  {
    name: "motion",
    description: "Set prefers-reduced-motion on a tab (every tab starts with `reduce`; pass `default` to test animations).",
    mutating: true,
    params: { mode: '"reduce" | "default" (required)', ...TAB },
  },
  { name: "release_lease", description: "Release this conversation's browser lease early when done.", params: {} },
];

export const TOOLS = new Map(BROWSER_TOOLS.map((t) => [t.name, t]));

/** Actions a page may answer with a new tab a moment later. */
export const OPENS_TABS = new Set(["click", "type", "pointer", "select", "dialog", "run_code"]);

/** Tools acting on refs or a dialog of the page: meaningless in a browser that has just started again. */
export const PAGE_BOUND = new Set(["click", "type", "fill_form", "wait_for", "pointer", "select", "dialog", "upload", "download"]);
