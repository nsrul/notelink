import { describe, expect, it } from "vitest";
import { parseAnaraNote } from "./import-plan";
import type { RemoteNote } from "./remote-notes";
import { EMPTY_SYNC_BOOK, noteMarkdown, planAnaraSync, type SyncBook } from "./sync-plan";

function note(patch: Partial<RemoteNote> & Pick<RemoteNote, "id">): RemoteNote {
  return { title: patch.title ?? patch.id, updatedAt: "1", markdown: "Body", ...patch };
}

function pages(book: SyncBook, stamps: Record<string, string> = {}): (id: string) => string | undefined {
  const known = new Map<string, string>();
  if (book.rootPageId) known.set(book.rootPageId, stamps[book.rootPageId] ?? "t0");
  for (const id of Object.values(book.folders)) known.set(id, stamps[id] ?? "t0");
  for (const link of Object.values(book.notes)) known.set(link.pageId, stamps[link.pageId] ?? link.pageUpdatedAt);
  return (id) => known.get(id);
}

describe("planAnaraSync", () => {
  it("creates an Anara page, the folder, and the note", () => {
    const steps = planAnaraSync([note({ id: "n1", title: "Draft", folder: "Research" })], EMPTY_SYNC_BOOK, () => undefined);
    expect(steps.map((step) => step.kind)).toEqual(["root", "folder", "create"]);
  });

  it("does nothing when the imported revision is unchanged", () => {
    const book: SyncBook = {
      rootPageId: "root",
      folders: { Research: "folder" },
      notes: { n1: { pageId: "page", remoteUpdatedAt: "1", pageUpdatedAt: "t0", localWins: false } },
    };
    const steps = planAnaraSync([note({ id: "n1", folder: "Research" })], book, pages(book));
    expect(steps).toEqual([]);
  });

  it("updates a page when Anara changed and the page was not edited here", () => {
    const book: SyncBook = {
      rootPageId: "root",
      folders: {},
      notes: { n1: { pageId: "page", remoteUpdatedAt: "1", pageUpdatedAt: "t0", localWins: false } },
    };
    const steps = planAnaraSync([note({ id: "n1", updatedAt: "2" })], book, pages(book));
    expect(steps).toEqual([{ kind: "update", note: note({ id: "n1", updatedAt: "2" }), pageId: "page" }]);
  });

  it("keeps a page that was edited here", () => {
    const book: SyncBook = {
      rootPageId: "root",
      folders: {},
      notes: { n1: { pageId: "page", remoteUpdatedAt: "1", pageUpdatedAt: "t0", localWins: false } },
    };
    const steps = planAnaraSync(
      [note({ id: "n1", updatedAt: "2" })],
      book,
      pages(book, { page: "t1" }),
    );
    expect(steps.map((step) => step.kind)).toEqual(["skip"]);
  });

  it("creates the note again when its page is gone", () => {
    const book: SyncBook = {
      rootPageId: "root",
      folders: {},
      notes: { n1: { pageId: "page", remoteUpdatedAt: "1", pageUpdatedAt: "t0", localWins: true } },
    };
    const steps = planAnaraSync([note({ id: "n1" })], book, (id) => (id === "root" ? "t0" : undefined));
    expect(steps.map((step) => step.kind)).toEqual(["create"]);
  });
});

describe("noteMarkdown", () => {
  it("keeps the title and the Anara address for the page parser", () => {
    const parsed = parseAnaraNote("n1.md", noteMarkdown(note({
      id: "n1",
      title: "Lighthouse",
      markdown: "The lamp.\n",
      url: "https://anara.com/notes/n1",
    })), () => "block_1");
    expect(parsed.title).toBe("Lighthouse");
    expect(parsed.source).toBe("https://anara.com/notes/n1");
  });
});
