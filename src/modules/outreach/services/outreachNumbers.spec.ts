import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/libs/prismaClient", () => ({ prisma: { outreachSetting: { findMany } } }));

import { instanceNameFor, isOutreachInstance, sendScope } from "./outreachNumbers";
import { categoryWhere } from "./outreachScope";

describe("número próprio por categoria", () => {
  beforeEach(() => {
    vi.stubEnv("VITEST", "");
    vi.stubEnv("EVOLUTION_OUTREACH_INSTANCE_NAME", "outreach");
    findMany.mockResolvedValue([{ id: "number:cat-petshop" }]);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("usa instância separada só para quem tem número próprio", async () => {
    expect(await instanceNameFor("cat-petshop")).toBe("outreach-cat-petshop");
    expect(await instanceNameFor("cat-spa")).toBe("outreach");
    expect(await instanceNameFor("global")).toBe("outreach");
  });

  it("aceita respostas só das instâncias conhecidas", async () => {
    expect(await isOutreachInstance("outreach")).toBe(true);
    expect(await isOutreachInstance("outreach-cat-petshop")).toBe(true);
    expect(await isOutreachInstance("outreach-cat-spa")).toBe(false);
    expect(await isOutreachInstance("outra")).toBe(false);
  });

  it("separa a cota diária por número", async () => {
    expect(categoryWhere(await sendScope("cat-petshop"))).toEqual({ category: "cat-petshop" });
    expect(categoryWhere(await sendScope("global"))).toEqual({ category: { notIn: ["cat-petshop"] } });
  });
});
