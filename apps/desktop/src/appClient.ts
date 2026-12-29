// The window's one client. Apart from App.tsx: a hot update runs that module again, and a second client would listen to
// the same bridge, know nothing of the server and leave every conversation on its placeholder.
import { GookoClient } from "./client.ts";

export const client = new GookoClient();

// A change to the client itself needs a new one, with nothing left of the old.
import.meta.hot?.accept(() => location.reload());
