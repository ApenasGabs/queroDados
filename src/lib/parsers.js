const MONTHS_PT = {
  jan: 0,
  fev: 1,
  mar: 2,
  abr: 3,
  mai: 4,
  jun: 5,
  jul: 6,
  ago: 7,
  set: 8,
  out: 9,
  nov: 10,
  dez: 11,
};

/**
 * Parse Brazilian relative dates like "Hoje, 11:33", "Ontem, 20:10",
 * "25 de dez, 14:20" into ISO-8601 strings (assuming America/Sao_Paulo -03:00).
 */
export function parseRelativePtDate(raw, now = new Date()) {
  if (!raw || typeof raw !== "string") return null;
  const text = raw.trim().toLowerCase();
  if (!text) return null;

  const spParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const year = Number(spParts.find((p) => p.type === "year")?.value);
  const month = Number(spParts.find((p) => p.type === "month")?.value) - 1;
  const day = Number(spParts.find((p) => p.type === "day")?.value);

  const timeMatch = text.match(/(\d{1,2}):(\d{2})/);
  const hour = timeMatch ? Number(timeMatch[1]) : 12;
  const minute = timeMatch ? Number(timeMatch[2]) : 0;

  const buildIso = (y, m, d, hh, mm) => {
    const pad = (n) => String(n).padStart(2, "0");
    const parsed = new Date(
      `${y}-${pad(m + 1)}-${pad(d)}T${pad(hh)}:${pad(mm)}:00-03:00`
    );
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  };

  if (text.startsWith("hoje")) {
    return buildIso(year, month, day, hour, minute);
  }
  if (text.startsWith("ontem")) {
    const prev = new Date(Date.UTC(year, month, day - 1));
    return buildIso(
      prev.getUTCFullYear(),
      prev.getUTCMonth(),
      prev.getUTCDate(),
      hour,
      minute
    );
  }

  const dayMonthMatch = text.match(/(\d{1,2})\s+de\s+([a-z]{3})/);
  if (dayMonthMatch) {
    const d = Number(dayMonthMatch[1]);
    const m = MONTHS_PT[dayMonthMatch[2]];
    if (m !== undefined) {
      let y = year;
      if (m > month || (m === month && d > day)) {
        y -= 1;
      }
      return buildIso(y, m, d, hour, minute);
    }
  }

  return null;
}

function parseLocaleDecimal(raw) {
  let cleaned = String(raw || "").trim();
  if (!cleaned) return null;
  if (cleaned.includes(",") && cleaned.includes(".")) {
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (cleaned.includes(",")) {
    cleaned = cleaned.replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, "");
  }
  const n = Number.parseFloat(cleaned.replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseBrlNumber(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.replace(/R\$/gi, "").replace(/\s+/g, "").trim();
  return parseLocaleDecimal(cleaned);
}

export function parseAreaFloat(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 && raw < 50000
      ? Number(raw.toFixed(2))
      : null;
  }
  if (raw === null || raw === undefined) return null;
  const match = String(raw).match(/(\d+(?:[.,]\d+)*)/);
  if (!match) return null;
  const parsed = parseLocaleDecimal(match[1]);
  return parsed !== null && parsed > 0 && parsed < 50000
    ? Number(parsed.toFixed(2))
    : null;
}

export function parseFirstInt(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
  }
  const match = String(raw).match(/\d+/);
  return match ? Number.parseInt(match[0], 10) : null;
}

const EXACT_DROP_PARAMS = new Set([
  "source",
  "fbclid",
  "gclid",
  "ref",
  "position",
  "search",
]);

export function cleanPortalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (/house-item-\d+/i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    for (const k of Array.from(u.searchParams.keys())) {
      const low = k.toLowerCase();
      if (low.startsWith("utm_") || EXACT_DROP_PARAMS.has(low)) {
        u.searchParams.delete(k);
      }
    }
    u.hash = "";
    if (u.pathname.length > 1 && u.pathname.endsWith("/")) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return null;
  }
}

export function isWithinPriceRange(price, minPrice, maxPrice) {
  if (price === null || price === undefined || !Number.isFinite(price)) {
    return true;
  }
  if (minPrice && price < minPrice) return false;
  if (maxPrice && price > maxPrice) return false;
  return true;
}

export function isBlockedPage(title = "", bodyText = "", status = 200) {
  if (status === 403 || status === 429 || status === 503) return true;
  return /attention required|just a moment|verify you are human|sorry, you have been blocked|cf-challenge|datadome|px-captcha|access denied/i.test(
    `${title} ${bodyText.slice(0, 600)}`
  );
}

const STRONG_COMMERCIAL_RE =
  /\b(sala\s*comercial|sala\s*\/\s*conjunto|im[oó]vel\s*comercial|ponto\s*comercial|pr[eé]dio\s*comercial|galp[aã]o|barrac[aã]o|garagem\s*comercial|sobreloja)\b/i;
const LEADING_COMMERCIAL_RE =
  /^\s*(terreno|lote|loja|consult[oó]rio|escrit[oó]rio|sala|sal[aã]o)\b/i;
const COMMERCIAL_PURPOSE_RE =
  /\bpara\s+(escrit[oó]rio|consult[oó]rio|loja|com[eé]rcio)\b/i;
const RESIDENTIAL_TYPE_RE =
  /(?:^|\/)(?:https?:\/\/)?(?:schema\.org\/)?(Apartment|House|SingleFamilyResidence|Residence)$/i;
const PLACE_TYPE_RE = /(?:^|\/)(?:https?:\/\/)?(?:schema\.org\/)?Place$/i;

const KITNET_RE =
  /\b(kitnet|kitinete|quitinete|conjugado|studio|loft|flat)\b/i;
const APARTMENT_RE =
  /\b(apartamento|cobertura|edif[ií]cio)\b|\bapto\b(?!\s+(?:a|para|ao)\b)|\bed\s+(?=[a-z0-9]{3,})/i;
const HOUSE_RE = /\b(casa|sobrado|village|vilage|resid[eê]ncia)\b/i;

export function isCommercialListing({ title = "", url = "", additionalType = "" } = {}) {
  if (/\/lancamentos\//i.test(url)) return true;
  if (STRONG_COMMERCIAL_RE.test(title)) return true;
  if (COMMERCIAL_PURPOSE_RE.test(title)) return true;

  const trimmedType = String(additionalType || "").trim();
  const isResidentialSchema = RESIDENTIAL_TYPE_RE.test(trimmedType);

  if (LEADING_COMMERCIAL_RE.test(title) && !isResidentialSchema) return true;

  const combined = `${title} ${url}`;
  if (
    PLACE_TYPE_RE.test(trimmedType) &&
    !KITNET_RE.test(combined) &&
    !APARTMENT_RE.test(combined) &&
    !HOUSE_RE.test(combined)
  ) {
    return true;
  }
  return false;
}

function detectFromText(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (KITNET_RE.test(s) && !HOUSE_RE.test(s)) return "kitnet";
  if (APARTMENT_RE.test(s) && !/^\s*casa\b/i.test(s)) return "apartment";
  if (HOUSE_RE.test(s)) return "house";
  if (KITNET_RE.test(s)) return "kitnet";
  return null;
}

export function detectPropertyType({ title = "", url = "", additionalType = "" } = {}) {
  const trimmedType = String(additionalType || "").trim();
  if (/(?:^|\/)(?:https?:\/\/)?(?:schema\.org\/)?Apartment$/i.test(trimmedType)) {
    return "apartment";
  }
  if (
    /(?:^|\/)(?:https?:\/\/)?(?:schema\.org\/)?(House|SingleFamilyResidence)$/i.test(
      trimmedType
    )
  ) {
    // Allow kitnet/studio override only if title explicitly starts with kitnet/studio
    if (/^\s*(kitnet|kitinete|quitinete|conjugado|studio)\b/i.test(title)) {
      return "kitnet";
    }
    return "house";
  }
  return detectFromText(title) || detectFromText(url) || "other";
}
