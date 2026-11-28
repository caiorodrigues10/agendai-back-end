/// <reference types="vitest/globals" />
import { adaptPostDesign, normalizeLegacyDesignContent } from "./legacyPostAdapter";

const BARBERSHOP = {
  businessSegment: "BARBERSHOP" as const,
  name: "Barbearia Central",
  whatsapp: "11999990000",
};

describe("legacyPostAdapter", () => {
  it("atribui uma família active do segmento a um post sem designKey", () => {
    const adapted = adaptPostDesign({
      title: "Corte da semana",
      ctaText: "Agende",
      barbershop: BARBERSHOP,
    });

    expect(adapted.designKey).toBe("barbershop-ouro-escuro");
    expect(adapted.designVersion).toBe(1);
  });

  it("normaliza preço, foco e contatos sem alterar a linha persistida", () => {
    const content = normalizeLegacyDesignContent({
      title: "Tabela de preços",
      ctaText: "Fale conosco",
      designOptions: {
        focalX: 60,
        focalY: 40,
        priceSplit: {
          items: [
            { name: "Corte", price: "45,50" },
            { name: "Barba", price: 30 },
          ],
          businessName: "Studio Legacy",
          whatsapp: "11988888888",
          instagram: "@legacy",
        },
      },
      barbershop: BARBERSHOP,
    });

    expect(content).toMatchObject({
      businessName: "Studio Legacy",
      headline: "Tabela de preços",
      cta: "Fale conosco",
      whatsapp: "11988888888",
      instagram: "@legacy",
      focal: { x: 0.6, y: 0.4 },
      services: [
        { name: "Corte", price: 45.5 },
        { name: "Barba", price: 30 },
      ],
    });
  });

  it("limita CTA legado sem perder o restante do conteúdo", () => {
    const adapted = adaptPostDesign({
      title: "Post antigo",
      ctaText: "A".repeat(120),
      barbershop: BARBERSHOP,
    });

    expect(adapted.designContent).toMatchObject({
      headline: "Post antigo",
      cta: "A".repeat(60),
    });
  });

  it("normaliza preço acima do teto como sob consulta", () => {
    const content = normalizeLegacyDesignContent({
      designOptions: {
        priceSplit: {
          items: [{ name: "Corte", price: 1_000_001 }],
        },
      },
      barbershop: BARBERSHOP,
    });

    expect(content?.services).toEqual([{ name: "Corte", price: null }]);
  });

  it("remove preço e promoção da visão sintética de segmento restrito", () => {
    const adapted = adaptPostDesign({
      title: "Consulta",
      ctaText: "Agende",
      designOptions: {
        priceSplit: {
          items: [{ name: "Consulta", price: 250 }],
        },
      },
      barbershop: {
        businessSegment: "LAW_FIRM",
        name: "Advocacia Central",
        whatsapp: "11999990000",
      },
    });

    expect(adapted.designContent).toMatchObject({
      headline: "Consulta",
      services: [{ name: "Consulta" }],
    });
    expect(adapted.designContent?.services?.[0]).not.toHaveProperty("price");
  });

  it("preenche apenas campos ausentes quando há conteúdo Design v3 persistido", () => {
    const content = normalizeLegacyDesignContent({
      title: "Título legado",
      ctaText: "CTA legado",
      designContent: {
        businessName: "Nome Design v3",
        headline: "Headline Design v3",
        cta: "CTA Design v3",
        whatsapp: null,
        instagram: null,
        focal: { x: 0.2, y: 0.3 },
        services: [{ name: "Serviço Design v3", price: 20 }],
      },
      designOptions: {
        focalX: 90,
        focalY: 80,
        priceSplit: {
          items: [{ name: "Serviço legado", price: 99 }],
          businessName: "Nome legado",
          whatsapp: "11999990000",
          instagram: "@legado",
        },
      },
      barbershop: BARBERSHOP,
    });

    expect(content).toEqual({
      businessName: "Nome Design v3",
      headline: "Headline Design v3",
      cta: "CTA Design v3",
      whatsapp: null,
      instagram: null,
      focal: { x: 0.2, y: 0.3 },
      services: [{ name: "Serviço Design v3", price: 20 }],
    });
  });

  it("preserva conteúdo Design v3 já persistido", () => {
    const adapted = adaptPostDesign({
      designKey: "barbershop-editorial",
      designVersion: 1,
      designContent: { headline: "Já salvo" },
      barbershop: BARBERSHOP,
    });

    expect(adapted).toEqual({
      designKey: "barbershop-editorial",
      designVersion: 1,
      designContent: { headline: "Já salvo" },
    });
  });

  it("oferece uma família active quando a designKey salva saiu do catálogo", () => {
    const adapted = adaptPostDesign({
      designKey: "design-removido-do-catalogo",
      designVersion: 1,
      designContent: { headline: "Post antigo" },
      barbershop: BARBERSHOP,
    });

    expect(adapted.designKey).toBe("barbershop-ouro-escuro");
    expect(adapted.designVersion).toBe(1);
    expect(adapted.designContent).toMatchObject({ headline: "Post antigo" });
  });

  it("degrada com segurança quando o segmento não está disponível", () => {
    const adapted = adaptPostDesign({
      title: "Post antigo",
      ctaText: "Salvar",
    });

    expect(adapted.designKey).toBeUndefined();
    expect(adapted.designVersion).toBeUndefined();
    expect(adapted.designContent).toMatchObject({
      headline: "Post antigo",
      cta: "Salvar",
    });
  });
});
