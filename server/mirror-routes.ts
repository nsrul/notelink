/** How a request reaches its handler on this host.
 *
 *  Vercel serves three functions and lets `vercel.json` rewrite the paths a
 *  browser actually uses onto them. The prod mirror reproduces that shape, so
 *  a request takes the same route locally as it does once deployed. Keep this
 *  table beside `vercel.json`: a test compares them, and drift fails CI. */

export type MirrorRoute =
  | { kind: "config" }
  | { kind: "auth"; url: URL }
  | { kind: "jazz"; url: URL }
  | { kind: "static" };

/** What `vercel.json` must say for this router to be the truth. */
export const EXPECTED_REWRITES = [
  { source: "/api/auth/:path*", destination: "/api/auth/[...all]?__path=:path" },
  { source: "/jazz", destination: "/api/jazz/[...all]?__path=" },
  { source: "/jazz/:path*", destination: "/api/jazz/[...all]?__path=:path" },
] as const;

/** Vercel's file route for `api/auth/[...all]` and `api/jazz/[...all]`. */
const AUTH_FILE = "/api/auth/[...all]";
const JAZZ_FILE = "/api/jazz/[...all]";

/** The route for one request URL, or `static` when no function claims it.
 *  The returned URL is the one Vercel's rewrite would produce, `__path`
 *  included, so the handlers' path restoration is exercised either way. */
export function mirrorRoute(rawUrl: string, origin: string): MirrorRoute {
  const incoming = new URL(rawUrl, origin);
  const path = incoming.pathname;

  if (path === "/api/jazz-config") return { kind: "config" };

  if (path === "/api/auth" || path.startsWith("/api/auth/")) {
    return { kind: "auth", url: forwarded(incoming, origin, AUTH_FILE, "/api/auth") };
  }
  if (path === "/jazz" || path.startsWith("/jazz/")) {
    return { kind: "jazz", url: forwarded(incoming, origin, JAZZ_FILE, "/jazz") };
  }
  return { kind: "static" };
}

/** The rewrite destination for one path: the function's file route, the rest
 *  of the path in `__path`, and the original query kept. */
function forwarded(incoming: URL, origin: string, file: string, prefix: string): URL {
  const url = new URL(file, origin);
  for (const [key, value] of incoming.searchParams) url.searchParams.set(key, value);
  const rest = incoming.pathname.slice(prefix.length).replace(/^\/+/, "");
  url.searchParams.set("__path", rest);
  return url;
}
