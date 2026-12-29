import { expect, it, vi } from "vitest";

const steps = vi.hoisted(() => ({ map: vi.fn(), receita: vi.fn(), overture: vi.fn() }));
vi.mock("./siteImport", () => ({ readSitesStep: vi.fn() }));
vi.mock("./contactFinder", () => ({ findContactsStep: steps.map }));
vi.mock("./receitaImport", () => ({ importReceitaStep: steps.receita }));
vi.mock("./overtureImport", () => ({ importOvertureStep: steps.overture }));
vi.mock("@/libs/prismaClient", () => ({ prisma: { outreachSetting: { upsert: vi.fn() } } }));

import { runRobotForever } from "./externalRobot";

it("repete as fontes e segue mesmo quando uma falha", async () => {
  steps.receita.mockRejectedValue(new Error("fora do ar"));
  const report = vi.fn();
  await runRobotForever(1, () => steps.map.mock.calls.length < 3 || steps.overture.mock.calls.length < 3, report);
  expect(steps.map.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(steps.overture.mock.calls.length).toBeGreaterThan(1);
  expect(report).toHaveBeenCalledWith("Receita: fora do ar");
});
