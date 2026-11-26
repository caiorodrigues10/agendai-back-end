/// <reference types="vitest/globals" />
/** Contrato de densidade do conteúdo nominal de LAW_FIRM. */
import { describe, expect, it } from "vitest";
import { findDesign } from "../../catalog";
import { resolveDesign } from "../../resolve";
import { getSkin } from "../../skins";
import type { DesignData, DesignFormat } from "../../spec";

const FAMILIES = ["editorial", "vale-presente", "neon-vidro", "poster-promo"] as const;
const FORMATS: DesignFormat[] = ["square", "portrait", "story"];
const SKIN = getSkin("LAW_FIRM");
const COMMERCIAL_SKIN = getSkin("BARBERSHOP");

type VNodeLike = {
  type: string;
  props: Record<string, unknown>;
};

function isVNode(value: unknown): value is VNodeLike {
  return Boolean(
    value &&
      typeof value === "object" &&
      "type" in value &&
      "props" in value &&
      (value as { props?: unknown }).props &&
      typeof (value as { props?: unknown }).props === "object",
  );
}

function styleOf(node: VNodeLike): Record<string, unknown> {
  const style = node.props.style;
  return style && typeof style === "object" ? (style as Record<string, unknown>) : {};
}

function descendants(node: unknown, output: VNodeLike[] = []): VNodeLike[] {
  if (Array.isArray(node)) {
    for (const child of node) descendants(child, output);
    return output;
  }
  if (!isVNode(node)) return output;
  output.push(node);
  const children = node.props.children;
  if (Array.isArray(children)) descendants(children, output);
  return output;
}

function contentNodes(layers: ReturnType<typeof resolveDesign>["layers"]): VNodeLike[] {
  const output: VNodeLike[] = [];
  for (const layer of layers) {
    if (layer.kind !== "vector") continue;
    const children = (layer.node as { props?: { children?: unknown } }).props?.children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (isVNode(child)) output.push(child);
    }
  }
  return output;
}

function servicesMetrics(layers: ReturnType<typeof resolveDesign>["layers"]) {
  const service = contentNodes(layers).find(
    (node) => node.props["data-design-id"] === "services",
  );
  if (!service) return undefined;
  const style = styleOf(service);
  const nodes = descendants(service);
  const fontSizes = nodes
    .map((node) => styleOf(node).fontSize)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return {
    top: style.top,
    height: typeof style.height === "number" ? style.height : 0,
    maxFontSize: fontSizes.length ? Math.max(...fontSizes) : 0,
  };
}

const DATA_WITH_SERVICES: DesignData = {
  businessName: "Estúdio Horizonte",
  headline: "Cuidados pensados para o seu momento",
  highlight: "cuidados",
  tagline: "Agende com antecedência e receba um atendimento individual.",
  cta: "Reserve seu horário",
  whatsapp: "(11) 99999-0000",
  promo: {
    kind: "percent",
    percent: 15,
    promoLabel: "de desconto",
    promoUnit: "na primeira visita",
  },
  validUntil: "Válido até 30/11",
  services: [
    { name: "Trabalhista", price: 180, icon: "calendar-days" },
    { name: "Cível", price: 160, icon: "sparkles" },
    { name: "Consultoria", price: 140, icon: "heart-pulse" },
    { name: "Contrato", price: 120, icon: "clock" },
  ],
};

const NOMINAL_DATA: DesignData = {
  businessName: "Estúdio Horizonte",
  headline: "Uma chamada clara",
  tagline: "Atendimento cuidadoso.",
  cta: "Reserve seu horário",
  services: [
    { name: "Trabalhista", icon: "calendar-days" },
    { name: "Cível", icon: "sparkles" },
    { name: "Consultoria", icon: "heart-pulse" },
    { name: "Contrato", icon: "clock" },
  ],
};

function resolveLawFirm(
  family: (typeof FAMILIES)[number],
  format: DesignFormat,
  data: DesignData = DATA_WITH_SERVICES,
) {
  const design = findDesign(`law-firm-${family}`);
  if (!design) throw new Error(`Design ausente: law-firm-${family}`);
  return resolveDesign({
    design,
    skin: SKIN,
    data,
    format,
    advertisingRestricted: true,
  });
}

function resolveCommercial(
  family: (typeof FAMILIES)[number],
  data: DesignData,
) {
  const design = findDesign(`barbershop-${family}`);
  if (!design) throw new Error(`Design ausente: barbershop-${family}`);
  return resolveDesign({
    design,
    skin: COMMERCIAL_SKIN,
    data,
    format: "portrait",
    advertisingRestricted: false,
  });
}

describe("LAW_FIRM — listas nominais densas e conteúdo restrito", () => {
  it.each(FAMILIES)("%s preserva nomes reais e remove apenas conteúdo comercial", (family) => {
    for (const format of FORMATS) {
      const resolved = resolveLawFirm(family, format);
      const ids = contentNodes(resolved.layers).map((node) => node.props["data-design-id"]);
      const serialized = JSON.stringify(resolved.layers);

      expect(ids, `${family}/${format} serviços`).toContain("services");
      expect(ids, `${family}/${format} promoção`).not.toContain("promo");
      expect(ids, `${family}/${format} validade`).not.toContain("validUntil");
      expect(serialized).toContain("Consultoria");
      expect(serialized).not.toContain("de desconto");
      expect(serialized).not.toContain("Válido até 30/11");
    }
  });

  it.each(FAMILIES)("%s amplia a lista nominal conforme o formato", (family) => {
    const minimumHeight = {
      square: 300,
      portrait: 400,
      story: 600,
    } as const;
    for (const format of FORMATS) {
      const metrics = servicesMetrics(resolveLawFirm(family, format).layers);
      expect(metrics, `${family}/${format} bloco de serviços`).toBeDefined();
      expect(metrics!.height, `${family}/${format} altura`).toBeGreaterThanOrEqual(
        minimumHeight[format],
      );
      expect(metrics!.maxFontSize, `${family}/${format} fonte`).toBeGreaterThanOrEqual(26);
      expect(metrics!.top, `${family}/${format} topo`).toBeGreaterThanOrEqual(0);
    }
  });

  it.each(FAMILIES)("%s não renderiza nem reserva bloco sem serviços", (family) => {
    for (const format of FORMATS) {
      const resolved = resolveLawFirm(family, format, {
        businessName: "Estúdio Horizonte",
        headline: "Uma chamada clara",
        cta: "Reserve seu horário",
      });
      expect(servicesMetrics(resolved.layers), `${family}/${format}`).toBeUndefined();
      expect(JSON.stringify(resolved.layers)).not.toContain('"data-design-id":"services"');
    }
  });

  it.each(FAMILIES)("%s preserva a geometria comercial quando há preço, oferta ou validade", (family) => {
    const nominal = servicesMetrics(resolveCommercial(family, NOMINAL_DATA).layers)!;
    const priced = servicesMetrics(
      resolveCommercial(family, {
        ...NOMINAL_DATA,
        services: NOMINAL_DATA.services?.map((service, index) =>
          index === 0 ? { ...service, price: 180 } : service,
        ),
      }).layers,
    )!;
    const promotional = servicesMetrics(
      resolveCommercial(family, {
        ...NOMINAL_DATA,
        promo: {
          kind: "percent",
          percent: 15,
          promoLabel: "de desconto",
          promoUnit: "na primeira visita",
        },
      }).layers,
    )!;
    const expiring = servicesMetrics(
      resolveCommercial(family, {
        ...NOMINAL_DATA,
        validUntil: "Válido até 30/11",
      }).layers,
    )!;

    expect(priced.height).toBeLessThanOrEqual(nominal.height);
    expect(promotional.height).toBeLessThanOrEqual(nominal.height);
    expect(expiring.height).toBeLessThanOrEqual(nominal.height);
  });
});
