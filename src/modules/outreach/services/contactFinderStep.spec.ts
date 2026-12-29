import "reflect-metadata";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findContactsStep } from "./contactFinder";

const table = vi.hoisted(() => ({ row: null as null | { data: unknown } }));
vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    outreachSetting: {
      findUnique: async () => table.row,
      upsert: async ({ create }: { create: { data: unknown } }) => { table.row = { data: create.data }; },
    },
  },
}));

afterEach(() => vi.restoreAllMocks());

describe("ciclo do robô de contatos", () => {
  it("busca um estado por hora e salva por categoria", async () => {
    const execute = vi.fn(async () => ({ imported: 1 }));
    vi.spyOn(container, "resolve").mockReturnValue({ execute } as never);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ elements: [{ tags: { shop: "hairdresser", name: "Barbearia X", phone: "11988887777" } }] })));
    const start = 1_800_000_000_000;

    await findContactsStep(start);
    await findContactsStep(start + 5 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ category: "global", source: "OpenStreetMap SP" }));

    await findContactsStep(start + 60 * 60_000);
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ source: "OpenStreetMap MG" }));
  });
});
