import { describe, expect, it } from "vitest";
import {
  cleanPortalUrl,
  isBlockedPage,
  parseAreaFloat,
  parseBrlNumber,
  parseRelativePtDate,
} from "../src/lib/parsers.js";
import { buildOlxUrl, normalizeOlxRawCard } from "../src/scrapers/olxScraper.js";
import {
  buildGrupoZapUrl,
  parseGrupoZapJsonLd,
} from "../src/scrapers/grupoZapScraper.js";

describe("parsers", () => {
  it("parses Brazilian relative dates cleanly", () => {
    const fixedNow = new Date("2026-12-28T17:00:00.000Z"); // 14:00 BRT
    expect(parseRelativePtDate("Hoje, 11:33", fixedNow)).toBe(
      "2026-12-28T14:33:00.000Z"
    );
    expect(parseRelativePtDate("Ontem, 20:10", fixedNow)).toBe(
      "2026-12-27T23:10:00.000Z"
    );
    expect(parseRelativePtDate("25 de dez, 09:00", fixedNow)).toBe(
      "2026-12-25T12:00:00.000Z"
    );
  });

  it("parses BRL/US numbers, decimal areas, and rejects invalid URLs without dropping reference", () => {
    expect(parseBrlNumber("R$ 499.000")).toBe(499000);
    expect(parseBrlNumber("R$ 3.800,50")).toBe(3800.5);
    expect(parseBrlNumber("1,234.56")).toBe(1234.56);
    expect(parseAreaFloat("65.5 m²")).toBe(65.5);
    expect(parseAreaFloat("1.050,5 m²")).toBe(1050.5);
    expect(
      cleanPortalUrl("https://www.zapimoveis.com.br/imovel/house-item-7")
    ).toBeNull();
    expect(
      cleanPortalUrl(
        "https://www.zapimoveis.com.br/imovel/venda-casa-id-2733781297/?source=ranking&utm_source=x&reference=abc"
      )
    ).toBe(
      "https://www.zapimoveis.com.br/imovel/venda-casa-id-2733781297?reference=abc"
    );
  });

  it("detects Cloudflare/CAPTCHA block pages", () => {
    expect(isBlockedPage("Attention Required! | Cloudflare", "", 403)).toBe(true);
    expect(isBlockedPage("Casas à venda - Campinas | OLX", "3 filtros", 200)).toBe(false);
  });
});

describe("olxScraper", () => {
  it("builds sale and rent URLs sorted by newest within price range", () => {
    const saleUrl = buildOlxUrl({
      mode: "sale",
      minPrice: 150000,
      maxPrice: 500000,
      page: 2,
    });
    expect(saleUrl).toContain("/venda/casas/estado-sp/campinas");
    expect(saleUrl).toContain("ps=150000");
    expect(saleUrl).toContain("pe=500000");
    expect(saleUrl).toContain("sf=1");
    expect(saleUrl).toContain("o=2");

    const rentUrl = buildOlxUrl({
      mode: "rent",
      minPrice: 1000,
      maxPrice: 4000,
    });
    expect(rentUrl).toContain("/aluguel/casas/estado-sp/campinas");
    expect(rentUrl).toContain("sf=1");
  });

  it("normalizes a real OLX card fixture and enforces price range", () => {
    const card = {
      href: "https://sp.olx.com.br/grande-campinas/imoveis/casa-bonfim-campinas-1519040496",
      title: "casa - Bonfim - Campinas",
      priceText: "R$ 3.800",
      locationText: "Campinas, Bonfim",
      dateText: "Hoje, 07:08",
      cardText: "casa - Bonfim R$ 3.800 IPTU R$ 120 Cond. R$ 350",
      ariaLabels: ["150m²", "3 Quartos", "1 Banheiro", "3 Vagas"],
      images: ["https://img.olx.com.br/thumbs700x500/123.webp"],
    };

    const parsed = normalizeOlxRawCard(card, {
      minPrice: 1000,
      maxPrice: 4000,
      now: new Date("2026-12-28T17:00:00.000Z"),
    });
    expect(parsed).not.toBeNull();
    expect(parsed.neighborhood).toBe("Bonfim");
    expect(parsed.price).toBe(3800);
    expect(parsed.iptu).toBe(120);
    expect(parsed.condoFee).toBe(350);
    expect(parsed.areaM2).toBe(150);
    expect(parsed.rooms).toBe(3);
    expect(parsed.bathrooms).toBe(1);
    expect(parsed.parkingSpaces).toBe(3);

    expect(
      normalizeOlxRawCard(card, { minPrice: 1000, maxPrice: 3000 })
    ).toBeNull();
  });
});

describe("grupoZapScraper", () => {
  it("builds ZAP and VivaReal URLs ordered by Mais recentes", () => {
    const zapUrl = buildGrupoZapUrl({
      source: "zap",
      mode: "sale",
      minPrice: 150000,
      maxPrice: 500000,
    });
    expect(zapUrl).toContain("zapimoveis.com.br/venda/casas/sp+campinas/");
    expect(zapUrl).toContain("ordem=Mais+recentes");

    const vrUrl = buildGrupoZapUrl({
      source: "vivareal",
      mode: "rent",
      minPrice: 1000,
      maxPrice: 4000,
    });
    expect(vrUrl).toContain("vivareal.com.br/aluguel/sp/campinas/casa_residencial/");
    expect(vrUrl).toContain("precoMaximo=4000");
  });

  it("parses JSON-LD ItemList fixture without synthetic links", () => {
    const ldBlocks = [
      {
        "@type": "ItemList",
        itemListElement: [
          {
            item: {
              "@type": "Product",
              name: "Casa para comprar com 114 m², 2 quartos em Vila Industrial, Campinas",
              url: "https://www.zapimoveis.com.br/imovel/venda-casa-id-2733781297/",
              image: ["https://resizedimgs.zapimoveis.com.br/img/a.webp"],
              address: {
                streetAddress: "Rua Catarina Inglese Soares",
                addressLocality: "Campinas",
                addressRegion: "SP",
              },
              numberOfRooms: 2,
              numberOfBathroomsTotal: 1,
              floorSize: { value: 114 },
              offers: { price: 450000 },
            },
          },
          {
            item: {
              url: "https://www.zapimoveis.com.br/imovel/house-item-12",
              offers: { price: 300000 },
            },
          },
        ],
      },
    ];
    const extras = {
      "https://www.zapimoveis.com.br/imovel/venda-casa-id-2733781297": {
        iptuText: "102",
        parkingText: "2",
      },
    };

    const items = parseGrupoZapJsonLd(ldBlocks, extras, {
      minPrice: 150000,
      maxPrice: 500000,
    });
    expect(items).toHaveLength(1);
    expect(items[0].neighborhood).toBe("Vila Industrial");
    expect(items[0].street).toBe("Rua Catarina Inglese Soares");
    expect(items[0].price).toBe(450000);
    expect(items[0].iptu).toBe(102);
    expect(items[0].parkingSpaces).toBe(2);
    expect(items[0].areaM2).toBe(114);
  });

  it("supports JSON-LD @graph and decimal floorSize", () => {
    const ldBlocks = [
      {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "ItemList",
            itemListElement: [
              {
                item: {
                  name: "Casa para alugar em Taquaral, Campinas",
                  url: "https://www.vivareal.com.br/imovel/casa-taquaral-id-999/?source=ranking",
                  floorSize: { value: "85.5" },
                  datePosted: "2026-12-27T15:00:00Z",
                  offers: { price: 3200 },
                },
              },
            ],
          },
        ],
      },
    ];
    const items = parseGrupoZapJsonLd(ldBlocks, {}, {
      minPrice: 1000,
      maxPrice: 4000,
    });
    expect(items).toHaveLength(1);
    expect(items[0].areaM2).toBe(85.5);
    expect(items[0].publishedAt).toBe("2026-12-27T15:00:00.000Z");
  });
});
