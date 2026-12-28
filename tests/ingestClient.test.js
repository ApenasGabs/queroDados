import { describe, expect, it, vi } from "vitest";
import { IngestClient } from "../src/lib/ingestClient.js";

describe("IngestClient", () => {
  it("sends authenticated run start, batches listings, and finishes run", async () => {
    const calls = [];
    const mockFetch = vi.fn(async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      if (url.endsWith("/api/ingest/runs")) {
        return new Response(JSON.stringify({ runId: "run-123" }), { status: 201 });
      }
      if (url.endsWith("/api/ingest/listings")) {
        return new Response(
          JSON.stringify({
            received: 1,
            accepted: 1,
            rejected: 0,
            added: 1,
            updated: 0,
            canonicalUrls: ["https://example.com/1"],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true, removed: 0 }), { status: 200 });
    });

    const client = new IngestClient({
      apiUrl: "http://querocasa:3013",
      apiKey: "secret-abc",
      fetchImpl: mockFetch,
    });

    const runId = await client.startRun("olx", "rent");
    expect(runId).toBe("run-123");

    const summary = await client.sendListings(
      "olx",
      "rent",
      [{ canonicalUrl: "https://example.com/1", price: 2500 }],
      runId
    );
    expect(summary.added).toBe(1);

    await client.finishRun(runId, {
      status: "success",
      pagesScraped: 1,
      seenUrls: summary.canonicalUrls,
    });

    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(c.headers.Authorization).toBe("Bearer secret-abc");
    }
  });
});
