import { afterAll, beforeAll, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    outreachSetting: {
      findUnique: async ({ where }: { where: { id: string } }) => (rows.has(where.id) ? { data: rows.get(where.id) } : null),
      upsert: async ({ where, create }: { where: { id: string }; create: { data: unknown } }) => rows.set(where.id, create.data),
      deleteMany: async ({ where }: { where: { id: string } }) => rows.delete(where.id),
    },
  },
}));

import { loadOutreachConfig, removeSchedule, saveSchedule } from "./numberLimit";

beforeAll(() => { process.env.OUTREACH_TEST_SETTINGS = "1"; });
afterAll(() => { delete process.env.OUTREACH_TEST_SETTINGS; });

it("cada categoria usa o próprio horário e, sem ele, o geral", async () => {
  await saveSchedule({ windowStartHour: 8, windowEndHour: 20, sendDays: [1, 6] });
  await saveSchedule({ windowStartHour: 13, windowEndHour: 17, sendDays: [2] }, "cat-spa");
  expect(await loadOutreachConfig("cat-spa")).toMatchObject({ windowStartHour: 13, windowEndHour: 17, sendDays: [2] });
  expect(await loadOutreachConfig("global")).toMatchObject({ windowStartHour: 8, sendDays: [1, 6] });
  await removeSchedule("cat-spa");
  expect(await loadOutreachConfig("cat-spa")).toMatchObject({ windowStartHour: 8, windowEndHour: 20 });
});
