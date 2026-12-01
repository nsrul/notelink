import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { toNodeHandler } from "better-auth/node";
import { notesBackend } from "./auth.ts";
import { handleNotesRequest } from "./routes.ts";
import { sendFile, shellFor, staticFile } from "./static.ts";

const port = 8870;
const host = "127.0.0.1";
const distDir = resolve(process.cwd(), "dist");

if (!existsSync(join(distDir, "index.html")) || !existsSync(join(distDir, "app", "index.html"))) {
  console.error("Build the app first: npm run build");
  process.exit(1);
}

const { jazz, auth } = notesBackend();
const handler = toNodeHandler(auth);

const server = createServer((req, res) => {
  handleNotesRequest(req, res, () => {
    const url = req.url ?? "/";
    sendFile(res, staticFile(distDir, url) ?? shellFor(distDir, url));
  }, {
    auth: handler,
    jazz: (request, response, next) => jazz.nodeHandler(request, response, next),
  });
});

void jazz.attach(server).catch((error: unknown) => {
  console.error("[notes] Jazz sockets did not attach:", error instanceof Error ? error.message : error);
});

server.listen(port, host, () => {
  console.log(`[notes] http://${host}:${port}`);
});

async function shutdown() {
  server.close();
  await jazz.close().catch(() => undefined);
  process.exit(0);
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
