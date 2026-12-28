import { chromium } from "playwright-core";

export async function withBrowserContext(browserlessWsUrl, fn) {
  const browser = await chromium.connectOverCDP(browserlessWsUrl, {
    timeout: 25000,
  });
  const context = await browser.newContext({
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1366, height: 900 },
  });

  try {
    return await fn(context);
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

export async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
