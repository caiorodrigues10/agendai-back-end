/// <reference types="vitest/globals" />
import {
  createPostSchema,
  updatePostSchema,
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
