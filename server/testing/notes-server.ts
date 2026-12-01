import { createServer, type Server } from "node:http";
import { toNodeHandler } from "better-auth/node";
import { remote } from "jazz-tools/backend";
import { startLocalJazzServer } from "jazz-tools/testing";
import permissions from "../../src/jazz/permissions.ts";
import { app } from "../../src/jazz/schema.ts";
import { openNotesBackend, type NotesBackend } from "../auth.ts";
import { handleNotesRequest } from "../routes.ts";

/** A Notes host served the way `npm start` serves it: Better Auth, the
 *  sign-in flag and Jazz on one origin, with a real core behind them.
 *
 *  The core runs in memory and the backend reaches it over HTTP, so nothing
 *  is left in `.jazz/local` and two servers never share state. The env this
 *  needs (`BETTER_AUTH_URL`) is process-wide, so a file starts one server. */
export interface NotesServer {
  url: string;
  appId: string;
  backend: NotesBackend;
  close(): Promise<void>;
}

export async function startNotesServer(): Promise<NotesServer> {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;

  const saved = {
    url: process.env.BETTER_AUTH_URL,
    secret: process.env.BETTER_AUTH_SECRET,
    vercel: process.env.VERCEL,
  };
  process.env.BETTER_AUTH_URL = origin;
  process.env.BETTER_AUTH_SECRET ??= "notes-test-secret-please-change-me-32chars";
  delete process.env.VERCEL;

  const core = await startLocalJazzServer({ schema: app, permissions, inMemory: true, port: 0 });
  const backend = openNotesBackend(remote({ url: core.url, appId: core.appId, secret: core.adminSecret }));
  await backend.jazz.ready();

  const auth = toNodeHandler(backend.auth);
  const server = createServer((req, res) => {
    handleNotesRequest(req, res, () => {
      res.statusCode = 404;
      res.setHeader("content-type", "text/plain");
      res.end("static");
    }, {
      auth,
      jazz: (request, response, next) => backend.jazz.nodeHandler(request, response, next),
    });
  });
  await backend.jazz.attach(server).catch(() => undefined);
  await listen(server, port);

  return {
    url: origin,
    appId: core.appId,
    backend,
    close: async () => {
      await new Promise<void>((done) => server.close(() => done()));
      await backend.jazz.close().catch(() => undefined);
      await core.stop().catch(() => undefined);
      restore("BETTER_AUTH_URL", saved.url);
      restore("BETTER_AUTH_SECRET", saved.secret);
      restore("VERCEL", saved.vercel);
    },
  };
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** A port nothing is listening on, asked for and handed back. */
export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((ready) => probe.listen(0, "127.0.0.1", ready));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
}

export function listen(server: Server, port: number): Promise<void> {
  return new Promise((ready, failed) => {
    server.once("error", failed);
    server.listen(port, "127.0.0.1", ready);
  });
}
