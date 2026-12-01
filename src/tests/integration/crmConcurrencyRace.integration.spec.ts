/// <reference types="vitest/globals" />
/**
 * Corrida do CRM no agendamento — mesmo WhatsApp + cupom com
 * `perClientLimit = 1` (Postgres real).
 *
 * **Bug coberto:** `upsertSalonClientRecord` fazia `findFirst` → `create`.
 * Duas reservas **simultâneas** do mesmo WhatsApp liam "cliente não existe"
 * e criavam em paralelo → `P2002` na chave única
 * `(barbershopId, normalizedWhatsapp)` → **500**. E `catch` não resolvia:
 * dentro da transação do agendamento o erro aborta a transação no Postgres
 * (qualquer comando posterior falha com `25P02`).
 *
 * **Por que a corrida é real:** o agendamento toma um *advisory lock* por
 * `(salão, data)` — duas reservas no **mesmo dia** ficam serializadas e a
 * corrida não acontece. A corrida real é entre reservas em **dias
 * diferentes** (o mesmo cliente reservando outro dia), que correm em paralelo
 * e batem no `upsertSalonClientRecord` ao mesmo tempo.
 *
 * Para tornar a janela determinística, o teste instala um trigger **de teste**
 * (`qa_widen_crm_race`) que dorme 1,5s dentro do INSERT do cliente do caso —
 * assim a segunda reserva ainda não enxerga a linha da primeira. O trigger é
 * removido no `afterAll`.
 *
 * **Comportamento exigido depois da correção:**
 *  · o insert do CRM é idempotente (`INSERT … ON CONFLICT DO NOTHING`);
 *  · as duas reservas continuam disputando o **mesmo** `clientId`;
 *  · o **limite por cliente do cupom continua valendo**: uma reserva é
 *    criada (201) e a outra é recusada com **409
 *    `PROMOTION_CLIENT_LIMIT_REACHED`** — nunca 500, nunca as duas 201;
 *  · o consumo do cupom é gravado **uma** vez (`used_count = 1`, 1 uso).
 *
 * Sem a correção, este arquivo falha com `[201, 500]`.
 * O teste também prova, no nível do banco, que o padrão antigo
 * (`findFirst` → `INSERT` simples) **estoura** `23505`/`P2002` sob
 * concorrência e que o padrão novo (`ON CONFLICT DO NOTHING`) não.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Client as PgClient } from "pg";
import { sign, type Secret } from "jsonwebtoken";
import auth from "@/config/auth";
import { upsertSalonClientRecord } from "@/modules/clients/utils/ensureSalonClient";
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const COUPON_CODE = "RACE1";
const WHATSAPP = "11955550077";

describe("corrida do CRM — mesmo WhatsApp + cupom com limite por cliente", () => {
  let harness: PostgresHarness | undefined;
  let app: FastifyInstance;
  let closeTestApp: (a: FastifyInstance) => Promise<void>;
  let prisma: ReturnType<typeof createProbePrisma>;

  const shop = randomUUID();
  const owner = randomUUID();
  const service = randomUUID();
  const date = futureYmd(25);
  /** Segundo dia — lock de agendamento distinto (a corrida precisa happencer). */
  const otherDate = futureYmd(26);

  function header() {
    const token = sign(
      { role: "OWNER", barbershopId: shop },
      auth.secret as Secret,
      { subject: owner, expiresIn: "1h" },
    );
    return { authorization: `Bearer ${token}` };
  }

  /** Conecta como o papel do app (superusuário no dev) para o teste de banco. */
  async function connectApp(): Promise<PgClient> {
    const url = new URL(process.env.DATABASE_URL!);
    const client = new PgClient({
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.replace(/^\//, "") || "agendai_db",
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    });
    await client.connect();
    return client;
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
        name: "QA Corrida CRM",
        whatsapp: "11900000081",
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
        name: "Dono Corrida",
        email: `race-${owner}@qa.local`,
        password: "x",
        role: "OWNER",
        barbershopId: shop,
        permissions: [],
        active: true,
      },
    });
    await prisma.service.create({
      data: {
        id: service,
        barbershopId: shop,
        name: "Corte Corrida",
        price: 100,
        avgTimeMinutes: 30,
        icon: "scissors",
        active: true,
        publicBookable: true,
      },
    });
    await prisma.staffService.create({
      data: { barbershopId: shop, staffId: owner, serviceId: service, isActive: true },
    });

    // Cupom com limite de 1 uso **por cliente** (e sem teto global).
    await prisma.voucher.create({
      data: {
        barbershopId: shop,
        name: "Cupom 1 por cliente",
        code: COUPON_CODE,
        type: "PERCENT",
        value: 10,
        scope: "ALL",
        targetIds: [],
        stackable: false,
        state: "ACTIVE",
        isActive: true,
        startAt: new Date(Date.now() - 60_000),
        endAt: new Date(Date.now() + 90 * 86_400_000),
        maxUses: null,
        usedCount: 0,
        perClientLimit: 1,
      },
    });

    // ─── Trigger de teste: alarga a janela da corrida do CRM ───────────────
    // Dorme 1,5s **dentro** do INSERT do cliente do teste. Assim a segunda
    // reserva (que chega logo em seguida) ainda não enxerga a linha da
    // primeira — o `findFirst` devolve "não existe" — e o INSERT entra em
    // conflito com a linha não commitada da primeira transação.
    // Sem o fix isso vira `23505`/`P2002` → 500; com o fix, `ON CONFLICT DO
    // NOTHING` resolve o conflito sem erro.
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION qa_widen_crm_race() RETURNS trigger AS $fn$
      BEGIN
        IF NEW."normalizedWhatsapp" = '${WHATSAPP}' THEN
          PERFORM pg_sleep(1.5);
        END IF;
        RETURN NEW;
      END;
      $fn$ LANGUAGE plpgsql;
    `);
    await prisma.$executeRawUnsafe(`
      DROP TRIGGER IF EXISTS qa_widen_crm_race ON salon_clients;
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER qa_widen_crm_race
        BEFORE INSERT ON salon_clients
        FOR EACH ROW EXECUTE FUNCTION qa_widen_crm_race();
    `);
  }, 180_000);

  afterAll(async () => {
    try {
      if (prisma) {
        await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS qa_widen_crm_race ON salon_clients`).catch(() => {});
        await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS qa_widen_crm_race()`).catch(() => {});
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

  it("nível de banco: o padrão antigo (findFirst → INSERT) estoura 23505 em concorrência", async () => {
    const c1 = await connectApp();
    const c2 = await connectApp();
    const key = "11999990001";
    try {
      await c1.query("BEGIN");

      // A transação 1 insere e **fica com a linha travada** (não commitou).
      await c1.query(
        `INSERT INTO salon_clients (id, "barbershopId", name, whatsapp, "normalizedWhatsapp", "updatedAt")
         VALUES (gen_random_uuid(), $1, 'Cliente Race', $2, $2, now())`,
        [shop, key],
      );

      await c2.query("BEGIN");
      // A transação 2 tenta o mesmo insert: fica **bloqueada** esperando a 1.
      const p2 = c2
        .query(
          `INSERT INTO salon_clients (id, "barbershopId", name, whatsapp, "normalizedWhatsapp", "updatedAt")
           VALUES (gen_random_uuid(), $1, 'Cliente Race', $2, $2, now())`,
          [shop, key],
        )
        .then(() => null, (e: unknown) => e);
      await sleep(250);
      expect(await Promise.race([p2, sleep(50).then(() => "PENDING")])).toBe("PENDING");

      // A transação 1 commita → a 2 resolve o conflito e **estoura** a chave
      // única (SQLSTATE 23505 = P2002 no Prisma).
      await c1.query("COMMIT");
      const err = (await p2) as { code?: string } | null;
      expect(err, "a segunda inserção deveria falhar").not.toBeNull();
      expect(err!.code).toBe("23505");
      await c2.query("ROLLBACK");
    } finally {
      await c1.query("ROLLBACK").catch(() => {});
      await c2.query("ROLLBACK").catch(() => {});
      await c1.end();
      await c2.end();
      await prisma.salonClient.deleteMany({ where: { barbershopId: shop, normalizedWhatsapp: "11999990001" } }).catch(() => {});
    }
  }, 60_000);

  it("nível de banco: ON CONFLICT DO NOTHING não estoura e mantém 1 registro", async () => {
    const c1 = await connectApp();
    const c2 = await connectApp();
    const key = "11999990002";
    try {
      await c1.query("BEGIN");
      await c1.query(
        `INSERT INTO salon_clients (id, "barbershopId", name, whatsapp, "normalizedWhatsapp", "updatedAt")
         VALUES (gen_random_uuid(), $1, 'Cliente Race', $2, $2, now())`,
        [shop, key],
      );

      await c2.query("BEGIN");
      const p2 = c2
        .query(
          `INSERT INTO salon_clients (id, "barbershopId", name, whatsapp, "normalizedWhatsapp", "updatedAt")
           VALUES (gen_random_uuid(), $1, 'Cliente Race', $2, $2, now())
           ON CONFLICT DO NOTHING`,
          [shop, key],
        )
        .then(() => null, (e: unknown) => e);
      await sleep(250);
      expect(await Promise.race([p2, sleep(50).then(() => "PENDING")])).toBe("PENDING");

      await c1.query("COMMIT");
      // A segunda inserção **não** quebra a transação: apenas não insere.
      const err = (await p2) as { code?: string } | null;
      expect(err, "a segunda inserção não pode falhar").toBeNull();
      await c2.query("COMMIT");

      const rows = await prisma.salonClient.count({
        where: { barbershopId: shop, normalizedWhatsapp: key },
      });
      expect(rows).toBe(1);
    } finally {
      await c1.query("ROLLBACK").catch(() => {});
      await c2.query("ROLLBACK").catch(() => {});
      await c1.end();
      await c2.end();
      await prisma.salonClient.deleteMany({ where: { barbershopId: shop, normalizedWhatsapp: "11999990002" } }).catch(() => {});
    }
  }, 60_000);

  it("determinístico: com barreira, as duas transações caem na corrida e o insert idempotente não estoura", async () => {
    // Barreira: as duas transações **precisam** ler "cliente inexistente"
    // antes de qualquer INSERT — é exatamente a janela da corrida do P2002.
    const arrivals = new Set<string>();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const barrierDb = (tx: any, tag: string) => ({
      salonClient: {
        findFirst: async (args: any) => {
          const found = await tx.salonClient.findFirst(args);
          if (!arrivals.has(tag)) {
            arrivals.add(tag);
            if (arrivals.size >= 2) release();
            else await gate;
          }
          return found;
        },
        createMany: (args: any) => tx.salonClient.createMany(args),
        update: (args: any) => tx.salonClient.update(args),
      },
    });

    const whatsapp = "11955550088";
    const run = (tag: string) =>
      prisma.$transaction(async (tx: any) => {
        const id = await upsertSalonClientRecord(barrierDb(tx, tag), shop, "Cliente Barreira", whatsapp);
        // Segura a transação aberta para o outro lado bater na chave única.
        await tx.$executeRawUnsafe("SELECT pg_sleep(0.4)");
        return id;
      });

    const [a, b] = await Promise.all([run("a"), run("b")]);

    expect(a, "as duas reservas devem receber o mesmo clientId").toEqual(b);
    expect(a).not.toBeNull();

    const rows = await prisma.salonClient.findMany({
      where: { barbershopId: shop, normalizedWhatsapp: whatsapp },
      select: { id: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(a!.id);

    await prisma.salonClient.deleteMany({ where: { barbershopId: shop, normalizedWhatsapp: whatsapp } }).catch(() => {});
  }, 60_000);

  it("duas reservas simultâneas do mesmo WhatsApp: uma 201, a outra 409 CLIENT_LIMIT (nunca 500)", async () => {
    // **Datas diferentes** de propósito: o agendamento toma um advisory lock
    // por (salão, data) — duas reservas no mesmo dia ficam serializadas e a
    // corrida do CRM não aconteceria. A corrida real é entre reservas em
    // dias diferentes (o mesmo cliente reservando outro horário).
    const payload = (bookingDate: string, time: string) => ({
      method: "POST" as const,
      url: "/api/appointments",
      headers: header(),
      payload: {
        barbershopId: shop,
        serviceId: service,
        staffId: owner,
        customerName: "Cliente Corrida",
        whatsapp: WHATSAPP,
        date: bookingDate,
        time,
        couponCode: COUPON_CODE,
      },
    });

    const [a, b] = await Promise.all([
      app.inject(payload(date, "10:00")),
      app.inject(payload(otherDate, "10:00")),
    ]);

    const statuses = [a.statusCode, b.statusCode].sort((x, y) => x - y);
    expect(statuses).toEqual([201, 409]);

    const created = a.statusCode === 201 ? a : b;
    const rejected = a.statusCode === 201 ? b : a;

    // A recusada é pelo **limite por cliente** do cupom — não por outro motivo.
    expect(rejected.body, rejected.body).toContain("PROMOTION_CLIENT_LIMIT_REACHED");
    expect(rejected.statusCode).not.toBe(500);

    // Nenhum 500 em nenhuma das duas respostas.
    for (const res of [a, b]) {
      expect(res.statusCode, res.body).not.toBe(500);
      expect(res.body).not.toContain("P2002");
    }

    // O agendamento criado é o da resposta 201.
    const body = JSON.parse(created.body) as { data: { id: string; clientId: string | null; discountAmount: number } };
    expect(body.data.id).toBeTruthy();
    expect(body.data.clientId).toBeTruthy();
    expect(body.data.discountAmount).toBe(10);
  }, 60_000);

  it("efeitos no banco: 1 cliente no CRM, 1 agendamento, 1 uso de cupom", async () => {
    const clients = await prisma.salonClient.findMany({
      where: { barbershopId: shop, normalizedWhatsapp: WHATSAPP },
      select: { id: true },
    });
    expect(clients).toHaveLength(1);

    const appointments = await prisma.appointment.findMany({
      where: { barbershopId: shop, whatsapp: WHATSAPP },
      select: { id: true, clientId: true, discountAmount: true, promotionCode: true },
    });
    expect(appointments).toHaveLength(1);
    expect(appointments[0]!.clientId).toBe(clients[0]!.id);
    expect(appointments[0]!.discountAmount).toBe(10);
    expect(appointments[0]!.promotionCode).toBe(COUPON_CODE);

    const usages = await prisma.voucherUsage.findMany({
      where: { voucher: { barbershopId: shop, code: COUPON_CODE } },
      select: { id: true, clientId: true, cancelledAt: true, discountAmount: true },
    });
    expect(usages).toHaveLength(1);
    expect(usages[0]!.clientId).toBe(clients[0]!.id);
    expect(usages[0]!.cancelledAt).toBeNull();
    expect(Number(usages[0]!.discountAmount)).toBe(10);

    const voucher = await prisma.voucher.findFirst({
      where: { barbershopId: shop, code: COUPON_CODE },
      select: { usedCount: true },
    });
    expect(voucher?.usedCount).toBe(1);
  }, 60_000);
});
