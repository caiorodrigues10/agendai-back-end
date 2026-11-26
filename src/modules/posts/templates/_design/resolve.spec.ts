/// <reference types="vitest/globals" />
/**
 * resolveDesign — contrato da Fase 2.
 * Cobre formatos, dados do dono, gate de publicidade, contraste AA, fit,
 * recomposição sparse, nudge, determinismo, foto/fallback e QR real.
 */
import { describe, it, expect } from "vitest";
import { resolveDesign, selectStockFallback } from "./resolve";
import { findDesign } from "./catalog";
import { getSkin } from "./skins";
import { DESIGN_FORMAT_DIMS, type DesignFormat } from "./spec";
import type { DesignData, DesignOverrides } from "./spec";

const design = findDesign("barbershop-ouro-escuro")!;
const skin = getSkin("BARBERSHOP");

const fullData: DesignData = {
  businessName: "Barbearia Central",
  headline: "Corte e barba com estilo",
  highlight: "horário marcado",
  tagline: "Você sente a diferença na primeira tesourada.",
  cta: "Agende seu horário",
  whatsapp: "(11) 99999-0000",
  instagram: "@barbearia-central",
  address: "Av. Central, 100",
  services: [
    { name: "Corte", price: 60 },
    { name: "Barba", price: 45 },
  ],
  promo: {
    kind: "percent",
    percent: 15,
    promoLabel: "de desconto",
    promoUnit: "na primeira visita",
  },
  validUntil: "Válido até 30/11",
};

function resolve(
  overrides?: DesignOverrides | null,
  data?: DesignData | null,
  format: DesignFormat = "portrait"
) {
  return resolveDesign({
    design,
    skin,
    overrides: overrides ?? null,
    data: data ?? fullData,
    format,
  });
}

function contentIds(layers: ReturnType<typeof resolve>["layers"]): string[] {
  const ids: string[] = [];
  for (const layer of layers) {
    if (layer.kind !== "vector") continue;
    const children = (layer.node as { props?: { children?: unknown } }).props?.children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (!child || typeof child !== "object" || !("props" in child)) continue;
      const props = (child as { props?: Record<string, unknown> }).props;
      const id = props?.["data-design-id"];
      if (typeof id === "string") ids.push(id);
    }
  }
  return ids;
}

describe("resolveDesign — formatos", () => {
  it.each(["square", "portrait", "story"] as DesignFormat[])(
    "devolve camadas no canvas %s",
    (format) => {
      const out = resolve(null, null, format);
      const { w, h } = DESIGN_FORMAT_DIMS[format];
      const vector = out.layers.find((layer) => layer.kind === "vector")!;
      const style = (vector as { node: { props: { style: { width: number; height: number } } } }).node.props.style;
      expect(style.width).toBe(w);
      expect(style.height).toBe(h);
      expect(out.meta.format).toBe(format);
    }
  );
});

describe("resolveDesign — regra de ouro (só o que o dono preencheu)", () => {
  it("sem dado algum não renderiza texto nem reserva blocos comerciais", () => {
    const out = resolve(null, {});
    expect(out.layers.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(out.layers);
    expect(serialized).not.toContain("Agende seu horário");
    expect(serialized).not.toContain("(11) 99999-0000");
    expect(contentIds(out.layers)).not.toContain("cta");
    expect(contentIds(out.layers)).not.toContain("services");
    expect(contentIds(out.layers)).not.toContain("promo");
    expect(contentIds(out.layers)).not.toContain("validUntil");
  });

  it("elemento oculto via overrides.visible não renderiza", () => {
    const out = resolve({ visible: { cta: false } }, fullData);
    expect(JSON.stringify(out.layers)).not.toContain("Agende seu horário");
    expect(contentIds(out.layers)).not.toContain("cta");
  });

  it("slots viram suggestions e nunca entram no render", () => {
    const slotted = {
      ...design,
      slots: { headline: "Texto sugerido pelo editor" },
    };
    const empty = resolveDesign({
      design: slotted,
      skin,
      data: {},
      format: "portrait",
    });
    expect(empty.meta.suggestions.headline).toBe("Texto sugerido pelo editor");
    expect(JSON.stringify(empty.layers)).not.toContain("Texto sugerido pelo editor");

    const filled = resolveDesign({
      design: slotted,
      skin,
      data: { headline: "Texto do dono" },
      format: "portrait",
    });
    expect(filled.meta.suggestions.headline).toBeUndefined();
    expect(JSON.stringify(filled.layers)).toContain("Texto");
    expect(JSON.stringify(filled.layers)).toContain("dono");
  });

  it("dados sparse ampliam a tipografia e devolvem ids auditáveis", () => {
    const sparse = resolve(null, { businessName: "Exemplo", headline: "Uma chamada" });
    const full = resolve(null, fullData);
    const maxFont = (layers: typeof sparse.layers): number =>
      Math.max(
        ...[...JSON.stringify(layers).matchAll(/"fontSize":(\d+)/g)].map((match) =>
          Number(match[1])
        )
      );
    expect(maxFont(sparse.layers)).toBeGreaterThan(maxFont(full.layers));
    expect(contentIds(sparse.layers)).toContain("headline");
  });
});

describe("resolveDesign — contraste (guarda AA)", () => {
  it("fundo claro + texto claro é ajustado com warning contrast-text", () => {
    const out = resolve({ colors: { bg: "#FFFFFF", panel: "#FFFFFF", text: "#EEEEEE" } }, fullData);
    expect(out.warnings.some((warning) => warning.code === "contrast-text")).toBe(true);
  });

  it("combinação já legível não gera warning de contraste", () => {
    const out = resolve(null, fullData);
    expect(out.warnings.some((warning) => warning.code === "contrast-text")).toBe(false);
    expect(out.warnings.some((warning) => warning.code === "contrast-muted")).toBe(false);
  });

  it("destaque sem contraste é ajustado e gera warning accent-contrast", () => {
    const out = resolve(
      { colors: { bg: "#F5F5F5", panel: "#F5F5F5", accent: "#DDDDDD" } },
      fullData
    );
    expect(out.warnings.some((warning) => warning.code === "accent-contrast")).toBe(true);
  });
});

describe("resolveDesign — texto (limites, fit e conteúdo literal)", () => {
  it("texto acima do limite do editable é truncado", () => {
    const out = resolve(null, { ...fullData, highlight: "x".repeat(80) });
    expect(out.warnings.some((warning) => warning.code === "text-truncated")).toBe(true);
    expect(JSON.stringify(out.layers)).not.toContain("x".repeat(80));
  });

  it("headline gigante é fittingizado e não deixa tamanho de fonte sem limite", () => {
    const out = resolve(null, { ...fullData, headline: "Palavra gigante ".repeat(20) });
    const sizes = [...JSON.stringify(out.layers).matchAll(/"fontSize":(\d+)/g)].map((match) =>
      Number(match[1])
    );
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(
      Math.round(DESIGN_FORMAT_DIMS.portrait.w * 0.16) + 1
    );
  });

  it("contato vazio some (nada de placeholder de contato)", () => {
    const out = resolve(null, { ...fullData, whatsapp: "", instagram: "", address: "" });
    expect(JSON.stringify(out.layers)).not.toContain("(11) 99999-0000");
    expect(contentIds(out.layers)).not.toContain("contacts");
  });

  it("promoção usa somente valor e rótulos literais do dono", () => {
    const out = resolve(null, {
      ...fullData,
      promo: { kind: "free", promoLabel: "Cortesia", promoUnit: "para novos clientes" },
    });
    const serialized = JSON.stringify(out.layers);
    expect(serialized).toContain("Cortesia");
    expect(serialized).toContain("para novos cli");
    expect(serialized).not.toMatch(/GRÁTIS|\bOFF\b/i);
  });
});

describe("resolveDesign — nudge, escala e determinismo", () => {
  it("nudge aplica translate no wrapper do elemento", () => {
    const out = resolve({ nudge: { headline: { dx: 12, dy: -8, scale: 1.1 } } }, fullData);
    expect(JSON.stringify(out.layers)).toContain("translate(12px, -8px) scale(1.1)");
  });

  it("limita a escala ao intervalo declarado pelo design", () => {
    const out = resolve({ nudge: { headline: { dx: 0, dy: 0, scale: 2 } } }, fullData);
    expect(JSON.stringify(out.layers)).toContain("scale(1.4)");
    expect(out.warnings.some((warning) => warning.code === "nudge-scale-clamped")).toBe(true);
  });

  it("recusa mover elemento que declara canMove=false", () => {
    const fixedDesign = {
      ...design,
      editable: {
        ...design.editable,
        headline: { ...design.editable.headline, canMove: false },
      },
    };
    const out = resolveDesign({
      design: fixedDesign,
      skin,
      data: fullData,
      format: "portrait",
      overrides: { nudge: { headline: { dx: 20, dy: -10, scale: 1 } } },
    });
    expect(out.warnings.some((warning) => warning.code === "nudge-move-denied")).toBe(true);
    expect(JSON.stringify(out.layers)).toContain("translate(0px, 0px) scale(1)");
  });

  it("ignora nudge em id que não existe no design", () => {
    const out = resolve({ nudge: { "elemento-desconhecido": { dx: 20, dy: 20, scale: 1.2 } } }, fullData);
    expect(JSON.stringify(out.layers)).not.toContain("translate(20px, 20px)");
    expect(out.warnings.some((warning) => warning.code === "nudge-scale-clamped")).toBe(false);
  });

  it("textScale 0.6 reduz os tamanhos de fonte aplicados", () => {
    const base = JSON.stringify(resolve(null, fullData).layers);
    const small = JSON.stringify(resolve({ textScale: 0.6 }, fullData).layers);
    const max = (value: string): number =>
      Math.max(...[...value.matchAll(/"fontSize":(\d+)/g)].map((match) => Number(match[1])));
    expect(max(small)).toBeLessThan(max(base));
  });

  it("mesmo input produz as mesmas camadas", () => {
    const a = JSON.stringify(resolve({ colors: { accent: "#FFAA00" } }, fullData).layers);
    const b = JSON.stringify(resolve({ colors: { accent: "#FFAA00" } }, fullData).layers);
    expect(a).toBe(b);
  });

  it("fontFamilies contém Anton e Barlow Condensed usados pela família", () => {
    const out = resolve(null, fullData);
    expect(out.meta.fontFamilies).toContain("Anton");
    expect(out.meta.fontFamilies).toContain("Barlow Condensed");
  });
});

describe("resolveDesign — null explícito e fallback", () => {
  it("null explícito suprime o fallback de contato e logo", () => {
    const out = resolve(
      {
        logo: { src: "https://res.cloudinary.com/projeto/image/upload/logo.png" },
        contacts: { whatsapp: "(11) 00000-0000", instagram: "@do-override" },
      },
      { ...fullData, whatsapp: null, logoUrl: null },
    );
    const serialized = JSON.stringify(out.layers);
    // O null do dono vence o valor do override — nada do fallback reaparece.
    expect(serialized).not.toContain("(11) 00000-0000");
    expect(serialized).not.toContain("logo.png");
    // Só o campo null é suprimido: os demais seguem o dado do dono.
    expect(serialized).toContain("@barbearia-central");
  });

  it("null explícito em todos os contatos remove o bloco de contatos", () => {
    const out = resolve(
      { contacts: { whatsapp: "(11) 00000-0000" } },
      { ...fullData, whatsapp: null, instagram: null, address: null, logoUrl: null },
    );
    expect(contentIds(out.layers)).not.toContain("contacts");
    expect(JSON.stringify(out.layers)).not.toContain("(11) 00000-0000");
  });

  it("ausência do campo preserva o fallback do override", () => {
    const out = resolve(
      {
        logo: { src: "https://res.cloudinary.com/projeto/image/upload/logo.png" },
        contacts: { whatsapp: "(11) 00000-0000" },
      },
      {
        businessName: fullData.businessName,
        headline: fullData.headline,
        highlight: fullData.highlight,
        tagline: fullData.tagline,
        cta: fullData.cta,
        instagram: fullData.instagram,
        address: fullData.address,
        services: fullData.services,
        promo: fullData.promo,
        validUntil: fullData.validUntil,
      },
    );
    const serialized = JSON.stringify(out.layers);
    expect(serialized).toContain("(11) 00000-0000");
    expect(serialized).toContain("logo.png");
  });
});

describe("resolveDesign — foto, QR e gate", () => {
  it("sem foto do dono e tratamento full cai no stock do segmento", () => {
    const out = resolve(null, { ...fullData, photoUrl: undefined });
    const photo = out.layers.find((layer) => layer.kind === "photo");
    expect(photo).toBeDefined();
    expect((photo as { src: string }).src).toBe(
      selectStockFallback(skin.photoFallback, design.key, "portrait")
    );
    expect(out.meta.hasPhoto).toBe(true);
  });

  it("seleciona as variantes de stock de forma determinística", () => {
    const first = selectStockFallback("barbershop-a", "barbershop-ouro-escuro", "square");
    const second = selectStockFallback("barbershop-a", "barbershop-ouro-escuro", "square");
    expect(first).toBe(second);
    expect(first).toMatch(/^barbershop-[abc]$/);
  });

  it("tratamento none não cria camada photo", () => {
    const noPhotoDesign = {
      ...design,
      variant: { ...design.variant, photoTreatment: "none" as const },
    };
    const out = resolveDesign({
      design: noPhotoDesign,
      skin,
      data: fullData,
      format: "portrait",
    });
    expect(out.layers.some((layer) => layer.kind === "photo")).toBe(false);
    expect(out.meta.hasPhoto).toBe(false);
  });

  it("foto do dono vence o stock", () => {
    const out = resolve(null, { ...fullData, photoUrl: "data:image/jpeg;base64,AAAA" });
    const photo = out.layers.find((layer) => layer.kind === "photo") as { src: string };
    expect(photo.src).toBe("data:image/jpeg;base64,AAAA");
  });

  it("QR é renderizado sem passar pelo sanitizer de texto", () => {
    const out = resolve({ qr: { data: "https://agendai.app/s/123?a=1&b=2" } }, fullData);
    expect(out.warnings.some((warning) => warning.code === "qr-unsupported")).toBe(false);
    expect(contentIds(out.layers)).toContain("qr");
  });

  it("gate advertisingRestricted preserva nomes reais e remove preço, promoção e validade", () => {
    const lawDesign = findDesign("law-firm-editorial")!;
    const out = resolveDesign({
      design: lawDesign,
      skin: getSkin("LAW_FIRM"),
      data: fullData,
      format: "portrait",
      advertisingRestricted: true,
    });
    const serialized = JSON.stringify(out.layers);
    expect(contentIds(out.layers)).toContain("services");
    expect(contentIds(out.layers)).not.toContain("promo");
    expect(contentIds(out.layers)).not.toContain("validUntil");
    expect(serialized).toContain("Corte");
    expect(serialized).not.toContain("de desconto");
    expect(serialized).not.toContain("Válido até 30/11");
  });
});
