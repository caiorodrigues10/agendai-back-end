/// <reference types="vitest/globals" />
/**
 * `Voucher.value` **fracionário** — 12,50% e R$ 7,35 (Postgres real).
 *
 * `vouchers.value` é `Decimal(12, 2)` no banco. O risco real não é o cálculo
 * do motor (que já tem teste unitário), mas a **ida e volta**:
 *
 *   1. o dono cria a promoção com `value: 12.5` / `value: 7.35`;
 *   2. o Prisma grava no `Decimal(12, 2)`;
 *   3. o motor lê de volta (`Number(row.value)`) e aplica o desconto;
 *   4. a cotação e o snapshot do agendamento guardam o valor exato.
 *
 * O que este teste trava:
 *  · **12,50%** de R$ 100,00 → desconto **R$ 12,50**, total **R$ 87,50**;
 *  · **R$ 7,35** de R$ 50,00 → desconto **R$ 7,35**, total **R$ 42,65**;
 *  · o valor persistido é exatamente `12.50` / `7.35` (sem `12.499999…`);
 *  · a soma das linhas == total (invariante de dinheiro);
 *  · o snapshot do agendamento guarda o desconto fracionário exato.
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

describe("Voucher.value fracionário — 12,50% e R$ 7,35", () => {
  let harness: PostgresHarness | undefined;
  let app: FastifyInstance;
  let closeTestApp: (a: FastifyInstance) => Promise<void>;
  let prisma: ReturnType<typeof createProbePrisma>;

  const shop = randomUUID();
  const owner = randomUUID();
  const service100 = randomUUID();
  const service50 = randomUUID();
  const date = futureYmd(25);

  function header() {
    const token = sign(
      { role: "OWNER", barbershopId: shop },
      auth.secret as Secret,
      { subject: owner, expiresIn: "1h" },
    );
    return { authorization: `Bearer ${token}` };
  }

  /** Cria a promoção pela **API do dono** (mesmo caminho do painel). */
  async function createPromotion(payload: {
    name: string;
    code: string;
    type: "PERCENT" | "FIXED";
    value: number;
  }): Promise<{ id: string }> {
    const res = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shop}/promotions`,
      headers: header(),
      payload: {
        barbershopId: shop,
        name: payload.name,
        code: payload.code,
        type: payload.type,
        value: payload.value,
        scope: "ALL",
        targetIds: [],
        stackable: false,
        state: "ACTIVE",
        startAt: new Date(Date.now() - 60_000).toISOString(),
        endAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
        maxUses: null,
        perClientLimit: 0,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (JSON.parse(res.body) as { data: { id: string } }).data;
  }

  beforeAll(async () => {
    harness = await startPostgresHarness();
    const helpers = await import("../helpers/createTestApp");
    closeTestApp = helpers.closeTestApp;
    app = await helpers.createTestApp();
    prisma = createProbePrisma();

    await prisma.barbershop.create({
      data: {
        id: shop,
        name: "QA Fracionário",
        whatsapp: "11900000091",
        timezone: "America/Sao_Paulo",
        active: true,
        operationMode: "HYBRID",
      },
    });
    await prisma.schedule.createMany({
      data: Array.from({ length: 7 }, (_, dayOfWeek) => ({
        barbershopId: shop,
        dayOfWeek,
        isOpen: true,
        openTime: "09:00",
        closeTime: "18:00",
      })),
    });
    await prisma.appointmentPolicy.upsert({
      where: { barbershopId: shop },
      create: { barbershopId: shop },
      update: {},
    });
    await prisma.user.create({
      data: {
        id: owner,
        name: "Dono Fracionário",
        email: `frac-${owner}@qa.local`,
        password: "x",
        role: "OWNER",
        barbershopId: shop,
        permissions: [],
        active: true,
      },
    });
    await prisma.service.createMany({
      data: [
        {
          id: service100,
          barbershopId: shop,
          name: "Corte R$ 100",
          price: 100,
          avgTimeMinutes: 30,
          icon: "scissors",
          active: true,
          publicBookable: true,
        },
        {
          id: service50,
          barbershopId: shop,
          name: "Barba R$ 50",
          price: 50,
          avgTimeMinutes: 20,
          icon: "scissors",
          active: true,
          publicBookable: true,
        },
      ],
    });
    await prisma.staffService.createMany({
      data: [
        { barbershopId: shop, staffId: owner, serviceId: service100, isActive: true },
        { barbershopId: shop, staffId: owner, serviceId: service50, isActive: true },
      ],
    });
  }, 180_000);

  afterAll(async () => {
    try {
      if (prisma) {
        await prisma.appointmentItem.deleteMany({ where: { barbershopId: shop } }).catch(() => {});
        await prisma.appointment.deleteMany({ where: { barbershopId: shop } }).catch(() => {});
        await prisma.voucherUsage.deleteMany({ where: { voucher: { barbershopId: shop } } }).catch(() => {});
        await prisma.voucher.deleteMany({ where: { barbershopId: shop } }).catch(() => {});
        await prisma.salonClient.deleteMany({ where: { barbershopId: shop } }).catch(() => {});
        await prisma.staffService.deleteMany({ where: { barbershopId: shop } }).catch(() => {});
        await prisma.service.deleteMany({ where: { barbershopId: shop } }).catch(() => {});
        await prisma.schedule.deleteMany({ where: { barbershopId: shop } }).catch(() => {});
        await prisma.appointmentPolicy.deleteMany({ where: { barbershopId: shop } }).catch(() => {});
        await prisma.barbershop.deleteMany({ where: { id: shop } }).catch(() => {});
        await prisma.user.deleteMany({ where: { id: owner } }).catch(() => {});
        await prisma.$disconnect();
      }
    } catch {
      /* limpeza best-effort */
    }
    if (app && closeTestApp) await closeTestApp(app);
    if (harness) await harness.stop();
  });

  it("12,50% de R$ 100,00 → desconto R$ 12,50, total R$ 87,50", async () => {
    await createPromotion({ name: "12,50%", code: "FRAC1250", type: "PERCENT", value: 12.5 });

    // O valor persistido é exatamente 12.50 (Decimal(12,2)), sem ruído binário.
    const stored = await prisma.voucher.findFirst({
      where: { barbershopId: shop, code: "FRAC1250" },
      select: { value: true },
    });
    expect(Number(stored!.value)).toBe(12.5);
    // No banco a coluna é `Decimal(12, 2)`: o texto preserva as 2 casas.
    const raw = await prisma.$queryRaw<{ value: string }[]>`
      SELECT value::text AS value FROM vouchers WHERE "barbershopId" = ${shop}::uuid AND code = ${"FRAC1250"}
    `;
    expect(raw[0]!.value).toBe("12.50");

    const quote = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shop}/offers/quote`,
      payload: {
        items: [{ kind: "SERVICE", refId: service100, quantity: 1 }],
        date,
        time: "10:00",
        couponCode: "FRAC1250",
      },
    });
    expect(quote.statusCode, quote.body).toBe(200);
    const body = JSON.parse(quote.body) as {
      data: {
        listTotal: number;
        discountTotal: number;
        total: number;
        lines: Array<{ listPrice: number; discountAmount: number; finalPrice: number }>;
      };
    };
    expect(body.data.listTotal).toBe(100);
    expect(body.data.discountTotal).toBe(12.5);
    expect(body.data.total).toBe(87.5);

    // Soma das linhas == total.
    const sumLines = body.data.lines.reduce((acc, line) => acc + line.finalPrice, 0);
    expect(sumLines).toBe(body.data.total);
    expect(body.data.lines[0]!.discountAmount).toBe(12.5);
  }, 60_000);

  it("R$ 7,35 de R$ 50,00 → desconto R$ 7,35, total R$ 42,65", async () => {
    await createPromotion({ name: "R$ 7,35", code: "FRAC735", type: "FIXED", value: 7.35 });

    const stored = await prisma.voucher.findFirst({
      where: { barbershopId: shop, code: "FRAC735" },
      select: { value: true },
    });
    expect(Number(stored!.value)).toBe(7.35);
    const raw = await prisma.$queryRaw<{ value: string }[]>`
      SELECT value::text AS value FROM vouchers WHERE "barbershopId" = ${shop}::uuid AND code = ${"FRAC735"}
    `;
    expect(raw[0]!.value).toBe("7.35");

    const quote = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shop}/offers/quote`,
      payload: {
        items: [{ kind: "SERVICE", refId: service50, quantity: 1 }],
        date,
        time: "11:00",
        couponCode: "FRAC735",
      },
    });
    expect(quote.statusCode, quote.body).toBe(200);
    const body = JSON.parse(quote.body) as {
      data: {
        listTotal: number;
        discountTotal: number;
        total: number;
        lines: Array<{ listPrice: number; discountAmount: number; finalPrice: number }>;
      };
    };
    expect(body.data.listTotal).toBe(50);
    expect(body.data.discountTotal).toBe(7.35);
    expect(body.data.total).toBe(42.65);

    const sumLines = body.data.lines.reduce((acc, line) => acc + line.finalPrice, 0);
    expect(sumLines).toBe(body.data.total);
    expect(body.data.lines[0]!.discountAmount).toBe(7.35);
  }, 60_000);

  it("o agendamento guarda o desconto fracionário exato no snapshot", async () => {
    const booking = await app.inject({
      method: "POST",
      url: "/api/appointments",
      headers: header(),
      payload: {
        barbershopId: shop,
        serviceId: service100,
        staffId: owner,
        customerName: "Cliente Fracionário",
        whatsapp: "11955550099",
        date,
        time: "14:00",
        couponCode: "FRAC1250",
      },
    });
    expect(booking.statusCode, booking.body).toBe(201);
    const body = JSON.parse(booking.body) as {
      data: { id: string; discountAmount: number; totalPrice: number; listPrice: number };
    };
    expect(body.data.listPrice).toBe(100);
    expect(body.data.discountAmount).toBe(12.5);
    expect(body.data.totalPrice).toBe(87.5);

    // Snapshot imutável persistido (linhas do agendamento).
    const items = await prisma.appointmentItem.findMany({
      where: { appointmentId: body.data.id },
      select: { listPrice: true, discountAmount: true, finalPrice: true, promotionCode: true },
    });
    expect(items).toHaveLength(1);
    expect(items[0]!.listPrice).toBe(100);
    expect(items[0]!.discountAmount).toBe(12.5);
    expect(items[0]!.finalPrice).toBe(87.5);
    expect(items[0]!.promotionCode).toBe("FRAC1250");
  }, 60_000);
});
