/** A note read from Anara, before it becomes a page. */
export interface RemoteNote {
  id: string;
  title: string;
  /** Anara's revision, or a hash of the body when the listing has no time. */
  updatedAt: string;
  markdown: string;
  url?: string;
  /** Folder path inside the library, with `/` between names. */
  folder?: string;
}

const ID_KEYS = ["id", "noteId", "note_id", "uuid"] as const;
const TITLE_KEYS = ["title", "name"] as const;
const BODY_KEYS = ["markdown", "content", "body", "text", "md"] as const;
const TIME_KEYS = ["updatedAt", "updated_at", "modifiedAt", "modified", "updated"] as const;
const URL_KEYS = ["url", "source", "permalink", "href"] as const;
const FOLDER_KEYS = ["folder", "path", "parent", "directory"] as const;

function tryParse(text: string): unknown | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The first JSON value in a shell transcript, including a fenced block. */
function jsonFrom(text: string): unknown | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const direct = tryParse(trimmed);
  if (direct !== undefined) return direct;
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
    const fenced = looseParse(match[1].trim());
    if (fenced !== undefined) return fenced;
  }
  return looseParse(trimmed) ?? null;
}

function looseParse(text: string): unknown | undefined {
  const direct = tryParse(text);
  if (direct !== undefined) return direct;
  const start = text.search(/[[{]/);
  if (start < 0) return undefined;
  const slice = text.slice(start);
  const end = Math.max(slice.lastIndexOf("]"), slice.lastIndexOf("}"));
  if (end < 0) return undefined;
  return tryParse(slice.slice(0, end + 1));
}

function stringField(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function hash(text: string): string {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return `h${(value >>> 0).toString(16)}`;
}

function folderOf(value: string | undefined, title: string): string | undefined {
  if (!value) return undefined;
  const parts = value.replaceAll("\\", "/").split("/").filter((part) => part && part !== "." && part !== "..");
  const last = parts.at(-1);
  if (last && (last === title || /\.(?:md|markdown)$/i.test(last))) parts.pop();
  return parts.join("/") || undefined;
}

function httpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function asNote(value: unknown): RemoteNote | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = stringField(record, ID_KEYS);
  if (!id || /[\r\n]/.test(id) || id.length > 300) return null;
  const title = stringField(record, TITLE_KEYS) ?? "Untitled";
  const markdown = stringField(record, BODY_KEYS) ?? "";
  const updatedAt = stringField(record, TIME_KEYS) ?? hash(`${id}\n${markdown}`);
  const url = httpUrl(stringField(record, URL_KEYS));
  const folder = folderOf(stringField(record, FOLDER_KEYS), title);
  return {
    id,
    title,
    updatedAt,
    markdown,
    ...(url ? { url } : {}),
    ...(folder ? { folder } : {}),
  };
}

function asList(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of ["notes", "items", "files", "data", "results"]) {
    if (Array.isArray(record[key])) return record[key];
  }
  return asNote(value) ? [value] : null;
}

/** Notes from an `anara` command's stdout. Null when the text is not a list,
 *  so the caller can try another command. An empty list is a real answer. */
export function parseRemoteNotes(text: string): RemoteNote[] | null {
  const value = jsonFrom(text);
  if (value === null) return null;
  const list = asList(value);
  if (!list) return null;
  const notes: RemoteNote[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const note = asNote(item);
    if (!note || seen.has(note.id)) continue;
    seen.add(note.id);
    notes.push(note);
  }
  return notes;
}

/** Text parts of an MCP tool result, or its structured JSON when it has one. */
export function toolText(result: unknown): string {
  if (!result || typeof result !== "object") return typeof result === "string" ? result : "";
  const record = result as { structuredContent?: unknown; content?: unknown; text?: unknown };
  if (record.structuredContent && typeof record.structuredContent === "object") {
    return JSON.stringify(record.structuredContent);
  }
  if (Array.isArray(record.content)) {
    return record.content
      .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : ""))
      .filter(Boolean)
      .join("\n");
  }
  return typeof record.text === "string" ? record.text : "";
}

export function toolFailed(result: unknown): boolean {
  return Boolean(result && typeof result === "object" && (result as { isError?: unknown }).isError);
}
