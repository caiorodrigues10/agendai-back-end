/// <reference types="vitest/globals" />
/**
 * Integração REAL da prévia de design (`POST /api/posts/designs/preview`).
 *
 * Reproduz o bug reportado no editor "Criar post": a prévia respondia
 * **400 "Dados inválidos"** para o payload inicial do editor (sem `data` e
 * sem `overrides`) em qualquer salão com logo.
 *
 * Causa raiz (comprovada): o servidor injeta no objeto de render o nome do
 * salão (`businessName`, até 200 chars na coluna) e a logo baixada como
 * `data:` URI (`logoUrl`, dezenas de milhares de chars) e depois revalidava o
 * objeto com o CONTRATO DE ENTRADA (`designDataSchema`: `logoUrl` ≤ 10.000,
 * `businessName` ≤ 120) → ZodError → 400 com
 * `errors: [{ field: "logoUrl", message: "String must contain at most 10000 character(s)" }]`.
 *
 * Este teste usa o app Fastify real + Postgres real (sem mock do backend):
 *  - payload inicial do front (o mesmo que `DesignEditor` monta) → 200 + JPEG;
 *  - payload inicial + campo legado → 400 (o hook `rejectLegacyPostFields`).
 *
 * O nome do salão tem 150 chars DE PROPÓSITO: ele reproduz, sem depender de
 * rede (download da logo), o mesmo caminho do bug — valor gerado pelo servidor
 * revalidado com o teto do cliente.
 */
import { randomUUID } from "node:crypto";
import { sign, type Secret } from "jsonwebtoken";
import type { FastifyInstance } from "fastify";
import auth from "@/config/auth";
import { prisma } from "@/libs/prismaClient";
import { startPostgresHarness, type PostgresHarness } from "../helpers/postgres";

/** Nome com 150 chars: ultrapassa o teto de 120 do CONTRATO DE ENTRADA. */
const LONG_SHOP_NAME = `QA Preview Barbearia ${"N".repeat(130)}`;

describe("POST /api/posts/designs/preview — payload inicial do front (Postgres real)", () => {
  let harness: PostgresHarness | undefined;
  let app: FastifyInstance;
  let closeTestApp: (a: FastifyInstance) => Promise<void>;
  let shopId: string;
  let lawFirmShopId: string;
  let ownerId: string;
  let lawFirmOwnerId: string;

  function tokenFor(userId: string, tenant: string): string {
    return sign(
      { role: "OWNER", barbershopId: tenant },
      auth.secret as Secret,
      { subject: userId, expiresIn: "1h" },
    );
  }

  function headersFor(userId: string, tenant: string): Record<string, string> {
    return { authorization: `Bearer ${tokenFor(userId, tenant)}` };
  }

  /**
   * Payload EXATO do estado inicial do editor (`DesignEditor.previewPayload`):
   * conteúdo e overrides vazios não entram no corpo.
   */
  function initialPreviewPayload(barbershopId: string, designKey: string) {
    return {
      barbershopId,
      designKey,
      designVersion: 1,
      format: "portrait" as const,
    };
  }

  beforeAll(async () => {
    harness = await startPostgresHarness();
    const helpers = await import("../helpers/createTestApp");
    closeTestApp = helpers.closeTestApp;
    app = await helpers.createTestApp();

    const shop = await prisma.barbershop.create({
      data: {
        name: LONG_SHOP_NAME,
        whatsapp: "11900009901",
        businessSegment: "BARBERSHOP",
      },
      select: { id: true },
    });
    shopId = shop.id;

    const lawFirmShop = await prisma.barbershop.create({
      data: {
        name: "QA Preview Escritório",
        whatsapp: "11900009902",
        businessSegment: "LAW_FIRM",
      },
      select: { id: true },
    });
    lawFirmShopId = lawFirmShop.id;

    const owner = await prisma.user.create({
      data: {
        name: "Owner QA Preview",
        email: `owner-preview-${randomUUID()}@qa.local`,
        password: "x",
        role: "OWNER",
        barbershopId: shopId,
      },
      select: { id: true },
    });
    ownerId = owner.id;

    const lawFirmOwner = await prisma.user.create({
      data: {
        name: "Owner QA Preview Law Firm",
        email: `owner-preview-law-${randomUUID()}@qa.local`,
        password: "x",
        role: "OWNER",
        barbershopId: lawFirmShopId,
      },
      select: { id: true },
    });
    lawFirmOwnerId = lawFirmOwner.id;
  }, 180_000);

  afterAll(async () => {
    await prisma.barbershop.deleteMany({
      where: { id: { in: [shopId, lawFirmShopId] } },
    });
    if (app) await closeTestApp(app);
    if (harness) await harness.stop();
  });

  it("payload inicial do editor → 200 com JPEG (sem 'Dados inválidos')", async () => {
    const payload = initialPreviewPayload(shopId, "barbershop-ouro-escuro");

    const res = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      headers: headersFor(ownerId, shopId),
      payload,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      success: boolean;
      data: { imageUrl: string; width: number; warnings: unknown[] };
    };
    expect(body.success).toBe(true);
    expect(body.data.width).toBe(540);
    expect(body.data.imageUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(body.data.imageUrl.length).toBeGreaterThan(1_000);
    expect(Array.isArray(body.data.warnings)).toBe(true);
    // O corpo do 400 antigo trazia esta mensagem; ela não pode aparecer.
    expect(res.body).not.toContain("Dados inválidos");
  }, 120_000);

  it("campo legado no topo → 400 com a mensagem de campo removido", async () => {
    const payload = {
      ...initialPreviewPayload(shopId, "barbershop-ouro-escuro"),
      templateKey: "price-split",
    };

    const res = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      headers: headersFor(ownerId, shopId),
      payload,
    });

    expect(res.statusCode).toBe(400);
    const body = res.json() as { success: boolean; message: string };
    expect(body.success).toBe(false);
    expect(body.message).toContain('campo legado "templateKey"');
  });

  it("campo legado dentro de `data` → 400 (o hook olha o conteúdo também)", async () => {
    const payload = {
      ...initialPreviewPayload(shopId, "barbershop-ouro-escuro"),
      data: { headline: "Hoje abrimos às 09:00.", priceSplit: { items: [] } },
    };

    const res = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      headers: headersFor(ownerId, shopId),
      payload,
    });

    expect(res.statusCode).toBe(400);
    const body = res.json() as { message: string };
    expect(body.message).toContain('campo legado "priceSplit"');
  });

  it("logo do CLIENTE acima de 10.000 → 400 apontando o campo (teto de entrada mantido)", async () => {
    const payload = {
      ...initialPreviewPayload(shopId, "barbershop-ouro-escuro"),
      data: { logoUrl: `data:image/png;base64,${"A".repeat(10_001)}` },
    };

    const res = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      headers: headersFor(ownerId, shopId),
      payload,
    });

    expect(res.statusCode).toBe(400);
    const body = res.json() as {
      message: string;
      errors?: Array<{ field?: string; message?: string }>;
    };
    expect(body.message).toBe("Dados inválidos");
    // AJV aponta o caminho completo (`data/logoUrl`); o Zod do controller,
    // quando a validação passa dele, aponta só `logoUrl`. Nos dois casos a
    // issue identifica o campo que estourou o teto.
    expect(
      body.errors?.some(issue => issue.field?.endsWith("logoUrl")),
    ).toBe(true);
    expect(
      body.errors?.some(issue =>
        (issue.message ?? "").includes("10000"),
      ),
    ).toBe(true);
  });

  it("LAW_FIRM sem preço → 200 com imagem (o gate roda antes do render)", async () => {
    const payload = {
      ...initialPreviewPayload(lawFirmShopId, "law-firm-ouro-escuro"),
      data: {
        headline: "Direito com clareza",
        services: [{ name: "Consulta inicial", price: 350 }],
      },
    };

    const res = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      headers: headersFor(lawFirmOwnerId, lawFirmShopId),
      payload,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { imageUrl: string } };
    expect(body.data.imageUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
  }, 120_000);

  it("barbearia sem promo/combo/preço → 200 com imagem", async () => {
    const payload = {
      ...initialPreviewPayload(shopId, "barbershop-ouro-escuro"),
      data: { headline: "Hoje abrimos às 09:00." },
    };

    const res = await app.inject({
      method: "POST",
      url: "/api/posts/designs/preview",
      headers: headersFor(ownerId, shopId),
      payload,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { imageUrl: string } };
    expect(body.data.imageUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
  }, 120_000);
});
