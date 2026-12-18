import { randomUUID } from "node:crypto";
import { it, expect, vi, afterAll, beforeAll } from "vitest";
import { prisma } from "@/libs/prismaClient";
import { InvoiceUseCases } from "@/modules/invoices/invoiceUseCases";
import {
  startFiscalWorker,
  stopFiscalWorker,
  handleFiscalTask,
} from "@/modules/invoices/fiscalWorker";
import { encrypt } from "@/shared/utils/encryption";
import { startPostgresHarness } from "../helpers/postgres";
import { closeRedisConnections } from "@/shared/infra/queue/redisConnection";
import { accountingZip } from "@/modules/invoices/accounting";
import { health, provision } from "@/modules/invoices/fiscalAdmin";
const shop = randomUUID(),
  project = randomUUID(),
  serviceId = randomUUID(),
  id = randomUUID();
const uc = new InvoiceUseCases();
let harness: Awaited<ReturnType<typeof startPostgresHarness>>;
const cnpj = "12345678000195";
const key = "ntaas_fake_fiscal_test";
const send = vi.fn();
beforeAll(async () => {
  harness = await startPostgresHarness();
  vi.stubEnv("INTEGRATION_ENCRYPTION_KEY", "a".repeat(64));
  vi.stubEnv("NOTAAS_ORG_API_KEY", "ntaas_org_test");
  vi.stubGlobal("fetch", send);
  await prisma.barbershop.create({
    data: {
      id: shop,
      name: "Teste fiscal",
      whatsapp: "11999999999",
      services: {
        create: { id: serviceId, name: "Corte", price: 40, icon: "test", avgTimeMinutes: 30 },
      },
    },
  });
  await prisma.taxInvoiceSettings.create({
    data: {
      barbershopId: shop,
      cnpj,
      projectId: project,
      enabled: true,
      provider: "NOTAAS",
      serviceCode: "0601",
      autoIssue: true,
      autoWhatsapp: true,
      notaasApiKeyEnc: encrypt(key),
      serviceTaxes: [{ serviceId, serviceCode: "060101", municipalServiceCode: "003", issRate: 2 }],
    },
  });
});
afterAll(async () => {
  await stopFiscalWorker();
  await closeRedisConnections();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await prisma.fiscalTask.deleteMany({ where: { barbershopId: shop } });
  await prisma.barbershop.deleteMany({ where: { id: shop } });
  await harness.stop();
});
it("pagamento, deduplicação, ambiente e retry em fila com Notaas simulada", async () => {
  const data = {
    barbershopId: shop,
    serviceId,
    customerName: "Ana",
    whatsapp: "11999999999",
    date: new Date(),
    time: "09:00",
  };
  await prisma.appointment.create({ data: { ...data, id } });
  await prisma.appointment.update({
    where: { id },
    data: { status: "COMPLETED", completedAt: new Date(), paymentMethod: "pix", finalPrice: 40 },
  });
  const paid = "paid-" + id;
  await prisma.taxInvoiceSettings.update({
    where: { barbershopId: shop }, data: { environment: "PRODUCTION" },
  });
  await handleFiscalTask(paid);
  expect(await prisma.taxInvoice.count({ where: { barbershopId: shop } })).toBe(0);
  expect((await prisma.fiscalTask.findUniqueOrThrow({ where: { id: paid } })).attempts).toBe(1);
  await prisma.taxInvoiceSettings.update({
    where: { barbershopId: shop }, data: { environment: "HOMOLOGATION" },
  });
  await prisma.fiscalTask.update({ where: { id: paid }, data: { availableAt: new Date(0) } });
  await Promise.all([handleFiscalTask(paid), handleFiscalTask(paid)]);
  const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { barbershopId: shop } });
  expect(Number(invoice.issValue)).toBe(0.8);
  const body = {
    appointmentId: id,
    customerName: "Ana",
    customerDocument: null,
    customerEmail: null,
    items: [{ description: "Corte", quantity: 1, unitAmountCents: 4000 }],
  };
  await expect(uc.issue(shop, body, "duplicate")).rejects.toMatchObject({ statusCode: 409 });
  await expect(
    uc.issue(shop, { ...body, appointmentId: randomUUID() }, "wrong")
  ).rejects.toMatchObject({ statusCode: 404 });
  const projectData = { id: project, cnpj, active: true, ambiente: 2 };
  const issue = "issue-" + invoice.id + "-1";
  send.mockResolvedValueOnce(Response.json({ ...projectData, ambiente: 1 }));
  await handleFiscalTask(issue);
  expect(send).toHaveBeenCalledTimes(1);
  expect((await prisma.fiscalTask.findUniqueOrThrow({ where: { id: issue } })).attempts).toBe(1);
  send
    .mockResolvedValueOnce(Response.json(projectData))
    .mockRejectedValueOnce(new Error("timeout"));
  await prisma.fiscalTask.update({ where: { id: issue }, data: { availableAt: new Date(0) } });
  await handleFiscalTask(issue);
  const externalId = "inv_" + randomUUID();
  send
    .mockResolvedValueOnce(Response.json(projectData))
    .mockResolvedValueOnce(Response.json({ invoiceId: externalId }, { status: 202 }));
  await prisma.fiscalTask.update({ where: { id: issue }, data: { availableAt: new Date(0) } });
  startFiscalWorker();
  await vi.waitFor(
    async () =>
      expect(
        (await prisma.taxInvoice.findUniqueOrThrow({ where: { id: invoice.id } })).externalId
      ).toBe(externalId),
    { timeout: 10000 }
  );
  await stopFiscalWorker();
  expect(send.mock.calls[2][1].headers["Idempotency-Key"]).toBe(
    send.mock.calls[4][1].headers["Idempotency-Key"]
  );
  expect(JSON.parse(send.mock.calls[4][1].body).servico.codigoTributacaoMunicipal).toBe("003");
  send.mockResolvedValueOnce(Response.json({ status: "validated", ambiente: "homologacao" }));
  await uc.get(shop, invoice.id);
  // Homologação também cria a tarefa de envio, com o estado PENDING registrado na nota.
  expect(
    await prisma.fiscalTask.count({
      where: { barbershopId: shop, kind: "WHATSAPP", sourceId: invoice.id },
    })
  ).toBe(1);
  const autoDelivery = (
    await prisma.taxInvoice.findUniqueOrThrow({ where: { id: invoice.id } })
  ).autoDelivery as Record<string, { status: string }>;
  expect(autoDelivery.WHATSAPP?.status).toBe("PENDING");
  expect((await health()).shops.find((r) => r.barbershopId === shop)?.authorized).toBe(1);
  send.mockResolvedValueOnce(Response.json({}, { status: 202 }));
  await uc.cancel(shop, invoice.id, "Cancelamento de teste local");
  send.mockResolvedValueOnce(Response.json({ status: "cancelled", ambiente: "homologacao" }));
  expect((await uc.get(shop, invoice.id)).status).toBe("CANCELED");
  expect(
    (await prisma.taxInvoice.findUniqueOrThrow({ where: { id: invoice.id } })).operationKey
  ).toBeNull();
  send.mockResolvedValueOnce(
    new Response("<cancel/>", { headers: { "Content-Type": "application/xml" } })
  );
  expect(await uc.getXml(shop, invoice.id, "cancel")).toBe("<cancel/>");
  await prisma.taxInvoiceSettings.update({
    where: { barbershopId: shop },
    data: { environment: "PRODUCTION", autoEmail: true },
  });
  const production = await uc.issue(
    shop,
    { ...body, customerEmail: "ana@example.test" },
    "after-cancel"
  );
  expect((await uc.issue(shop, { ...body, customerEmail: "ana@example.test" }, "after-cancel")).id)
    .toBe(production.id);
  await expect(uc.issue(shop, { ...body, customerEmail: "outro@example.test" }, "after-cancel"))
    .rejects.toMatchObject({ statusCode: 409 });
  await prisma.taxInvoice.update({
    where: { id: production.id },
    data: {
      status: "AUTHORIZED",
      externalId: "inv_" + randomUUID(),
      issuedAt: new Date(),
      xmlContent: "<invoice/>",
    },
  });
  expect(
    await prisma.fiscalTask.count({
      where: {
        barbershopId: shop,
        sourceId: production.id,
        kind: { in: ["WHATSAPP", "EMAIL"] },
      },
    })
  ).toBe(2);
  const report = await uc.list(shop, {
    accounting: "true",
    page: 1,
    pageSize: 10,
    from: "2000-01-01",
    to: "2099-12-31",
  });
  expect(report.items.map((item) => item.id)).toEqual([production.id]);
  const zip = await accountingZip(shop, new Date().toISOString().slice(0, 7), uc);
  let bytes = 0;
  for await (const chunk of zip) bytes += chunk.length;
  expect(bytes).toBeGreaterThan(0);
}, 30000);

it("provisiona em homologação, protege a chave e valida o projeto", async () => {
  const second = randomUUID(),
    projectId = randomUUID();
  await prisma.barbershop.create({
    data: { id: second, name: "Fiscal B", whatsapp: "11988887777" },
  });
  try {
    await prisma.taxInvoiceSettings.create({
      data: {
        barbershopId: second,
        cnpj,
        legalName: "Empresa B",
        serviceCode: "0601",
        enabled: true,
      },
    });
    const response = { id: projectId, cnpj, active: true, ambiente: 2 };
    send
      .mockClear()
      .mockResolvedValueOnce(Response.json({ id: projectId }))
      .mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(Response.json({ key }));
    expect(await provision(second, { municipalityCode: "3550308" })).toEqual({ projectId });
    expect(JSON.parse(send.mock.calls[0][1].body).ambiente).toBe(2);
    const dto = await uc.getSettings(second);
    expect(dto.notaasKeyConfigured).toBe(true);
    expect(JSON.stringify(dto)).not.toContain(key);
    send.mockResolvedValueOnce(Response.json({ ...response, cnpj: "11222333000181" }));
    await expect(uc.testConnection(second)).rejects.toMatchObject({ statusCode: 409 });
    await expect(provision(second, { municipalityCode: "3550308" })).rejects.toMatchObject({
      statusCode: 409,
    });
  } finally {
    await prisma.barbershop.deleteMany({ where: { id: second } });
  }
});
