/// <reference types="vitest/globals" />
/**
 * Multi-tenant — Combos, Promoções, Ofertas, Preço, Agendamento, Fila e
 * Cancelamento (Postgres real).
 *
 * O que este teste trava:
 *
 *  1. **Dois salões (A e B)** com donos, serviços, combos, promoções e
 *     agendamentos próprios.
 *  2. O dono de **A** não lê, edita, apaga, duplica, aplica nem consome
 *     combo/promoção/cupom de **B** — em **todas** as rotas:
 *     `/combos`, `/promotions`, `/offers`, `/pricing/preview`,
 *     agendamento (combo/cupom), fila e cancelamento.
 *  3. O **cupom de A não vale no salão B** (nem na cotação, nem na reserva).
 *  4. O dono de B continua operando o próprio salão (controle: 200/201).
 *
 * Status esperado do bloqueio cross-tenant: **403 ou 404** (o `where` da
 * aplicação devolve 403 e a RLS do Postgres devolve 404 — ambos são
 * "não existe para você").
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

const TENANT_A_CODE = "TENANT-A";
const TENANT_B_CODE = "TENANT-B";

describe("multi-tenant — combos/promoções/ofertas não vazam entre salões", () => {
  let harness: PostgresHarness | undefined;
  let app: FastifyInstance;
  let closeTestApp: (a: FastifyInstance) => Promise<void>;
  let prisma: ReturnType<typeof createProbePrisma>;

  const shopA = randomUUID();
  const shopB = randomUUID();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const serviceA1 = randomUUID();
  const serviceA2 = randomUUID();
  const serviceB1 = randomUUID();
  const serviceB2 = randomUUID();

  let comboA = "";
  let comboB = "";
  let comboItemB = "";
  let promoA = "";
  let promoB = "";
  let appointmentB = "";
  let queueItemB = "";

  const date = futureYmd(25);

  function headerFor(shopId: string, userId: string) {
    const token = sign(
      { role: "OWNER", barbershopId: shopId },
      auth.secret as Secret,
      { subject: userId, expiresIn: "1h" }
    );
    return { authorization: `Bearer ${token}` };
  }
  const headerA = () => headerFor(shopA, ownerA);
  const headerB = () => headerFor(shopB, ownerB);

  /** 403/404 — o recurso de outro tenant não pode ser alcançado. */
  function expectBlocked(status: number, label: string): void {
    expect([403, 404], `${label} deveria devolver 403/404 (veio ${status})`).toContain(status);
  }

  beforeAll(async () => {
    harness = await startPostgresHarness();
    const helpers = await import("../helpers/createTestApp");
    closeTestApp = helpers.closeTestApp;
    app = await helpers.createTestApp();
    prisma = createProbePrisma();

    for (const shop of [shopA, shopB]) {
      await prisma.barbershop.create({
        data: {
          id: shop,
          name: `QA Tenant ${shop === shopA ? "A" : "B"}`,
          whatsapp: shop === shopA ? "11900000071" : "11900000072",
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
    }

    await prisma.user.createMany({
      data: [
        {
          id: ownerA,
          name: "Dono A",
          email: `tenant-a-${ownerA}@qa.local`,
          password: "x",
          role: "OWNER",
          barbershopId: shopA,
          permissions: [],
          active: true,
        },
        {
          id: ownerB,
          name: "Dono B",
          email: `tenant-b-${ownerB}@qa.local`,
          password: "x",
          role: "OWNER",
          barbershopId: shopB,
          permissions: [],
          active: true,
        },
      ],
    });

    await prisma.service.createMany({
      data: [
        { id: serviceA1, barbershopId: shopA, name: "Corte A1", price: 100, avgTimeMinutes: 30, icon: "scissors", active: true, publicBookable: true },
        { id: serviceA2, barbershopId: shopA, name: "Barba A2", price: 60, avgTimeMinutes: 20, icon: "scissors", active: true, publicBookable: true },
        { id: serviceB1, barbershopId: shopB, name: "Corte B1", price: 120, avgTimeMinutes: 30, icon: "scissors", active: true, publicBookable: true },
        { id: serviceB2, barbershopId: shopB, name: "Barba B2", price: 80, avgTimeMinutes: 20, icon: "scissors", active: true, publicBookable: true },
      ],
    });

    await prisma.staffService.createMany({
      data: [
        { barbershopId: shopA, staffId: ownerA, serviceId: serviceA1, isActive: true },
        { barbershopId: shopA, staffId: ownerA, serviceId: serviceA2, isActive: true },
        { barbershopId: shopB, staffId: ownerB, serviceId: serviceB1, isActive: true },
        { barbershopId: shopB, staffId: ownerB, serviceId: serviceB2, isActive: true },
      ],
    });

    // ─── Combos (um por salão) ───────────────────────────────────────────────
    const comboARes = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopA}/combos`,
      headers: headerA(),
      payload: {
        barbershopId: shopA,
        name: "Combo do A",
        comboPrice: 140,
        discountPercent: null,
        items: [
          { serviceId: serviceA1, sortOrder: 0 },
          { serviceId: serviceA2, sortOrder: 1 },
        ],
      },
    });
    expect(comboARes.statusCode, comboARes.body).toBe(201);
    comboA = (JSON.parse(comboARes.body) as { data: { id: string } }).data.id;

    const comboBRes = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopB}/combos`,
      headers: headerB(),
      payload: {
        barbershopId: shopB,
        name: "Combo do B",
        comboPrice: 180,
        discountPercent: null,
        items: [
          { serviceId: serviceB1, sortOrder: 0 },
          { serviceId: serviceB2, sortOrder: 1 },
        ],
      },
    });
    expect(comboBRes.statusCode, comboBRes.body).toBe(201);
    const comboBData = JSON.parse(comboBRes.body) as { data: { id: string; items: Array<{ id: string }> } };
    comboB = comboBData.data.id;
    comboItemB = comboBData.data.items[0]!.id;

    // ─── Promoções/cupons (um por salão) ────────────────────────────────────
    const promoARes = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopA}/promotions`,
      headers: headerA(),
      payload: {
        name: "Cupom do A",
        code: TENANT_A_CODE,
        type: "PERCENT",
        value: 10,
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
    expect(promoARes.statusCode, promoARes.body).toBe(201);
    promoA = (JSON.parse(promoARes.body) as { data: { id: string } }).data.id;

    const promoBRes = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopB}/promotions`,
      headers: headerB(),
      payload: {
        name: "Cupom do B",
        code: TENANT_B_CODE,
        type: "PERCENT",
        value: 10,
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
    expect(promoBRes.statusCode, promoBRes.body).toBe(201);
    promoB = (JSON.parse(promoBRes.body) as { data: { id: string } }).data.id;

    // ─── Agendamento e item de fila do B (para os bloqueios abaixo) ─────────
    const aptB = await prisma.appointment.create({
      data: {
        barbershopId: shopB,
        serviceId: serviceB1,
        staffId: ownerB,
        customerName: "Cliente do B",
        whatsapp: "11955550099",
        date: new Date(`${date}T00:00:00.000Z`),
        time: "11:00",
        status: "CONFIRMED",
      },
    });
    appointmentB = aptB.id;

    const queueB = await prisma.queueItem.create({
      data: {
        barbershopId: shopB,
        serviceId: serviceB1,
        customerId: randomUUID(),
        customerName: "Fila do B",
        whatsapp: "11955550098",
        status: "WAITING",
      },
    });
    queueItemB = queueB.id;
  }, 180_000);

  afterAll(async () => {
    try {
      if (prisma) {
        await prisma.appointmentItem.deleteMany({ where: { appointment: { barbershopId: { in: [shopA, shopB] } } } }).catch(() => {});
        await prisma.appointment.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.voucherUsage.deleteMany({ where: { voucher: { barbershopId: { in: [shopA, shopB] } } } }).catch(() => {});
        await prisma.voucher.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.comboItem.deleteMany({ where: { combo: { barbershopId: { in: [shopA, shopB] } } } }).catch(() => {});
        await prisma.serviceCombo.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.queueItem.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.staffService.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.commissionEntry.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.cashMovement.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.service.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.schedule.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.appointmentPolicy.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.barbershop.deleteMany({ where: { id: { in: [shopA, shopB] } } }).catch(() => {});
        await prisma.user.deleteMany({ where: { id: { in: [ownerA, ownerB] } } }).catch(() => {});
        await prisma.$disconnect();
      }
    } catch {
      /* limpeza best-effort */
    }
    if (app && closeTestApp) await closeTestApp(app);
    if (harness) await harness.stop();
  });

  // ─── Listagens ──────────────────────────────────────────────────────────

  it("lista de combos: A só vê os próprios (nada do B)", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopA}/combos`,
      headers: headerA(),
    });
    expect(res.statusCode, res.body).toBe(200);
    const ids = (JSON.parse(res.body) as { data: Array<{ id: string }> }).data.map((c) => c.id);
    expect(ids).toContain(comboA);
    expect(ids).not.toContain(comboB);
  });

  it("lista de promoções: A só vê as próprias (nada do B)", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopA}/promotions`,
      headers: headerA(),
    });
    expect(res.statusCode, res.body).toBe(200);
    const ids = (JSON.parse(res.body) as { data: Array<{ id: string }> }).data.map((p) => p.id);
    expect(ids).toContain(promoA);
    expect(ids).not.toContain(promoB);
  });

  it("ofertas públicas: a lista do salão B não traz o combo/promoção de A", async () => {
    const res = await app.inject({ method: "GET", url: `/api/barbershops/${shopB}/offers` });
    expect(res.statusCode, res.body).toBe(200);
    const body = JSON.parse(res.body) as {
      data: { combos: Array<{ id: string }>; promotions: Array<{ id: string; code: string | null }> };
    };
    expect(body.data.combos.map((c) => c.id)).toContain(comboB);
    expect(body.data.combos.map((c) => c.id)).not.toContain(comboA);
    expect(body.data.promotions.map((p) => p.code)).toContain(TENANT_B_CODE);
    expect(body.data.promotions.map((p) => p.code)).not.toContain(TENANT_A_CODE);
  });

  // ─── Combos: escrita cross-tenant ───────────────────────────────────────

  it("A não edita, apaga, duplica nem altera itens do combo de B", async () => {
    const update = await app.inject({
      method: "PATCH",
      url: `/api/barbershops/${shopA}/combos/${comboB}`,
      headers: headerA(),
      payload: { name: " sequestrado" },
    });
    expectBlocked(update.statusCode, "PATCH combo de B");

    const duplicate = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopA}/combos/${comboB}/duplicate`,
      headers: headerA(),
    });
    expectBlocked(duplicate.statusCode, "duplicate combo de B");

    const addItem = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopA}/combos/${comboB}/items`,
      headers: headerA(),
      payload: { serviceId: serviceA1, sortOrder: 5 },
    });
    expectBlocked(addItem.statusCode, "add item no combo de B");

    const removeItem = await app.inject({
      method: "DELETE",
      url: `/api/barbershops/${shopA}/combos/${comboB}/items/${comboItemB}`,
      headers: headerA(),
    });
    expectBlocked(removeItem.statusCode, "remove item do combo de B");

    const remove = await app.inject({
      method: "DELETE",
      url: `/api/barbershops/${shopA}/combos/${comboB}`,
      headers: headerA(),
    });
    expectBlocked(remove.statusCode, "DELETE combo de B");

    // Nada mudou no banco de B.
    const stored = await prisma.serviceCombo.findUnique({
      where: { id: comboB },
      select: { name: true, deletedAt: true, items: { select: { id: true } } },
    });
    expect(stored?.name).toBe("Combo do B");
    expect(stored?.deletedAt).toBeNull();
    expect(stored?.items.map((i) => i.id)).toContain(comboItemB);
    expect(stored?.items).toHaveLength(2);
  }, 60_000);

  // ─── Promoções: leitura/escrita cross-tenant ────────────────────────────

  it("A não lê, edita, ativa, pausa, duplica, apaga nem lista usos da promoção de B", async () => {
    const detail = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopA}/promotions/${promoB}`,
      headers: headerA(),
    });
    expectBlocked(detail.statusCode, "GET promoção de B");

    const update = await app.inject({
      method: "PATCH",
      url: `/api/barbershops/${shopA}/promotions/${promoB}`,
      headers: headerA(),
      payload: { name: " sequestrada" },
    });
    expectBlocked(update.statusCode, "PATCH promoção de B");

    for (const action of ["activate", "pause", "duplicate"]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/barbershops/${shopA}/promotions/${promoB}/${action}`,
        headers: headerA(),
      });
      expectBlocked(res.statusCode, `${action} promoção de B`);
    }

    const usages = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopA}/promotions/${promoB}/usages`,
      headers: headerA(),
    });
    expectBlocked(usages.statusCode, "GET usos da promoção de B");

    const remove = await app.inject({
      method: "DELETE",
      url: `/api/barbershops/${shopA}/promotions/${promoB}`,
      headers: headerA(),
    });
    expectBlocked(remove.statusCode, "DELETE promoção de B");

    const stored = await prisma.voucher.findUnique({
      where: { id: promoB },
      select: { name: true, deletedAt: true, state: true },
    });
    expect(stored?.name).toBe("Cupom do B");
    expect(stored?.deletedAt).toBeNull();
    expect(stored?.state).toBe("ACTIVE");
  }, 60_000);

  // ─── Preço (preview do dono) ────────────────────────────────────────────

  it("preview de preço: A não abre a vitrine do salão B", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopB}/pricing/preview`,
      headers: headerA(),
      payload: {
        items: [{ kind: "SERVICE", refId: serviceB1, quantity: 1 }],
        date,
        time: "10:00",
      },
    });
    expectBlocked(res.statusCode, "preview do salão B");
  });

  it("preview de preço: o dono de B não consegue cotar o combo de A", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopB}/pricing/preview`,
      headers: headerB(),
      payload: {
        items: [{ kind: "COMBO", refId: comboA, quantity: 1 }],
        date,
        time: "10:00",
      },
    });
    expect([400, 404], `preview de combo alheio (veio ${res.statusCode})`).toContain(res.statusCode);
    expect(res.body).not.toContain("Combo do A");
  });

  it("preview de preço: controle — o dono do salão cotar o próprio combo", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopA}/pricing/preview`,
      headers: headerA(),
      payload: {
        items: [{ kind: "COMBO", refId: comboA, quantity: 1 }],
        date,
        time: "10:00",
      },
    });
    expect(res.statusCode, res.body).toBe(200);
  }, 60_000);

  // ─── Agendamento ────────────────────────────────────────────────────────

  it("agendamento: A não agenda o combo de B", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/appointments",
      headers: headerA(),
      payload: {
        barbershopId: shopA,
        comboId: comboB,
        staffId: ownerA,
        customerName: "Cliente Cross",
        whatsapp: "11955550011",
        date,
        time: "10:00",
      },
    });
    expect([400, 404], `agendar combo de B (veio ${res.statusCode})`).toContain(res.statusCode);
  }, 60_000);

  it("agendamento: A não usa o cupom de B (recusa explícita, sem cobrar preço de tabela)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/appointments",
      headers: headerA(),
      payload: {
        barbershopId: shopA,
        serviceId: serviceA1,
        staffId: ownerA,
        customerName: "Cliente Cupom Cross",
        whatsapp: "11955550012",
        date,
        time: "12:00",
        couponCode: TENANT_B_CODE,
      },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.body).toContain("PROMOTION_CODE_NOT_FOUND");
  }, 60_000);

  it("cupom de A não vale no salão B: cotação e reserva", async () => {
    // Cotação pública do salão B com o cupom de A → sem desconto.
    const quote = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopB}/offers/quote`,
      payload: {
        items: [{ kind: "SERVICE", refId: serviceB1, quantity: 1 }],
        date,
        time: "10:00",
        couponCode: TENANT_A_CODE,
      },
    });
    expect(quote.statusCode, quote.body).toBe(200);
    const quoteBody = JSON.parse(quote.body) as {
      data: { listTotal: number; discountTotal: number; total: number };
    };
    expect(quoteBody.data.discountTotal).toBe(0);
    expect(quoteBody.data.total).toBe(quoteBody.data.listTotal);

    // Validação do cupom no salão B → inválido.
    const coupon = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopB}/offers/coupon`,
      payload: { code: TENANT_A_CODE, date, time: "10:00" },
    });
    expect(coupon.statusCode, coupon.body).toBe(200);
    expect((JSON.parse(coupon.body) as { data: { valid: boolean } }).data.valid).toBe(false);

    // Reserva no salão B com o cupom de A → recusada.
    const booking = await app.inject({
      method: "POST",
      url: "/api/appointments",
      headers: headerB(),
      payload: {
        barbershopId: shopB,
        serviceId: serviceB1,
        staffId: ownerB,
        customerName: "Cliente Cupom Alheio",
        whatsapp: "11955550013",
        date,
        time: "13:00",
        couponCode: TENANT_A_CODE,
      },
    });
    expect(booking.statusCode, booking.body).toBe(400);
    expect(booking.body).toContain("PROMOTION_CODE_NOT_FOUND");
  }, 60_000);

  // ─── Fila ───────────────────────────────────────────────────────────────

  it("fila: A não muda nem apaga o item de fila de B", async () => {
    const update = await app.inject({
      method: "PATCH",
      url: `/api/queue/${queueItemB}`,
      headers: headerA(),
      payload: { status: "in_chair" },
    });
    expectBlocked(update.statusCode, "PATCH item de fila de B");

    const remove = await app.inject({
      method: "DELETE",
      url: `/api/queue/${queueItemB}`,
      headers: headerA(),
    });
    expectBlocked(remove.statusCode, "DELETE item de fila de B");

    const stored = await prisma.queueItem.findUnique({
      where: { id: queueItemB },
      select: { status: true, calledAt: true, archivedAt: true },
    });
    expect(stored?.status).toBe("WAITING");
    expect(stored?.calledAt).toBeNull();
    expect(stored?.archivedAt).toBeNull();
  }, 60_000);

  // ─── Cancelamento ───────────────────────────────────────────────────────

  it("cancelamento: A não cancela o agendamento de B (e não devolve o cupom de B)", async () => {
    // Consumo real do cupom de B no agendamento de B.
    const booking = await app.inject({
      method: "POST",
      url: "/api/appointments",
      headers: headerB(),
      payload: {
        barbershopId: shopB,
        serviceId: serviceB1,
        staffId: ownerB,
        customerName: "Cliente Cancelamento",
        whatsapp: "11955550014",
        date,
        time: "15:00",
        couponCode: TENANT_B_CODE,
      },
    });
    expect(booking.statusCode, booking.body).toBe(201);
    const bookingId = (JSON.parse(booking.body) as { data: { id: string } }).data.id;

    const usageBefore = await prisma.voucherUsage.count({
      where: { voucherId: promoB, cancelledAt: null },
    });
    expect(usageBefore).toBe(1);

    // Dono de A tenta cancelar o agendamento de B.
    const cancel = await app.inject({
      method: "DELETE",
      url: `/api/appointments/${bookingId}`,
      headers: headerA(),
    });
    expectBlocked(cancel.statusCode, "DELETE agendamento de B");

    const stored = await prisma.appointment.findUnique({
      where: { id: bookingId },
      select: { status: true },
    });
    expect(stored?.status).toBe("CONFIRMED");

    const usageAfter = await prisma.voucherUsage.count({
      where: { voucherId: promoB, cancelledAt: null },
    });
    expect(usageAfter).toBe(1);

    // Dono de B cancela o próprio agendamento → devolve o uso.
    const cancelOwn = await app.inject({
      method: "DELETE",
      url: `/api/appointments/${bookingId}`,
      headers: headerB(),
    });
    expect([200, 204], cancelOwn.body).toContain(cancelOwn.statusCode);
    const usageRefunded = await prisma.voucherUsage.count({
      where: { voucherId: promoB, cancelledAt: null },
    });
    expect(usageRefunded).toBe(0);
  }, 60_000);

  // ─── Controle final: os dois donos continuam operando ───────────────────

  it("controle: cada dono opera o próprio salão", async () => {
    const listA = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopA}/combos`,
      headers: headerA(),
    });
    expect(listA.statusCode).toBe(200);

    const listB = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopB}/combos`,
      headers: headerB(),
    });
    expect(listB.statusCode).toBe(200);
    expect((JSON.parse(listB.body) as { data: Array<{ id: string }> }).data.map((c) => c.id)).toContain(comboB);

    const ownCancel = await app.inject({
      method: "DELETE",
      url: `/api/appointments/${appointmentB}`,
      headers: headerB(),
    });
    expect([200, 204], ownCancel.body).toContain(ownCancel.statusCode);
  }, 60_000);
});
