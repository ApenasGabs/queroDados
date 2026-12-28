export class IngestHttpError extends Error {
  constructor(message, { status, retryable }) {
    super(message);
    this.name = "IngestHttpError";
    this.status = status;
    this.retryable = retryable;
  }
}

export class IngestClient {
  constructor({
    apiUrl,
    apiKey,
    fetchImpl = fetch,
    timeoutMs = 15000,
    baseDelayMs = 1000,
  }) {
    this.apiUrl = apiUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.baseDelayMs = baseDelayMs;
  }

  async _post(path, body, attempt = 1) {
    const url = `${this.apiUrl}${path}`;
    try {
      const resp = await this.fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        const retryable = resp.status >= 500 || resp.status === 429;
        if (retryable && attempt < 3) {
          await new Promise((r) =>
            setTimeout(r, this.baseDelayMs * 2 ** (attempt - 1))
          );
          return this._post(path, body, attempt + 1);
        }
        throw new IngestHttpError(
          `Ingest HTTP ${resp.status} on ${path}: ${text.slice(0, 200)}`,
          { status: resp.status, retryable }
        );
      }
      return await resp.json();
    } catch (err) {
      if (err instanceof IngestHttpError && !err.retryable) {
        throw err;
      }
      if (attempt < 3 && err.name !== "AbortError") {
        await new Promise((r) =>
          setTimeout(r, this.baseDelayMs * 2 ** (attempt - 1))
        );
        return this._post(path, body, attempt + 1);
      }
      throw err;
    }
  }

  async startRun(source, transactionType) {
    const data = await this._post("/api/ingest/runs", {
      source,
      transactionType,
    });
    return data.runId;
  }

  async sendListings(source, transactionType, items, runId) {
    if (!items.length) {
      return {
        received: 0,
        accepted: 0,
        rejected: 0,
        added: 0,
        updated: 0,
        canonicalUrls: [],
      };
    }
    const chunkSize = 100;
    const summary = {
      received: 0,
      accepted: 0,
      rejected: 0,
      added: 0,
      updated: 0,
      canonicalUrls: [],
    };
    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize);
      const res = await this._post("/api/ingest/listings", {
        runId,
        source,
        transactionType,
        items: chunk,
      });
      summary.received += res.received || 0;
      summary.accepted += res.accepted || 0;
      summary.rejected += res.rejected || 0;
      summary.added += res.added || 0;
      summary.updated += res.updated || 0;
      if (Array.isArray(res.canonicalUrls)) {
        summary.canonicalUrls.push(...res.canonicalUrls);
      }
    }
    return summary;
  }

  async finishRun(
    runId,
    { status, pagesScraped, seenUrls, errorMessage, isFullScan = false }
  ) {
    return this._post(`/api/ingest/runs/${runId}/finish`, {
      status,
      pagesScraped,
      seenUrls,
      errorMessage: errorMessage ?? null,
      isFullScan,
    });
  }
}
