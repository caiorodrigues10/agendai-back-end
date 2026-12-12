import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { requestContext } from "@/shared/infra/http/requestContext";
import { createProbePrisma, startPostgresHarness, type PostgresHarness } from "../helpers/postgres";

const home = randomUUID();
const unit = randomUUID();
const owner = randomUUID();
const otherOwner = randomUUID();
const organizationId = randomUUID();
const device = {
  endpoint: "https://fcm.googleapis.com/fcm/send/" + randomUUID(),
  keys: { auth: "x".repeat(22), p256dh: "y".repeat(87) },
};

let harness: PostgresHarness;
let db: ReturnType<typeof createProbePrisma>;
let service: typeof import("@/modules/notifications/services/pushNotificationService");

beforeAll(async () => {
  harness = await startPostgresHarness();
  db = createProbePrisma();
  service = await import("@/modules/notifications/services/pushNotificationService");
  await db.barbershop.createMany({
    data: [
      { id: home, name: "Push matriz", whatsapp: "11900000071" },
      { id: unit, name: "Push filial", whatsapp: "11900000072" },
    ],
  });
  await db.user.createMany({
    data: [owner, otherOwner].map((id, index) => ({
      id, name: "Dono", password: "x", email: id + "@qa.local", role: "OWNER" as const,
      barbershopId: index ? unit : home,
    })),
  });
  await db.organization.create({
    data: {
      id: organizationId, ownerId: owner, slug: organizationId, name: "Push QA",
      members: { create: { userId: owner, role: "OWNER", acceptedAt: new Date() } },
      barbershops: { connect: [{ id: home }, { id: unit }] },
    },
  });
}, 120_000);

afterAll(async () => {
  try {
    if (db) {
      await db.pushSubscription.deleteMany({ where: { endpoint: device.endpoint } });
      await db.organization.deleteMany({ where: { id: organizationId } });
      await db.user.deleteMany({ where: { id: { in: [owner, otherOwner] } } });
      await db.barbershop.deleteMany({ where: { id: { in: [home, unit] } } });
    }
  } finally {
    await db?.$disconnect();
    const { disconnectPrisma } = await import("@/libs/prismaClient");
    await disconnectPrisma();
    await harness?.stop();
  }
});

it("revalidates a multi-unit owner, rolls back a failed transfer and isolates a shared browser", async () => {
  await requestContext.run({ barbershopId: unit }, async () => {
    const enabled = (id: string) => service.isDeviceEnabled(unit, id, device.endpoint);
    await service.subscribeDevice(owner, unit, device);
    expect(await enabled(owner)).toBe(true);
    expect(await enabled(otherOwner)).toBe(false);
    expect(await service.isDeviceEnabled(home, owner, device.endpoint)).toBe(false);

    // A chave estrangeira falha após o delete. O vínculo antigo precisa sobreviver ao rollback.
    await expect(service.subscribeDevice(randomUUID(), unit, device)).rejects.toMatchObject({ code: "P2003" });
    expect(await enabled(owner)).toBe(true);

    await db.organizationMember.deleteMany({ where: { organizationId, userId: owner } });
    expect(await enabled(owner)).toBe(false);

    await service.subscribeDevice(otherOwner, unit, device);
    expect(await enabled(otherOwner)).toBe(true);
    expect(await db.pushSubscription.count({ where: { endpoint: device.endpoint } })).toBe(1);
    await db.user.update({ where: { id: otherOwner }, data: { active: false } });
    expect(await enabled(otherOwner)).toBe(false);
  });
});
