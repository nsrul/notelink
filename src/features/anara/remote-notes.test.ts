import { describe, expect, it } from "vitest";
import { parseRemoteNotes, toolText } from "./remote-notes";

describe("parseRemoteNotes", () => {
  it("reads a JSON list of notes", () => {
    const notes = parseRemoteNotes(JSON.stringify([
      { id: "n1", title: "Lighthouse", updated_at: "2026-12-01T00:00:00Z", content: "Hello", url: "https://anara.com/notes/n1", folder: "Research" },
    ]));
    expect(notes).toEqual([{
      id: "n1",
      title: "Lighthouse",
      updatedAt: "2026-12-01T00:00:00Z",
      markdown: "Hello",
      url: "https://anara.com/notes/n1",
      folder: "Research",
    }]);
  });

  it("reads notes wrapped in an object or a fence", () => {
    const text = "here\n```json\n{\"notes\":[{\"note_id\":\"n2\",\"name\":\"Draft\"}]}\n```\n";
    expect(parseRemoteNotes(text)?.map((note) => note.id)).toEqual(["n2"]);
  });

  it("returns an empty list when Anara has no notes", () => {
    expect(parseRemoteNotes("[]")).toEqual([]);
  });

  it("returns null when the command did not answer with notes", () => {
    expect(parseRemoteNotes("unknown command: notes")).toBeNull();
  });
});

describe("toolText", () => {
  it("joins text parts and prefers structured content", () => {
    expect(toolText({ content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] })).toBe("one\ntwo");
    expect(toolText({ structuredContent: { notes: [] }, content: [{ type: "text", text: "ignored" }] })).toBe("{\"notes\":[]}");
  });
});
