import { describe, expect, it } from "vitest";
import { folderPath, noteBody, noteTitle, sdkFromTool, type AnaraGroup } from "./library.ts";

const groups = new Map<string, AnaraGroup>([
  ["parent", { name: "Research", parent: null }],
  ["child", { name: "Drafts", parent: "parent" }],
]);

describe("folderPath", () => {
  it("nests a note under its group and that group's parent", () => {
    expect(folderPath(groups, "child")).toBe("Research/Drafts");
    expect(folderPath(groups, null)).toBeUndefined();
    expect(folderPath(groups, "missing")).toBeUndefined();
  });

  it("stops when a group points at itself", () => {
    const loop = new Map<string, AnaraGroup>([["loop", { name: "Loop / A", parent: "loop" }]]);
    expect(folderPath(loop, "loop")).toBe("Loop A");
  });
});

describe("noteBody", () => {
  it("leaves markdown from the library as it is", () => {
    expect(noteBody("# Title\n\nHello")).toBe("# Title\n\nHello");
  });

  it("unwraps a numbered noteContent transcript", () => {
    const wrapped = [
      '<noteContent id="abc">',
      "    1| # Title",
      "    2| ",
      "    3| Hello",
      '    4| <context id="c">cite</context>',
      "</noteContent>",
    ].join("\n");
    expect(noteBody(wrapped)).toBe("# Title\n\nHello\ncite");
  });
});

describe("noteTitle", () => {
  it("uses the library name, then the heading, then Untitled", () => {
    expect(noteTitle("Named", "# Other")).toBe("Named");
    expect(noteTitle("  ", "# Heading\n\nbody")).toBe("Heading");
    expect(noteTitle(null, "no heading")).toBe("Untitled");
  });
});

describe("sdkFromTool", () => {
  it("reads the bootstrap payload and ignores a reply with no key", () => {
    const granted = {
      structuredContent: { apiKey: "k", organizationId: "o", expiresAt: "2026-12-05T00:00:00.000Z", scopes: ["anara:read"] },
    };
    expect(sdkFromTool(granted)).toEqual({ apiKey: "k", organizationId: "o", expiresAt: "2026-12-05T00:00:00.000Z" });
    expect(sdkFromTool({ content: [{ type: "text", text: "not json" }] })).toBeNull();
  });
});
