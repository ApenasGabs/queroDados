import { chromium } from "playwright-core";
import { logger } from "./logger.js";

export async function safeClose(resource, label) {
  if (!resource) return;
  try {
    await resource.close();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/target.*closed|already closed|browser has been closed/i.test(msg)) {
      logger.warn(`[browserClient] Failed to close ${label}: ${msg}`);
    }
  }
}

export async function withBrowserContext(browserlessWsUrl, fn) {
  if (!browserlessWsUrl) {
    throw new Error("BROWSERLESS_WS_URL is required");
  }
  const browser = await chromium.connectOverCDP(browserlessWsUrl, {
    timeout: 25000,
  });
  let context = null;
  try {
    context = await browser.newContext({
      locale: "pt-BR",
      timezoneId: "America/Sao_Paulo",
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      viewport: { width: 1366, height: 900 },
    });
    return await fn(context);
  } finally {
    await safeClose(context, "context");
    await safeClose(browser, "browser");
  }
}

export async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
