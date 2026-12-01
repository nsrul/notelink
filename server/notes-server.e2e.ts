import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startNotesServer, type NotesServer } from "./testing/notes-server";

/** The requests a browser makes, over the wire, through the routes this host
 *  serves. The unit tests call `auth.handler` and `jazz.handle` directly; this
 *  file proves the paths those handlers are mounted on reach them. */
describe("Notes host routes", { timeout: 60_000 }, () => {
  let host: NotesServer;

  beforeAll(async () => {
    host = await startNotesServer();
  }, 120_000);

  afterAll(async () => {
    await host?.close();
  });

  const origin = () => ({ origin: host.url });

  async function signUp(): Promise<string> {
    const response = await fetch(`${host.url}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", ...origin() },
      body: JSON.stringify({
        email: `routes-${crypto.randomUUID()}@example.com`,
        password: "password-12",
        name: "routes",
      }),
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
    expect(cookie).not.toBe("");
    return cookie;
  }

  async function admit(headers: Record<string, string>) {
    const response = await fetch(`${host.url}/jazz/apps/local/accounts/backend-sign-in`, {
      method: "POST",
      headers,
    });
    return { status: response.status, body: await response.text() };
  }

  it("tells the browser this host can admit an account", async () => {
    const response = await fetch(`${host.url}/api/jazz-config`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true, env: "dev" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("admits the cookie a sign-up set", async () => {
    const cookie = await signUp();
    const admitted = await admit({ ...origin(), cookie });
    expect(admitted.status, admitted.body).toBe(200);
    expect(JSON.parse(admitted.body)).toEqual(expect.objectContaining({ account: expect.any(String) }));
  });

  it("admits nobody without a session", async () => {
    const anonymous = await admit(origin());
    expect(anonymous.status).toBe(401);
  });

  it("keeps two accounts on their own identities", async () => {
    const first = await admit({ ...origin(), cookie: await signUp() });
    const second = await admit({ ...origin(), cookie: await signUp() });
    expect(JSON.parse(first.body).account).not.toBe(JSON.parse(second.body).account);
  });

  it("stops admitting once the cookie is cleared", async () => {
    const cookie = await signUp();
    const signOut = await fetch(`${host.url}/api/auth/sign-out`, {
      method: "POST",
      headers: { ...origin(), cookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(signOut.status).toBe(200);
    const cleared = signOut.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
    const after = await admit({ ...origin(), cookie: cleared || cookie });
    expect(after.status).toBe(401);
  });

  it("leaves unknown paths to the static host", async () => {
    const page = await fetch(`${host.url}/app/some/page`);
    expect(await page.text()).toBe("static");
  });

  it("does not turn an unknown Jazz path into the notebook", async () => {
    const response = await fetch(`${host.url}/jazz/no/such/route`, { headers: origin() });
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("<div id=\"root\"");
  });
});
