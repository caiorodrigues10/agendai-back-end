import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { robotRunsOutside, runExternalRobot } from "./externalRobot";

const rows = vi.hoisted(() => new Map<string, unknown>());
const steps = vi.hoisted(() => ({ map: vi.fn(), receita: vi.fn(), overture: vi.fn() }));
vi.mock("./contactFinder", () => ({ findContactsStep: steps.map }));
vi.mock("./receitaImport", () => ({ importReceitaStep: steps.receita }));
vi.mock("./overtureImport", () => ({ importOvertureStep: steps.overture }));
vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    outreachSetting: {
      findUnique: async ({ where }: { where: { id: string } }) => (rows.has(where.id) ? { data: rows.get(where.id) } : null),
      upsert: async ({ where, create }: { where: { id: string }; create: { data: unknown } }) => { rows.set(where.id, create.data); },
    },
  },
}));

describe("robô fora do servidor", () => {
  beforeEach(() => {
    rows.clear();
    for (const step of Object.values(steps)) step.mockReset().mockResolvedValue(undefined);
  });

  it("marca que roda fora quando dá certo", async () => {
    expect(await robotRunsOutside()).toBe(false);
    expect(await runExternalRobot(1_000)).toEqual([]);
    expect(await robotRunsOutside()).toBe(true);
  });

  it("não tira o robô do servidor se tudo falhar", async () => {
    for (const step of Object.values(steps)) step.mockRejectedValue(new Error("sem acesso"));
    expect(await runExternalRobot(1_000)).toHaveLength(3);
    expect(await robotRunsOutside()).toBe(false);
  });

  it("para no tempo combinado mesmo com uma fonte demorada", async () => {
    steps.receita.mockReturnValue(new Promise(() => {}));
    await runExternalRobot(20);
    expect(await robotRunsOutside()).toBe(true);
  });
});
