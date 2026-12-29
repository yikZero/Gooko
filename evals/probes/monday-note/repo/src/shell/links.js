/** Hands an address to the system, which opens it in the person's browser. */
export const openExternal = (url) => globalThis.shell.open(url);
