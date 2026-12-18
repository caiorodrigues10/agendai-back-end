import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";
import { PrismaServiceAddonLinkRepository } from "@/modules/addons/infrastructure/prismaServiceAddonLinkRepository";

it("preserva isolamento serializável e contexto local na mesma conexão", async () => {
  const shop = randomUUID();
  const result = await requestContext.run({ barbershopId: shop }, () =>
    prisma.$transaction(async (tx) =>
      tx.$queryRaw<{ isolation: string; tenant: string }[]>`
        SELECT current_setting('transaction_isolation') AS isolation,
               current_setting('app.current_barbershop_id') AS tenant`,
      { isolationLevel: "Serializable" }
    )
  );
  expect(result).toEqual([{ isolation: "serializable", tenant: shop }]);
});

it("restaura os vínculos anteriores se a substituição de adicionais falhar", async () => {
  const shop = randomUUID();
  const serviceId = randomUUID();
  const addonId = randomUUID();
  const repo = new PrismaServiceAddonLinkRepository();
  await prisma.barbershop.create({
    data: {
      id: shop, name: "Teste transacional", whatsapp: "11999999999",
      services: { create: { id: serviceId, name: "Corte", price: 50, avgTimeMinutes: 30, icon: "test" } },
    },
  });
  try {
    await prisma.salonAddon.create({ data: { id: addonId, barbershopId: shop, name: "Extra", price: 10 } });
    await requestContext.run({ barbershopId: shop }, async () => {
      const original = await repo.replaceForService(shop, serviceId, [{ addonId }]);
      expect(original).toHaveLength(1);
      await expect(repo.replaceForService(shop, serviceId, [{ addonId }, { addonId }]))
        .rejects.toMatchObject({ code: "P2002" });
      expect(await repo.listByService(shop, serviceId)).toEqual(original);
    });
  } finally {
    await prisma.barbershop.delete({ where: { id: shop } });
  }
});
