import { loadConfig } from "./config.js";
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

const options = {
  sources: sourceArg ? sourceArg.split(",") : undefined,
  modes: modeArg ? modeArg.split(",") : undefined,
  maxPages: maxPagesArg ? Number.parseInt(maxPagesArg, 10) : undefined,
  dryRun,
};

runScrapeCycle(config, options)
  .then((summary) => {
    console.log(JSON.stringify(summary, null, 2));
  })
  .catch((err) => {
    console.error("[cli] Fatal error:", err);
    process.exit(1);
  });
