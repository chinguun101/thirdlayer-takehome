import { describe, expect, it } from "vitest";
import { Client, TLClientError } from "./index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const headerOf = (init: RequestInit | undefined, name: string): string | undefined =>
  (init?.headers as Record<string, string> | undefined)?.[name];

describe("client SDK", () => {
  it("shapes requests with auth header and parses JSON", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const client = new Client({
      apiKey: "key-123",
      baseUrl: "http://x/",
      fetch: async (url, init) => {
        calls.push({ url: url.toString(), init });
        return jsonResponse({ results: [], has_more: false, next_cursor: null });
      },
    });

    const res = await client.query({
      table: "issues",
      filter: { property: "state", select: { equals: "open" } },
    });

    expect(calls[0]!.url).toBe("http://x/v1/tables/issues/query");
    expect(headerOf(calls[0]!.init, "authorization")).toBe("Bearer key-123");
    expect(JSON.parse(String(calls[0]!.init?.body)).filter).toBeDefined();
    expect(res.has_more).toBe(false);
  });

  it("auto-generates and reuses an idempotency key across retries", async () => {
    const keys: (string | undefined)[] = [];
    let calls = 0;
    const client = new Client({
      apiKey: "k",
      baseUrl: "http://x",
      maxRetries: 2,
      fetch: async (_url, init) => {
        keys.push(headerOf(init, "idempotency-key"));
        calls += 1;
        return calls === 1 ? jsonResponse({ error: "boom" }, 503) : jsonResponse({ id: "R-1" });
      },
    });

    const created = await client.createRow<{ id: string }>({
      table: "t",
      values: { id: "R-1" },
    });
    expect(created.id).toBe("R-1");
    expect(calls).toBe(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toBe(keys[1]); // same key reused on retry → no double write
  });

  it("throws TLClientError on 4xx without retrying", async () => {
    let calls = 0;
    const client = new Client({
      apiKey: "k",
      baseUrl: "http://x",
      fetch: async () => {
        calls += 1;
        return jsonResponse({ error: "bad request" }, 400);
      },
    });
    await expect(client.getRow({ table: "t", key: "x" })).rejects.toBeInstanceOf(TLClientError);
    expect(calls).toBe(1);
  });

  it("retries on a network error then succeeds", async () => {
    let calls = 0;
    const client = new Client({
      apiKey: "k",
      baseUrl: "http://x",
      maxRetries: 2,
      fetch: async () => {
        calls += 1;
        if (calls < 2) throw new Error("ECONNRESET");
        return jsonResponse({ deleted: true });
      },
    });
    const res = await client.deleteRow({ table: "t", key: "x" });
    expect(res.deleted).toBe(true);
    expect(calls).toBe(2);
  });
});
