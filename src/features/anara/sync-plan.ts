import type { RemoteNote } from "./remote-notes";

/** Where one imported note lives, and whether a local edit has claimed it. */
export interface SyncLink {
  pageId: string;
  remoteUpdatedAt: string;
  pageUpdatedAt: string;
  /** The page was edited here after a sync, so later Anara revisions stay there. */
  localWins: boolean;
}

export interface SyncBook {
  rootPageId?: string;
  folders: Record<string, string>;
  notes: Record<string, SyncLink>;
}

export const EMPTY_SYNC_BOOK: SyncBook = { folders: {}, notes: {} };

export type SyncStep =
  | { kind: "root" }
  | { kind: "folder"; path: string; title: string; parentPath: string | null }
  | { kind: "create"; note: RemoteNote }
  | { kind: "update"; note: RemoteNote; pageId: string }
  | { kind: "skip"; note: RemoteNote; pageId: string };

/** Markdown Anara's listing can hand to the same parser as an export.
 *  A body that already opens with frontmatter is left as Anara wrote it. */
export function noteMarkdown(note: RemoteNote): string {
  const body = note.markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (body.startsWith("---\n")) return body;
  const lines = ["---", `title: ${JSON.stringify(note.title)}`];
  if (note.url) lines.push(`url: ${JSON.stringify(note.url)}`);
  lines.push("---", body);
  return lines.join("\n");
}

function folderPaths(notes: readonly RemoteNote[]): string[] {
  const paths = new Set<string>();
  for (const note of notes) {
    if (!note.folder) continue;
    const parts = note.folder.split("/");
    for (let index = 1; index <= parts.length; index += 1) paths.add(parts.slice(0, index).join("/"));
  }
  return [...paths].sort((left, right) => left.split("/").length - right.split("/").length || left.localeCompare(right));
}

/** What to write so the notebook matches Anara. A page someone has edited
 *  since the last applied revision is left alone. An empty library writes
 *  nothing, including the Anara page. */
export function planAnaraSync(
  notes: readonly RemoteNote[],
  book: SyncBook,
  pageUpdatedAt: (pageId: string) => string | undefined,
): SyncStep[] {
  if (!notes.length) return [];
  const steps: SyncStep[] = [];
  let folders = book.folders;
  const rootMissing = !book.rootPageId || pageUpdatedAt(book.rootPageId) === undefined;
  if (rootMissing) {
    steps.push({ kind: "root" });
    folders = {};
  }
  for (const path of folderPaths(notes)) {
    const pageId = folders[path];
    if (pageId && pageUpdatedAt(pageId) !== undefined) continue;
    const parts = path.split("/");
    steps.push({
      kind: "folder",
      path,
      title: parts.at(-1) ?? path,
      parentPath: parts.length > 1 ? parts.slice(0, -1).join("/") : null,
    });
  }
  const ordered = [...notes].sort((left, right) => (left.folder ?? "").localeCompare(right.folder ?? "") || left.title.localeCompare(right.title));
  for (const note of ordered) {
    const link = book.notes[note.id];
    const stamp = link ? pageUpdatedAt(link.pageId) : undefined;
    if (!link || stamp === undefined) {
      steps.push({ kind: "create", note });
      continue;
    }
    if (link.localWins || stamp !== link.pageUpdatedAt) {
      if (link.remoteUpdatedAt !== note.updatedAt || stamp !== link.pageUpdatedAt) {
        steps.push({ kind: "skip", note, pageId: link.pageId });
      }
      continue;
    }
    if (link.remoteUpdatedAt !== note.updatedAt) steps.push({ kind: "update", note, pageId: link.pageId });
  }
  return steps;
}
