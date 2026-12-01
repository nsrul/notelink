import { startLocalJazzServer } from "jazz-tools/testing";
import permissions from "../src/jazz/permissions.ts";
import { app } from "../src/jazz/schema.ts";
import { startMirror } from "../server/mirror.ts";

/** The production mirror: the same function bundles Vercel runs, behind the
 *  same rewrites, with a Jazz core started beside them instead of a Vercel
 *  Sandbox. Nothing here is used in production; it exists so the deployed
 *  shape can be exercised before deploying.
 *
 *  MIRROR_ENV=dev (default) behaves like `npm start`.
 *  MIRROR_ENV=production (or preview) also sets VERCEL/VERCEL_ENV, so the
 *  auth host rules, secure cookies and the "prod" sign-in flag are the ones
 *  a deployment uses. Serve it over https (a tunnel or proxy) to sign in. */

const mode = (process.env.MIRROR_ENV?.trim() || "dev") as "dev" | "preview" | "production";
const port = Number(process.env.PORT ?? 8870);
const host = process.env.HOST?.trim() || "127.0.0.1";

if (mode !== "dev") {
  if (!process.env.BETTER_AUTH_SECRET || process.env.BETTER_AUTH_SECRET.length < 32) {
    console.error("[mirror] BETTER_AUTH_SECRET must be at least 32 characters when MIRROR_ENV is not dev");
    process.exit(1);
  }
  process.env.VERCEL = "1";
  process.env.VERCEL_ENV = mode;
  delete process.env.BETTER_AUTH_URL;
} else {
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
}

/** One core, as a deployment has one: the functions reach it over HTTP and
 *  keep no data of their own. It lives in memory, so a restart starts empty. */
const core = await startLocalJazzServer({ schema: app, permissions, inMemory: true, port: 0 });
process.env.JAZZ_CORE_URL = core.url;
process.env.JAZZ_CORE_APP_ID = core.appId;
process.env.JAZZ_CORE_SECRET = core.adminSecret;

const mirror = await startMirror({ port, host });

if (mode === "dev") {
  process.env.BETTER_AUTH_URL = mirror.url;
} else {
  process.env.VERCEL_PROJECT_PRODUCTION_URL = `${host}:${mirror.port}`;
}

console.log(`[mirror] env=${mode === "dev" ? "dev" : mode} url=${mirror.url} core=${core.url}`);

async function shutdown() {
  await mirror.close().catch(() => undefined);
  await core.stop().catch(() => undefined);
  process.exit(0);
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
