import { withBrowserContext, sleep } from "./lib/browserClient.js";
import { IngestClient } from "./lib/ingestClient.js";
import { scrapeGrupoZap } from "./scrapers/grupoZapScraper.js";
import { scrapeOlx } from "./scrapers/olxScraper.js";

function getScraperFor(source) {
  switch (source) {
    case "olx":
      return (args) => scrapeOlx(args);
    case "zap":
    case "vivareal":
      return (args) => scrapeGrupoZap({ ...args, source });
    default:
      return null;
  }
}

export async function runScrapeCycle(config, options = {}) {
  const sources = options.sources ?? config.enabledSources;
  const modes = options.modes ?? config.enabledModes;
  const dryRun = options.dryRun ?? false;
  const maxPages = options.maxPages ?? config.maxPagesPerMode;

  const ingest =
    !dryRun && config.ingestApiKey
      ? new IngestClient({
          apiUrl: config.querocasaApiUrl,
          apiKey: config.ingestApiKey,
        })
      : null;

  if (!dryRun && !ingest) {
    throw new Error("INGEST_API_KEY is required when not running with --dry-run");
  }

  const startedAt = new Date().toISOString();
  const report = [];

  for (const mode of modes) {
    const minPrice = mode === "rent" ? config.rentMinPrice : config.saleMinPrice;
    const maxPrice = mode === "rent" ? config.rentMaxPrice : config.saleMaxPrice;

    for (const source of sources) {
      const scraper = getScraperFor(source);
      if (!scraper) {
        console.warn(`[runner] Unknown source "${source}", skipping.`);
        continue;
      }

      let runId = null;
      if (ingest) {
        runId = await ingest.startRun(source, mode);
      }

      console.log(
        `[runner] Starting ${source}/${mode} (R$ ${minPrice}–${maxPrice}, maxPages=${maxPages})`
      );

      let result;
      try {
        result = await withBrowserContext(config.browserlessWsUrl, (context) =>
          scraper({
            context,
            mode,
            minPrice,
            maxPrice,
            maxPages,
            pageDelayMs: config.pageDelayMs,
          })
        );
      } catch (err) {
        result = {
          source,
          transactionType: mode,
          status: "failed",
          pagesScraped: 0,
          items: [],
          errorMessage: err.message,
        };
      }

      let ingestSummary = null;
      if (ingest && runId) {
        ingestSummary = await ingest.sendListings(
          source,
          mode,
          result.items,
          runId
        );
        await ingest.finishRun(runId, {
          status: result.status,
          pagesScraped: result.pagesScraped,
          seenUrls: ingestSummary.canonicalUrls,
          errorMessage: result.errorMessage,
        });
      }

      const entry = {
        source,
        mode,
        status: result.status,
        pagesScraped: result.pagesScraped,
        scrapedCount: result.items.length,
        added: ingestSummary?.added ?? null,
        updated: ingestSummary?.updated ?? null,
        rejected: ingestSummary?.rejected ?? null,
        errorMessage: result.errorMessage,
      };
      report.push(entry);
      console.log("[runner] Finished:", JSON.stringify(entry));

      await sleep(2500);
    }
  }

  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    dryRun,
    results: report,
  };
}
