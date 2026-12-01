import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXPECTED_REWRITES, mirrorRoute } from "./mirror-routes";

const rewrites = JSON.parse(
  readFileSync(new URL("../vercel.json", import.meta.url), "utf8"),
) as { rewrites: { source: string; destination: string }[] };

const origin = "http://127.0.0.1:8870";

describe("prod mirror routes", () => {
  it("matches the rewrites vercel.json declares", () => {
    const declared = rewrites.rewrites
      .map(({ source, destination }) => ({ source, destination }))
      .filter(({ source }) => source.startsWith("/api/auth") || source.startsWith("/jazz"));
    expect(declared).toEqual([...EXPECTED_REWRITES]);
  });

  it("sends the sign-in flag to its own function", () => {
    expect(mirrorRoute("/api/jazz-config", origin)).toEqual({ kind: "config" });
  });

  it("rewrites a nested auth path onto the catch-all function", () => {
    const route = mirrorRoute("/api/auth/sign-up/email?next=%2Fapp", origin);
    expect(route.kind).toBe("auth");
    if (route.kind !== "auth") throw new Error("not an auth route");
    expect(route.url.pathname).toBe("/api/auth/[...all]");
    expect(route.url.searchParams.get("__path")).toBe("sign-up/email");
    expect(route.url.searchParams.get("next")).toBe("/app");
  });

  it("rewrites auth itself with an empty tail", () => {
    const route = mirrorRoute("/api/auth", origin);
    expect(route.kind).toBe("auth");
    if (route.kind !== "auth") throw new Error("not an auth route");
    expect(route.url.searchParams.get("__path")).toBe("");
  });

  it("rewrites /jazz and everything under it", () => {
    const bare = mirrorRoute("/jazz", origin);
    expect(bare.kind).toBe("jazz");
    if (bare.kind !== "jazz") throw new Error("not a jazz route");
    expect(bare.url.pathname).toBe("/api/jazz/[...all]");
    expect(bare.url.searchParams.get("__path")).toBe("");

    const nested = mirrorRoute("/jazz/apps/local/accounts/backend-sign-in", origin);
    expect(nested.kind).toBe("jazz");
    if (nested.kind !== "jazz") throw new Error("not a jazz route");
    expect(nested.url.searchParams.get("__path")).toBe("apps/local/accounts/backend-sign-in");
  });

  it("leaves the notebook and the landing page to static files", () => {
    expect(mirrorRoute("/", origin).kind).toBe("static");
    expect(mirrorRoute("/app/", origin).kind).toBe("static");
    expect(mirrorRoute("/app/page/abc", origin).kind).toBe("static");
  });

  it("does not mistake a lookalike path for jazz", () => {
    expect(mirrorRoute("/jazzier", origin).kind).toBe("static");
    expect(mirrorRoute("/api/jazz/config", origin).kind).toBe("static");
  });
});
