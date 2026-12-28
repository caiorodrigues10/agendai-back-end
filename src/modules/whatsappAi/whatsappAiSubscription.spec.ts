import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
vi.mock("@/libs/prismaClient", () => ({ prisma: { barbershop: { findUnique: () => findUnique() } } }));

import { hasOwnerBotAccess } from "@/modules/whatsappOwnerBot/ownerBotSubscription";
import { hasWhatsAppAiAccess } from "./whatsappAiSubscription";

const day = 86_400_000;
const shop = (ageDays: number, status?: string, endInDays = 30, grant = false) => ({
  id: "s1",
  active: true,
  createdAt: new Date(Date.now() - ageDays * day),
  adminPlanGrant: grant ? { revokedAt: null, plan: { name: "Pro", hasDashboard: true } } : null,
  subscriptions: status
    ? [{ status, endDate: new Date(Date.now() + endInDays * day), cancelDate: null, asaasCreditCardToken: null }]
    : [],
});

describe.each([
  ["robô do dono", hasOwnerBotAccess],
  ["atendente dos clientes", hasWhatsAppAiAccess],
])("plano e %s", (_name, hasAccess) => {
  beforeEach(() => findUnique.mockReset());

  it.each([
    ["teste grátis em andamento", shop(5), true],
    ["teste grátis vencido", shop(60), false],
    ["assinatura vencida", shop(90, "ACTIVE", -1), false],
    ["pagamento atrasado", shop(90, "PAST_DUE"), false],
    ["assinatura renovada", shop(90, "ACTIVE"), true],
    ["plano liberado pelo admin", shop(90, undefined, 0, true), true],
  ])("%s", async (_case, data, expected) => {
    findUnique.mockResolvedValue(data);
    await expect(hasAccess("s1")).resolves.toBe(expected);
  });
});
