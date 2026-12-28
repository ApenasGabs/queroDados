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
  extractGrupoZapApiExtras,
  parseGrupoZapJsonLd,
  scrapeGrupoZap,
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
  it("builds ZAP and VivaReal URLs ordered by MOST_RECENT", () => {
    const zapUrl = buildGrupoZapUrl({
      source: "zap",
      mode: "sale",
      minPrice: 150000,
      maxPrice: 500000,
    });
    expect(zapUrl).toContain("zapimoveis.com.br/venda/casas/sp+campinas/");
    expect(zapUrl).toContain("ordem=MOST_RECENT");

    const zapRentUrl = buildGrupoZapUrl({
      source: "zap",
      mode: "rent",
      minPrice: 1000,
      maxPrice: 4000,
    });
    expect(zapRentUrl).toContain("zapimoveis.com.br/aluguel/casas/sp+campinas/");
    expect(zapRentUrl).toContain("transacao=aluguel");
    expect(zapRentUrl).toContain("tipos=casa_residencial");
    expect(zapRentUrl).toContain("precoMinimo=1000");
    expect(zapRentUrl).toContain("precoMaximo=4000");
    expect(zapRentUrl).toContain("ordem=MOST_RECENT");

    const vrUrl = buildGrupoZapUrl({
      source: "vivareal",
      mode: "rent",
      minPrice: 1000,
      maxPrice: 4000,
    });
    expect(vrUrl).toContain("vivareal.com.br/aluguel/sp/campinas/casa_residencial/");
    expect(vrUrl).toContain("precoMaximo=4000");
    expect(vrUrl).toContain("ordem=MOST_RECENT");
  });

  it("extracts glue-api enrichment and merges it with JSON-LD ItemList", () => {
    const apiPayload = {
      search: {
        totalCount: 633,
        result: {
          listings: [
            {
              listing: {
                id: "2928143016",
                createdAt: "2026-12-19T08:18:50.576+00:00",
                pricingInfos: [
                  {
                    businessType: "RENTAL",
                    monthlyCondoFee: 250,
                    yearlyIptu: 149,
                    price: 3000,
                  },
                ],
                address: {
                  city: "Campinas",
                  neighborhood: "Jardim Tamoio",
                  street: "Rua Andréa Fernandes da Silva Araújo",
                },
                usableAreas: [250],
                parkingSpaces: [4],
              },
              link: {
                href: "/imovel/aluguel-sobrados-3-quartos-jardim-tamoio-campinas-sp-250m2-id-2928143016/",
              },
            },
          ],
        },
      },
    };

    const apiExtras = extractGrupoZapApiExtras(apiPayload, "zap");
    const canonical =
      "https://www.zapimoveis.com.br/imovel/aluguel-sobrados-3-quartos-jardim-tamoio-campinas-sp-250m2-id-2928143016";
    expect(apiExtras[canonical]).toBeDefined();
    expect(apiExtras[canonical].publishedAt).toBe("2026-12-19T08:18:50.576Z");

    const ldBlocks = [
      {
        "@type": "ItemList",
        itemListElement: [
          {
            item: {
              "@type": "Product",
              name: "Sobrado com 3 Quartos para alugar, 250m² em Jardim Tamoio, Campinas",
              url: `${canonical}/?source=ranking%2Crp`,
              numberOfRooms: 3,
              numberOfBathroomsTotal: 3,
              floorSize: { value: 250 },
              offers: { price: 3000 },
            },
          },
        ],
      },
    ];

    const parsed = parseGrupoZapJsonLd(ldBlocks, {}, {
      minPrice: 1000,
      maxPrice: 4000,
      apiExtrasByUrl: apiExtras,
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0].publishedAt).toBe("2026-12-19T08:18:50.576Z");
    expect(parsed[0].condoFee).toBe(250);
    expect(parsed[0].iptu).toBe(149);
    expect(parsed[0].parkingSpaces).toBe(4);
    expect(parsed[0].street).toBe("Rua Andréa Fernandes da Silva Araújo");
    expect(parsed[0].neighborhood).toBe("Jardim Tamoio");
  });

  it("paginates via single-tab SPA click and stops cleanly on Cloudflare 403", async () => {
    const makeMockPage = ({ p2ApiStatus = 200 } = {}) => {
      let currentPage = 1;
      let responseHandler = null;

      const ldForPage = (pageNum) => [
        {
          "@type": "ItemList",
          itemListElement: [
            {
              item: {
                name: `Casa ${pageNum} em Taquaral, Campinas`,
                url: `https://www.zapimoveis.com.br/imovel/aluguel-casa-${pageNum}-id-${1000 + pageNum}/`,
                offers: { price: 2500 },
              },
            },
          ],
        },
      ];

      const page = {
        gotoCalls: 0,
        on: (ev, fn) => {
          if (ev === "response") responseHandler = fn;
        },
        goto: async () => {
          page.gotoCalls += 1;
          return { status: () => 200 };
        },
        waitForTimeout: async () => {},
        waitForFunction: async () => {},
        locator: (selector) => ({
          first: () => ({
            count: async () => {
              if (selector.includes("joyride") || selector.includes("dialog")) return 0;
              return currentPage === 1 ? 1 : 0;
            },
            scrollIntoViewIfNeeded: async () => {},
            click: async () => {
              currentPage = 2;
              if (responseHandler) {
                await responseHandler({
                  url: () => "https://glue-api.zapimoveis.com.br/v4/listings?page=2",
                  status: () => p2ApiStatus,
                  ok: () => p2ApiStatus >= 200 && p2ApiStatus < 300,
                  json: async () => ({
                    search: {
                      result: {
                        listings: [
                          {
                            listing: {
                              createdAt: "2026-12-26T14:54:38.631+00:00",
                              pricingInfos: [{ price: 2500 }],
                            },
                            link: { href: "/imovel/aluguel-casa-2-id-1002/" },
                          },
                        ],
                      },
                    },
                  }),
                });
              }
            },
          }),
        }),
        evaluate: async () => ({
          title: `Casas para alugar - Página ${currentPage}`,
          bodyText: "Casas para alugar em Campinas",
          ldBlocks: ldForPage(currentPage),
          domExtras: {},
        }),
        close: async () => {},
      };
      return page;
    };

    const okPage = makeMockPage({ p2ApiStatus: 200 });
    const okResult = await scrapeGrupoZap({
      source: "zap",
      context: { newPage: async () => okPage },
      mode: "rent",
      minPrice: 1000,
      maxPrice: 4000,
      maxPages: 2,
      pageDelayMs: 0,
    });
    expect(okPage.gotoCalls).toBe(1);
    expect(okResult.status).toBe("success");
    expect(okResult.pagesScraped).toBe(2);
    expect(okResult.items).toHaveLength(2);
    expect(okResult.items[1].publishedAt).toBe("2026-12-26T14:54:38.631Z");

    const blockedPage = makeMockPage({ p2ApiStatus: 403 });
    const blockedResult = await scrapeGrupoZap({
      source: "zap",
      context: { newPage: async () => blockedPage },
      mode: "rent",
      minPrice: 1000,
      maxPrice: 4000,
      maxPages: 2,
      pageDelayMs: 0,
    });
    expect(blockedResult.status).toBe("partial");
    expect(blockedResult.pagesScraped).toBe(1);
    expect(blockedResult.items).toHaveLength(1);
    expect(blockedResult.errorMessage).toContain("403");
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
