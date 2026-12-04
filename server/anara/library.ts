import { toolFailed, toolText, type RemoteNote } from "../../src/features/anara/remote-notes.ts";
import { withAnara } from "./mcp.ts";
import { exclusive, readStore, saveStore, type AnaraSdk } from "./store.ts";

const SDK_URL = "https://anara.com/api/v1/sdk";
const KEY_SKEW_MS = 5 * 60_000;

export interface AnaraGroup {
  name: string;
  parent: string | null;
}

interface AnaraEntity {
  id: string;
  type: string;
  name: string | null;
  groupId: string | null;
  updatedAt: string;
}

class KeyRejected extends Error {
  constructor() {
    super("Anara did not accept the library key.");
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function hash(text: string): string {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return `h${(value >>> 0).toString(16)}`;
}

/** A folder path from a note's group, parent folders first. A missing group
 *  or a cycle contributes nothing past the groups that are known. */
export function folderPath(groups: ReadonlyMap<string, AnaraGroup>, groupId: string | null | undefined): string | undefined {
  const parts: string[] = [];
  const seen = new Set<string>();
  let current = groupId ?? null;
  while (current && !seen.has(current)) {
    seen.add(current);
    const group = groups.get(current);
    if (!group) break;
    const name = group.name.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim();
    if (name) parts.unshift(name);
    current = group.parent;
  }
  return parts.length ? parts.join("/") : undefined;
}

/** The library name, or the first heading, or "Untitled". */
export function noteTitle(name: string | null | undefined, markdown: string): string {
  const named = (name ?? "").replace(/\s+/g, " ").trim();
  if (named) return named;
  for (const line of markdown.split(/\r?\n/).slice(0, 8)) {
    const heading = /^#\s+(.+?)\s*#*\s*$/.exec(line.trim());
    const title = heading?.[1]?.trim();
    if (title) return title;
  }
  return "Untitled";
}

/** Markdown as Anara stores it. `notes.read` wraps the same text in a
 *  `<noteContent>` block whose lines are numbered; that wrapper is dropped. */
export function noteBody(content: string): string {
  const text = content.replace(/^\uFEFF/, "");
  if (!/<noteContent\b/i.test(text)) return text;
  return text
    .replace(/<\/?noteContent\b[^>]*>/gi, "")
    .replace(/^\s*\d+\|[ \t]?/gm, "")
    .replace(/<\/?context\b[^>]*>/gi, "")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");
}

/** The bootstrap tool's payload, when it granted a library key. */
export function sdkFromTool(result: unknown): AnaraSdk | null {
  const text = toolText(result);
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  const record = recordOf(parsed) ?? recordOf(result);
  if (!record) return null;
  const apiKey = typeof record.apiKey === "string" ? record.apiKey : "";
  const organizationId = typeof record.organizationId === "string" ? record.organizationId : "";
  const expiresAt = typeof record.expiresAt === "string" ? record.expiresAt : "";
  if (!apiKey || !organizationId || !expiresAt) return null;
  return { apiKey, organizationId, expiresAt };
}

function fresh(sdk: AnaraSdk | undefined): sdk is AnaraSdk {
  if (!sdk?.apiKey || !sdk.organizationId || !sdk.expiresAt) return false;
  const expires = Date.parse(sdk.expiresAt);
  return Number.isFinite(expires) && expires - Date.now() > KEY_SKEW_MS;
}

function asEntity(value: unknown): AnaraEntity | null {
  const record = recordOf(value);
  if (!record || typeof record.id !== "string" || typeof record.type !== "string") return null;
  return {
    id: record.id,
    type: record.type,
    name: typeof record.name === "string" ? record.name : null,
    groupId: typeof record.groupId === "string" ? record.groupId : null,
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
  };
}

async function sdkPost(key: AnaraSdk, method: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${SDK_URL}/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "x-api-key": key.apiKey,
      "X-Anara-Organization-Id": key.organizationId,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (response.status === 401 || response.status === 403) throw new KeyRejected();
  if (response.status === 429) throw new Error("Anara is busy. Try again in a moment.");
  if (!response.ok) throw new Error("Anara did not return the library.");
  return response.json() as Promise<unknown>;
}

async function sdkKey(): Promise<AnaraSdk> {
  const saved = readStore().sdk;
  if (fresh(saved)) return saved;
  const result = await withAnara((call) => call("anara_local_bootstrap", { scopes: ["anara:read"] }));
  if (toolFailed(result)) throw new Error("Anara did not grant a library key.");
  const sdk = sdkFromTool(result);
  if (!sdk) throw new Error("Anara did not grant a library key.");
  await exclusive(async () => {
    saveStore({ ...readStore(), sdk });
  });
  return sdk;
}

async function forgetSdk(): Promise<void> {
  await exclusive(async () => {
    const store = readStore();
    if (!store.sdk) return;
    saveStore({ ...store, sdk: undefined });
  });
}

async function listEntities(key: AnaraSdk): Promise<AnaraEntity[]> {
  const all: AnaraEntity[] = [];
  for (let offset = 0; offset <= 10_000; offset += 200) {
    const page = await sdkPost(key, "entities.query", {
      type: ["NOTE", "GROUP"],
      scope: "accessible",
      limit: 200,
      offset,
    });
    if (!Array.isArray(page)) throw new Error("Anara did not return a note list.");
    for (const item of page) {
      const entity = asEntity(item);
      if (entity) all.push(entity);
    }
    if (page.length < 200) break;
  }
  return all;
}

async function readMarkdown(key: AnaraSdk, id: string): Promise<string> {
  const got = recordOf(await sdkPost(key, "entities.get", { id, withBody: true }));
  const body = recordOf(got?.body);
  return typeof body?.markdown === "string" ? body.markdown : "";
}

async function ensureGroups(key: AnaraSdk, groups: Map<string, AnaraGroup>, groupId: string): Promise<void> {
  let current: string | null = groupId;
  for (let depth = 0; current && depth < 8; depth += 1) {
    const known = groups.get(current);
    if (known) {
      current = known.parent;
      continue;
    }
    const record = recordOf(await sdkPost(key, "entities.get", { id: current }));
    if (!record || record.type !== "GROUP" || typeof record.id !== "string") break;
    const parent = typeof record.groupId === "string" ? record.groupId : null;
    groups.set(record.id, { name: typeof record.name === "string" ? record.name : "", parent });
    current = parent;
  }
}

async function mapPool<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

const bodies = new Map<string, { updatedAt: string; markdown: string }>();

async function readLibrary(key: AnaraSdk): Promise<RemoteNote[]> {
  const entities = await listEntities(key);
  const groups = new Map<string, AnaraGroup>();
  for (const entity of entities) {
    if (entity.type !== "GROUP") continue;
    groups.set(entity.id, { name: entity.name ?? "", parent: entity.groupId });
  }
  const notes = entities.filter((entity) => entity.type === "NOTE");
  for (const note of notes) {
    if (note.groupId) await ensureGroups(key, groups, note.groupId);
  }
  return mapPool(notes, 4, async (note) => {
    const cached = note.updatedAt ? bodies.get(note.id) : undefined;
    const markdown = cached && cached.updatedAt === note.updatedAt ? cached.markdown : noteBody(await readMarkdown(key, note.id));
    if (note.updatedAt) bodies.set(note.id, { updatedAt: note.updatedAt, markdown });
    const folder = folderPath(groups, note.groupId);
    return {
      id: note.id,
      title: noteTitle(note.name, markdown),
      updatedAt: note.updatedAt || hash(`${note.id}\n${markdown}`),
      markdown,
      ...(folder ? { folder } : {}),
    };
  });
}

async function loadNotes(): Promise<RemoteNote[]> {
  try {
    return await readLibrary(await sdkKey());
  } catch (error) {
    if (!(error instanceof KeyRejected)) throw error;
    await forgetSdk();
    return readLibrary(await sdkKey());
  }
}

let cache: { at: number; notes: RemoteNote[] } | null = null;
let failure: { at: number; message: string } | null = null;

/** Notes in the signed-in Anara library. The shell is not used: its sandbox
 *  credential does not work on a read-only connection. */
export async function listAnaraNotes(): Promise<RemoteNote[]> {
  if (cache && Date.now() - cache.at < 20_000) return cache.notes;
  if (failure && Date.now() - failure.at < 45_000) throw new Error(failure.message);
  try {
    const notes = await loadNotes();
    failure = null;
    cache = { at: Date.now(), notes };
    return notes;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not list Anara notes.";
    failure = { at: Date.now(), message };
    throw error;
  }
}

export function clearNoteCache(): void {
  cache = null;
  failure = null;
  bodies.clear();
}
