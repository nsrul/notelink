import { RefreshCw, Unplug } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useWorkspace } from "../../app/workspace-context";
import { useUi } from "../../app/ui-context";
import { MenuItem } from "../../components/Menu";
import type { BlockTree, WorkspaceMutation } from "../../core/types";
import { isDemoMode } from "../../platform/demo";
import { parseAnaraNote } from "./import-plan";
import type { RemoteNote } from "./remote-notes";
import {
  EMPTY_SYNC_BOOK,
  noteMarkdown,
  planAnaraSync,
  type SyncBook,
  type SyncLink,
  type SyncStep,
} from "./sync-plan";

const BOOK_KEY = "notelink.anara.sync.v1";
const SYNC_MS = 60_000;
let pullGate = false;

/** One sync at a time, including across two open windows of this app. */
async function withSyncLock(work: () => Promise<void>): Promise<void> {
  const locks = navigator.locks;
  if (!locks) {
    await work();
    return;
  }
  await locks.request("notelink-anara-sync", { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    await work();
  });
}

interface NoteResponse {
  notes?: RemoteNote[];
  error?: string;
}

function loadBook(): SyncBook {
  try {
    const parsed = JSON.parse(localStorage.getItem(BOOK_KEY) ?? "") as Partial<SyncBook>;
    if (!parsed || typeof parsed !== "object") return { ...EMPTY_SYNC_BOOK };
    return {
      ...(typeof parsed.rootPageId === "string" ? { rootPageId: parsed.rootPageId } : {}),
      folders: parsed.folders && typeof parsed.folders === "object" ? parsed.folders : {},
      notes: parsed.notes && typeof parsed.notes === "object" ? parsed.notes : {},
    };
  } catch {
    return { ...EMPTY_SYNC_BOOK };
  }
}

function saveBook(book: SyncBook): void {
  localStorage.setItem(BOOK_KEY, JSON.stringify(book));
}

function bodyWrites(pageId: string, previous: BlockTree, next: BlockTree, now: string): WorkspaceMutation[] {
  const writes: WorkspaceMutation[] = [];
  const nextIds = new Set(Object.keys(next.by_id));
  for (const blockId of Object.keys(previous.by_id)) {
    if (!nextIds.has(blockId)) writes.push({ type: "delete", path: ["pages", pageId, "block_tree", "by_id", blockId] });
  }
  for (const block of Object.values(next.by_id)) {
    writes.push({ type: "set", path: ["pages", pageId, "block_tree", "by_id", block.id], value: block });
  }
  writes.push({ type: "set", path: ["pages", pageId, "updated_at"], value: now });
  return writes;
}

interface AnaraSyncApi {
  connected: boolean;
  detail: string;
  sync: () => void;
  disconnect: () => void;
}

const AnaraSyncContext = createContext<AnaraSyncApi | null>(null);

/** Keeps Anara notes in this notebook while it is open. The settings menu
 *  only displays this; closing the menu does not stop the sync. Sign-in stays
 *  on this machine. A page edited here is left as it is. */
export function AnaraSyncHost({ children }: { children: ReactNode }) {
  const { document: workspaceDocument, createPage, updatePage, commitWrites } = useWorkspace();
  const { toast } = useUi();
  const [connected, setConnected] = useState(false);
  const [detail, setDetail] = useState("Sign in and notes come across on their own");
  const connectedRef = useRef(false);
  const documentRef = useRef(workspaceDocument);
  const createRef = useRef(createPage);
  const updateRef = useRef(updatePage);
  const commitRef = useRef(commitWrites);
  const pullRef = useRef<(announce: boolean) => Promise<void>>(async () => undefined);
  documentRef.current = workspaceDocument;
  createRef.current = createPage;
  updateRef.current = updatePage;
  commitRef.current = commitWrites;

  const apply = (notes: RemoteNote[]): string => {
    const workspace = documentRef.current;
    if (!workspace) return "Open the notebook to receive notes";
    let book = loadBook();
    const steps = planAnaraSync(notes, book, (id) => workspace.state.pages[id]?.updated_at);
    let added = 0;
    let updated = 0;
    let kept = 0;
    const parentFor = (note: RemoteNote): string | null => {
      if (note.folder && book.folders[note.folder]) return book.folders[note.folder];
      return book.rootPageId ?? null;
    };
    const remember = (id: string, link: SyncLink) => {
      book = { ...book, notes: { ...book.notes, [id]: link } };
      saveBook(book);
    };
    for (const step of steps) {
      const outcome = applyStep(step, book, parentFor);
      if (!outcome) continue;
      if (outcome.book) {
        book = outcome.book;
        saveBook(book);
      }
      if (outcome.link) remember(outcome.link.id, outcome.link.link);
      added += outcome.added;
      updated += outcome.updated;
      kept += outcome.kept;
    }
    const parts = [
      added ? `Added ${added}` : "",
      updated ? `Updated ${updated}` : "",
      kept ? `Kept your edits on ${kept}` : "",
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : "Up to date";
  };

  const applyStep = (
    step: SyncStep,
    book: SyncBook,
    parentFor: (note: RemoteNote) => string | null,
  ): { book?: SyncBook; link?: { id: string; link: SyncLink }; added: number; updated: number; kept: number } | null => {
    const workspace = documentRef.current;
    if (!workspace) return null;
    if (step.kind === "root") {
      const id = createRef.current(null, "document", { title: "Anara", select: false });
      if (!id) return null;
      return { book: { ...book, rootPageId: id, folders: {} }, added: 0, updated: 0, kept: 0 };
    }
    if (step.kind === "folder") {
      const parent = step.parentPath ? book.folders[step.parentPath] : book.rootPageId;
      if (!parent) return null;
      const id = createRef.current(parent, "document", { title: step.title, block: true, select: false });
      if (!id) return null;
      return { book: { ...book, folders: { ...book.folders, [step.path]: id } }, added: 0, updated: 0, kept: 0 };
    }
    const parsed = parseAnaraNote(`${step.note.id}.md`, noteMarkdown(step.note));
    if (step.kind === "create") {
      const parent = parentFor(step.note);
      const id = createRef.current(parent, "document", {
        title: parsed.title,
        body: parsed.tree,
        block: parent !== null,
        select: false,
      });
      const stamp = id ? workspace.state.pages[id]?.updated_at : undefined;
      if (!id || !stamp) return null;
      return {
        link: { id: step.note.id, link: { pageId: id, remoteUpdatedAt: step.note.updatedAt, pageUpdatedAt: stamp, localWins: false } },
        added: 1,
        updated: 0,
        kept: 0,
      };
    }
    if (step.kind === "skip") {
      const stamp = workspace.state.pages[step.pageId]?.updated_at;
      if (!stamp) return null;
      return {
        link: { id: step.note.id, link: { pageId: step.pageId, remoteUpdatedAt: step.note.updatedAt, pageUpdatedAt: stamp, localWins: true } },
        added: 0,
        updated: 0,
        kept: 1,
      };
    }
    const page = workspace.state.pages[step.pageId];
    if (!page) return null;
    const now = new Date().toISOString();
    commitRef.current(bodyWrites(step.pageId, page.block_tree, parsed.tree, now), false);
    if (page.title !== parsed.title) updateRef.current(step.pageId, { title: parsed.title });
    const stamp = workspace.state.pages[step.pageId]?.updated_at ?? now;
    return {
      link: { id: step.note.id, link: { pageId: step.pageId, remoteUpdatedAt: step.note.updatedAt, pageUpdatedAt: stamp, localWins: false } },
      added: 0,
      updated: 1,
      kept: 0,
    };
  };

  const pull = async (announce: boolean) => {
    if (pullGate || !connectedRef.current || !documentRef.current) return;
    pullGate = true;
    try {
      await withSyncLock(async () => {
        const response = await fetch("/api/anara/notes");
        const body = await response.json() as NoteResponse;
        if (response.status === 401) {
          connectedRef.current = false;
          setConnected(false);
          setDetail("Sign in and notes come across on their own");
          return;
        }
        if (!response.ok || body.error || !body.notes) throw new Error(body.error || "Anara sync failed.");
        const summary = apply(body.notes);
        setDetail(summary);
        if (announce && summary !== "Up to date") toast(summary, "success");
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Anara sync failed.";
      setDetail(message);
      if (announce) toast(message, "error");
    } finally {
      pullGate = false;
    }
  };

  pullRef.current = pull;

  useEffect(() => {
    if (isDemoMode()) return;
    const params = new URLSearchParams(window.location.search);
    const arrived = params.get("anara");
    if (arrived) {
      params.delete("anara");
      const search = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`);
      toast(arrived === "connected" ? "Anara is connected. Notes will keep coming in." : "Anara was not connected.", arrived === "connected" ? "success" : "error");
    }
    let stop = false;
    const refresh = async () => {
      try {
        const response = await fetch("/api/anara/status");
        const body = await response.json() as { connected?: boolean };
        if (stop) return;
        connectedRef.current = Boolean(body.connected);
        setConnected(Boolean(body.connected));
        if (body.connected) setDetail("Notes update on their own");
      } catch {
        if (!stop) setDetail("Anara sync is unavailable");
      }
    };
    let retry = 0;
    const kick = () => {
      if (stop) return;
      if (!documentRef.current) {
        retry = window.setTimeout(kick, 400);
        return;
      }
      void pullRef.current(false);
    };
    void refresh().then(() => { if (!stop) kick(); });
    const timer = window.setInterval(() => { void pullRef.current(false); }, SYNC_MS);
    const onVisible = () => { if (window.document.visibilityState === "visible") kick(); };
    window.document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop = true;
      window.clearTimeout(retry);
      window.clearInterval(timer);
      window.document.removeEventListener("visibilitychange", onVisible);
    };
  }, [toast]);

  const api = useMemo<AnaraSyncApi>(() => ({
    connected,
    detail,
    sync: () => {
      if (!connectedRef.current) {
        window.location.assign("/api/anara/connect");
        return;
      }
      void pullRef.current(true);
    },
    disconnect: () => {
      void fetch("/api/anara/disconnect", { method: "POST" }).then(() => {
        connectedRef.current = false;
        setConnected(false);
        setDetail("Sign in and notes come across on their own");
      });
    },
  }), [connected, detail]);

  return <AnaraSyncContext.Provider value={api}>{children}</AnaraSyncContext.Provider>;
}

/** Settings entries for the sync that is already running. */
export function AnaraSync() {
  const sync = useContext(AnaraSyncContext);
  if (!sync || isDemoMode()) return null;
  return (
    <>
      <MenuItem
        icon={<RefreshCw size={16} />}
        label={sync.connected ? "Sync from Anara" : "Connect Anara"}
        description={sync.detail}
        onSelect={sync.sync}
      />
      {sync.connected ? (
        <MenuItem
          icon={<Unplug size={16} />}
          label="Disconnect Anara"
          description="Stop bringing notes in"
          onSelect={sync.disconnect}
        />
      ) : null}
    </>
  );
}
