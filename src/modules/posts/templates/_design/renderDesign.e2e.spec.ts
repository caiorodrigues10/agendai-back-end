/// <reference types="vitest/globals" />
/**
 * Prova E2E da Fase 2: três famílias × BARBERSHOP × três formatos pelo
 * pipeline completo (resolve → medição de foto → pool → satori/sharp).
 *
 * Valida sem abrir imagem: dimensões, bytes, MIME, hashes distintos,
 * determinismo, prévia 540 e especificações puras.
 */
import { describe, it, expect, afterAll } from "vitest";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { closePostRenderPool } from "@/shared/infra/worker/postRenderPool";
import { buildDesignSpec, renderDesign } from "./renderDesign";
import { DESIGN_FORMAT_DIMS, type DesignFormat } from "./spec";

const BARBERSHOP_DESIGNS = [
  "barbershop-ouro-escuro",
  "barbershop-editorial",
  "barbershop-neon-vidro",
] as const;
const FORMATS: DesignFormat[] = ["square", "portrait", "story"];

const data = {
  businessName: "Barbearia Central",
  headline: "Corte e barba com estilo",
  highlight: "horário marcado",
  tagline: "Você sente a diferença na primeira tesourada.",
  cta: "Agende seu horário",
  whatsapp: "(11) 99999-0000",
  instagram: "@barbeariacentral",
  address: "Av. Central, 100",
  services: [
    { name: "Corte", price: 60 },
    { name: "Barba", price: 45 },
  ],
  promo: {
    kind: "percent" as const,
    percent: 15,
    promoLabel: "de desconto",
    promoUnit: "na primeira visita",
  },
  validUntil: "Válido até 30/11",
};

afterAll(async () => {
  await closePostRenderPool();
});

describe("prova E2E — 3 famílias × BARBERSHOP × 3 formatos", () => {
  it(
    "renderiza os 9 combos com dimensões exatas, ≤400 KB e hashes distintos",
    async () => {
      const hashes: string[] = [];
      for (const designKey of BARBERSHOP_DESIGNS) {
        for (const format of FORMATS) {
          const { result, warnings } = await renderDesign({
            designKey,
            segment: "BARBERSHOP",
            data,
            format,
          });
          const { w, h } = DESIGN_FORMAT_DIMS[format];
          const meta = await sharp(result.buffer).metadata();

          expect(meta.width, `${designKey}/${format} largura`).toBe(w);
          expect(meta.height, `${designKey}/${format} altura`).toBe(h);
          expect(result.bytes, `${designKey}/${format} bytes`).toBeLessThanOrEqual(400 * 1024);
          expect(["image/jpeg", "image/png"]).toContain(result.mimeType);
          expect(
            warnings.every((warning) =>
              typeof warning.code === "string" && typeof warning.message === "string"
            )
          ).toBe(true);

          hashes.push(createHash("sha256").update(result.buffer).digest("hex"));
        }
      }
      expect(hashes).toHaveLength(9);
      expect(new Set(hashes).size).toBe(9);
    },
    120_000
  );

  it("mesmo input devolve os mesmos bytes e cacheKey", async () => {
    const input = {
      designKey: "barbershop-ouro-escuro",
      segment: "BARBERSHOP" as const,
      data,
      format: "portrait" as const,
    };
    const first = await renderDesign(input);
    const second = await renderDesign(input);
    const hash = (buffer: Buffer): string =>
      createHash("sha256").update(buffer).digest("hex");
    expect(hash(first.result.buffer)).toBe(hash(second.result.buffer));
    expect(first.spec.cacheKey).toContain("designKey=barbershop-ouro-escuro");
    expect(first.spec.cacheKey).toContain("version=1");
    expect(first.spec.cacheKey).toContain("format=portrait");
    expect(first.spec.cacheKey).toContain("data=");
    expect(second.spec.cacheKey).toBe(first.spec.cacheKey);
  }, 60_000);

  it("prévia 540 sai em JPEG com largura 540 e warnings[]", async () => {
    const { result, warnings, suggestions } = await renderDesign({
      designKey: "barbershop-ouro-escuro",
      segment: "BARBERSHOP",
      data,
      format: "portrait",
      preview: true,
    });
    const meta = await sharp(result.buffer).metadata();
    expect(result.mimeType).toBe("image/jpeg");
    expect(meta.width).toBe(540);
    expect(Math.round(meta.height ?? 0)).toBe(675);
    expect(Array.isArray(warnings)).toBe(true);
    expect(typeof suggestions).toBe("object");
    expect(result.bytes).toBeLessThan(200 * 1024);
  }, 60_000);

  it("buildDesignSpec é puro: duas chamadas produzem specs idênticos", async () => {
    const input = {
      designKey: "barbershop-neon-vidro",
      segment: "BARBERSHOP" as const,
      data,
      format: "square" as const,
    };
    const a = await buildDesignSpec(input);
    const b = await buildDesignSpec(input);
    expect(JSON.stringify(a.spec)).toBe(JSON.stringify(b.spec));
    expect(a.spec.width).toBe(1080);
    expect(a.spec.height).toBe(1080);
    expect(a.spec.fontFamilies?.length).toBeGreaterThan(0);
  });

  it("design inexistente falha cedo", async () => {
    await expect(
      buildDesignSpec({ designKey: "nao-existe", segment: "BARBERSHOP", format: "square" })
    ).rejects.toThrow(/Design desconhecido/);
  });
});

describe("gate oficial de LAW_FIRM — no pipeline de renderização", () => {
  it("remove preço, promoção e validade, mas preserva o nome da área", async () => {
    const rendered = await renderDesign({
      designKey: "law-firm-editorial",
      segment: "LAW_FIRM",
      data: {
        businessName: "Advocacia Central",
        headline: "Atendimento jurídico",
        services: [{ name: "Consultoria", price: 250 }],
        promo: {
          kind: "percent",
          percent: 20,
          promoLabel: "de desconto",
          promoUnit: "na primeira visita",
        },
        validUntil: "Válido até 30/11",
      },
      format: "portrait",
      advertisingRestricted: true,
    });

    const ids = new Set<string>();
    const texts: string[] = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const child of node) visit(child);
        return;
      }
      if (typeof node === "string") {
        texts.push(node);
        return;
      }
      if (!node || typeof node !== "object") return;
      const record = node as {
        props?: Record<string, unknown>;
        node?: unknown;
      };
      if (record.node !== undefined) visit(record.node);
      const props = record.props;
      if (!props) return;
      const id = props["data-design-id"];
      if (typeof id === "string") ids.add(id);
      const children = props.children;
      if (typeof children === "string") texts.push(children);
      else if (children !== undefined) visit(children);
    };
    visit(rendered.spec.layers);

    expect(ids).toContain("services");
    expect(ids).not.toContain("promo");
    expect(ids).not.toContain("validUntil");
    expect(texts.join(" ")).toContain("Consultoria");
    expect(texts.join(" ")).not.toContain("250");
    expect(texts.join(" ")).not.toContain("de desconto");
    expect(texts.join(" ")).not.toContain("Válido até 30/11");

    expect(rendered.result.bytes).toBeGreaterThan(0);
    expect(rendered.spec.cacheKey).toContain("advertisingRestricted=1");
    expect(rendered.spec.cacheKey).not.toContain('"price"');
    expect(rendered.spec.cacheKey).not.toContain("de desconto");
    expect(rendered.spec.cacheKey).not.toContain("validUntil");
  });
});
