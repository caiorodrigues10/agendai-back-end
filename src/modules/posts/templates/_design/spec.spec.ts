/// <reference types="vitest/globals" />
/**
 * DesignSpec/DesignOverrides — contrato do gerador de designs (Fases 1 e 2).
 * Cobre: válido/inválido, limites (8 KB, contagens), strict (chave desconhecida).
 */
import { describe, it, expect } from "vitest";
import {
  designSpecSchema,
  designOverridesSchema,
  publicDesignOverridesSchema,
  designDataSchema,
  designRenderDataSchema,
  designPromoSchema,
  DESIGN_OVERRIDES_MAX_BYTES,
  DESIGN_SEGMENTS,
  designSegmentSchema,
} from "./spec";
import {
  DESIGN_CATALOG,
  findDesign,
  listDesignsForSegment,
  listDesignsForSegmentFromCatalog,
} from "./catalog";
import { DESIGN_FAMILIES } from "./families";
import { isDesignAllowedForSegment } from "./policy";

const validSpec = {
  key: "capa-teste",
  version: 1,
  layoutId: "capa",
  segments: ["BARBERSHOP"],
  variant: {
    paletteId: "dourado",
    fontPair: "montserrat-inter",
    motif: "lines",
    photoTreatment: "full",
    density: "full",
  },
  editable: { headline: { maxChars: 120 } },
  status: "active",
};

describe("designSpecSchema", () => {
  it("aceita uma spec válida", () => {
    expect(designSpecSchema.parse(validSpec)).toEqual(validSpec);
  });

  it("rejeita chave fora do padrão, versão ≤0 e status desconhecido", () => {
    expect(designSpecSchema.safeParse({ ...validSpec, key: "Com Espaço" }).success).toBe(false);
    expect(designSpecSchema.safeParse({ ...validSpec, version: 0 }).success).toBe(false);
    expect(designSpecSchema.safeParse({ ...validSpec, status: "archived" }).success).toBe(false);
  });

  it("rejeita segmento inexistente (espelho do enum do Prisma)", () => {
    expect(designSegmentSchema.safeParse("SEGMENTO_FAKE").success).toBe(false);
    for (const segment of DESIGN_SEGMENTS) expect(designSegmentSchema.safeParse(segment).success).toBe(true);
  });

  it("é .strict(): chave desconhecida na spec é erro", () => {
    expect(designSpecSchema.safeParse({ ...validSpec, promoAtivo: true }).success).toBe(false);
  });

  it("limita slots a 40 e editable a 64 entradas", () => {
    const slots = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`slot${i}`, "x"]));
    expect(designSpecSchema.safeParse({ ...validSpec, slots }).success).toBe(false);
    const editable = Object.fromEntries(
      Array.from({ length: 65 }, (_, i) => [`el${i}`, { maxChars: 10 }])
    );
    expect(designSpecSchema.safeParse({ ...validSpec, editable }).success).toBe(false);
  });
});

describe("designOverridesSchema", () => {
  it("aceita overrides mínimos e vazios", () => {
    expect(designOverridesSchema.parse({})).toEqual({});
    expect(
      designOverridesSchema.parse({ colors: { accent: "#FFAA00" }, textScale: 1.2 })
    ).toEqual({ colors: { accent: "#FFAA00" }, textScale: 1.2 });
  });

  it("mantém style fora do contrato público antes do gate visual", () => {
    const style = { palette: "dark" as const };
    expect(designOverridesSchema.safeParse({ style }).success).toBe(true);
    expect(publicDesignOverridesSchema.safeParse({ style }).success).toBe(false);
    expect(publicDesignOverridesSchema.safeParse({ textScale: 1.1 }).success).toBe(true);
  });

  it("rejeita hex inválido, escala fora da faixa e chave desconhecida (.strict)", () => {
    expect(designOverridesSchema.safeParse({ colors: { accent: "vermelho" } }).success).toBe(false);
    expect(designOverridesSchema.safeParse({ textScale: 3 }).success).toBe(false);
    expect(designOverridesSchema.safeParse({ qualquerCoisa: 1 }).success).toBe(false);
    expect(designOverridesSchema.safeParse({ nudge: { headline: { dx: 0, dy: 0, scale: 9 } } }).success).toBe(false);
  });

  it(`limita o JSON a ${DESIGN_OVERRIDES_MAX_BYTES} bytes (8 KB)`, () => {
    // 400 nudges válidos × ~45 B > 8 KB → estoura o limite.
    const nudge = Object.fromEntries(
      Array.from({ length: 400 }, (_, i) => [`elemento-muito-longo-${i}`, { dx: 100, dy: -100, scale: 1.5 }])
    );
    const big = { nudge } as never;
    const bytes = new TextEncoder().encode(JSON.stringify(big)).length;
    expect(bytes).toBeGreaterThan(DESIGN_OVERRIDES_MAX_BYTES);
    expect(designOverridesSchema.safeParse(big).success).toBe(false);

    const small = { colors: { accent: "#123456" } };
    expect(new TextEncoder().encode(JSON.stringify(small)).length).toBeLessThan(
      DESIGN_OVERRIDES_MAX_BYTES
    );
    expect(designOverridesSchema.safeParse(small).success).toBe(true);
  });

  it("background photo exige url; gradient exige 2–3 stops", () => {
    expect(designOverridesSchema.safeParse({ background: { kind: "photo" } }).success).toBe(false);
    expect(
      designOverridesSchema.safeParse({
        background: { kind: "gradient", stops: [{ color: "#000000", at: 0 }] },
      }).success
    ).toBe(false);
    expect(
      designOverridesSchema.safeParse({
        background: {
          kind: "gradient",
          stops: [
            { color: "#000000", at: 0 },
            { color: "#FFFFFF", at: 1 },
          ],
        },
      }).success
    ).toBe(true);
  });
});

describe("designDataSchema", () => {
  it("aceita dados vazios (regra de ouro: flyer só com o que o dono preencheu)", () => {
    expect(designDataSchema.parse({})).toEqual({});
  });
  it("limita serviços a 8 e preço a 1 milhão", () => {
    const services = Array.from({ length: 9 }, (_, i) => ({ name: `Svc ${i}` }));
    expect(designDataSchema.safeParse({ services }).success).toBe(false);
    expect(designDataSchema.safeParse({ services: [{ name: "Corte", price: 2_000_000 }] }).success).toBe(false);
    expect(designDataSchema.safeParse({ services: [{ name: "Corte", price: 45 }] }).success).toBe(true);
  });
});

/**
 * Contrato de ENTRADA × contrato de RENDER.
 *
 * Regressão do 400 "Dados inválidos" em `POST /posts/designs/preview`: o
 * servidor injeta a logo do salão (baixada e convertida em `data:` URI) e o
 * nome do salão no objeto de render, mas o objeto era revalidado com o
 * CONTRATO DE ENTRADA (tetos de 10.000 em `logoUrl` e 120 em `businessName`).
 * Qualquer salão com logo estourava o teto e a prévia respondia 400.
 */
describe("designRenderDataSchema", () => {
  it("o contrato de ENTRADA continua limitando o que o cliente envia", () => {
    const logoDataUri = `data:image/png;base64,${"A".repeat(12_000)}`;
    expect(designDataSchema.safeParse({ logoUrl: logoDataUri }).success).toBe(false);
    expect(designDataSchema.safeParse({ businessName: "N".repeat(121) }).success).toBe(false);
    expect(designDataSchema.safeParse({ photoUrl: "p".repeat(2_049) }).success).toBe(false);
  });

  it("aceita os valores gerados pelo servidor (logo/foto em data: URI, nome do salão)", () => {
    const logoDataUri = `data:image/png;base64,${"A".repeat(12_000)}`;
    const photoDataUri = `data:image/jpeg;base64,${"B".repeat(90_000)}`;
    const parsed = designRenderDataSchema.parse({
      businessName: "N".repeat(200),
      logoUrl: logoDataUri,
      photoUrl: photoDataUri,
      headline: "Hoje abrimos às 09:00.",
    });
    expect(parsed.logoUrl).toBe(logoDataUri);
    expect(parsed.photoUrl).toBe(photoDataUri);
    expect(parsed.businessName).toHaveLength(200);
  });

  it("mantém o contrato estrito: chave desconhecida continua erro", () => {
    expect(designRenderDataSchema.safeParse({ priceSplit: {} }).success).toBe(false);
  });

  it("mantém os limites do dono que não são gerados pelo servidor", () => {
    expect(designRenderDataSchema.safeParse({ headline: "H".repeat(201) }).success).toBe(false);
    expect(designRenderDataSchema.safeParse({ cta: "C".repeat(61) }).success).toBe(false);
    expect(designRenderDataSchema.safeParse({ validUntil: "V".repeat(41) }).success).toBe(false);
  });
});

describe("designPromoSchema", () => {
  it("free/custom exigem rótulo literal do dono", () => {
    expect(designPromoSchema.safeParse({ kind: "free" }).success).toBe(false);
    expect(designPromoSchema.safeParse({ kind: "custom" }).success).toBe(false);
    expect(
      designPromoSchema.safeParse({ kind: "custom", promoLabel: "Cortesia" }).success
    ).toBe(true);
  });

  it("percent preserva valor e rótulos sem inventar texto", () => {
    const promo = designPromoSchema.parse({
      kind: "percent",
      percent: 15,
      promoLabel: "de desconto",
      promoUnit: "na primeira visita",
    });
    expect(promo).toEqual({
      kind: "percent",
      percent: 15,
      promoLabel: "de desconto",
      promoUnit: "na primeira visita",
    });
  });
});

describe("catálogo (Fase 2 + lote A em revisão)", () => {
  it("valida 322 entradas: 14 famílias × 23 segmentos, com identidades únicas", () => {
    expect(DESIGN_CATALOG).toHaveLength(322);
    expect(new Set(DESIGN_CATALOG.map((design) => design.key)).size).toBe(322);
    expect(
      new Set(DESIGN_CATALOG.map((design) => `${design.key}@${design.version}`)).size,
    ).toBe(322);
    for (const design of DESIGN_CATALOG) {
      expect(() => designSpecSchema.parse(design)).not.toThrow();
      expect(design.segments).toHaveLength(1);
    }
    for (const segment of DESIGN_SEGMENTS) {
      expect(DESIGN_CATALOG.filter((design) => design.segments.includes(segment))).toHaveLength(14);
    }
    expect(DESIGN_CATALOG.filter((design) => design.status === "active")).toHaveLength(230);
    expect(DESIGN_CATALOG.filter((design) => design.status === "draft")).toHaveLength(92);
    expect(new Set(DESIGN_CATALOG.map((design) => design.layoutId))).toEqual(
      new Set(DESIGN_FAMILIES.map((family) => family.id))
    );
  });

  it("findDesign resolve por chave e por versão (R2: versão salva vence)", () => {
    expect(findDesign("barbershop-ouro-escuro")?.version).toBe(1);
    expect(findDesign("barbershop-ouro-escuro", 1)?.key).toBe("barbershop-ouro-escuro");
    expect(findDesign("barbershop-ouro-escuro", 99)).toBeUndefined();
    expect(findDesign("nao-existe")).toBeUndefined();
  });

  it("R1: segmento regulado não recebe as duas famílias comerciais", () => {
    const restricted = listDesignsForSegment("LAW_FIRM", { advertisingRestricted: true });
    expect(restricted).toHaveLength(8);
    for (const design of restricted) {
      expect(design.status).toBe("active");
      expect(design.promotional).not.toBe(true);
    }
    expect(restricted.map((design) => design.layoutId)).not.toContain("poster-promo");
    expect(restricted.map((design) => design.layoutId)).not.toContain("vale-presente");
    expect(restricted.map((design) => design.layoutId)).not.toContain("ticket-servicos");
  });

  it("mantém as 92 entradas do lote A fora do catálogo público até aprovação", () => {
    expect(listDesignsForSegment("BARBERSHOP")).toHaveLength(10);
    expect(listDesignsForSegment("BARBERSHOP").map((design) => design.layoutId)).not.toContain(
      "grade-modular",
    );
  });

  it("uma versão draft mais recente não oculta a versão ativa anterior", () => {
    const active = designSpecSchema.parse({
      ...validSpec,
      key: "mesma-chave",
      version: 1,
      status: "active",
    });
    const draft = designSpecSchema.parse({
      ...validSpec,
      key: "mesma-chave",
      version: 2,
      status: "draft",
    });
    const publicDesigns = listDesignsForSegmentFromCatalog(
      [active, draft],
      "BARBERSHOP",
    );
    expect(publicDesigns).toEqual([active]);
  });

  it("design draft não é permitido para criação/preview", () => {
    const active = findDesign("barbershop-ouro-escuro")!;
    const draft = { ...active, status: "draft" as const };
    expect(isDesignAllowedForSegment(draft, "BARBERSHOP")).toBe(false);
  });
});
