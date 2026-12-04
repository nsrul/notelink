import type { IncomingMessage, ServerResponse } from "node:http";
import { clearNoteCache, listAnaraNotes } from "./library.ts";
import { beginSignIn, finishSignIn, signedIn, signOut } from "./oauth.ts";

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

function redirect(res: ServerResponse, location: string): void {
  res.statusCode = 302;
  res.setHeader("location", location);
  res.setHeader("cache-control", "no-store");
  res.end();
}

/** Local Anara connection. The browser never sees the access token: it only
 *  learns whether this machine is signed in, and receives the notes to write. */
export async function handleAnara(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1:8870");
  try {
    if (req.method === "GET" && url.pathname === "/api/anara/status") {
      send(res, 200, { connected: signedIn() });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/anara/connect") {
      redirect(res, await beginSignIn());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/anara/callback") {
      redirect(res, await finishSignIn(url.searchParams));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/anara/disconnect") {
      signOut();
      clearNoteCache();
      send(res, 200, { connected: false });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/anara/notes") {
      if (!signedIn()) {
        send(res, 401, { error: "Anara needs you to sign in again." });
        return;
      }
      send(res, 200, { notes: await listAnaraNotes() });
      return;
    }
    send(res, 404, { error: "Not found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Anara sync failed.";
    send(res, 500, { error: message.slice(0, 400) });
  }
}
