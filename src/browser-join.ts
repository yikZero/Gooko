/**
 * How Gooko joins its browser: on this machine, and without waiting longer than this for a tab that answers nothing (its
 * script never ends), which would keep every other tab out of reach. Playwright's own MCP server passes the same limit;
 * its types leave it out.
 */
export const JOIN = { isLocal: true, maxPageAttachTime: 5_000 };
