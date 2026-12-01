import { betterAuth } from "better-auth";
import { createJazz, remote, vercel, type JazzStore } from "jazz-tools/backend";
import { jazzAdapter } from "jazz-tools/better-auth-adapter";
import permissions from "../src/jazz/permissions.ts";
import { app } from "../src/jazz/schema.ts";
import { authOptions } from "./auth-options.ts";

type SessionReader = {
  api: {
    getSession: (input: { headers: Headers }) => Promise<{ user: { id: string } } | null>;
  };
};

/** Better Auth's session cookie names the user. The Jazz core trusts this
 *  backend's credential and does not check the user's token itself. */
export function openNotesBackend(store: JazzStore) {
  const holder: { current?: SessionReader } = {};
  const jazz = createJazz({
    app,
    permissions,
    store,
    authenticate: async (request) => {
      const auth = holder.current;
      if (!auth) throw new Error("Better Auth is not ready");
      const session = await auth.api.getSession({ headers: request.headers });
      return session ? { userId: session.user.id } : null;
    },
  });
  const auth = betterAuth({
    ...authOptions(),
    database: jazzAdapter({
      db: async () => jazz.db,
      schema: app.wasmSchema,
    }),
  });
  holder.current = auth;
  return { jazz, auth };
}

export type NotesBackend = ReturnType<typeof openNotesBackend>;

let opened: ReturnType<typeof openNotesBackend> | undefined;

/** A core running beside this host rather than inside it, for the prod mirror
 *  and its tests: each function gets its own copy of this module, as a
 *  deployed function does, and all of them reach the one core. A serverless
 *  host cannot keep a core on its own disk, so nothing else may set these. */
function coreElsewhere(): JazzStore | null {
  const url = process.env.JAZZ_CORE_URL?.trim();
  const appId = process.env.JAZZ_CORE_APP_ID?.trim();
  const secret = process.env.JAZZ_CORE_SECRET?.trim();
  if (!url || !appId || !secret) return null;
  return remote({ url, appId, secret });
}

/** One backend for this process. `vercel()` keeps the data in `.jazz/local`
 *  on a dev machine and in this Vercel project's Sandbox core when deployed,
 *  so no Jazz Cloud app or shared secret is involved. */
export function notesBackend(): NotesBackend {
  if (!opened) {
    const maxDriveBytes = process.env.VERCEL_ENV === "preview"
      ? 1024 ** 3
      : 10 * 1024 ** 3;
    opened = openNotesBackend(coreElsewhere() ?? vercel({ maxDriveBytes }));
  }
  return opened;
}
