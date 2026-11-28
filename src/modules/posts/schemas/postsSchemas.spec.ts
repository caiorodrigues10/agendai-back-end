/// <reference types="vitest/globals" />
import {
  createPostSchema,
  previewPostQuerySchema,
  updatePostSchema,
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

  it("não expõe mais a lista price-split como entrada de create/update/preview", () => {
    const create = createPostSchema.parse({
      barbershopId: BARBERSHOP_ID,
      type: "announcement",
      priceSplit: { items: [{ name: "Corte", price: 45 }] },
    });
    const update = updatePostSchema.parse({
      priceSplit: { items: [{ name: "Corte", price: 45 }] },
    });
    const preview = previewPostQuerySchema.parse({
      barbershopId: BARBERSHOP_ID,
      priceSplit: JSON.stringify({ items: [{ name: "Corte", price: 45 }] }),
    });

    expect(create).not.toHaveProperty("priceSplit");
    expect(update).not.toHaveProperty("priceSplit");
    expect(preview).not.toHaveProperty("priceSplit");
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
