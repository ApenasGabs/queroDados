import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import cron from "node-cron";
import { loadConfig } from "./config.js";
import { runScrapeCycle } from "./runner.js";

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

async function triggerCycle(options = {}) {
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
      console.error("[worker] Scrape cycle error:", err);
    } finally {
      isRunning = false;
    }
  })();
  return { started: true };
}

if (cron.validate(config.scraperCron)) {
  cron.schedule(
    config.scraperCron,
    () => {
      console.log(`[worker] Cron triggered (${config.scraperCron})`);
      triggerCycle();
    },
    { timezone: config.timezone }
  );
} else {
  console.warn(`[worker] Invalid SCRAPER_CRON "${config.scraperCron}"`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  res.setHeader("Content-Type", "application/json; charset=utf-8");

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
    if (!verifyBearer(req.headers.authorization, config.ingestApiKey)) {
      res.writeHead(401);
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const maxPagesParam = url.searchParams.get("maxPages");
    const sourcesParam = url.searchParams.get("sources");
    const modesParam = url.searchParams.get("modes");
    const outcome = await triggerCycle({
      maxPages: maxPagesParam ? Number.parseInt(maxPagesParam, 10) : undefined,
      sources: sourcesParam ? sourcesParam.split(",") : undefined,
      modes: modesParam ? modesParam.split(",") : undefined,
    });
    res.writeHead(outcome.started ? 202 : 409);
    res.end(JSON.stringify(outcome));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ error: "Not found" }));
});

server.listen(config.port, "0.0.0.0", () => {
  console.log(
    `[querodados] Worker listening on :${config.port} (cron: "${config.scraperCron}", sources: ${config.enabledSources.join(",")}, modes: ${config.enabledModes.join(",")})`
  );
  if (config.runOnStartup) {
    triggerCycle();
  }
});
