/// <reference types="vitest/globals" />
import {
  createPostSchema,
  updatePostSchema,
  updateMediaBodySchema,
  uploadMediaFieldsSchema,
  LEGACY_POST_FIELDS,
} from "./postsSchemas";

const BARBERSHOP_ID = "00000000-0000-0000-0000-000000000001";

describe("postsSchemas — Design v3 sempre disponível", () => {
  it("create aceita os metadados e o conteúdo do Design v3", () => {
    const body = createPostSchema.parse({
      barbershopId: BARBERSHOP_ID,
      type: "announcement",
      designKey: "barbershop-ouro-escuro",
      designVersion: 1,
      designOverrides: { textScale: 1.1 },
      designContent: {
        headline: "Corte e barba",
        services: [{ name: "Corte", price: 45 }],
      },
    });

    expect(body.designKey).toBe("barbershop-ouro-escuro");
    expect(body.designVersion).toBe(1);
    expect(body.designContent?.services).toEqual([{ name: "Corte", price: 45 }]);
  });

  it("update mantém designKey opcional para posts antigos", () => {
    const body = updatePostSchema.parse({
      designContent: { headline: "Novo texto" },
    });

    expect(body.designKey).toBeUndefined();
    expect(body.designContent).toEqual({ headline: "Novo texto" });
  });

  it("rejeita estritamente os campos legados em create", () => {
    for (const field of LEGACY_POST_FIELDS) {
      expect(() =>
        createPostSchema.parse({
          barbershopId: BARBERSHOP_ID,
          type: "announcement",
          [field]: field === "priceSplit" ? { items: [] } : "agenda-aberta",
        }),
      ).toThrow();
    }
  });

  it("rejeita estritamente os campos legados em update", () => {
    for (const field of LEGACY_POST_FIELDS) {
      expect(() =>
        updatePostSchema.parse({
          [field]: field === "priceSplit" ? { items: [] } : "brand",
        }),
      ).toThrow();
    }
  });

  it("aceita a ausência dos campos legados", () => {
    const body = createPostSchema.parse({
      barbershopId: BARBERSHOP_ID,
      type: "announcement",
    });

    expect(body).not.toHaveProperty("templateKey");
    expect(body).not.toHaveProperty("paletteKey");
    expect(body).not.toHaveProperty("designOptions");
    expect(body).not.toHaveProperty("priceSplit");
  });

  it("rejeita conteúdo Design v3 fora do contrato", () => {
    expect(() =>
      createPostSchema.parse({
        barbershopId: BARBERSHOP_ID,
        type: "announcement",
        designContent: {
          services: Array.from({ length: 9 }, (_, index) => ({
            name: `Serviço ${index + 1}`,
          })),
        },
      }),
    ).toThrow();
  });
});

describe("postsSchemas — mídia da galeria (nome e preço)", () => {
  it("update aceita título com trim e preço em centavos", () => {
    const body = updateMediaBodySchema.parse({ title: "  Corte + barba  ", priceCents: 4500 });
    expect(body).toEqual({ title: "Corte + barba", priceCents: 4500 });
  });

  it("update aceita só um dos campos (opcionais e independentes)", () => {
    expect(updateMediaBodySchema.parse({ title: "Só nome" })).toEqual({ title: "Só nome" });
    expect(updateMediaBodySchema.parse({ priceCents: 1000 })).toEqual({ priceCents: 1000 });
    expect(updateMediaBodySchema.parse({})).toEqual({});
  });

  it("update limpa valor com null e vazio vira null", () => {
    expect(updateMediaBodySchema.parse({ title: null, priceCents: null })).toEqual({
      title: null,
      priceCents: null,
    });
    expect(updateMediaBodySchema.parse({ title: "   " }).title).toBeNull();
  });

  it("description NÃO faz parte do contrato da mídia (campo removido)", () => {
    const body = updateMediaBodySchema.parse({ title: "Foto", description: "texto" });
    expect(body).not.toHaveProperty("description");
  });

  it("rejeita título acima de 120 caracteres com mensagem PT-BR", () => {
    const result = updateMediaBodySchema.safeParse({ title: "x".repeat(121) });
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.issues[0].message).toBe("Máximo de 120 caracteres.");
  });

  it("rejeita preço negativo, fracionário e gigante com mensagem PT-BR", () => {
    const messages = [-1, 10.5, 100_000_001].map(priceCents => {
      const result = updateMediaBodySchema.safeParse({ priceCents });
      expect(result.success).toBe(false);
      return result.success === false ? result.error.issues[0].message : "";
    });
    expect(messages[0]).toBe("Preço não pode ser negativo.");
    expect(messages[1]).toBe("Preço inválido.");
    expect(messages[2]).toBe("Preço muito alto.");
  });

  it("upload: campos chegam como string e inGallery é enum", () => {
    expect(uploadMediaFieldsSchema.parse({ inGallery: "true", title: "Corte", priceCents: "4500" })).toEqual({
      inGallery: "true",
      title: "Corte",
      priceCents: 4500,
    });
    expect(uploadMediaFieldsSchema.parse({})).toEqual({});
    expect(uploadMediaFieldsSchema.safeParse({ inGallery: "maybe" }).success).toBe(false);
  });

  it("upload: preço vazio/não numérico e nome gigante rejeitam em PT-BR", () => {
    expect(uploadMediaFieldsSchema.parse({ priceCents: "" })).toEqual({ priceCents: undefined });
    const invalid = uploadMediaFieldsSchema.safeParse({ priceCents: "gratis" });
    expect(invalid.success === false && invalid.error.issues[0].message).toBe("Preço inválido.");
    const longName = uploadMediaFieldsSchema.safeParse({ title: "x".repeat(121) });
    expect(longName.success === false && longName.error.issues[0].message).toBe("Máximo de 120 caracteres.");
  });
});
