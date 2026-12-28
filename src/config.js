export function loadConfig(env = process.env) {
  const parseList = (raw, fallback) =>
    (raw || fallback)
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

  const parseIntOr = (raw, fallback) => {
    const n = Number.parseInt(raw ?? "", 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };

  return {
    port: parseIntOr(env.PORT, 3014),
    querocasaApiUrl: (env.QUEROCASA_API_URL || "http://192.168.31.5:3013").replace(
      /\/+$/,
      ""
    ),
    ingestApiKey: env.INGEST_API_KEY || "",
    // Never hardcode Browserless tokens in source code; provide via .env / runtime env.
    browserlessWsUrl: env.BROWSERLESS_WS_URL || "",
    city: env.CITY || "Campinas",
    state: env.STATE || "SP",
    saleMinPrice: parseIntOr(env.SALE_MIN_PRICE, 150000),
    saleMaxPrice: parseIntOr(env.SALE_MAX_PRICE, 500000),
    rentMinPrice: parseIntOr(env.RENT_MIN_PRICE, 1000),
    rentMaxPrice: parseIntOr(env.RENT_MAX_PRICE, 4000),
    maxPagesPerMode: parseIntOr(env.MAX_PAGES_PER_MODE, 4),
    pageDelayMs: parseIntOr(env.PAGE_DELAY_MS, 3500),
    scraperCron: env.SCRAPER_CRON || "0 7,19 * * *",
    runOnStartup: env.RUN_ON_STARTUP === "true",
    enabledSources: parseList(
      env.ENABLED_SOURCES,
      "olx,zap,vivareal,chavesnamao"
    ),
    enabledModes: parseList(env.ENABLED_MODES, "sale,rent"),
    timezone: env.TZ || "America/Sao_Paulo",
  };
}
