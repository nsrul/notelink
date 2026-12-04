import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** OAuth material for the local Anara connection. It stays in `.jazz`, which
 *  is not committed, and is never sent to the browser. */
export interface AnaraClient {
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
}

export interface AnaraTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

/** A short-lived key for Anara's HTTP library. It never goes to the browser. */
export interface AnaraSdk {
  apiKey: string;
  organizationId: string;
  /** ISO time the key stops working. */
  expiresAt: string;
}

export interface AnaraStore {
  client?: AnaraClient;
  tokens?: AnaraTokens;
  pending?: { state: string; verifier: string };
  sdk?: AnaraSdk;
}

const FILE = resolve(process.cwd(), ".jazz", "anara-oauth.json");

let chain: Promise<void> = Promise.resolve();

export function readStore(): AnaraStore {
  try {
    const parsed = JSON.parse(readFileSync(FILE, "utf8")) as AnaraStore;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed;
  } catch {
    return {};
  }
}

function writeStore(store: AnaraStore): void {
  mkdirSync(dirname(FILE), { recursive: true });
  const temporary = `${FILE}.tmp`;
  writeFileSync(temporary, JSON.stringify(store), { mode: 0o600 });
  renameSync(temporary, FILE);
}

/** One read-modify-write at a time, so a refresh cannot clobber a sign-in. */
export function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work, work);
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export function saveStore(store: AnaraStore): AnaraStore {
  const clean: AnaraStore = {};
  if (store.client) clean.client = store.client;
  if (store.tokens) clean.tokens = store.tokens;
  if (store.pending) clean.pending = store.pending;
  if (store.sdk) clean.sdk = store.sdk;
  writeStore(clean);
  return clean;
}
