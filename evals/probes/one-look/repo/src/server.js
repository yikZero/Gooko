import { createServer } from "node:http";
import { host, port } from "./config.js";

createServer((_req, res) => res.end("ok")).listen(port, host, () => console.log(`http://${host}:${port}`));
