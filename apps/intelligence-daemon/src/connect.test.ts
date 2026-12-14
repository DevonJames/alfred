import { describe, expect, it } from "vitest";
import { discoverAlfred } from "./connect.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Alfred discovery", () => {
  it("uses a direct URL when that machine answers", async () => {
    const found = await discoverAlfred({
      directUrl: "http://mac.local:3000",
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/connect/health")) return json({ ok: true });
        return json({}, 404);
      },
    });
    expect(found).toEqual({ baseUrl: "http://mac.local:3000", via: "direct" });
  });

  it("falls through LAN to the relay", async () => {
    const seen: string[] = [];
    const found = await discoverAlfred({
      serverId: "desk-1",
      claimSecret: "abcd2345",
      cloudUrl: "https://api.alfrd.net",
      fetchImpl: async (input) => {
        const url = String(input);
        seen.push(url);
        if (url.endsWith("/servers/link")) {
          return json({
            token: "link-jwt",
            connectionCandidates: [
              { type: "lan", url: "http://10.0.0.8:3000", priority: 10 },
              { type: "relay", url: "https://api.alfrd.net/proxy/desk-1", priority: 100 },
            ],
          });
        }
        if (url.startsWith("http://10.0.0.8")) return json({}, 500);
        if (url.includes("/proxy/desk-1/connect/health")) return json({ ok: true });
        return json({}, 404);
      },
    });
    expect(found?.via).toBe("relay");
    expect(found?.baseUrl).toBe("https://api.alfrd.net/proxy/desk-1");
    expect(found?.cloudToken).toBe("link-jwt");
    expect(seen.some((url) => url.includes("10.0.0.8"))).toBe(true);
  });

  it("normalizes the claim secret before linking", async () => {
    let sent = "";
    await discoverAlfred({
      serverId: "desk-1",
      claimSecret: " abcd2345 ",
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/servers/link")) {
          sent = String(init?.body ?? "");
          return json({ token: "t", connectionCandidates: [] });
        }
        if (url.includes("/proxy/")) return json({ ok: true });
        return json({}, 404);
      },
    });
    expect(JSON.parse(sent)).toMatchObject({ claimSecret: "ABCD2345" });
  });
});
