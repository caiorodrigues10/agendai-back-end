/// <reference types="vitest/globals" />
/**
 * Atomicidade e concorrência do consumo de promoções (Postgres real).
 *
 * O que este teste trava:
 *
 *  1. **Preço é do servidor** — o cliente não manda preço; o agendamento grava
 *     `listPrice`/`discountAmount`/`totalPrice` e as linhas em `appointment_items`
 *     com `soma(linhas) == total`.
 *  2. **Consumo atômico** — uma promoção com `maxUses: 1` aceita **um** uso,
 *     mesmo com dois agendamentos simultâneos com o mesmo cupom. O perdedor
 *     recebe 409 `PROMOTION_LIMIT_REACHED` e `used_count` fica em 1.
 *  3. **Devolução no cancelamento** — cancelar devolve o uso
 *     (`voucher_usages.cancelled_at` + decremento de `used_count`), sem apagar
 *     o histórico.
 *
 * Requer Postgres local (docker-compose, porta 5442) — ver `npm run test:integration`.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { sign, type Secret } from "jsonwebtoken";
import auth from "@/config/auth";
import {
  createProbePrisma,
  startPostgresHarness,
  type PostgresHarness,
} from "../helpers/postgres";

function futureYmd(daysAhead: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  return d.toISOString().slice(0, 10);
}

describe("promoções — atomicidade, concorrência e devolução (Postgres real)", () => {
  let harness: PostgresHarness | undefined;
  let app: FastifyInstance;
  let closeTestApp: (a: FastifyInstance) => Promise<void>;
  let prisma: ReturnType<typeof createProbePrisma>;

  const shopId = randomUUID();
  const ownerId = randomUUID();
  const serviceId = randomUUID();
  const serviceBId = randomUUID();
  const promoId = randomUUID();
  const promoCode = "QAUNICO";

  const date = futureYmd(14);

  function authHeader() {
    const token = sign(
      { role: "OWNER", barbershopId: shopId },
      auth.secret as Secret,
      { subject: ownerId, expiresIn: "1h" }
    );
    return { authorization: `Bearer ${token}` };
  }

  /**
   * Payload de criação (o corpo **não** leva preço: quem calcula é o servidor).
   *
   * Cada concorrência usa um WhatsApp diferente: o foco é a corrida pelo
   * último uso do cupom entre **dois clientes distintos**. O mesmo WhatsApp
   * dispararia outra corrida (chave única do CRM), que não é o objeto deste
   * teste.
   */
  function payload(time: string, customerName: string, whatsapp: string) {
    return {
      barbershopId: shopId,
      serviceId,
      staffId: ownerId,
      customerName,
      whatsapp,
      date,
      time,
      couponCode: promoCode,
    };
  }

  beforeAll(async () => {
    harness = await startPostgresHarness();
    const helpers = await import("../helpers/createTestApp");
    closeTestApp = helpers.closeTestApp;
    app = await helpers.createTestApp();
    prisma = createProbePrisma();

    await prisma.barbershop.create({
      data: {
        id: shopId,
        name: "QA Promoções",
        whatsapp: "11900000051",
        timezone: "America/Sao_Paulo",
        active: true,
        operationMode: "HYBRID",
      },
    });

    await prisma.schedule.createMany({
      data: Array.from({ length: 7 }, (_, dayOfWeek) => ({
        barbershopId: shopId,
        dayOfWeek,
        isOpen: true,
        openTime: "09:00",
        closeTime: "18:00",
      })),
    });

    await prisma.user.create({
      data: {
        id: ownerId,
        name: "Dono Promoções",
        email: `promo-${ownerId}@qa.local`,
        password: "x",
        role: "OWNER",
        barbershopId: shopId,
        permissions: [],
        active: true,
      },
    });

    await prisma.service.createMany({
      data: [
        {
          id: serviceId,
          barbershopId: shopId,
          name: "Corte QA",
          price: 100,
          avgTimeMinutes: 30,
          icon: "scissors",
          active: true,
          publicBookable: true,
          commissionPercent: 10,
        },
        {
          id: serviceBId,
          barbershopId: shopId,
          name: "Barba QA",
          price: 60,
          avgTimeMinutes: 20,
          icon: "scissors",
          active: true,
          publicBookable: true,
          commissionPercent: 10,
        },
      ],
    });

    // Promoção de 10% no serviço, com UM uso só (maxUses: 1).
    await prisma.voucher.create({
      data: {
        id: promoId,
        barbershopId: shopId,
        name: "QA 10% primeira vez",
        description: "Promoção de teste",
        code: promoCode,
        type: "PERCENT",
        value: 10,
        scope: "SERVICES",
        targetIds: [serviceId],
        stackable: false,
        state: "ACTIVE",
        isActive: true,
        startAt: new Date(Date.now() - 60_000),
        // A validade cobre a data do agendamento (hoje + 14 dias).
        endAt: new Date(Date.now() + 90 * 86_400_000),
        maxUses: 1,
        usedCount: 0,
        perClientLimit: 0,
      },
    });

    await prisma.appointmentPolicy.upsert({
      where: { barbershopId: shopId },
      create: { barbershopId: shopId },
      update: {},
    });
  }, 180_000);

  afterAll(async () => {
    try {
      if (prisma) {
        await prisma.appointmentItem.deleteMany({ where: { appointment: { barbershopId: shopId } } }).catch(() => {});
        await prisma.appointment.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
        await prisma.voucherUsage.deleteMany({ where: { voucherId: promoId } }).catch(() => {});
        await prisma.voucher.deleteMany({ where: { id: promoId } }).catch(() => {});
        await prisma.commissionEntry.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
        await prisma.cashMovement.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
        await prisma.service.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
        await prisma.schedule.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
        await prisma.appointmentPolicy.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
        await prisma.barbershop.deleteMany({ where: { id: shopId } }).catch(() => {});
        await prisma.user.deleteMany({ where: { id: ownerId } }).catch(() => {});
        await prisma.$disconnect();
      }
    } catch {
      /* limpeza best-effort */
    }
    if (app && closeTestApp) await closeTestApp(app);
    if (harness) await harness.stop();
  });

  it("dois agendamentos simultâneos com o mesmo cupom: só um consome o uso", async () => {
    const [a, b] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/appointments",
        headers: authHeader(),
        payload: payload("10:00", "Cliente Simultâneo A", "11999990555"),
      }),
      app.inject({
        method: "POST",
        url: "/api/appointments",
        headers: authHeader(),
        payload: payload("11:00", "Cliente Simultâneo B", "11999990556"),
      }),
    ]);

    const statuses = [a.statusCode, b.statusCode].sort();
    // Um criou (201) e o outro recebeu 409 (limite de uso).
    expect(statuses).toEqual([201, 409]);

    const loser = a.statusCode === 409 ? a : b;
    const loserBody = JSON.parse(loser.body) as { code?: string; message?: string };
    expect(loserBody.code).toBe("PROMOTION_LIMIT_REACHED");

    const winner = a.statusCode === 201 ? a : b;
    const winnerBody = JSON.parse(winner.body) as {
      data: { id: string; totalPrice: number; listPrice: number; discountAmount: number };
    };

    // Preço calculado pelo servidor: 100 - 10% = 90.
    expect(winnerBody.data.listPrice).toBe(100);
    expect(winnerBody.data.discountAmount).toBe(10);
    expect(winnerBody.data.totalPrice).toBe(90);

    const voucher = await prisma.voucher.findUnique({ where: { id: promoId } });
    expect(voucher?.usedCount).toBe(1);

    const usages = await prisma.voucherUsage.findMany({ where: { voucherId: promoId } });
    expect(usages).toHaveLength(1);
    expect(usages[0]?.cancelledAt).toBeNull();

    // Snapshot das linhas: soma das linhas == total do agendamento.
    const items = await prisma.appointmentItem.findMany({
      where: { appointmentId: winnerBody.data.id },
      orderBy: { sortOrder: "asc" },
    });
    const sum = items
      .filter(item => item.kind !== "COMPONENT")
      .reduce((acc, item) => acc + item.finalPrice, 0);
    expect(sum).toBe(winnerBody.data.totalPrice);
    expect(items.some(item => item.promotionId === promoId)).toBe(true);
  }, 60_000);

  it("cancelar o agendamento devolve o uso da promoção", async () => {
    const appointment = await prisma.appointment.findFirst({
      where: { barbershopId: shopId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    expect(appointment).not.toBeNull();

    const res = await app.inject({
      method: "DELETE",
      url: `/api/appointments/${appointment!.id}`,
      headers: authHeader(),
    });
    expect([200, 204]).toContain(res.statusCode);

    const voucher = await prisma.voucher.findUnique({ where: { id: promoId } });
    expect(voucher?.usedCount).toBe(0);

    const usages = await prisma.voucherUsage.findMany({ where: { voucherId: promoId } });
    // O histórico permanece: o uso só é marcado como cancelado.
    expect(usages).toHaveLength(1);
    expect(usages[0]?.cancelledAt).not.toBeNull();
  }, 60_000);

  it("sem cupom o agendamento não leva desconto", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/appointments",
      headers: authHeader(),
      payload: {
        barbershopId: shopId,
        serviceId: serviceBId,
        staffId: ownerId,
        customerName: "Cliente Sem Cupom",
        whatsapp: "11999990566",
        date,
        time: "13:00",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body) as {
      data: { id: string; listPrice: number; discountAmount: number; totalPrice: number };
    };
    expect(body.data.listPrice).toBe(60);
    expect(body.data.discountAmount).toBe(0);
    expect(body.data.totalPrice).toBe(60);

    const usages = await prisma.voucherUsage.count({ where: { voucherId: promoId } });
    expect(usages).toBe(1);
  }, 60_000);
});
