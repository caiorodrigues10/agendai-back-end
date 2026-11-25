/// <reference types="vitest/globals" />
/** Contrato das três famílias que densificam listas esparsas no formato story. */
import { describe, expect, it } from "vitest";
import { findDesign } from "../../catalog";
import { resolveDesign } from "../../resolve";
import { getSkin } from "../../skins";
import type { DesignData } from "../../spec";

const FAMILIES = ["poster-promo", "vale-presente", "neon-vidro"] as const;
const SKIN = getSkin("BARBERSHOP");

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

function styleOf(node: VNodeLike): Record<string, unknown> {
  const style = node.props.style;
  return style && typeof style === "object" ? (style as Record<string, unknown>) : {};
}

function resolveStory(family: (typeof FAMILIES)[number], count: number) {
  const design = findDesign(`barbershop-${family}`)!;
  const services = Array.from({ length: count }, (_, index) => ({
    name: `Serviço ${index + 1}`,
    price: index % 2 === 0 ? 80 + index * 10 : null,
    icon: "calendar-days",
  }));
  const data: DesignData = {
    businessName: "Estúdio Horizonte",
    headline: "Cuidados para o seu momento",
    highlight: "cuidados",
    tagline: "Agende com antecedência.",
    cta: "Reserve seu horário",
    whatsapp: "(11) 99999-0000",
    promo: {
      kind: "percent",
      percent: 15,
      promoLabel: "de desconto",
      promoUnit: "na primeira visita",
    },
    services,
  };
  return resolveDesign({ design, skin: SKIN, data, format: "story" });
}

function servicesMetrics(layers: ReturnType<typeof resolveStory>["layers"]) {
  let service: VNodeLike | undefined;
  for (const layer of layers) {
    if (layer.kind !== "vector") continue;
    const children = (layer.node as { props?: { children?: unknown } }).props?.children;
    if (!Array.isArray(children)) continue;
    service = children.find(
      (child): child is VNodeLike =>
        isVNode(child) && child.props["data-design-id"] === "services",
    );
    if (service) break;
  }
  if (!service) return undefined;

  const style = styleOf(service);
  const nodes = descendants(service);
  const fontSizes = nodes
    .map((node) => styleOf(node).fontSize)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const iconSizes = nodes
    .filter((node) => node.type === "svg")
    .map((node) => node.props.width)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));

  return {
    height: style.height,
    maxFontSize: fontSizes.length > 0 ? Math.max(...fontSizes) : 0,
    maxIconSize: iconSizes.length > 0 ? Math.max(...iconSizes) : 0,
  };
}

describe("story esparsas — serviços presentes ocupam espaço e ampliam a leitura", () => {
  it.each(FAMILIES)("%s amplia fonte e ícone com 1–4 serviços", (family) => {
    for (let count = 1; count <= 4; count += 1) {
      const metrics = servicesMetrics(resolveStory(family, count).layers);
      expect(metrics, `${family} sem bloco de serviços`).toBeDefined();
      expect(metrics!.maxFontSize, `${family}/${count} fonte`).toBeGreaterThanOrEqual(30);
      expect(metrics!.maxIconSize, `${family}/${count} ícone`).toBeGreaterThanOrEqual(34);
      expect(metrics!.height, `${family}/${count} altura`).toBeGreaterThanOrEqual(
        count === 1 ? 400 : 616,
      );
    }
  });

  it.each(FAMILIES)("%s não reserva bloco quando o dono não informa serviços", (family) => {
    const design = findDesign(`barbershop-${family}`)!;
    const resolved = resolveDesign({
      design,
      skin: SKIN,
      data: {
        businessName: "Estúdio Horizonte",
        headline: "Cuidados para o seu momento",
        cta: "Reserve seu horário",
      },
      format: "story",
    });

    expect(servicesMetrics(resolved.layers)).toBeUndefined();
    expect(JSON.stringify(resolved.layers)).not.toContain('"data-design-id":"services"');
  });
});
