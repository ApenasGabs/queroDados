import { describe, expect, it, vi } from "vitest";
import { IngestClient, IngestHttpError } from "../src/lib/ingestClient.js";

describe("IngestClient", () => {
  it("sends authenticated run start, batches listings, and finishes run with isFullScan", async () => {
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
      baseDelayMs: 1,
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
      isFullScan: false,
    });

    expect(calls).toHaveLength(3);
    expect(calls[2].body.isFullScan).toBe(false);
    for (const c of calls) {
      expect(c.headers.Authorization).toBe("Bearer secret-abc");
    }
  });

  it("does not retry 4xx errors other than 429", async () => {
    const mockFetch = vi.fn(
      async () => new Response("Unauthorized", { status: 401 })
    );
    const client = new IngestClient({
      apiUrl: "http://querocasa:3013",
      apiKey: "bad",
      fetchImpl: mockFetch,
      baseDelayMs: 1,
    });

    await expect(client.startRun("olx", "sale")).rejects.toBeInstanceOf(
      IngestHttpError
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("retries 5xx and 429 with exponential backoff", async () => {
    let calls = 0;
    const mockFetch = vi.fn(async () => {
      calls++;
      if (calls === 1) return new Response("Rate limit", { status: 429 });
      if (calls === 2) return new Response("Server error", { status: 502 });
      return new Response(JSON.stringify({ runId: "ok-after-retry" }), {
        status: 201,
      });
    });
    const client = new IngestClient({
      apiUrl: "http://querocasa:3013",
      apiKey: "secret",
      fetchImpl: mockFetch,
      baseDelayMs: 1,
    });

    expect(await client.startRun("olx", "sale")).toBe("ok-after-retry");
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});
