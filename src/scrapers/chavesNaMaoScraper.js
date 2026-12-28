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

const UNSET_ADDRESS_RE =
  /^(?:n[ãa]o dispon[íi]vel|localiza[çc][ãa]o aproximada|n[ãa]o informado|n\/a|-)$/i;
const PLACEHOLDER_IMG_RE = /notfound|no-photo|placeholder|sem-foto/i;

/**
 * Build the canonical Chaves na Mão search URL for Campinas/SP sorted by newest (or:6).
 */
export function buildChavesNaMaoUrl({ mode, minPrice, maxPrice, page = 1 }) {
  const txSlug = mode === "rent" ? "imoveis-para-alugar" : "casas-a-venda";
  const filtroParts = [];
  if (minPrice) filtroParts.push(`pmin:${minPrice}`);
  if (maxPrice) filtroParts.push(`pmax:${maxPrice}`);
  filtroParts.push("or:6");

  const query = [`filtro=${filtroParts.join(",")}`];
  if (page > 1) query.push(`pg=${page}`);

  return `https://www.chavesnamao.com.br/${txSlug}/sp-campinas/?${query.join("&")}`;
}

function cleanStreet(raw) {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/,?\s*\*+$/g, "")
    .replace(/[\s,]+$/, "")
    .trim();
  if (!cleaned || UNSET_ADDRESS_RE.test(cleaned)) return null;
  return cleaned;
}

function parseCityState(regionRaw) {
  if (!regionRaw || typeof regionRaw !== "string") {
    return { city: "Campinas", state: "SP" };
  }
  const match = regionRaw
    .trim()
    .match(/(?:^|,\s*)([^,/-]+?)\s*[,/-]\s*([A-Z]{2})$/i);
  if (!match) {
    return { city: "Campinas", state: "SP" };
  }
  return {
    city: match[1].trim() || "Campinas",
    state: match[2].toUpperCase(),
  };
}

function extractNeighborhoodFromLocation(locationText) {
  if (!locationText || typeof locationText !== "string") return null;
  const match = locationText.trim().match(/^(.+?),\s*campinas/i);
  return match ? match[1].trim() || null : null;
}

function getImageDedupKey(url) {
  const idx = url.indexOf("/imoveis/");
  return idx >= 0 ? url.slice(idx) : url;
}

function mergeImages(domImages, ldImage) {
  const raw = [];
  if (Array.isArray(domImages)) raw.push(...domImages);
  if (Array.isArray(ldImage)) {
    raw.push(...ldImage);
  } else if (typeof ldImage === "string") {
    raw.push(ldImage);
  }

  const seen = new Set();
  const images = [];
  for (const src of raw) {
    if (typeof src !== "string") continue;
    const trimmed = src.trim();
    if (!/^https?:\/\//i.test(trimmed)) continue;
    if (PLACEHOLDER_IMG_RE.test(trimmed)) continue;
    const dedupKey = getImageDedupKey(trimmed);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    images.push(trimmed);
  }
  return images;
}

function parsePublishedAt(offer, itemOffered, extra, now) {
  const rawIso =
    offer?.datePosted ||
    offer?.datePublished ||
    itemOffered?.datePosted ||
    itemOffered?.datePublished ||
    null;
  if (rawIso) {
    const parsed = new Date(rawIso);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  if (extra?.dateText) {
    return parseRelativePtDate(extra.dateText, now);
  }
  return null;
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

function buildItem({
  canonicalUrl,
  originalUrl,
  additionalType,
  title,
  street,
  neighborhood,
  city,
  state,
  price,
  condoFee,
  iptu,
  areaM2,
  rooms,
  bathrooms,
  parkingSpaces,
  images,
  publishedAt,
  now,
}) {
  return {
    canonicalUrl,
    originalUrl,
    propertyType: detectPropertyType({
      title: title || "",
      url: canonicalUrl,
      additionalType: additionalType || "",
    }),
    title: title || null,
    addressRaw: [street, neighborhood, `${city}, ${state}`]
      .filter(Boolean)
      .join(", "),
    street: street || null,
    neighborhood: neighborhood || null,
    city,
    state,
    price,
    condoFee,
    iptu,
    areaM2,
    rooms,
    bathrooms,
    parkingSpaces,
    images,
    publishedAt,
    scrapedAt: now.toISOString(),
  };
}

/**
 * Normalize Chaves na Mão JSON-LD offers enriched with DOM card attributes.
 * Falls back to DOM cards directly when JSON-LD has no offers.
 */
export function parseChavesNaMaoListings(
  { ldBlocks = [], domCards = [] },
  { mode = "sale", minPrice, maxPrice, now = new Date() }
) {
  const domByCleanUrl = new Map();
  for (const card of domCards) {
    const cleanUrl = cleanPortalUrl(card?.href);
    if (!cleanUrl || !cleanUrl.includes("/imovel/")) continue;
    if (!domByCleanUrl.has(cleanUrl)) {
      domByCleanUrl.set(cleanUrl, card);
    }
  }

  const flatBlocks = flattenJsonLdBlocks(ldBlocks);
  const listingBlock = flatBlocks.find(
    (b) =>
      b["@type"] === "RealEstateListing" &&
      Array.isArray(b.offers?.itemListElement)
  );
  const itemListBlock = flatBlocks.find(
    (b) => b["@type"] === "ItemList" && Array.isArray(b.itemListElement)
  );
  const offers =
    listingBlock?.offers?.itemListElement || itemListBlock?.itemListElement || [];

  const results = [];
  const seen = new Set();

  for (const entry of offers) {
    const offer = entry?.item && typeof entry.item === "object" ? entry.item : entry;
    if (!offer || typeof offer !== "object") continue;

    const itemOffered =
      offer.itemOffered && typeof offer.itemOffered === "object"
        ? offer.itemOffered
        : {};
    const rawUrl = offer.url || itemOffered["@id"] || itemOffered.url;
    const canonicalUrl = cleanPortalUrl(rawUrl);
    if (!canonicalUrl || !canonicalUrl.includes("/imovel/")) continue;
    if (seen.has(canonicalUrl)) continue;

    const extra = domByCleanUrl.get(canonicalUrl) || {};
    const title = (offer.name || extra.title || "").trim() || null;
    if (
      mode === "rent" &&
      isCommercialListing({
        title: title || "",
        url: canonicalUrl,
        additionalType: itemOffered["@type"] || "",
      })
    ) {
      continue;
    }
    const price = parseBrlNumber(
      offer.price ?? offer.offers?.price ?? extra.priceText
    );
    if (!isWithinPriceRange(price, minPrice, maxPrice)) continue;

    const street =
      cleanStreet(itemOffered.address?.streetAddress) ||
      cleanStreet(extra.streetText);
    const neighborhood =
      cleanStreet(itemOffered.address?.addressLocality) ||
      extractNeighborhoodFromLocation(extra.locationText);
    const { city, state } = parseCityState(itemOffered.address?.addressRegion);

    const areaM2 =
      parseAreaFloat(
        itemOffered.floorSize?.value ?? itemOffered.floorSize?.unitText
      ) ?? parseAreaFloat(extra.areaText);
    const rooms =
      parseFirstInt(itemOffered.numberOfRooms ?? itemOffered.numberOfBedrooms) ??
      parseFirstInt(extra.roomsText);
    const bathrooms =
      parseFirstInt(itemOffered.numberOfBathroomsTotal) ??
      parseFirstInt(extra.bathroomsText);
    const parkingSpaces = parseFirstInt(extra.parkingText);

    seen.add(canonicalUrl);
    results.push(
      buildItem({
        canonicalUrl,
        originalUrl: rawUrl || canonicalUrl,
        additionalType: itemOffered["@type"] || "",
        title,
        street,
        neighborhood,
        city,
        state,
        price,
        condoFee: parseBrlNumber(extra.condoText),
        iptu: parseBrlNumber(extra.iptuText),
        areaM2,
        rooms,
        bathrooms,
        parkingSpaces,
        images: mergeImages(extra.images, itemOffered.image),
        publishedAt: parsePublishedAt(offer, itemOffered, extra, now),
        now,
      })
    );
  }

  if (results.length === 0 && domByCleanUrl.size > 0) {
    for (const [canonicalUrl, card] of domByCleanUrl.entries()) {
      if (
        mode === "rent" &&
        isCommercialListing({ title: card.title || "", url: canonicalUrl })
      ) {
        continue;
      }
      const price = parseBrlNumber(card.priceText);
      if (!isWithinPriceRange(price, minPrice, maxPrice)) continue;
      const { city, state } = parseCityState(card.locationText);

      results.push(
        buildItem({
          canonicalUrl,
          originalUrl: card.href || canonicalUrl,
          title: (card.title || "").trim() || null,
          street: cleanStreet(card.streetText),
          neighborhood: extractNeighborhoodFromLocation(card.locationText),
          city,
          state,
          price,
          condoFee: parseBrlNumber(card.condoText),
          iptu: parseBrlNumber(card.iptuText),
          areaM2: parseAreaFloat(card.areaText),
          rooms: parseFirstInt(card.roomsText),
          bathrooms: parseFirstInt(card.bathroomsText),
          parkingSpaces: parseFirstInt(card.parkingText),
          images: mergeImages(card.images, null),
          publishedAt: card.dateText
            ? parseRelativePtDate(card.dateText, now)
            : null,
          now,
        })
      );
    }
  }

  return results;
}

export async function scrapeChavesNaMao({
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
    const targetUrl = buildChavesNaMaoUrl({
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
      await page.waitForTimeout(2500);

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

        const cardNodes = Array.from(
          document.querySelectorAll('div[data-template="list"]')
        );
        const domCards = cardNodes.map((card) => {
          const linkEl = card.querySelector('a[href*="/imovel/"]');
          const titleEl = card.querySelector("h2");
          const streetEl = card.querySelector(
            'address [class*="addressStreet"]'
          );
          const locationEl = card.querySelector(
            'address [class*="addressCity"]'
          );
          const priceEl = card.querySelector('[aria-label="Preço"] b');
          const condoEl = card.querySelector(
            '[aria-label="Condomínio"], [aria-label*="Condom"]'
          );
          const iptuEl = card.querySelector('[aria-label="IPTU"]');

          let areaText = null;
          let roomsText = null;
          let bathroomsText = null;
          let parkingText = null;

          const featureNodes = card.querySelectorAll(
            '[aria-label="Características do imóvel"] [aria-label]'
          );
          const featureEls =
            featureNodes.length > 0
              ? featureNodes
              : card.querySelectorAll("[aria-label]");
          for (const el of featureEls) {
            const label = (el.getAttribute("aria-label") || "").toLowerCase();
            if (!label) continue;
            if (!areaText && (label.includes("m²") || label.includes("área"))) {
              areaText = label;
            } else if (
              !roomsText &&
              (label.includes("quarto") || label.includes("dormit"))
            ) {
              roomsText = label;
            } else if (!bathroomsText && label.includes("banheiro")) {
              bathroomsText = label;
            } else if (!parkingText && label.includes("vaga")) {
              parkingText = label;
            }
          }

          const images = Array.from(card.querySelectorAll("img"))
            .map((img) => img.src || img.getAttribute("data-src"))
            .filter(Boolean);

          return {
            href: linkEl?.href || "",
            title:
              titleEl?.textContent?.trim() ||
              linkEl?.getAttribute("title")?.trim() ||
              "",
            streetText: streetEl?.textContent?.trim() || "",
            locationText: locationEl?.textContent?.trim() || "",
            priceText: priceEl?.textContent?.trim() || "",
            condoText: condoEl?.textContent?.trim() || "",
            iptuText: iptuEl?.textContent?.trim() || "",
            areaText,
            roomsText,
            bathroomsText,
            parkingText,
            images,
          };
        });

        return { title, bodyText, ldBlocks, domCards };
      });

      if (
        isBlockedPage(pageData.title, pageData.bodyText, resp?.status() ?? 200)
      ) {
        status = pagesScraped > 0 ? "partial" : "blocked";
        errorMessage = `Chaves na Mão blocked on page ${pageNum} (HTTP ${resp?.status()})`;
        break;
      }

      const parsed = parseChavesNaMaoListings(pageData, {
        mode,
        minPrice,
        maxPrice,
      });

      if (parsed.length === 0) {
        if (pageNum === 1) {
          status = "failed";
          errorMessage = "Chaves na Mão returned 0 listings on page 1";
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
        `[chavesnamao/${mode}] page ${pageNum}: ${parsed.length} listings, ${addedOnPage} kept`
      );
      if (addedOnPage === 0 && pageNum > 1) {
        reachedNaturalEnd = true;
        break;
      }
    } catch (err) {
      status = pagesScraped > 0 ? "partial" : "failed";
      errorMessage = `Chaves na Mão page ${pageNum}: ${
        err instanceof Error ? err.message : String(err)
      }`;
      break;
    } finally {
      await safeClose(page, `chavesnamao/${mode} page ${pageNum}`);
    }

    if (pageNum < maxPages) {
      await sleep(pageDelayMs);
    }
  }

  return {
    source: "chavesnamao",
    transactionType: mode,
    status,
    pagesScraped,
    isFullScan: status === "success" && reachedNaturalEnd,
    items,
    errorMessage,
  };
}
