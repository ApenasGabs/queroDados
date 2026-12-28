import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import cron from "node-cron";
import { loadConfig } from "./config.js";
import { logger } from "./lib/logger.js";
import { runScrapeCycle } from "./runner.js";

const VALID_SOURCES = new Set(["olx", "zap", "vivareal", "chavesnamao"]);
const VALID_MODES = new Set(["sale", "rent"]);

const config = loadConfig();

let isRunning = false;
let lastSummary = null;
let lastError = null;

function verifyBearer(headerValue, expected) {
  if (!expected || !headerValue) return false;
  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const provided = Buffer.from(match[1].trim(), "utf-8");
  const target = Buffer.from(expected, "utf-8");
  if (provided.length !== target.length) return false;
  return timingSafeEqual(provided, target);
}

function triggerCycle(options = {}) {
  if (isRunning) {
    return { started: false, reason: "already_running" };
  }
  isRunning = true;
  lastError = null;
  (async () => {
    try {
      lastSummary = await runScrapeCycle(config, options);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      logger.error(`[worker] Scrape cycle error: ${lastError}`);
    } finally {
      isRunning = false;
    }
  })();
  return { started: true };
}

let scheduledTask = null;
if (cron.validate(config.scraperCron)) {
  scheduledTask = cron.schedule(
    config.scraperCron,
    () => {
      logger.info(`[worker] Cron triggered (${config.scraperCron})`);
      triggerCycle();
    },
    { timezone: config.timezone }
  );
} else {
  logger.warn(`[worker] Invalid SCRAPER_CRON "${config.scraperCron}"`);
}

function parseFilteredList(raw, allowedSet) {
  if (!raw) return undefined;
  const list = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => allowedSet.has(s));
  return list.length > 0 ? list : null;
}

const server = createServer((req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  let url;
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    res.writeHead(400);
    res.end(JSON.stringify({ error: "Invalid request URL or Host header" }));
    return;
  }

  if (req.method === "GET" && url.pathname === "/healthz") {
    res.writeHead(200);
    res.end(
      JSON.stringify({
        status: "ok",
        isRunning,
        cron: config.scraperCron,
        sources: config.enabledSources,
        modes: config.enabledModes,
        lastError,
        lastSummary,
      })
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/trigger") {
    if (!config.ingestApiKey) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: "INGEST_API_KEY not configured" }));
      return;
    }
    if (!verifyBearer(req.headers.authorization, config.ingestApiKey)) {
      res.writeHead(401);
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    const maxPagesParam = url.searchParams.get("maxPages");
    let maxPages;
    if (maxPagesParam !== null && maxPagesParam !== "") {
      const parsed = Number.parseInt(maxPagesParam, 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 20) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: "maxPages must be an integer between 1 and 20" }));
        return;
      }
      maxPages = parsed;
    }

    const sources = parseFilteredList(url.searchParams.get("sources"), VALID_SOURCES);
    if (sources === null) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: "Invalid sources parameter" }));
      return;
    }

    const modes = parseFilteredList(url.searchParams.get("modes"), VALID_MODES);
    if (modes === null) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: "Invalid modes parameter" }));
      return;
    }

    const outcome = triggerCycle({ maxPages, sources, modes });
    res.writeHead(outcome.started ? 202 : 409);
    res.end(JSON.stringify(outcome));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ error: "Not found" }));
});

function shutdown(signal) {
  logger.info(`[querodados] Received ${signal}, shutting down...`);
  if (scheduledTask) scheduledTask.stop();
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(config.port, "0.0.0.0", () => {
  logger.info(
    `[querodados] Worker listening on :${config.port} (cron: "${config.scraperCron}", sources: ${config.enabledSources.join(",")}, modes: ${config.enabledModes.join(",")})`
  );
  if (config.runOnStartup) {
    triggerCycle();
  }
});
