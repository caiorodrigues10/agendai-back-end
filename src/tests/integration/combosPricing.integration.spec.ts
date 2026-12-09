/// <reference types="vitest/globals" />
/**
 * Combos — preço do servidor, snapshot no agendamento e promoções (Postgres real).
 *
 * O que este teste trava:
 *
 *  1. **Preço é do servidor** — o cadastro do combo envia **apenas ids**;
 *     `originalPrice`/`discountedPrice` de cada item são calculados no servidor
 *     (preço de tabela + rateio proporcional do preço do combo).
 *  2. **Adicionar serviço reprecifica** — o rateio dos itens é recalculado
 *     quando a lista de serviços muda (entra/sai), sem preço vindo do cliente.
 *  3. **Snapshot do agendamento** — `listPrice`/`discountAmount`/`totalPrice`,
 *     `comboId`/`comboName` e as linhas em `appointment_items` (COMBO +
 *     COMPONENT) com `soma(linhas) == total`.
 *  4. **Promoção no combo** — escopo `SERVICES` **não** alcança o combo;
 *     escopo `COMBOS` (com o id do combo como alvo) **aplica**.
 *  5. **Edição sincroniza os itens** — o PATCH aceita `items` (troca os
 *     serviços e reprecifica no servidor, com a soma fechando no `comboPrice`);
 *     PATCH **sem** `items` não toca nos itens.
 *  6. **Percentual → preço do servidor** — com `discountPercent` preenchido,
 *     o `comboPrice` gravado é Σ tabela − % (o valor do corpo é ignorado);
 *     no modo fixo continua vindo do corpo.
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

describe("combos — preço do servidor, snapshot e promoções (Postgres real)", () => {
  let harness: PostgresHarness | undefined;
  let app: FastifyInstance;
  let closeTestApp: (a: FastifyInstance) => Promise<void>;
  let prisma: ReturnType<typeof createProbePrisma>;

  const shopId = randomUUID();
  const ownerId = randomUUID();
  const serviceA = randomUUID();
  const serviceB = randomUUID();
  const serviceC = randomUUID();
  /** Id do combo criado pela API no primeiro teste. */
  let comboId = "";

  const date = futureYmd(21);
  const COMBO_PRICE = 140;

  function authHeader() {
    const token = sign(
      { role: "OWNER", barbershopId: shopId },
      auth.secret as Secret,
      { subject: ownerId, expiresIn: "1h" }
    );
    return { authorization: `Bearer ${token}` };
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
        name: "QA Combos",
        whatsapp: "11900000061",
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
        name: "Dono Combos",
        email: `combo-${ownerId}@qa.local`,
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
          id: serviceA,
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
          id: serviceB,
          barbershopId: shopId,
          name: "Barba QA",
          price: 60,
          avgTimeMinutes: 20,
          icon: "scissors",
          active: true,
          publicBookable: true,
          commissionPercent: 10,
        },
        {
          id: serviceC,
          barbershopId: shopId,
          name: "Sobrancelha QA",
          price: 40,
          avgTimeMinutes: 15,
          icon: "scissors",
          active: true,
          publicBookable: true,
          commissionPercent: 10,
        },
      ],
    });

    // O profissional do combo precisa atender a TODOS os serviços (interseção).
    await prisma.staffService.createMany({
      data: [serviceA, serviceB, serviceC].map((serviceId) => ({
        barbershopId: shopId,
        staffId: ownerId,
        serviceId,
        isActive: true,
      })),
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
        await prisma.voucherUsage.deleteMany({ where: { voucher: { barbershopId: shopId } } }).catch(() => {});
        await prisma.voucher.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
        await prisma.comboItem.deleteMany({ where: { combo: { barbershopId: shopId } } }).catch(() => {});
        await prisma.serviceCombo.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
        await prisma.staffService.deleteMany({ where: { barbershopId: shopId } }).catch(() => {});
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

  it("cria o combo com 2 serviços e calcula os preços no servidor", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopId}/combos`,
      headers: authHeader(),
      // O corpo leva **apenas ids** — nenhum preço.
      payload: {
        barbershopId: shopId,
        name: "Combo QA",
        comboPrice: COMBO_PRICE,
        discountPercent: null,
        items: [
          { serviceId: serviceA, sortOrder: 0 },
          { serviceId: serviceB, sortOrder: 1 },
        ],
      },
    });
    expect(res.statusCode, res.body).toBe(201);

    const body = JSON.parse(res.body) as {
      data: {
        id: string;
        comboPrice: number;
        items: Array<{
          serviceId: string;
          originalPrice: number;
          discountedPrice: number;
        }>;
      };
    };
    expect(body.data.id).toBeTruthy();
    comboId = body.data.id;

    const byService = new Map(body.data.items.map((item) => [item.serviceId, item]));
    // Preço de tabela = preço do serviço no catálogo.
    expect(byService.get(serviceA)?.originalPrice).toBe(100);
    expect(byService.get(serviceB)?.originalPrice).toBe(60);
    // Rateio proporcional: 140 * 100/160 = 87.50 | 140 * 60/160 = 52.50.
    expect(byService.get(serviceA)?.discountedPrice).toBe(87.5);
    expect(byService.get(serviceB)?.discountedPrice).toBe(52.5);

    const sum = body.data.items.reduce((acc, item) => acc + item.discountedPrice, 0);
    expect(sum).toBe(COMBO_PRICE);
  }, 60_000);

  it("adiciona um serviço sem enviar preço e reprecifica os itens", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopId}/combos/${comboId}/items`,
      headers: authHeader(),
      // Sem preço no corpo: o servidor calcula e reprecifica os itens.
      payload: { serviceId: serviceC, sortOrder: 2 },
    });
    expect(res.statusCode).toBe(201);

    const after = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopId}/combos`,
      headers: authHeader(),
    });
    const afterBody = JSON.parse(after.body) as {
      data: Array<{ id: string; items: Array<{ serviceId: string; originalPrice: number; discountedPrice: number }> }>;
    };
    const updated = afterBody.data.find((item) => item.id === comboId)!;
    expect(updated.items).toHaveLength(3);

    const byService = new Map(updated.items.map((item) => [item.serviceId, item]));
    expect(byService.get(serviceA)?.originalPrice).toBe(100);
    expect(byService.get(serviceB)?.originalPrice).toBe(60);
    expect(byService.get(serviceC)?.originalPrice).toBe(40);
    // Novo rateio sobre a soma de 200: 70 + 42 + 28 = 140.
    expect(byService.get(serviceA)?.discountedPrice).toBe(70);
    expect(byService.get(serviceB)?.discountedPrice).toBe(42);
    expect(byService.get(serviceC)?.discountedPrice).toBe(28);

    const sum = updated.items.reduce((acc, item) => acc + item.discountedPrice, 0);
    expect(sum).toBe(COMBO_PRICE);

    // A soma no banco também fecha.
    const rows = await prisma.comboItem.findMany({
      where: { comboId },
      select: { originalPrice: true, discountedPrice: true },
    });
    expect(rows.reduce((acc, row) => acc + row.discountedPrice, 0)).toBe(COMBO_PRICE);
  }, 60_000);

  it("agenda o combo: snapshot do preço, das linhas e do nome do combo", async () => {
    const list = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopId}/combos`,
      headers: authHeader(),
    });
    const listBody = JSON.parse(list.body) as { data: Array<{ id: string; name: string }> };
    const combo = listBody.data[0];

    const res = await app.inject({
      method: "POST",
      url: "/api/appointments",
      headers: authHeader(),
      payload: {
        barbershopId: shopId,
        comboId: combo.id,
        staffId: ownerId,
        customerName: "Cliente Combo",
        whatsapp: "11999990777",
        date,
        time: "10:00",
      },
    });
    expect(res.statusCode).toBe(201);

    const body = JSON.parse(res.body) as {
      data: {
        id: string;
        serviceId: string;
        listPrice: number;
        discountAmount: number;
        totalPrice: number;
        comboId: string;
        comboName: string;
        items: Array<{ kind: string; finalPrice: number; serviceId: string | null }>;
      };
    };

    expect(body.data.listPrice).toBe(COMBO_PRICE);
    expect(body.data.discountAmount).toBe(0);
    expect(body.data.totalPrice).toBe(COMBO_PRICE);
    expect(body.data.comboId).toBe(combo.id);
    expect(body.data.comboName).toBe(combo.name);
    // `serviceId` legado = primeiro componente do combo (por sortOrder).
    expect(body.data.serviceId).toBe(serviceA);

    const comboLine = body.data.items.find((item) => item.kind === "COMBO");
    expect(comboLine?.finalPrice).toBe(COMBO_PRICE);
    const components = body.data.items.filter((item) => item.kind === "COMPONENT");
    expect(components).toHaveLength(3);

    // Soma das linhas (sem contar o detalhamento) == total do agendamento.
    const sum = body.data.items
      .filter((item) => item.kind !== "COMPONENT")
      .reduce((acc, item) => acc + item.finalPrice, 0);
    expect(sum).toBe(body.data.totalPrice);

    const stored = await prisma.appointment.findUnique({
      where: { id: body.data.id },
      select: {
        listPrice: true,
        totalPrice: true,
        comboId: true,
        comboName: true,
        pricingSnapshot: true,
      },
    });
    expect(stored?.listPrice).toBe(COMBO_PRICE);
    expect(stored?.totalPrice).toBe(COMBO_PRICE);
    expect(stored?.comboId).toBe(combo.id);
    expect(stored?.pricingSnapshot).not.toBeNull();
  }, 60_000);

  it("promoção de serviço não alcança o combo; promoção de combo aplica", async () => {
    // Promoção de SERVIÇO (10%) — não deve entrar no combo.
    const servicePromoId = randomUUID();
    await prisma.voucher.create({
      data: {
        id: servicePromoId,
        barbershopId: shopId,
        name: "QA 10% serviço",
        type: "PERCENT",
        value: 10,
        scope: "SERVICES",
        targetIds: [serviceA],
        stackable: false,
        state: "ACTIVE",
        isActive: true,
        startAt: new Date(Date.now() - 60_000),
        endAt: new Date(Date.now() + 90 * 86_400_000),
        maxUses: null,
        usedCount: 0,
        perClientLimit: 0,
      },
    });

    // Promoção de COMBO (10%) — deve aplicar no combo.
    const comboPromoId = randomUUID();
    await prisma.voucher.create({
      data: {
        id: comboPromoId,
        barbershopId: shopId,
        name: "QA 10% combo",
        type: "PERCENT",
        value: 10,
        scope: "COMBOS",
        targetIds: [comboId],
        stackable: false,
        state: "ACTIVE",
        isActive: true,
        startAt: new Date(Date.now() - 60_000),
        endAt: new Date(Date.now() + 90 * 86_400_000),
        maxUses: null,
        usedCount: 0,
        perClientLimit: 0,
      },
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/appointments",
      headers: authHeader(),
      payload: {
        barbershopId: shopId,
        comboId,
        staffId: ownerId,
        customerName: "Cliente Promo Combo",
        whatsapp: "11999990778",
        date,
        time: "14:00",
      },
    });
    expect(res.statusCode).toBe(201);

    const body = JSON.parse(res.body) as {
      data: {
        listPrice: number;
        discountAmount: number;
        totalPrice: number;
        promotionId: string | null;
        promotionName: string | null;
      };
    };
    expect(body.data.listPrice).toBe(COMBO_PRICE);
    // Só a promoção de COMBO entra: 140 - 10% = 126.
    expect(body.data.discountAmount).toBe(14);
    expect(body.data.totalPrice).toBe(126);
    expect(body.data.promotionId).toBe(comboPromoId);
    expect(body.data.promotionName).toBe("QA 10% combo");
  }, 60_000);

  it("ofertas públicas listam o combo com o preço do servidor", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopId}/offers`,
    });
    expect(res.statusCode).toBe(200);

    const body = JSON.parse(res.body) as {
      data: {
        combos: Array<{
          id: string;
          listPrice: number;
          price: number;
          savings: number;
          durationMinutes: number;
          services: Array<{ id: string }>;
        }>;
      };
    };
    const combo = body.data.combos[0];
    expect(combo).toBeTruthy();
    // Soma dos 3 serviços = 200; preço do combo = 140; duração = 30+20+15.
    expect(combo.listPrice).toBe(200);
    expect(combo.price).toBe(COMBO_PRICE);
    expect(combo.savings).toBe(60);
    expect(combo.durationMinutes).toBe(65);
    expect(combo.services).toHaveLength(3);
  }, 60_000);

  it("PATCH sem `items` atualiza campos e mantém os itens intactos", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/api/barbershops/${shopId}/combos/${comboId}`,
      headers: authHeader(),
      // Só campos escalares: nenhum item pode ser tocado.
      payload: { name: "Combo QA renomeado", durationMinutes: 65 },
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = JSON.parse(res.body) as {
      data: {
        name: string;
        durationMinutes: number | null;
        items: Array<{ serviceId: string; discountedPrice: number }>;
      };
    };
    expect(body.data.name).toBe("Combo QA renomeado");
    expect(body.data.durationMinutes).toBe(65);
    expect(body.data.items).toHaveLength(3);
    expect(body.data.items.map((item) => item.serviceId).sort()).toEqual(
      [serviceA, serviceB, serviceC].sort()
    );
  }, 60_000);

  it("edita trocando serviços e o modo de preço: itens, rateio e soma fecham", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/api/barbershops/${shopId}/combos/${comboId}`,
      headers: authHeader(),
      // Modo "Desconto %": 25% sobre 100 + 60 = 160 → R$ 120 (o front envia
      // `comboPrice` já calculado; o servidor é quem decide o rateio).
      payload: {
        name: "Combo QA editado",
        comboPrice: 120,
        discountPercent: 25,
        items: [
          { serviceId: serviceA, sortOrder: 0 },
          { serviceId: serviceB, sortOrder: 1 },
        ],
      },
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = JSON.parse(res.body) as {
      data: {
        name: string;
        comboPrice: number;
        discountPercent: number | null;
        durationMinutes: number | null;
        items: Array<{
          serviceId: string;
          originalPrice: number;
          discountedPrice: number;
        }>;
      };
    };
    expect(body.data.name).toBe("Combo QA editado");
    expect(body.data.comboPrice).toBe(120);
    expect(body.data.discountPercent).toBe(25);
    // Itens novos sem `durationMinutes` → volta a ser derivada dos serviços.
    expect(body.data.durationMinutes).toBeNull();

    // Itens = serviços marcados (o serviço C saiu; nenhum preço vem do cliente).
    expect(body.data.items).toHaveLength(2);
    const byService = new Map(body.data.items.map((item) => [item.serviceId, item]));
    expect(byService.has(serviceC)).toBe(false);
    expect(byService.get(serviceA)?.originalPrice).toBe(100);
    expect(byService.get(serviceB)?.originalPrice).toBe(60);
    // Rateio novo sobre 120: 120 * 100/160 = 75 | 120 * 60/160 = 45.
    expect(byService.get(serviceA)?.discountedPrice).toBe(75);
    expect(byService.get(serviceB)?.discountedPrice).toBe(45);
    expect(body.data.items.reduce((acc, item) => acc + item.discountedPrice, 0)).toBe(120);

    // O banco bate com a resposta (Σ parcelas == comboPrice).
    const rows = await prisma.comboItem.findMany({
      where: { comboId },
      select: { serviceId: true, discountedPrice: true },
    });
    expect(rows).toHaveLength(2);
    expect(rows.reduce((acc, row) => acc + row.discountedPrice, 0)).toBe(120);
  }, 60_000);

  it("rejeita itens repetidos no PATCH sem gravar nada", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/api/barbershops/${shopId}/combos/${comboId}`,
      headers: authHeader(),
      payload: {
        items: [
          { serviceId: serviceA, sortOrder: 0 },
          { serviceId: serviceA, sortOrder: 1 },
        ],
      },
    });
    expect(res.statusCode, res.body).toBe(400);

    // A transação não gravou: os itens continuam os da edição anterior.
    const rows = await prisma.comboItem.findMany({
      where: { comboId },
      select: { serviceId: true },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.serviceId).sort()).toEqual([serviceA, serviceB].sort());
  }, 60_000);

  it("modo percentual no CREATE: o comboPrice gravado é o do servidor, não o do corpo", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/barbershops/${shopId}/combos`,
      headers: authHeader(),
      // O corpo manda 999: o servidor grava 160 − 10% = 144 e rateia 144.
      payload: {
        barbershopId: shopId,
        name: "Combo QA percent",
        comboPrice: 999,
        discountPercent: 10,
        items: [
          { serviceId: serviceA, sortOrder: 0 },
          { serviceId: serviceB, sortOrder: 1 },
        ],
      },
    });
    expect(res.statusCode, res.body).toBe(201);

    const body = JSON.parse(res.body) as {
      data: { comboPrice: number; items: Array<{ discountedPrice: number }> };
    };
    expect(body.data.comboPrice).toBe(144);
    expect(body.data.items.reduce((acc, item) => acc + item.discountedPrice, 0)).toBe(144);
  }, 60_000);

  it("modo percentual no PATCH: ignora o comboPrice do corpo e recalcula do servidor", async () => {
    // Estado anterior: itens A+B (tabela 100 + 60 = 160) e percentual 25.
    const res = await app.inject({
      method: "PATCH",
      url: `/api/barbershops/${shopId}/combos/${comboId}`,
      headers: authHeader(),
      payload: { comboPrice: 999, discountPercent: 20 },
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = JSON.parse(res.body) as {
      data: {
        comboPrice: number;
        discountPercent: number | null;
        items: Array<{ discountedPrice: number }>;
      };
    };
    // 160 − 20% = 128 (o 999 do corpo é ignorado) e o rateio fecha nele.
    expect(body.data.comboPrice).toBe(128);
    expect(body.data.discountPercent).toBe(20);
    expect(body.data.items.reduce((acc, item) => acc + item.discountedPrice, 0)).toBe(128);

    // O banco bate com a resposta (coluna e parcelas no preço do servidor).
    const row = await prisma.serviceCombo.findUnique({
      where: { id: comboId },
      select: { comboPrice: true },
    });
    expect(row?.comboPrice).toBe(128);
  }, 60_000);
});
