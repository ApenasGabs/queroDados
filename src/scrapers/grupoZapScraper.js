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
} from "../lib/parsers.js";

const PORTAL_ORIGINS = {
  zap: "https://www.zapimoveis.com.br",
  vivareal: "https://www.vivareal.com.br",
};

export function buildGrupoZapUrl({ source, mode, minPrice, maxPrice, page = 1 }) {
  const tx = mode === "rent" ? "aluguel" : "venda";
  if (source === "vivareal") {
    const path =
      mode === "rent"
        ? `https://www.vivareal.com.br/${tx}/sp/campinas/`
        : `https://www.vivareal.com.br/${tx}/sp/campinas/casa_residencial/`;
    const url = new URL(path);
    url.searchParams.set("transacao", tx);
    if (minPrice) url.searchParams.set("precoMinimo", String(minPrice));
    if (maxPrice) url.searchParams.set("precoMaximo", String(maxPrice));
    url.searchParams.set("ordem", "MOST_RECENT");
    url.searchParams.set("pagina", String(page));
    return url.toString();
  }

  const path =
    mode === "rent"
      ? `https://www.zapimoveis.com.br/${tx}/imoveis/sp+campinas/`
      : `https://www.zapimoveis.com.br/${tx}/casas/sp+campinas/`;
  const url = new URL(path);
  url.searchParams.set("transacao", tx);
  if (mode !== "rent") {
    url.searchParams.set("tipos", "casa_residencial");
  }
  if (minPrice) url.searchParams.set("precoMinimo", String(minPrice));
  if (maxPrice) url.searchParams.set("precoMaximo", String(maxPrice));
  url.searchParams.set("ordem", "MOST_RECENT");
  url.searchParams.set("pagina", String(page));
  return url.toString();
}

export function extractNeighborhoodFromTitle(title) {
  if (!title) return null;
  const m = title.match(/\bem\s+([^,•|]+?)(?:,\s*campinas|$)/i);
  return m ? m[1].trim() : null;
}

function flattenJsonLdBlocks(ldBlocks) {
  const flat = [];
  for (const block of ldBlocks || []) {
    if (Array.isArray(block)) {
      flat.push(...flattenJsonLdBlocks(block));
    } else if (block && typeof block === "object") {
      flat.push(block);
      if (Array.isArray(block["@graph"])) {
        flat.push(...flattenJsonLdBlocks(block["@graph"]));
      }
    }
  }
  return flat;
}

function normalizeExtrasMap(rawMap) {
  const normalized = {};
  for (const [rawKey, value] of Object.entries(rawMap || {})) {
    const cleanKey = cleanPortalUrl(rawKey);
    if (cleanKey && value && typeof value === "object") {
      normalized[cleanKey] = value;
    }
  }
  return normalized;
}

function parseIsoDateOrNull(rawDate) {
  if (!rawDate) return null;
  const parsed = new Date(rawDate);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * Extract structured enrichment fields keyed by canonical URL from Grupo ZAP
 * `glue-api` `/v4/listings` responses triggered during SPA pagination.
 */
export function extractGrupoZapApiExtras(apiPayload, source = "zap") {
  const rawListings =
    apiPayload?.search?.result?.listings ?? apiPayload?.listings;
  if (!Array.isArray(rawListings)) return {};

  const origin = PORTAL_ORIGINS[source] || PORTAL_ORIGINS.zap;
  const extrasByUrl = {};

  for (const entry of rawListings) {
    const listing = entry?.listing;
    const href = entry?.link?.href;
    if (!listing || !href) continue;

    let fullUrl;
    try {
      fullUrl = new URL(href, origin).toString();
    } catch {
      continue;
    }
    const canonicalUrl = cleanPortalUrl(fullUrl);
    if (!canonicalUrl) continue;

    const pricing = Array.isArray(listing.pricingInfos)
      ? listing.pricingInfos.find((p) => p?.price != null) ||
        listing.pricingInfos[0]
      : null;

    extrasByUrl[canonicalUrl] = {
      publishedAt: parseIsoDateOrNull(listing.createdAt || listing.updatedAt),
      condoText: pricing?.monthlyCondoFee ?? null,
      iptuText: pricing?.yearlyIptu ?? null,
      parkingText: Array.isArray(listing.parkingSpaces)
        ? listing.parkingSpaces[0]
        : null,
      areaText: Array.isArray(listing.usableAreas)
        ? listing.usableAreas[0]
        : null,
      neighborhood:
        listing.address?.neighborhood || entry?.link?.data?.neighborhood || null,
      street: listing.address?.street || entry?.link?.data?.street || null,
    };
  }

  return extrasByUrl;
}

export function parseGrupoZapJsonLd(
  ldBlocks,
  domExtrasByRawUrl = {},
  { mode = "sale", minPrice, maxPrice, now = new Date(), apiExtrasByUrl = {} }
) {
  const flatBlocks = flattenJsonLdBlocks(ldBlocks);
  const itemList = flatBlocks.find((b) => b["@type"] === "ItemList");
  const elements = itemList?.itemListElement;
  if (!Array.isArray(elements)) return [];

  const normalizedExtras = normalizeExtrasMap(domExtrasByRawUrl);
  const normalizedApiExtras = normalizeExtrasMap(apiExtrasByUrl);

  const results = [];
  for (const el of elements) {
    const item = el?.item;
    if (!item || typeof item !== "object") continue;

    const canonicalUrl = cleanPortalUrl(item.url || item.offers?.url);
    if (!canonicalUrl) continue;

    const title = item.name || item.keywords || null;
    if (
      mode === "rent" &&
      isCommercialListing({
        title: title || "",
        url: canonicalUrl,
        additionalType: item.additionalType || "",
      })
    ) {
      continue;
    }

    const price = parseBrlNumber(
      item.offers?.price ??
        item.offers?.potentialAction?.priceSpecification?.price
    );
    if (!isWithinPriceRange(price, minPrice, maxPrice)) continue;

    const extra = normalizedExtras[canonicalUrl] || {};
    const apiExtra = normalizedApiExtras[canonicalUrl] || {};
    const neighborhood =
      extra.neighborhood ||
      apiExtra.neighborhood ||
      extractNeighborhoodFromTitle(title) ||
      null;
    const street = item.address?.streetAddress || apiExtra.street || null;

    const areaM2 =
      parseAreaFloat(item.floorSize?.value) ??
      parseAreaFloat(extra.areaText) ??
      parseAreaFloat(apiExtra.areaText);
    const rooms = parseFirstInt(item.numberOfRooms ?? item.numberOfBedrooms);
    const bathrooms = parseFirstInt(item.numberOfBathroomsTotal);
    const parkingSpaces =
      parseFirstInt(extra.parkingText) ?? parseFirstInt(apiExtra.parkingText);

    const images = Array.isArray(item.image)
      ? item.image.filter((u) => typeof u === "string" && /^https?:\/\//i.test(u))
      : typeof item.image === "string"
        ? [item.image]
        : [];

    const publishedAt =
      parseIsoDateOrNull(item.datePosted || item.datePublished) ||
      parseIsoDateOrNull(apiExtra.publishedAt);

    results.push({
      canonicalUrl,
      originalUrl: item.url || canonicalUrl,
      propertyType: detectPropertyType({
        title: title || "",
        url: canonicalUrl,
        additionalType: item.additionalType || "",
      }),
      title,
      addressRaw: [street, neighborhood, "Campinas, SP"]
        .filter(Boolean)
        .join(", "),
      street,
      neighborhood,
      city: item.address?.addressLocality || "Campinas",
      state: item.address?.addressRegion || "SP",
      price,
      condoFee:
        parseBrlNumber(extra.condoText) ?? parseBrlNumber(apiExtra.condoText),
      iptu: parseBrlNumber(extra.iptuText) ?? parseBrlNumber(apiExtra.iptuText),
      areaM2,
      rooms,
      bathrooms,
      parkingSpaces,
      images,
      publishedAt,
      scrapedAt: now.toISOString(),
    });
  }

  return results;
}

async function dismissOverlays(page) {
  if (typeof page.locator !== "function") return;
  const closeSelector = [
    "#react-joyride-portal button:visible",
    '[role="dialog"]:visible button[aria-label*="Fechar" i]:visible',
    '[role="dialog"]:visible button[aria-label*="close" i]:visible',
    '[role="dialog"]:visible button:has-text("Rejeitar"):visible',
    '[role="dialog"]:visible button:has-text("Agora não"):visible',
    '[role="dialog"]:visible button:has-text("Fechar"):visible',
    '[role="dialog"]:visible button:has-text("Pular"):visible',
  ].join(", ");

  for (let i = 0; i < 3; i++) {
    const overlayBtn = page.locator(closeSelector).first();
    const count = await overlayBtn.count().catch((err) => {
      logger.warn(`[grupoZap] Overlay count failed: ${err.message}`);
      return 0;
    });
    if (!count) break;
    try {
      await overlayBtn.click({ timeout: 2000 });
      await page.waitForTimeout(250);
    } catch (err) {
      logger.warn(`[grupoZap] Overlay dismiss skipped: ${err.message}`);
      break;
    }
  }
}

async function advanceGrupoZapPage(page, targetPageNum, getLastApiStatus) {
  if (typeof page.locator !== "function") return false;
  const nextSelector = [
    `a[aria-label="página ${targetPageNum}"]:not([aria-disabled="true"])`,
    `a[aria-label="próxima página"]:not([aria-disabled="true"])`,
  ].join(", ");

  const nextLink = page.locator(nextSelector).first();
  const count = await nextLink.count().catch((err) => {
    logger.warn(`[grupoZap] Next link count failed: ${err.message}`);
    return 0;
  });
  if (!count) {
    return false;
  }

  try {
    await nextLink.scrollIntoViewIfNeeded({ timeout: 5000 });
  } catch (err) {
    logger.warn(`[grupoZap] Scroll to next page link skipped: ${err.message}`);
  }
  await dismissOverlays(page);

  await nextLink.click({ timeout: 5000 }).catch(async () => {
    await nextLink.evaluate((el) => el.click());
  });

  // Wait for Next.js SPA route transition / glue-api response and JSON-LD update.
  if (typeof page.waitForFunction === "function") {
    try {
      await page.waitForFunction(
        (expectedPage) =>
          window.location.search.includes(`pagina=${expectedPage}`),
        targetPageNum,
        { timeout: 10000 }
      );
    } catch (err) {
      logger.warn(
        `[grupoZap] URL transition check timed out for page ${targetPageNum}: ${err.message}`
      );
    }
  }
  await page.waitForTimeout(2500);

  // Give an in-flight glue-api response a short grace window if still settling.
  if (getLastApiStatus() === null) {
    await page.waitForTimeout(1000);
  }
  return true;
}

export async function scrapeGrupoZap({
  source,
  context,
  mode,
  minPrice,
  maxPrice,
  maxPages = 4,
  pageDelayMs = 4500,
}) {
  const items = [];
  const seen = new Set();
  let pagesScraped = 0;
  let status = "success";
  let errorMessage = null;
  let reachedNaturalEnd = false;

  const page = await context.newPage();
  let lastApiStatus = null;
  let latestApiExtras = {};
  let pendingApiParse = null;

  if (typeof page.on === "function") {
    page.on("response", (res) => {
      const u = res.url();
      if (!u.includes("glue-api") || !u.includes("/listings")) return;
      lastApiStatus = res.status();
      if (res.ok()) {
        pendingApiParse = res
          .json()
          .then((payload) => {
            latestApiExtras = {
              ...latestApiExtras,
              ...extractGrupoZapApiExtras(payload, source),
            };
          })
          .catch((err) => {
            logger.warn(
              `[${source}/${mode}] Failed to parse glue-api response JSON: ${err.message}`
            );
          });
      }
    });
  }

  try {
    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      let pageHttpStatus = 200;

      if (pageNum === 1) {
        const targetUrl = buildGrupoZapUrl({
          source,
          mode,
          minPrice,
          maxPrice,
          page: 1,
        });
        const resp = await page.goto(targetUrl, {
          waitUntil: "domcontentloaded",
          timeout: 25000,
        });
        pageHttpStatus = resp?.status() ?? 200;
        await page.waitForTimeout(3000);
      } else {
        lastApiStatus = null;
        pendingApiParse = null;
        const moved = await advanceGrupoZapPage(
          page,
          pageNum,
          () => lastApiStatus
        );
        if (!moved) {
          reachedNaturalEnd = true;
          break;
        }
        if (pendingApiParse) {
          await Promise.race([pendingApiParse, sleep(1500)]);
        }
        pageHttpStatus = lastApiStatus ?? 200;
      }

      const pageData = await page.evaluate(() => {
        const title = document.title;
        const bodyText = (document.body?.innerText || "").slice(0, 800);
        const ldBlocks = Array.from(
          document.querySelectorAll('script[type="application/ld+json"]')
        )
          .map((s) => {
            try {
              return JSON.parse(s.textContent || "");
            } catch {
              return null;
            }
          })
          .filter(Boolean);

        const domExtras = {};
        const anchors = Array.from(
          document.querySelectorAll('a[href*="/imovel/"]')
        );
        for (const a of anchors) {
          const card = a.closest("li, article") || a;
          const text = (card.innerText || "").replace(/\s+/g, " ");
          const condoMatch = text.match(/Cond\.?\s*R\$\s*([\d.,]+)/i);
          const iptuMatch = text.match(/IPTU\s*R\$\s*([\d.,]+)/i);
          const parkingMatch = text.match(
            /vagas?(?:\s+de\s+garagem)?\s*(\d+)|(\d+)\s*vagas?/i
          );
          const areaMatch = text.match(/(\d+(?:[.,]\d+)?)\s*m²/i);
          domExtras[a.href] = {
            condoText: condoMatch ? condoMatch[1] : null,
            iptuText: iptuMatch ? iptuMatch[1] : null,
            parkingText: parkingMatch ? parkingMatch[1] || parkingMatch[2] : null,
            areaText: areaMatch ? areaMatch[1] : null,
          };
        }

        return { title, bodyText, ldBlocks, domExtras };
      });

      if (isBlockedPage(pageData.title, pageData.bodyText, pageHttpStatus)) {
        status = pagesScraped > 0 ? "partial" : "blocked";
        errorMessage = `${source} blocked on page ${pageNum} (HTTP ${pageHttpStatus})`;
        break;
      }

      const parsed = parseGrupoZapJsonLd(pageData.ldBlocks, pageData.domExtras, {
        mode,
        minPrice,
        maxPrice,
        apiExtrasByUrl: latestApiExtras,
      });

      if (parsed.length === 0) {
        if (pageNum === 1) {
          status = "failed";
          errorMessage = `${source} returned 0 JSON-LD listings on page 1`;
        } else {
          reachedNaturalEnd = true;
        }
        break;
      }

      pagesScraped++;
      let addedOnPage = 0;
      for (const item of parsed) {
        if (seen.has(item.canonicalUrl)) continue;
        seen.add(item.canonicalUrl);
        items.push(item);
        addedOnPage++;
      }

      logger.info(
        `[${source}/${mode}] page ${pageNum}: ${parsed.length} listings, ${addedOnPage} kept`
      );
      if (addedOnPage === 0 && pageNum > 1) {
        reachedNaturalEnd = true;
        break;
      }

      if (pageNum < maxPages) {
        await sleep(pageDelayMs);
      }
    }
  } catch (err) {
    status = pagesScraped > 0 ? "partial" : "failed";
    errorMessage = `${source} page ${pagesScraped + 1}: ${err.message}`;
  } finally {
    await safeClose(page, `${source}/${mode}`);
  }

  return {
    source,
    transactionType: mode,
    status,
    pagesScraped,
    isFullScan: status === "success" && reachedNaturalEnd,
    items,
    errorMessage,
  };
}
