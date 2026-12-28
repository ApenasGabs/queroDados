import { loadConfig } from "./config.js";
import { logger } from "./lib/logger.js";
import { runScrapeCycle } from "./runner.js";

const args = process.argv.slice(2);
const readFlag = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
};

const sourceArg = readFlag("--source");
const modeArg = readFlag("--mode");
const maxPagesArg = readFlag("--max-pages");
const dryRun = args.includes("--dry-run");

const config = loadConfig();

const parsedMaxPages = maxPagesArg ? Number.parseInt(maxPagesArg, 10) : undefined;
const options = {
  sources: sourceArg
    ? sourceArg.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
    : undefined,
  modes: modeArg
    ? modeArg.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
    : undefined,
  maxPages:
    parsedMaxPages && Number.isFinite(parsedMaxPages) && parsedMaxPages > 0
      ? Math.min(20, parsedMaxPages)
      : undefined,
  dryRun,
};

runScrapeCycle(config, options)
  .then((summary) => {
    logger.info(JSON.stringify(summary, null, 2));
  })
  .catch((err) => {
    logger.error(`[cli] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
