import {
  cleanPortalUrl,
  isBlockedPage,
  isWithinPriceRange,
  parseBrlNumber,
  parseFirstInt,
} from "../lib/parsers.js";
import { sleep } from "../lib/browserClient.js";

export function buildGrupoZapUrl({ source, mode, minPrice, maxPrice, page = 1 }) {
  const tx = mode === "rent" ? "aluguel" : "venda";
  if (source === "vivareal") {
    const url = new URL(
      `https://www.vivareal.com.br/${tx}/sp/campinas/casa_residencial/`
    );
    url.searchParams.set("transacao", tx);
    if (minPrice) url.searchParams.set("precoMinimo", String(minPrice));
    if (maxPrice) url.searchParams.set("precoMaximo", String(maxPrice));
    url.searchParams.set("ordem", "Mais recentes");
    url.searchParams.set("pagina", String(page));
    return url.toString();
  }

  // Default: ZAP Imóveis
  const url = new URL(
    `https://www.zapimoveis.com.br/${tx}/casas/sp+campinas/`
  );
  url.searchParams.set("transacao", tx);
  url.searchParams.set("tipos", "casa_residencial");
  if (minPrice) url.searchParams.set("precoMinimo", String(minPrice));
  if (maxPrice) url.searchParams.set("precoMaximo", String(maxPrice));
  url.searchParams.set("ordem", "Mais recentes");
  url.searchParams.set("pagina", String(page));
  return url.toString();
}

export function extractNeighborhoodFromTitle(title) {
  if (!title) return null;
  const m = title.match(/\bem\s+([^,•|]+?)(?:,\s*campinas|$)/i);
  return m ? m[1].trim() : null;
}

export function parseGrupoZapJsonLd(
  ldBlocks,
  domExtrasByUrl = {},
  { minPrice, maxPrice, now = new Date() }
) {
  const itemList = ldBlocks.find((b) => b && b["@type"] === "ItemList");
  const elements = itemList?.itemListElement;
  if (!Array.isArray(elements)) return [];

  const results = [];
  for (const el of elements) {
    const item = el?.item;
    if (!item || typeof item !== "object") continue;

    const canonicalUrl = cleanPortalUrl(item.url || item.offers?.url);
    if (!canonicalUrl) continue;

    const price = parseBrlNumber(
      item.offers?.price ??
        item.offers?.potentialAction?.priceSpecification?.price
    );
    if (!isWithinPriceRange(price, minPrice, maxPrice)) continue;

    const extra = domExtrasByUrl[canonicalUrl] || {};
    const title = item.name || item.keywords || null;
    const neighborhood =
      extra.neighborhood || extractNeighborhoodFromTitle(title) || null;
    const street = item.address?.streetAddress || null;

    const areaM2 =
      parseFirstInt(item.floorSize?.value) ?? parseFirstInt(extra.areaText);
    const rooms = parseFirstInt(item.numberOfRooms ?? item.numberOfBedrooms);
    const bathrooms = parseFirstInt(item.numberOfBathroomsTotal);
    const parkingSpaces = parseFirstInt(extra.parkingText);

    const images = Array.isArray(item.image)
      ? item.image.filter((u) => typeof u === "string" && /^https?:\/\//i.test(u))
      : typeof item.image === "string"
        ? [item.image]
        : [];

    results.push({
      canonicalUrl,
      originalUrl: item.url || canonicalUrl,
      title,
      addressRaw: [street, neighborhood, "Campinas, SP"]
        .filter(Boolean)
        .join(", "),
      street,
      neighborhood,
      city: item.address?.addressLocality || "Campinas",
      state: item.address?.addressRegion || "SP",
      price,
      condoFee: parseBrlNumber(extra.condoText),
      iptu: parseBrlNumber(extra.iptuText),
      areaM2,
      rooms,
      bathrooms,
      parkingSpaces,
      images,
      scrapedAt: now.toISOString(),
    });
  }

  return results;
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

  for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
    const targetUrl = buildGrupoZapUrl({
      source,
      mode,
      minPrice,
      maxPrice,
      page: pageNum,
    });
    const page = await context.newPage();
    try {
      const resp = await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: 25000,
      });
      await page.waitForTimeout(3000);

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
        const anchors = Array.from(document.querySelectorAll('a[href*="/imovel/"]'));
        for (const a of anchors) {
          const card = a.closest("li, article") || a;
          const text = (card.innerText || "").replace(/\s+/g, " ");
          const rawUrl = a.href.split("?")[0].replace(/\/+$/, "");
          const condoMatch = text.match(/Cond\.?\s*R\$\s*([\d.,]+)/i);
          const iptuMatch = text.match(/IPTU\s*R\$\s*([\d.,]+)/i);
          const parkingMatch = text.match(/vagas?(?:\s+de\s+garagem)?\s*(\d+)|(\d+)\s*vagas?/i);
          const areaMatch = text.match(/(\d+(?:[.,]\d+)?)\s*m²/i);
          domExtras[rawUrl] = {
            condoText: condoMatch ? condoMatch[1] : null,
            iptuText: iptuMatch ? iptuMatch[1] : null,
            parkingText: parkingMatch ? parkingMatch[1] || parkingMatch[2] : null,
            areaText: areaMatch ? areaMatch[1] : null,
          };
        }

        return { title, bodyText, ldBlocks, domExtras };
      });

      if (isBlockedPage(pageData.title, pageData.bodyText, resp?.status() ?? 200)) {
        status = pagesScraped > 0 ? "partial" : "blocked";
        errorMessage = `${source} blocked on page ${pageNum} (HTTP ${resp?.status()})`;
        break;
      }

      const parsed = parseGrupoZapJsonLd(pageData.ldBlocks, pageData.domExtras, {
        minPrice,
        maxPrice,
      });

      if (parsed.length === 0) {
        if (pageNum === 1) {
          status = "failed";
          errorMessage = `${source} returned 0 JSON-LD listings on page 1`;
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

      console.log(
        `[${source}/${mode}] page ${pageNum}: ${parsed.length} listings, ${addedOnPage} kept`
      );
      if (addedOnPage === 0 && pageNum > 1) break;
    } catch (err) {
      status = pagesScraped > 0 ? "partial" : "failed";
      errorMessage = `${source} page ${pageNum}: ${err.message}`;
      break;
    } finally {
      await page.close().catch(() => {});
    }

    if (pageNum < maxPages) {
      await sleep(pageDelayMs);
    }
  }

  return {
    source,
    transactionType: mode,
    status,
    pagesScraped,
    items,
    errorMessage,
  };
}
