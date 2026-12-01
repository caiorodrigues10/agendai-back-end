/// <reference types="vitest/globals" />
/**
 * RLS das tabelas de Combos e Promoções — papel Postgres NÃO superusuário e
 * SEM BYPASSRLS (Postgres real).
 *
 * O papel `agendai` de dev/CI é SUPERUSER e ignora RLS — aqui criamos um papel
 * temporário (`offers_rls_probe`) e provamos nas tabelas de ofertas:
 *
 *   1. RLS **habilitada e FORÇADA** + policy `tenant_isolation` em
 *      `service_combos`, `combo_items`, `appointment_items`, `vouchers`,
 *      `voucher_usages` (e `appointments`, que já tinha);
 *   2. com GUC `app.current_barbershop_id` = salão A, o papel **só** enxerga
 *      as linhas do salão A (inclusive nas tabelas sem `barbershopId` direto:
 *      `combo_items` → `service_combos`, `voucher_usages` → `vouchers`);
 *   3. GUC vazio ('') enxerga tudo (conexão interna: login/público/crons —
 *      por design, igual às demais tabelas do repo);
 *   4. WITH CHECK recusa INSERT com tenant ≠ GUC — com o **SQLSTATE 42501**
 *      (`new row violates row-level security policy`), provando que a recusa
 *      veio da policy e não de outra constraint;
 *   5. **caminho de produção**: a mesma transação com `set_config` que o app
 *      usa (`rlsTransaction`) grava combo, item, agendamento, item de
 *      agendamento, voucher e uso de voucher — e o papel **não** enxerga o
 *      outro salão.
 *
 * O probe conecta **direto com `pg`** (não pelo Prisma) porque o Prisma
 * mascara o SQLSTATE original em erros de raw query (reporta `25P02` da
 * transação abortada em vez do `42501` da policy).
 *
 * Os dados são criados por superusuário; as escritas do papel probe ocorrem
 * em transação que sempre dá ROLLBACK — nada persiste.
 */
import { randomUUID } from "node:crypto";
import { Client, type PoolClient } from "pg";
import { prisma } from "@/libs/prismaClient";
import { startPostgresHarness, type PostgresHarness } from "../helpers/postgres";

const ROLE = "offers_rls_probe";
const PROBE_PASSWORD = "rls_probe_tmp";
const TABLES = [
  "service_combos",
  "combo_items",
  "appointment_items",
  "vouchers",
  "voucher_usages",
  "appointments",
] as const;

describe("RLS de combos/promoções com papel não-superusuário (sem BYPASSRLS)", () => {
  let harness: PostgresHarness | undefined;
  let shopA = "";
  let shopB = "";
  let serviceA = "";
  let serviceB = "";
  let appointmentA = "";
  let appointmentB = "";
  let comboA = "";
  let comboB = "";
  let voucherA = "";
  let voucherB = "";

  async function asSuperuser(sql: string): Promise<void> {
    await prisma.$executeRawUnsafe(sql);
  }

  async function currentDatabase(): Promise<string> {
    const rows = await prisma.$queryRawUnsafe<{ datname: string }[]>(
      "SELECT current_database()::text AS datname",
    );
    return rows[0]!.datname;
  }

  async function ensureRoleGone(): Promise<void> {
    const rows = await prisma.$queryRawUnsafe<{ exists: boolean }[]>(
      `SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') AS exists`,
    );
    if (!rows[0]?.exists) return;
    await asSuperuser(`REVOKE ALL ON ${TABLES.join(", ")} FROM ${ROLE}`);
    await asSuperuser(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${ROLE}`);
    await asSuperuser(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${ROLE}`);
    await asSuperuser(`REVOKE USAGE ON SCHEMA public FROM ${ROLE}`);
    await asSuperuser(`REVOKE CONNECT ON DATABASE "${await currentDatabase()}" FROM ${ROLE}`);
    await asSuperuser(`DROP ROLE IF EXISTS ${ROLE}`);
  }

  /** Conecta **como o papel probe** (sem BYPASSRLS) na mesma base. */
  async function connectAsProbe(): Promise<Client> {
    const url = new URL(process.env.DATABASE_URL!);
    const client = new Client({
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.replace(/^\//, "") || "agendai_db",
      user: ROLE,
      password: PROBE_PASSWORD,
    });
    await client.connect();
    return client;
  }

  beforeAll(async () => {
    harness = await startPostgresHarness();

    await ensureRoleGone();
    await asSuperuser(
      `CREATE ROLE ${ROLE} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION LOGIN PASSWORD '${PROBE_PASSWORD}'`,
    );
    const [probe] = await prisma.$queryRawUnsafe<
      { rolsuper: boolean; rolbypassrls: boolean }[]
    >(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${ROLE}'`);
    expect(probe.rolsuper).toBe(false);
    expect(probe.rolbypassrls).toBe(false);

    await asSuperuser(`GRANT CONNECT ON DATABASE "${await currentDatabase()}" TO ${ROLE}`);
    await asSuperuser(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await asSuperuser(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${TABLES.join(", ")} TO ${ROLE}`);
    // Tabelas de apoio lidas pelas policies (FK em cadeia).
    await asSuperuser(`GRANT SELECT ON service_combos, vouchers TO ${ROLE}`);

    const shopArow = await prisma.barbershop.create({
      data: { name: `RLS Offers A ${randomUUID()}`, whatsapp: "11990000051" },
    });
    const shopBrow = await prisma.barbershop.create({
      data: { name: `RLS Offers B ${randomUUID()}`, whatsapp: "11990000052" },
    });
    shopA = shopArow.id;
    shopB = shopBrow.id;

    const svcA = await prisma.service.create({
      data: { barbershopId: shopA, name: "Corte RLS A", price: 50, avgTimeMinutes: 30, icon: "scissors" },
    });
    const svcB = await prisma.service.create({
      data: { barbershopId: shopB, name: "Corte RLS B", price: 50, avgTimeMinutes: 30, icon: "scissors" },
    });
    serviceA = svcA.id;
    serviceB = svcB.id;

    const aptA = await prisma.appointment.create({
      data: {
        barbershopId: shopA,
        serviceId: serviceA,
        customerName: "Cliente RLS A",
        whatsapp: "11990000061",
        date: new Date("2026-12-02T00:00:00.000Z"),
        time: "10:00",
        status: "CONFIRMED",
      },
    });
    const aptB = await prisma.appointment.create({
      data: {
        barbershopId: shopB,
        serviceId: serviceB,
        customerName: "Cliente RLS B",
        whatsapp: "11990000062",
        date: new Date("2026-12-02T00:00:00.000Z"),
        time: "11:00",
        status: "CONFIRMED",
      },
    });
    appointmentA = aptA.id;
    appointmentB = aptB.id;

    // Combos (um por salão) + itens.
    const comboARow = await prisma.serviceCombo.create({
      data: { barbershopId: shopA, name: "Combo RLS A", comboPrice: 80 },
    });
    const comboBRow = await prisma.serviceCombo.create({
      data: { barbershopId: shopB, name: "Combo RLS B", comboPrice: 90 },
    });
    comboA = comboARow.id;
    comboB = comboBRow.id;

    await prisma.comboItem.create({
      data: { comboId: comboA, serviceId: serviceA, originalPrice: 50, discountedPrice: 40 },
    });
    await prisma.comboItem.create({
      data: { comboId: comboB, serviceId: serviceB, originalPrice: 50, discountedPrice: 45 },
    });

    // Vouchers (cupons) + usos.
    const voucherARow = await prisma.voucher.create({
      data: {
        barbershopId: shopA,
        name: "Cupom RLS A",
        code: "RLSA",
        type: "PERCENT",
        value: 10,
        state: "ACTIVE",
        isActive: true,
        startAt: new Date(Date.now() - 60_000),
        endAt: new Date(Date.now() + 86_400_000),
        maxUses: null,
        usedCount: 0,
        perClientLimit: 0,
      },
    });
    const voucherBRow = await prisma.voucher.create({
      data: {
        barbershopId: shopB,
        name: "Cupom RLS B",
        code: "RLSB",
        type: "PERCENT",
        value: 10,
        state: "ACTIVE",
        isActive: true,
        startAt: new Date(Date.now() - 60_000),
        endAt: new Date(Date.now() + 86_400_000),
        maxUses: null,
        usedCount: 0,
        perClientLimit: 0,
      },
    });
    voucherA = voucherARow.id;
    voucherB = voucherBRow.id;

    await prisma.voucherUsage.create({
      data: { voucherId: voucherA, appointmentId: appointmentA, discountAmount: 5 },
    });
    await prisma.voucherUsage.create({
      data: { voucherId: voucherB, appointmentId: appointmentB, discountAmount: 5 },
    });

    // Itens de agendamento (linhas do snapshot de preço).
    await prisma.appointmentItem.create({
      data: {
        appointmentId: appointmentA,
        barbershopId: shopA,
        kind: "SERVICE",
        serviceId: serviceA,
        name: "Corte RLS A",
        unitListPrice: 50,
        listPrice: 50,
        discountAmount: 5,
        finalPrice: 45,
        durationMinutes: 30,
        promotionId: voucherA,
      },
    });
    await prisma.appointmentItem.create({
      data: {
        appointmentId: appointmentB,
        barbershopId: shopB,
        kind: "SERVICE",
        serviceId: serviceB,
        name: "Corte RLS B",
        unitListPrice: 50,
        listPrice: 50,
        discountAmount: 5,
        finalPrice: 45,
        durationMinutes: 30,
        promotionId: voucherB,
      },
    });
  }, 180_000);

  afterAll(async () => {
    try {
      await ensureRoleGone();
      const [left] = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM pg_roles WHERE rolname = '${ROLE}'`,
      );
      expect(left.n).toBe(0);
    } catch (e) {
      console.error("[rls] falha ao remover papel probe", e);
    }
    try {
      await prisma.$transaction([
        prisma.appointmentItem.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }),
        prisma.voucherUsage.deleteMany({ where: { voucher: { barbershopId: { in: [shopA, shopB] } } } }),
        prisma.voucher.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }),
        prisma.comboItem.deleteMany({ where: { combo: { barbershopId: { in: [shopA, shopB] } } } }),
        prisma.serviceCombo.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }),
        prisma.appointment.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }),
        prisma.service.deleteMany({ where: { barbershopId: { in: [shopA, shopB] } } }),
        prisma.barbershop.deleteMany({ where: { id: { in: [shopA, shopB] } } }),
      ]);
    } catch {
      /* best-effort */
    }
  });

  /**
   * Transação do papel probe que **sempre** dá ROLLBACK.
   * `fn` recebe o client já dentro da transação (GUC local).
   */
  async function withProbe(
    fn: (client: PoolClient) => Promise<void>,
  ): Promise<void> {
    const client = await connectAsProbe();
    try {
      await client.query("BEGIN");
      try {
        await fn(client as unknown as PoolClient);
      } finally {
        await client.query("ROLLBACK");
      }
    } finally {
      await client.end();
    }
  }

  function guc(client: PoolClient, shop: string) {
    return client.query(`SELECT set_config('app.current_barbershop_id', $1, true)`, [shop]);
  }

  /**
   * A escrita tem de ser recusada **pela policy de RLS** (Postgres `42501`
   * — `new row violates row-level security policy`), e não por qualquer outro
   * erro (constraint, coluna obrigatória, etc.).
   */
  async function expectRlsDenied(
    client: PoolClient,
    sql: string,
    params: unknown[] = [],
  ): Promise<void> {
    let caught: (Error & { code?: string }) | undefined;
    try {
      await client.query(sql, params as never[]);
    } catch (e) {
      caught = e as Error & { code?: string };
    }
    expect(caught, `a escrita deveria ter sido recusada pela RLS: ${sql}`).toBeDefined();
    expect(
      caught!.code,
      `esperava SQLSTATE 42501 (row-level security), veio ${caught!.code}: ${caught!.message}`,
    ).toBe("42501");
    // Cada recusa aborta a transação no Postgres → follow-up usa savepoint.
    await client.query("ROLLBACK TO SAVEPOINT probe_savepoint");
  }

  it("as 6 tabelas têm RLS habilitada, FORÇADA e a policy tenant_isolation", async () => {
    const rows = await prisma.$queryRawUnsafe<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >(
      `SELECT c.relname::text AS relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname::text = ANY(${`ARRAY[${TABLES.map((t) => `'${t}'`).join(",")}]`}::text[])`,
    );
    expect(rows).toHaveLength(TABLES.length);
    for (const row of rows) {
      expect(row.relrowsecurity, `${row.relname} sem RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} sem FORCE RLS`).toBe(true);
    }

    const policies = await prisma.$queryRawUnsafe<Array<{ tablename: string; policyname: string }>>(
      `SELECT tablename::text AS tablename, policyname::text AS policyname FROM pg_policies
        WHERE schemaname = 'public' AND tablename::text = ANY(${`ARRAY[${TABLES.map((t) => `'${t}'`).join(",")}]`}::text[])`,
    );
    for (const table of TABLES) {
      expect(
        policies.some((p) => p.tablename === table && p.policyname === "tenant_isolation"),
        `${table} sem policy tenant_isolation`,
      ).toBe(true);
    }
  });

  it("com GUC = salão A, o papel só enxerga as linhas do salão A", async () => {
    await withProbe(async (client) => {
      await guc(client, shopA);

      const combos = await client.query(`SELECT id::text AS id FROM service_combos`);
      expect(combos.rows.map((c) => c.id)).toEqual([comboA]);

      // combo_items não tem barbershopId: a policy segue a FK até service_combos.
      const items = await client.query(
        `SELECT ci.id::text AS id, sc."barbershopId"::text AS "barbershopId" FROM combo_items ci
           JOIN service_combos sc ON sc.id = ci."comboId"`,
      );
      expect(items.rows).toHaveLength(1);
      expect(items.rows[0]!.barbershopId).toBe(shopA);

      const vouchers = await client.query(`SELECT id::text AS id, code FROM vouchers`);
      expect(vouchers.rows.map((v) => v.id)).toEqual([voucherA]);

      // voucher_usages não tem barbershopId: a policy segue a FK até vouchers.
      const usages = await client.query(
        `SELECT vu.id::text AS id, v."barbershopId"::text AS "barbershopId" FROM voucher_usages vu
           JOIN vouchers v ON v.id = vu."voucherId"`,
      );
      expect(usages.rows).toHaveLength(1);
      expect(usages.rows[0]!.barbershopId).toBe(shopA);

      const aptItems = await client.query(`SELECT id::text AS id FROM appointment_items`);
      expect(aptItems.rows).toHaveLength(1);

      const apts = await client.query(`SELECT id::text AS id FROM appointments`);
      expect(apts.rows.map((a) => a.id)).toEqual([appointmentA]);
    });
  });

  it("com GUC = salão B, o papel não enxerga nada do salão A", async () => {
    await withProbe(async (client) => {
      await guc(client, shopB);

      const combos = await client.query(`SELECT id::text AS id FROM service_combos`);
      expect(combos.rows.map((c) => c.id)).toEqual([comboB]);

      const vouchers = await client.query(`SELECT id::text AS id FROM vouchers`);
      expect(vouchers.rows.map((v) => v.id)).toEqual([voucherB]);

      const usages = await client.query(
        `SELECT vu.id::text AS id FROM voucher_usages vu JOIN vouchers v ON v.id = vu."voucherId"`,
      );
      expect(usages.rows).toHaveLength(1);

      const aptItems = await client.query(`SELECT id::text AS id FROM appointment_items`);
      expect(aptItems.rows).toHaveLength(1);
    });
  });

  it("GUC vazio ('') enxerga os dois salões (conexão interna, por design)", async () => {
    await withProbe(async (client) => {
      await guc(client, "");

      const combos = await client.query(`SELECT id::text AS id FROM service_combos`);
      expect(combos.rows.map((c) => c.id).sort()).toEqual([comboA, comboB].sort());

      const vouchers = await client.query(`SELECT id::text AS id FROM vouchers`);
      expect(vouchers.rows.map((v) => v.id).sort()).toEqual([voucherA, voucherB].sort());
    });
  });

  it("WITH CHECK recusa INSERT com tenant ≠ GUC (inclusive nas tabelas por FK)", async () => {
    await withProbe(async (client) => {
      await guc(client, shopB);
      const now = new Date().toISOString();

      await client.query("SAVEPOINT probe_savepoint");

      await expectRlsDenied(
        client,
        `INSERT INTO service_combos (id, "barbershopId", name, "comboPrice", "updatedAt") VALUES ($1, $2, 'Cross', 10, $3)`,
        [randomUUID(), shopA, now],
      );

      await expectRlsDenied(
        client,
        `INSERT INTO vouchers (id, "barbershopId", name, code, type, value, "startAt", "endAt", "usedCount", "perClientLimit", "updatedAt") VALUES ($1, $2, 'Cross', 'CROSS', 'PERCENT', 10, now(), now(), 0, 0, $3)`,
        [randomUUID(), shopA, now],
      );

      // combo_items aponta para o combo de A → recusado (policy por FK).
      await expectRlsDenied(
        client,
        `INSERT INTO combo_items (id, "comboId", "serviceId", "originalPrice", "discountedPrice") VALUES ($1, $2, $3, 10, 10)`,
        [randomUUID(), comboA, serviceB],
      );

      // voucher_usages aponta para o cupom de A → recusado (policy por FK).
      await expectRlsDenied(
        client,
        `INSERT INTO voucher_usages (id, "voucherId", "discountAmount") VALUES ($1, $2, 10)`,
        [randomUUID(), voucherA],
      );

      // appointment_items com barbershopId de A → recusado.
      await expectRlsDenied(
        client,
        `INSERT INTO appointment_items (id, "appointmentId", "barbershopId", kind, name, "unitListPrice", "listPrice", "discountAmount", "finalPrice", "durationMinutes") VALUES ($1, $2, $3, 'SERVICE', 'Cross', 10, 10, 0, 10, 30)`,
        [randomUUID(), appointmentA, shopA],
      );
    });
  });

  it("caminho de produção: a transação com set_config grava e lê do próprio tenant", async () => {
    await withProbe(async (client) => {
      // Mesmo formato do `rlsTransaction` (set_config local + operações na
      // mesma conexão) usado por agenda/cancelamento/fila.
      await guc(client, shopA);
      const now = new Date().toISOString();
      const comboId = randomUUID();
      const itemId = randomUUID();
      const voucherId = randomUUID();
      const usageId = randomUUID();
      const aptItemId = randomUUID();

      await client.query(
        `INSERT INTO service_combos (id, "barbershopId", name, "comboPrice", "updatedAt") VALUES ($1, $2, 'Combo prod A', 70, $3)`,
        [comboId, shopA, now],
      );
      await client.query(
        `INSERT INTO combo_items (id, "comboId", "serviceId", "originalPrice", "discountedPrice") VALUES ($1, $2, $3, 50, 35)`,
        [itemId, comboId, serviceA],
      );
      await client.query(
        `INSERT INTO vouchers (id, "barbershopId", name, code, type, value, "startAt", "endAt", "usedCount", "perClientLimit", "updatedAt") VALUES ($1, $2, 'Cupom prod A', 'PRODA', 'PERCENT', 10, now(), now(), 0, 1, $3)`,
        [voucherId, shopA, now],
      );
      await client.query(
        `INSERT INTO voucher_usages (id, "voucherId", "appointmentId", "discountAmount") VALUES ($1, $2, $3, 5)`,
        [usageId, voucherId, appointmentA],
      );
      await client.query(
        `INSERT INTO appointment_items (id, "appointmentId", "barbershopId", kind, "serviceId", name, "unitListPrice", "listPrice", "discountAmount", "finalPrice", "durationMinutes", "promotionId") VALUES ($1, $2, $3, 'SERVICE', $4, 'Corte RLS A', 50, 50, 5, 45, 30, $5)`,
        [aptItemId, appointmentA, shopA, serviceA, voucherId],
      );

      // Tudo gravado é visível para o próprio tenant…
      const items = await client.query(`SELECT id::text AS id FROM combo_items WHERE id = $1`, [itemId]);
      expect(items.rows).toHaveLength(1);
      const usages = await client.query(
        `SELECT id::text AS id FROM voucher_usages WHERE id = $1`,
        [usageId],
      );
      expect(usages.rows).toHaveLength(1);
      const aptItems = await client.query(
        `SELECT id::text AS id FROM appointment_items WHERE id = $1`,
        [aptItemId],
      );
      expect(aptItems.rows).toHaveLength(1);

      // …e nada disso é visível para o outro tenant.
      await guc(client, shopB);
      const foreignItems = await client.query(
        `SELECT id::text AS id FROM combo_items WHERE id = $1`,
        [itemId],
      );
      expect(foreignItems.rows).toHaveLength(0);
      const foreignUsages = await client.query(
        `SELECT id::text AS id FROM voucher_usages WHERE id = $1`,
        [usageId],
      );
      expect(foreignUsages.rows).toHaveLength(0);
      const foreignAptItems = await client.query(
        `SELECT id::text AS id FROM appointment_items WHERE id = $1`,
        [aptItemId],
      );
      expect(foreignAptItems.rows).toHaveLength(0);
    });
  });
});
