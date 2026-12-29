/** What the server runs with when the environment says nothing. */
export const port = Number(process.env.PORT ?? 4173);
export const host = process.env.HOST ?? "127.0.0.1";
