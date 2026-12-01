import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { mirrorRoute } from "./mirror-routes.ts";
import { sendFile, shellFor, staticFile } from "./static.ts";

/** A deployed function: plain `fetch`, as `api/**\/*.js` exports it. */
interface FunctionBundle {
  fetch(request: Request): Promise<Response>;
}

interface Bundles {
  config: FunctionBundle;
  auth: FunctionBundle;
  jazz: FunctionBundle;
}

export interface MirrorOptions {
  port?: number;
  host?: string;
  /** Where `dist/` and the generated `api/` bundles are. */
  root?: string;
}

export interface MirrorHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

/** Serve the project the way Vercel does: the generated function bundles
 *  behind the `vercel.json` rewrites, and `dist/` for everything else.
 *
 *  The bundles are loaded, not the sources in `server/`, so a broken build is
 *  caught here rather than in production. Each bundle keeps its own copy of
 *  `notesBackend`, as separate functions do. */
export async function startMirror(options: MirrorOptions = {}): Promise<MirrorHandle> {
  const root = resolve(options.root ?? process.cwd());
  const distDir = join(root, "dist");
  if (!existsSync(join(distDir, "index.html"))) {
    throw new Error("Build the app first: npm run build");
  }

  const bundles = await loadBundles(root);
  const server = createServer((req, res) => {
    void answer(req, res, bundles, distDir).catch((error: unknown) => {
      console.error("[mirror]", error instanceof Error ? error.message : error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json");
      }
      res.end(JSON.stringify({ error: "Mirror request failed" }));
    });
  });

  const port = options.port ?? 8870;
  const host = options.host ?? "127.0.0.1";
  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(port, host, ready);
  });
  const actual = (server.address() as { port: number }).port;
  return {
    url: `http://${host}:${actual}`,
    port: actual,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

async function loadBundles(root: string): Promise<Bundles> {
  const load = async (path: string): Promise<FunctionBundle> => {
    const file = join(root, path);
    if (!existsSync(file)) throw new Error(`Missing ${path}: run npm run build`);
    const module = await import(pathToFileURL(file).href) as { default?: FunctionBundle };
    if (!module.default?.fetch) throw new Error(`${path} exports no fetch handler`);
    return module.default;
  };
  return {
    config: await load("api/jazz-config.js"),
    auth: await load("api/auth/[...all].js"),
    jazz: await load("api/jazz/[...all].js"),
  };
}

async function answer(
  req: IncomingMessage,
  res: ServerResponse,
  bundles: Bundles,
  distDir: string,
): Promise<void> {
  const origin = `http://${req.headers.host ?? "127.0.0.1"}`;
  const route = mirrorRoute(req.url ?? "/", origin);

  if (route.kind === "static") {
    const url = req.url ?? "/";
    sendFile(res, staticFile(distDir, url) ?? shellFor(distDir, url));
    return;
  }

  const incoming = new URL(req.url ?? "/", origin);
  const bundle = route.kind === "config" ? bundles.config : route.kind === "auth" ? bundles.auth : bundles.jazz;
  const url = route.kind === "config" ? incoming : route.url;
  await send(res, await bundle.fetch(toRequest(req, url)));
}

/** The browser's request as a function sees it on Vercel. */
function toRequest(req: IncomingMessage, url: URL): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  const method = req.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? undefined : Readable.toWeb(req) as ReadableStream;
  return new Request(url, { method, headers, body, duplex: "half" } as RequestInit);
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  for (const [key, value] of response.headers) {
    if (key !== "set-cookie") res.setHeader(key, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) res.setHeader("set-cookie", cookies);
  if (!response.body) {
    res.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), res);
}
