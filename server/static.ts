import { createReadStream, existsSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { extname, normalize, resolve, sep } from "node:path";

/** What this host serves besides its functions. */
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json",
  ".woff2": "font/woff2",
};

/** A file inside `distDir`, or null when the URL escapes it or names none. */
export function staticFile(distDir: string, urlPath: string): string | null {
  let decoded = "/";
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0] ?? "/");
  } catch {
    return null;
  }
  const relative = normalize(decoded).replace(/^([/\\])+/, "");
  const path = resolve(distDir, relative);
  if (path !== distDir && !path.startsWith(`${distDir}${sep}`)) return null;
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  return path;
}

/** The notebook answers under `/app`; everything else is the landing page. */
export function shellFor(distDir: string, urlPath: string): string {
  let decoded = urlPath.split("?")[0] ?? "/";
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Fall back to the raw path; no traversal is possible through it here.
  }
  const app = decoded === "/app" || decoded.startsWith("/app/");
  return resolve(distDir, app ? "app/index.html" : "index.html");
}

export function sendFile(res: ServerResponse, path: string): void {
  res.statusCode = 200;
  res.setHeader("content-type", types[extname(path)] ?? "application/octet-stream");
  createReadStream(path).pipe(res);
}
