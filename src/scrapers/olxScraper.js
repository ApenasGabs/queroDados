import { safeClose, sleep } from "../lib/browserClient.js";
import { logger } from "../lib/logger.js";
import {
  cleanPortalUrl,
  detectPropertyType,
  isBlockedPage,
  isCommercialListing,
  isWithinPriceRange,
  parseAreaFloat,
  parseBrlNumber,
  parseFirstInt,
  parseRelativePtDate,
} from "../lib/parsers.js";

export function buildOlxUrl({ mode, minPrice, maxPrice, page = 1 }) {
  const path =
    mode === "rent"
      ? "https://www.olx.com.br/imoveis/aluguel/estado-sp/campinas"
      : "https://www.olx.com.br/imoveis/venda/casas/estado-sp/campinas";
  const url = new URL(path);
  if (minPrice) url.searchParams.set("ps", String(minPrice));
  if (maxPrice) url.searchParams.set("pe", String(maxPrice));
  url.searchParams.set("sf", "1");
  if (page > 1) url.searchParams.set("o", String(page));
  return url.toString();
}

export function normalizeOlxRawCard(
  raw,
  { mode = "sale", minPrice, maxPrice, now = new Date() }
) {
  const canonicalUrl = cleanPortalUrl(raw.href);
  if (!canonicalUrl) return null;

  if (mode === "rent") {
    if (isCommercialListing({ title: raw.title, url: canonicalUrl })) {
      return null;
    }
    const titleLow = (raw.title || "").toLowerCase();
    if (/\b[àa]\s*venda\b/.test(titleLow) && !/alug/.test(titleLow)) {
      return null;
    }
  }

  const price = parseBrlNumber(raw.priceText);
  if (!isWithinPriceRange(price, minPrice, maxPrice)) return null;

  let areaM2 = null;
  let rooms = null;
  let bathrooms = null;
  let parkingSpaces = null;
  let iptu = null;

  for (const label of raw.ariaLabels || []) {
    const low = label.toLowerCase();
    if (low.includes("m²") || low.includes("metro")) {
      areaM2 = areaM2 ?? parseAreaFloat(label);
    } else if (low.includes("quarto")) {
      rooms = rooms ?? parseFirstInt(label);
    } else if (low.includes("banheiro")) {
      bathrooms = bathrooms ?? parseFirstInt(label);
    } else if (low.includes("vaga")) {
      parkingSpaces = parkingSpaces ?? parseFirstInt(label);
    }
  }

  const iptuMatch = (raw.cardText || "").match(/iptu\s*r\$\s*([\d.,]+)/i);
  if (iptuMatch) iptu = parseBrlNumber(iptuMatch[1]);

  let condoFee = null;
  const condoMatch = (raw.cardText || "").match(
    /cond(?:om[íi]nio|\.?)\s*r\$\s*([\d.,]+)/i
  );
  if (condoMatch) condoFee = parseBrlNumber(condoMatch[1]);

  const location = (raw.locationText || "").trim();
  const neighborhoodMatch = location.match(/^campinas\s*,\s*(.+)$/i);
  const neighborhood = neighborhoodMatch ? neighborhoodMatch[1].trim() : null;

  const images = (raw.images || []).filter(
    (src) => src && /^https?:\/\//i.test(src) && !/notfound|no-photo/i.test(src)
  );

  return {
    canonicalUrl,
    originalUrl: raw.href,
    propertyType: detectPropertyType({ title: raw.title, url: canonicalUrl }),
    title: raw.title || null,
    addressRaw: location || raw.title || "Campinas, SP",
    neighborhood,
    city: "Campinas",
    state: "SP",
    price,
    condoFee,
    iptu,
    areaM2,
    rooms,
    bathrooms,
    parkingSpaces,
    images,
    publishedAt: parseRelativePtDate(raw.dateText, now),
    scrapedAt: now.toISOString(),
  };
}

export async function scrapeOlx({
  context,
  mode,
  minPrice,
  maxPrice,
  maxPages = 4,
  pageDelayMs = 3500,
}) {
  const items = [];
  const seen = new Set();
  let pagesScraped = 0;
  let status = "success";
  let errorMessage = null;
  let reachedNaturalEnd = false;

  for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
    const targetUrl = buildOlxUrl({ mode, minPrice, maxPrice, page: pageNum });
    const page = await context.newPage();
    try {
      const resp = await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: 25000,
      });
      await page.waitForTimeout(2500);

      const pageData = await page.evaluate(() => {
        const title = document.title;
        const bodyText = (document.body?.innerText || "").slice(0, 800);
        const sections = Array.from(
          document.querySelectorAll('section.olx-adcard, section[class*="olx-adcard"]')
        );
        const cards = sections.map((sec) => {
          const linkEl = sec.querySelector('a[href*=".olx.com.br/"]');
          const titleEl = sec.querySelector(".olx-adcard__title, h2");
          const priceEl = sec.querySelector(".olx-adcard__price, h3");
          const locEl = sec.querySelector(".olx-adcard__location");
          const dateEl = sec.querySelector(".olx-adcard__date");
          const ariaLabels = Array.from(sec.querySelectorAll("[aria-label]"))
            .map((el) => el.getAttribute("aria-label"))
            .filter(Boolean);
          const images = Array.from(sec.querySelectorAll("img"))
            .map((img) => img.src || img.getAttribute("data-src"))
            .filter(Boolean);

          return {
            href: linkEl?.href || "",
            title: titleEl?.textContent?.trim() || "",
            priceText: priceEl?.textContent?.trim() || "",
            locationText: locEl?.textContent?.trim() || "",
            dateText: dateEl?.textContent?.trim() || "",
            cardText: (sec.innerText || "").replace(/\s+/g, " ").trim(),
            ariaLabels,
            images,
          };
        });
        return { title, bodyText, cards };
      });

      if (isBlockedPage(pageData.title, pageData.bodyText, resp?.status() ?? 200)) {
        status = pagesScraped > 0 ? "partial" : "blocked";
        errorMessage = `OLX blocked on page ${pageNum} (HTTP ${resp?.status()})`;
        break;
      }

      if (pageData.cards.length === 0) {
        if (pageNum === 1) {
          status = "failed";
          errorMessage = "OLX returned 0 cards on page 1";
        } else {
          reachedNaturalEnd = true;
        }
        break;
      }

      pagesScraped++;
      let addedOnPage = 0;
      for (const raw of pageData.cards) {
        const normalized = normalizeOlxRawCard(raw, { mode, minPrice, maxPrice });
        if (!normalized || seen.has(normalized.canonicalUrl)) continue;
        seen.add(normalized.canonicalUrl);
        items.push(normalized);
        addedOnPage++;
      }

      logger.info(
        `[olx/${mode}] page ${pageNum}: ${pageData.cards.length} cards, ${addedOnPage} kept`
      );
      if (addedOnPage === 0 && pageNum > 1) {
        reachedNaturalEnd = true;
        break;
      }
    } catch (err) {
      status = pagesScraped > 0 ? "partial" : "failed";
      errorMessage = `OLX page ${pageNum}: ${err.message}`;
      break;
    } finally {
      await safeClose(page, `olx/${mode} page ${pageNum}`);
    }

    if (pageNum < maxPages) {
      await sleep(pageDelayMs);
    }
  }

  return {
    source: "olx",
    transactionType: mode,
    status,
    pagesScraped,
    isFullScan: status === "success" && reachedNaturalEnd,
    items,
    errorMessage,
  };
}
