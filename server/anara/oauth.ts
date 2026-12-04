import { randomBytes, createHash } from "node:crypto";
import { exclusive, readStore, saveStore, type AnaraStore, type AnaraTokens } from "./store.ts";

const RESOURCE = "https://mcp.anara.com/api/mcp";
const RESOURCE_METADATA = "https://mcp.anara.com/.well-known/oauth-protected-resource/api/mcp";
export const ANARA_REDIRECT = "http://127.0.0.1:8870/api/anara/callback";
const RETURN_TO = "http://127.0.0.1:8870/app/?anara=connected";
const DENIED_TO = "http://127.0.0.1:8870/app/?anara=denied";

interface AuthorizationServer {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
}

let metadata: AuthorizationServer | null = null;

async function readJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Anara's sign-in server did not answer.");
  const body = await response.json() as Record<string, unknown>;
  return body;
}

async function authorizationServer(): Promise<AuthorizationServer> {
  if (metadata) return metadata;
  const resource = await readJson(RESOURCE_METADATA);
  const issuer = Array.isArray(resource.authorization_servers) ? String(resource.authorization_servers[0] ?? "") : "";
  if (!issuer) throw new Error("Anara did not name a sign-in server.");
  const issuerUrl = new URL(issuer);
  const candidates = [
    `${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerUrl.pathname}`,
    `${issuerUrl.origin}/.well-known/oauth-authorization-server`,
  ];
  for (const candidate of candidates) {
    try {
      const server = await readJson(candidate);
      if (typeof server.authorization_endpoint === "string" && typeof server.token_endpoint === "string" && typeof server.registration_endpoint === "string") {
        metadata = {
          authorization_endpoint: server.authorization_endpoint,
          token_endpoint: server.token_endpoint,
          registration_endpoint: server.registration_endpoint,
        };
        return metadata;
      }
    } catch {
      // Try the next well-known address.
    }
  }
  throw new Error("Anara did not publish a sign-in server.");
}

function base64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

async function clientFor(server: AuthorizationServer, store: AnaraStore): Promise<AnaraStore> {
  if (store.client?.redirectUri === ANARA_REDIRECT) return store;
  const response = await fetch(server.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "NoteLink",
      redirect_uris: [ANARA_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "anara:read offline_access",
    }),
  });
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  const clientId = body && typeof body.client_id === "string" ? body.client_id : "";
  if (!response.ok || !clientId) throw new Error("Anara did not accept NoteLink as a sign-in client.");
  return {
    ...store,
    client: {
      clientId,
      ...(typeof body?.client_secret === "string" ? { clientSecret: body.client_secret } : {}),
      redirectUri: ANARA_REDIRECT,
    },
  };
}

function tokensFrom(body: Record<string, unknown>): AnaraTokens {
  const accessToken = typeof body.access_token === "string" ? body.access_token : "";
  if (!accessToken) throw new Error("Anara did not grant access.");
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
  return {
    accessToken,
    ...(typeof body.refresh_token === "string" ? { refreshToken: body.refresh_token } : {}),
    expiresAt: Date.now() + expiresIn * 1000 - 60_000,
  };
}

async function tokenRequest(endpoint: string, body: URLSearchParams): Promise<AnaraTokens> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
  });
  const parsed = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !parsed) throw new Error("Anara did not grant access.");
  return tokensFrom(parsed);
}

/** The Anara page that asks the person to allow read access. */
export async function beginSignIn(): Promise<string> {
  const server = await authorizationServer();
  return exclusive(async () => {
    let store = await clientFor(server, readStore());
    const verifier = base64url(randomBytes(32));
    const challenge = base64url(createHash("sha256").update(verifier).digest());
    const state = base64url(randomBytes(16));
    store = saveStore({ ...store, pending: { state, verifier } });
    const client = store.client;
    if (!client) throw new Error("Anara did not accept NoteLink as a sign-in client.");
    const url = new URL(server.authorization_endpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", client.clientId);
    url.searchParams.set("redirect_uri", client.redirectUri);
    url.searchParams.set("scope", "anara:read offline_access");
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("resource", RESOURCE);
    return url.toString();
  });
}

/** Exchanges the callback, or sends the person back when they declined. */
export async function finishSignIn(query: URLSearchParams): Promise<string> {
  if (query.get("error")) return DENIED_TO;
  const code = query.get("code") ?? "";
  const state = query.get("state") ?? "";
  if (!code || !state) throw new Error("Anara sent an incomplete sign-in reply.");
  const server = await authorizationServer();
  await exclusive(async () => {
    const store = readStore();
    if (!store.pending || store.pending.state !== state || !store.client) {
      throw new Error("This sign-in attempt does not match the one NoteLink started.");
    }
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: store.client.redirectUri,
      client_id: store.client.clientId,
      code_verifier: store.pending.verifier,
      resource: RESOURCE,
    });
    if (store.client.clientSecret) body.set("client_secret", store.client.clientSecret);
    const tokens = await tokenRequest(server.token_endpoint, body);
    const refreshToken = tokens.refreshToken ?? store.tokens?.refreshToken;
    saveStore({
      ...store,
      pending: undefined,
      tokens: { ...tokens, ...(refreshToken ? { refreshToken } : {}) },
    });
  });
  return RETURN_TO;
}

export function signedIn(): boolean {
  const store = readStore();
  return Boolean(store.tokens?.accessToken || store.tokens?.refreshToken);
}

export async function accessToken(): Promise<string> {
  const server = await authorizationServer();
  return exclusive(async () => {
    const store = readStore();
    if (!store.tokens?.accessToken) throw new Error("Anara needs you to sign in again.");
    if (store.tokens.expiresAt > Date.now()) return store.tokens.accessToken;
    if (!store.tokens.refreshToken || !store.client) throw new Error("Anara needs you to sign in again.");
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: store.tokens.refreshToken,
      client_id: store.client.clientId,
      resource: RESOURCE,
    });
    if (store.client.clientSecret) body.set("client_secret", store.client.clientSecret);
    try {
      const tokens = await tokenRequest(server.token_endpoint, body);
      const refreshToken = tokens.refreshToken ?? store.tokens.refreshToken;
      saveStore({ ...store, tokens: { ...tokens, refreshToken } });
      return tokens.accessToken;
    } catch {
      saveStore({ ...store, tokens: undefined });
      throw new Error("Anara needs you to sign in again.");
    }
  });
}

export function signOut(): void {
  void exclusive(async () => {
    const store = readStore();
    saveStore(store.client ? { client: store.client } : {});
  });
}
