/// <reference types="vitest/globals" />
/**
 * E2E local de emissão + cancelamento de NFS-e com o provedor SIMULATED
 * (Fastify inject + Postgres real, sem credencial da Notaas).
 *
 * Fluxo coberto aqui, de ponta a ponta na API:
 *   configuração fiscal → emissão → cancelamento (motivo, duplicado, recusa) →
 *   estado persistido → filtros da listagem (CANCELED e CANCEL_PENDING).
 *
 * O cancelamento simulado é imediato (`{ canceled: true }`), então os estados
 * ASSÍNCRONOS da Notaas (cancelling / pending_analysis / rejected / cancelled)
 * são cobertos por teste unitário com fetch mockado em `notaasProvider.spec.ts`
 * — ver BACKLOG-TECNICO.md, seção "não testado".
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { sign, type Secret } from "jsonwebtoken";
import auth from "@/config/auth";
import { prisma } from "@/libs/prismaClient";
import { startPostgresHarness, type PostgresHarness } from "../helpers/postgres";

describe("Notas fiscais: emitir e cancelar (provedor SIMULATED, integração)", () => {
  let harness: PostgresHarness | undefined;
  let app: FastifyInstance;
  let closeTestApp: (a: FastifyInstance) => Promise<void>;
  let shopId: string;
  let token: string;

  const authHeaders = () => ({ authorization: `Bearer ${token}` });

  interface InvoiceDto {
    id: string;
    status: string;
    number: string | null;
    cancelPending: boolean;
    cancelStage: string | null;
    canceledAt: string | null;
    homologationNotice: boolean;
    xmlUrl: string | null;
  }

  async function issueInvoice(customerName: string): Promise<InvoiceDto> {
    const res = await app.inject({
      method: "POST",
      url: "/api/invoices",
      headers: authHeaders(),
      payload: {
        customerName,
        customerDocument: "12345678901",
        customerEmail: "cliente@qa.local",
        items: [{ description: "Corte", quantity: 1, unitAmountCents: 5000 }],
      },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { data: InvoiceDto }).data;
  }

  beforeAll(async () => {
    harness = await startPostgresHarness();
    const helpers = await import("../helpers/createTestApp");
    closeTestApp = helpers.closeTestApp;
    app = await helpers.createTestApp();

    const shop = await prisma.barbershop.create({
      data: { name: "QA Fiscal Cancelamento", whatsapp: "11900000744" },
      select: { id: true },
    });
    shopId = shop.id;
    const owner = await prisma.user.create({
      data: {
        name: "Owner Fiscal QA",
        email: `owner-fiscal-${randomUUID()}@qa.local`,
        password: "x",
        role: "OWNER",
        barbershopId: shopId,
      },
      select: { id: true },
    });
    token = sign({ role: "OWNER", barbershopId: shopId }, auth.secret as Secret, {
      subject: owner.id,
      expiresIn: "1h",
    });
  }, 180_000);

  afterAll(async () => {
    await prisma.barbershop.deleteMany({ where: { id: shopId } });
    if (app) await closeTestApp(app);
    if (harness) await harness.stop();
  });

  it("configura a fiscal em modo simulado e emite uma nota emitida (aviso de homologação)", async () => {
    const settings = await app.inject({
      method: "PUT",
      url: "/api/invoices/fiscal-settings",
      headers: authHeaders(),
      payload: {
        legalName: "Barbearia da QA",
        cnpj: "12345678000190",
        municipalRegistration: "123",
        taxRegime: "MEI",
        serviceCode: "06.01",
        issRate: 2,
        city: "Diadema",
        state: "sp",
      },
    });
    expect(settings.statusCode, `settings body: ${settings.body}`).toBe(200);
    expect((settings.json() as { data: Record<string, unknown> }).data).toMatchObject({
      enabled: true,
      provider: "SIMULATED",
      environment: "HOMOLOGATION",
    });

    const invoice = await issueInvoice("Cliente da QA");
    expect(invoice).toMatchObject({
      status: "ISSUED",
      homologationNotice: true,
      cancelPending: false,
      cancelStage: null,
    });
    expect(invoice.number).toBeTruthy();
    expect(invoice.xmlUrl).toBeTruthy();
  });

  it("cancela: motivo curto recusa (400), motivo válido vira CANCELED com data e não repete", async () => {
    const invoice = await issueInvoice("Cliente a cancelar");

    const short = await app.inject({
      method: "POST",
      url: `/api/invoices/${invoice.id}/cancel`,
      headers: authHeaders(),
      payload: { reason: "curto" },
    });
    expect(short.statusCode).toBe(400);

    const canceled = await app.inject({
      method: "POST",
      url: `/api/invoices/${invoice.id}/cancel`,
      headers: authHeaders(),
      payload: { reason: "Cancelamento de teste integracao QA" },
    });
    expect(canceled.statusCode).toBe(200);
    const data = (canceled.json() as { data: InvoiceDto }).data;
    expect(data).toMatchObject({ status: "CANCELED", cancelPending: false, cancelStage: null });
    expect(data.canceledAt).toBeTruthy();

    // Pedido duplicado (nota já cancelada) → 400, sem mudar nada.
    const again = await app.inject({
      method: "POST",
      url: `/api/invoices/${invoice.id}/cancel`,
      headers: authHeaders(),
      payload: { reason: "Outro motivo com mais de quinze" },
    });
    expect(again.statusCode).toBe(400);

    // O detalhe mantém a data do cancelamento.
    const detail = await app.inject({
      method: "GET",
      url: `/api/invoices/${invoice.id}`,
      headers: authHeaders(),
    });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as { data: InvoiceDto }).data).toMatchObject({
      status: "CANCELED",
      canceledAt: data.canceledAt,
    });
  });

  it("listagem filtra por CANCEL_PENDING (pedido pendente) e por CANCELED", async () => {
    const canceledInvoice = await issueInvoice("Cliente cancelada na lista");
    await app.inject({
      method: "POST",
      url: `/api/invoices/${canceledInvoice.id}/cancel`,
      headers: authHeaders(),
      payload: { reason: "Cancelada para conferir o filtro" },
    });

    // O simulado cancela na hora, então o estado "pendente de decisão" só existe
    // gravado direto (é o estado que a Notaas manteria até o município decidir).
    const pendingInvoice = await issueInvoice("Cliente com cancelamento pendente");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL app.current_barbershop_id = ''`;
      await tx.taxInvoice.update({
        where: { id: pendingInvoice.id },
        data: { cancelRequestedAt: new Date(), cancelReason: "aguardando o municipio na QA" },
      });
    });

    const pendingRes = await app.inject({
      method: "GET",
      url: "/api/invoices?status=CANCEL_PENDING&page=1&pageSize=50",
      headers: authHeaders(),
    });
    expect(pendingRes.statusCode).toBe(200);
    const pendingItems = (pendingRes.json() as { data: { items: InvoiceDto[] } }).data.items;
    expect(pendingItems.map((i) => i.id)).toContain(pendingInvoice.id);
    expect(pendingItems.every((i) => i.cancelPending)).toBe(true);

    const canceledRes = await app.inject({
      method: "GET",
      url: "/api/invoices?status=CANCELED&page=1&pageSize=50",
      headers: authHeaders(),
    });
    expect(canceledRes.statusCode).toBe(200);
    const canceledItems = (canceledRes.json() as { data: { items: InvoiceDto[] } }).data.items;
    expect(canceledItems.map((i) => i.id)).toContain(canceledInvoice.id);
    expect(canceledItems.every((i) => i.status === "CANCELED")).toBe(true);
  });
});
