import "fake-indexeddb/auto";
import type { AccountStore, Db } from "jazz-tools";
import { startTestJazz, type TestJazz } from "jazz-tools/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../jazz/schema";
import permissions from "../jazz/permissions";
import { restoreBackup } from "./backup";
import { bindSync, openNotebookSync } from "./jazz-sync";
import { writeFile } from "./local-files";
import { Plane } from "./plane";
import { commitLocalEdits, readFiles, readRecords, type StoredRecord } from "./storage";

const emptyBackup = () => ({ format: "open-notes" as const, version: 1 as const, createdAt: new Date().toISOString(), records: [], files: [] });

function memoryAccountStore(): AccountStore {
  let value: string | null = null;
  return {
    async read() { return value; },
    async update(transform) { value = transform(value); },
  };
}

describe("Jazz notebook sync", { timeout: 60_000 }, () => {
  let server: TestJazz;

  beforeAll(async () => {
    server = await startTestJazz({ app, permissions });
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await restoreBackup(emptyBackup());
  });

  async function open(secret?: string) {
    const sync = await openNotebookSync({
      appId: server.appId,
      serverUrl: server.url,
      env: "dev",
      store: memoryAccountStore(),
      driver: { type: "memory" },
      durability: "global",
      persistClocks: false,
      ...(secret ? { secret } : {}),
    });
    await sync.ready;
    return sync;
  }

  it("copies a committed record and attachment to the same account only", async () => {
    const first = await open();
    const plane = await Plane.open();
    await plane.write({ action: "put", collection: "workspace_settings", id: "preferences", value: { theme: "dark" } });
    await writeFile("photos/dot.bin", new Blob([new Uint8Array([1, 2, 3])], { type: "application/octet-stream" }));
    await first.flush();
    await plane.close();
    const secret = first.secret();
    await first.stop();
    await restoreBackup(emptyBackup());

    const stranger = await open();
    await stranger.flush();
    expect(await readRecords()).toEqual([]);
    expect(await readFiles()).toEqual([]);
    await stranger.stop();

    const second = await open(secret);
    await vi.waitFor(async () => {
      await second.flush();
      expect(await readRecords()).toEqual([
        expect.objectContaining({ scope: "personal", collection: "workspace_settings", id: "preferences", value: { theme: "dark" } }),
      ]);
      const files = await readFiles();
      expect(files.map(file => file.key)).toEqual(["personal\nphotos/dot.bin"]);
      expect(new Uint8Array(await files[0]!.blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    }, { timeout: 20_000, interval: 250 });
    await second.stop();
  });

  it("keeps words typed while the server's rows were being read", async () => {
    const page = "page_1";
    const id = "block_1";
    const key = `record\u0000personal\u0000blocks\u0000${id}`;
    const record = (text: string): StoredRecord => ({
      scope: "personal",
      collection: "blocks",
      id,
      value: { page, kind: "text", order: 1, content: [{ text }] },
    });
    await commitLocalEdits({ recordPuts: [record("hel")] });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reading!: () => void;
    const readingRows = new Promise<void>((resolve) => { reading = resolve; });
    const uploaded: Record<string, unknown>[] = [];
    const client = {
      subscribe: () => () => {},
      all: async (table: unknown) => {
        if (table !== app.notes_records) return [];
        reading();
        await gate;
        return [{
          scope: "personal",
          collection: "blocks",
          record_id: id,
          value: { page, kind: "text", order: 1, content: [{ text: "hello" }] },
          updated_at: "100",
          deleted: false,
        }];
      },
      upsert: (_table: unknown, _id: string, value: Record<string, unknown>) => {
        uploaded.push(value);
        return { wait: async () => undefined };
      },
    } as unknown as Db;

    const sync = bindSync({
      db: client,
      secret: "",
      clocks: new Map([[key, 10]]),
      persistClocks: false,
      durability: "local",
      ownsDb: false,
    });
    await readingRows;
    // A keystroke lands after the sync read the notebook and before the
    // server's answer arrives: the server's older row must not replace it.
    const plane = await Plane.open();
    await plane.write({ action: "patch", collection: "blocks", id, patch: { content: [{ text: "helo" }] } });
    release();
    await sync.flush();

    const rows = await readRecords();
    expect(rows.find((row) => row.id === id)?.value).toMatchObject({ content: [{ text: "helo" }] });
    expect(uploaded.some((row) => JSON.stringify(row.value).includes("helo"))).toBe(true);

    await sync.stop();
    await plane.close();
  });

  it("propagates a deletion to the same account", async () => {
    const first = await open();
    const plane = await Plane.open();
    await plane.write({ action: "put", collection: "workspace_settings", id: "roots", value: { roots: ["a"] } });
    await first.flush();
    await plane.write({ action: "delete", collection: "workspace_settings", id: "roots" });
    await first.flush();
    const secret = first.secret();
    await plane.close();
    await first.stop();
    await restoreBackup(emptyBackup());

    const second = await open(secret);
    await vi.waitFor(async () => {
      await second.flush();
      const rows = await readRecords();
      expect(rows.some(row => row.id === "roots")).toBe(false);
    }, { timeout: 20_000, interval: 250 });
    await second.stop();
  });
});
