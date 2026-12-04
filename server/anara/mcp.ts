import { accessToken, signOut } from "./oauth.ts";

const MCP_URL = "https://mcp.anara.com/api/mcp";
const PROTOCOL = "2025-03-26";

interface Session {
  id?: string;
  token: string;
}

let session: Session | null = null;
let nextId = 1;

function messageFrom(text: string): { result?: unknown; error?: { message?: string } } {
  const trimmed = text.trim();
  const direct = trimmed.startsWith("{") ? trimmed : "";
  const events = trimmed.split(/\r?\n\r?\n/);
  const data = events.flatMap((event) => event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()));
  const payload = direct || data.filter((line) => line && line !== "[DONE]").at(-1) || "";
  if (!payload) throw new Error("Anara returned an empty reply.");
  return JSON.parse(payload) as { result?: unknown; error?: { message?: string } };
}

async function rpc(current: Session, method: string, params: unknown, notify = false): Promise<unknown> {
  const response = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${current.token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL,
      ...(current.id ? { "mcp-session-id": current.id } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      ...(notify ? {} : { id: nextId += 1 }),
      method,
      params,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const sessionId = response.headers.get("mcp-session-id");
  if (sessionId) current.id = sessionId;
  const text = await response.text();
  if (response.status === 401) {
    session = null;
    signOut();
    throw new Error("Anara needs you to sign in again.");
  }
  if (!response.ok) throw new Error("Anara did not answer.");
  if (notify) return undefined;
  const message = messageFrom(text);
  if (message.error) throw new Error(message.error.message || "Anara rejected the request.");
  return message.result;
}

async function openSession(token: string): Promise<Session> {
  const current: Session = { token };
  await rpc(current, "initialize", {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: "NoteLink", version: "1.0.0" },
  });
  await rpc(current, "notifications/initialized", {}, true);
  return current;
}

export interface AnaraTool {
  name: string;
  inputSchema?: { properties?: Record<string, unknown> };
}

/** Runs `work` against a signed-in Anara session. */
export async function withAnara<T>(work: (call: (name: string, args: Record<string, unknown>) => Promise<unknown>, tools: AnaraTool[]) => Promise<T>): Promise<T> {
  const token = await accessToken();
  if (!session || session.token !== token) session = await openSession(token);
  const current = session;
  const listed = await rpc(current, "tools/list", {}) as { tools?: AnaraTool[] } | undefined;
  const tools = listed?.tools ?? [];
  return work((name, args) => rpc(current, "tools/call", { name, arguments: args }), tools);
}
