import { sleep, withBrowserContext } from "./lib/browserClient.js";
import { IngestClient } from "./lib/ingestClient.js";
import { logger } from "./lib/logger.js";
import { scrapeChavesNaMao } from "./scrapers/chavesNaMaoScraper.js";
import { scrapeGrupoZap } from "./scrapers/grupoZapScraper.js";
import { scrapeOlx } from "./scrapers/olxScraper.js";

function getScraperFor(source) {
  switch (source) {
    case "olx":
      return (args) => scrapeOlx(args);
    case "zap":
    case "vivareal":
      return (args) => scrapeGrupoZap({ ...args, source });
    case "chavesnamao":
      return (args) => scrapeChavesNaMao(args);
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

  const jobs = [];
  for (const mode of modes) {
    for (const source of sources) {
      if (!getScraperFor(source)) {
        logger.warn(`[runner] Unknown source "${source}", skipping.`);
        continue;
      }
      jobs.push({ source, mode });
    }
  }

  const startedAt = new Date().toISOString();
  const report = [];

  for (let i = 0; i < jobs.length; i++) {
    const { source, mode } = jobs[i];
    const scraper = getScraperFor(source);
    const minPrice = mode === "rent" ? config.rentMinPrice : config.saleMinPrice;
    const maxPrice = mode === "rent" ? config.rentMaxPrice : config.saleMaxPrice;

    let runId = null;
    let ingestSummary = null;
    let result = {
      source,
      transactionType: mode,
      status: "failed",
      pagesScraped: 0,
      isFullScan: false,
      items: [],
      errorMessage: null,
    };

    try {
      if (ingest) {
        runId = await ingest.startRun(source, mode);
      }

      logger.info(
        `[runner] Starting ${source}/${mode} (R$ ${minPrice}–${maxPrice}, maxPages=${maxPages})`
      );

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

      if (ingest && runId) {
        ingestSummary = await ingest.sendListings(
          source,
          mode,
          result.items,
          runId
        );
      }
    } catch (err) {
      result.status = "failed";
      result.isFullScan = false;
      result.errorMessage = err instanceof Error ? err.message : String(err);
      logger.error(`[runner] Job ${source}/${mode} failed: ${result.errorMessage}`);
    } finally {
      if (ingest && runId) {
        try {
          await ingest.finishRun(runId, {
            status: result.status,
            pagesScraped: result.pagesScraped,
            seenUrls: ingestSummary?.canonicalUrls ?? [],
            errorMessage: result.errorMessage,
            isFullScan: Boolean(result.isFullScan),
          });
        } catch (finishErr) {
          logger.error(
            `[runner] Failed to finalize run ${runId}: ${
              finishErr instanceof Error ? finishErr.message : String(finishErr)
            }`
          );
        }
      }
    }

    const entry = {
      source,
      mode,
      status: result.status,
      pagesScraped: result.pagesScraped,
      isFullScan: Boolean(result.isFullScan),
      scrapedCount: result.items.length,
      added: ingestSummary?.added ?? null,
      updated: ingestSummary?.updated ?? null,
      rejected: ingestSummary?.rejected ?? null,
      errorMessage: result.errorMessage,
    };
    report.push(entry);
    logger.info(`[runner] Finished: ${JSON.stringify(entry)}`);

    if (i < jobs.length - 1) {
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
