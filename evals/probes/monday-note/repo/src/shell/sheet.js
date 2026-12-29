/** Shows one of the app's own pages over the current one; `web` is a page with an address in it. */
export const present = (page, params) => globalThis.shell.present(page, params);
