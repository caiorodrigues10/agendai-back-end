import { describe, expect, it, vi } from "vitest";
import type { BusinessSegment } from "@prisma/client";
import {
  isValidCnpj,
  isValidCpfOrCnpj,
  isValidNationalServiceCode,
} from "@/modules/invoices/invoiceSchema";
import { CANCEL_ANALYSIS_NOTICE, readAutoStatus } from "@/modules/invoices/invoiceUseCases";
import type { DemoShowcaseManifestBusiness } from "./demoShowcaseAssets";
import { DEMO_FISCAL_NAMESPACES, seedDemoShowcaseFiscal } from "./demoShowcaseFiscal";

type Row = Record<string, unknown>;

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const CLIENT_NOTES_ID = "33333333-3333-4333-8333-333333333333";
const CLIENT_FALLBACK_ID = "44444444-4444-4444-8444-444444444444";
/** CPF público de teste (muito usado em documentação) — cadastro do cliente. */
const CLIENT_NOTES_CPF = "52998224725";

const business: DemoShowcaseManifestBusiness = {
  id: "barbearia",
  segmento: "BARBERSHOP" as BusinessSegment,
  pasta: "barbearia",
  logo: "logo.png",
  banner: "banner.png",
  confirmar: true,
  extras: [],
};

const services = [
  { id: "88888888-8888-4888-8888-888888888888", name: "Corte de cabelo", price: 45 },
  { id: "99999999-9999-4999-8999-999999999999", name: "Barba terapia", price: 35 },
  { id: "77777777-7777-4777-8777-777777777777", name: "Platinado", price: 180 },
];

const TODAY = "2026-12-19";
const NOW = new Date("2026-12-19T12:00:00.000Z");

function normalizeWhere(where: Row | undefined): Row {
  if (!where) return {};
  const compositeKey = Object.keys(where).find(
    (key) => key.includes("_") && where[key] && typeof where[key] === "object"
  );
  if (compositeKey) return normalizeWhere(where[compositeKey] as Row);
  return where;
}

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (value instanceof Date && condition instanceof Date) {
    return value.getTime() === condition.getTime();
  }
  if (condition === null || typeof condition !== "object") return value === condition;
  const filters = condition as Row;
  if ("in" in filters) return (filters.in as unknown[]).includes(value);
  if ("not" in filters) {
    return filters.not === null ? value !== null : value !== filters.not;
  }
  if ("gte" in filters) {
    const left = value instanceof Date ? value.getTime() : Number(value);
    const right = filters.gte instanceof Date ? filters.gte.getTime() : Number(filters.gte);
    return left >= right;
  }
  if ("lte" in filters) {
    const left = value instanceof Date ? value.getTime() : Number(value);
    const right = filters.lte instanceof Date ? filters.lte.getTime() : Number(filters.lte);
    return left <= right;
  }
  return false;
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => matchesCondition(row[key], condition));
}

/**
 * Coleção fake com `upsert` REAL (create OU update): o padrão do spec
 * financeiro devolve a linha existente sem aplicar `update`, o que esconderia
 * regressões de idempotência do helper fiscal.
 */
class FakeCollection {
  readonly rows: Row[] = [];

  async findFirst(args: Row = {}): Promise<Row | null> {
    return (
      this.rows.find((row) => matches(row, normalizeWhere(args.where as Row | undefined))) ?? null
    );
  }

  async findUnique(args: Row = {}): Promise<Row | null> {
    return this.findFirst(args);
  }

  async findMany(args: Row = {}): Promise<Row[]> {
    return this.rows.filter((row) => matches(row, normalizeWhere(args.where as Row | undefined)));
  }

  async upsert(args: Row = {}): Promise<Row> {
    const where = normalizeWhere(args.where as Row | undefined);
    const existing = this.rows.find((row) => matches(row, where));
    if (existing) {
      Object.assign(existing, args.update as Row);
      return existing;
    }
    const data = { ...(args.create as Row) };
    if (!data.id) data.id = `fake-${this.rows.length + 1}`;
    this.rows.push(data);
    return data;
  }

  async deleteMany(args: Row = {}): Promise<{ count: number }> {
    const where = normalizeWhere(args.where as Row | undefined);
    const idFilter = (where.id ?? null) as Row | null;
    const ids = idFilter && "in" in idFilter ? (idFilter.in as string[]) : null;
    const before = this.rows.length;
    const kept = ids
      ? this.rows.filter((row) => !(typeof row.id === "string" && ids.includes(row.id)))
      : this.rows.filter((row) => !matches(row, where));
    this.rows.splice(0, this.rows.length, ...kept);
    return { count: before - this.rows.length };
  }
}

function appointmentRow(overrides: Row): Row {
  return {
    barbershopId: SHOP_ID,
    status: "COMPLETED",
    comboId: null,
    clientPackageId: null,
    ...overrides,
  };
}

/** 26 atendimentos concluídos na janela de 60 dias (2 em 2 dias a partir de 25/10). */
function buildAppointments(): Row[] {
  const rows: Row[] = [];
  for (let index = 0; index < 26; index += 1) {
    rows.push(
      appointmentRow({
        id: `appt-${String(index).padStart(4, "0")}`,
        serviceId: services[index % services.length]!.id,
        clientId: index % 2 === 0 ? CLIENT_NOTES_ID : CLIENT_FALLBACK_ID,
        customerName: index % 2 === 0 ? "João Silva" : "Maria Souza",
        finalPrice: [45, 35, 180, 55][index % 4],
        completedAt: new Date(Date.UTC(2026, 9, 25 + index * 2, 13, 0)),
      })
    );
  }
  // Fora do plano: combo, anterior à janela e sem valor/serviço resolvível.
  rows.push(
    appointmentRow({
      id: "appt-combo",
      serviceId: services[0]!.id,
      clientId: CLIENT_NOTES_ID,
      customerName: "João Silva",
      finalPrice: 99,
      comboId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      completedAt: new Date(Date.UTC(2026, 10, 5, 13, 0)),
    }),
    appointmentRow({
      id: "appt-old",
      serviceId: services[0]!.id,
      clientId: CLIENT_NOTES_ID,
      customerName: "João Silva",
      finalPrice: 45,
      completedAt: new Date(Date.UTC(2026, 8, 15, 13, 0)),
    }),
    appointmentRow({
      id: "appt-sem-valor",
      serviceId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      clientId: CLIENT_NOTES_ID,
      customerName: "João Silva",
      finalPrice: null,
      completedAt: new Date(Date.UTC(2026, 10, 20, 13, 0)),
    })
  );
  return rows;
}

function buildFakeTransaction() {
  const collections = {
    taxInvoice: new FakeCollection(),
    taxInvoiceSettings: new FakeCollection(),
    barbershop: new FakeCollection(),
    appointment: new FakeCollection(),
    salonClient: new FakeCollection(),
  };

  collections.barbershop.rows.push({
    id: SHOP_ID,
    name: "Barbearia Central",
    city: "São Paulo",
  });
  collections.salonClient.rows.push({
    id: CLIENT_NOTES_ID,
    barbershopId: SHOP_ID,
    name: "João Silva",
    notes: `CPF: 529.982.247-25\nE-mail: joao.silva@demo.agendaja.local`,
  });
  collections.salonClient.rows.push({
    id: CLIENT_FALLBACK_ID,
    barbershopId: SHOP_ID,
    name: "Maria Souza",
    notes: "E-mail: maria.souza@demo.agendaja.local",
  });
  collections.appointment.rows.push(...buildAppointments());

  const tx = {
    ...collections,
    $executeRaw: vi.fn(async () => 0),
    $queryRaw: vi.fn(async () => []),
  };
  return { tx, collections };
}

function runFiscal(tx: ReturnType<typeof buildFakeTransaction>["tx"]) {
  return seedDemoShowcaseFiscal(tx as never, {
    business,
    shopId: SHOP_ID,
    services,
    today: TODAY,
    now: NOW,
  });
}

function invoiceRows(collections: ReturnType<typeof buildFakeTransaction>["collections"]): Row[] {
  return collections.taxInvoice.rows.filter((row) => row.barbershopId === SHOP_ID);
}

describe("seedDemoShowcaseFiscal", () => {
  it("cria 1 settings e 11–14 notas com maioria AUTORIZADA e mix realista", async () => {
    const { tx, collections } = buildFakeTransaction();

    const summary = await runFiscal(tx);

    expect(collections.taxInvoiceSettings.rows).toHaveLength(1);
    expect(summary.settingsCount).toBe(1);
    expect(invoiceRows(collections)).toHaveLength(summary.invoiceCount);
    expect(summary.invoiceCount).toBeGreaterThanOrEqual(11);
    expect(summary.invoiceCount).toBeLessThanOrEqual(14);

    const byStatus = summary.byStatus;
    expect(byStatus.AUTHORIZED).toBeGreaterThanOrEqual(6);
    expect(byStatus.AUTHORIZED).toBeGreaterThan(summary.invoiceCount / 2);
    expect(byStatus.PENDING).toBeGreaterThanOrEqual(1);
    expect(byStatus.PENDING).toBeLessThanOrEqual(2);
    expect(byStatus.PROCESSING).toBe(1);
    expect(byStatus.REJECTED).toBe(1);
    expect(byStatus.ERROR).toBe(1);
    expect(byStatus.CANCELED).toBe(1);
    // Nada fora do mix conhecido.
    expect(Object.keys(byStatus).sort()).toEqual(
      ["AUTHORIZED", "CANCELED", "ERROR", "PENDING", "PROCESSING", "REJECTED"].sort()
    );
  });

  it("numera as AUTORIZADAS de forma sequencial e sem lacunas", async () => {
    const { tx, collections } = buildFakeTransaction();
    const summary = await runFiscal(tx);
    const rows = invoiceRows(collections);

    const authorized = rows
      .filter((row) => row.status === "AUTHORIZED")
      .sort(
        (left, right) =>
          (left.issuedAt as Date).getTime() - (right.issuedAt as Date).getTime() ||
          String(left.id).localeCompare(String(right.id))
      );
    expect(authorized).toHaveLength(summary.byStatus.AUTHORIZED);
    expect(authorized.map((row) => row.number)).toEqual(
      authorized.map((_, index) => String(index + 1).padStart(6, "0"))
    );

    for (const row of authorized) {
      expect(String(row.protocol)).toMatch(/^SIM-\d+$/);
      expect(String(row.externalId)).toBe(`SIM-${row.id}`);
      expect(row.issuedAt).toBeInstanceOf(Date);
      expect(row.pdfUrl).toBeNull();
      expect(String(row.xmlContent)).toContain(`<Numero>${row.number}</Numero>`);
      expect(String(row.xmlContent)).toContain("ValorIss");
    }

    // Não emitidas: nenhum campo de emissão preenchido.
    for (const row of rows.filter((item) => item.status !== "AUTHORIZED")) {
      expect(row.number).toBeNull();
      expect(row.protocol).toBeNull();
      expect(row.externalId).toBeNull();
      expect(row.issuedAt).toBeNull();
      expect(row.xmlContent).toBeNull();
      expect(row.pdfUrl).toBeNull();
    }

    const settings = collections.taxInvoiceSettings.rows[0]!;
    expect(settings.nextNumber).toBe(authorized.length + 1);
  });

  it("calcula issValue = serviceValue × issRate com o arredondamento de produção", async () => {
    const { tx, collections } = buildFakeTransaction();
    await runFiscal(tx);

    const settings = collections.taxInvoiceSettings.rows[0]!;
    const issRate = Number(settings.issRate);
    expect(issRate).toBeGreaterThanOrEqual(2);
    expect(issRate).toBeLessThanOrEqual(5);
    expect(Number.isInteger(Math.round(issRate * 100))).toBe(true);
    expect(Math.round(issRate * 100) / 100).toBe(issRate);

    for (const row of invoiceRows(collections)) {
      const serviceValue = Number(row.serviceValue);
      const expected = Math.round((Math.round(serviceValue * 100) * issRate) / 100) / 100;
      expect(row.issValue).toBe(expected);
      expect(row.serviceValue).toBeGreaterThan(0);
      expect(String(row.competence)).toMatch(/^\d{4}-\d{2}$/u);
      expect(row.appointmentId).toBeTruthy();
      expect(row.barbershopId).toBe(SHOP_ID);
    }
  });

  it("é idempotente e determinístico: reexecutar não duplica nem altera as linhas", async () => {
    const first = buildFakeTransaction();
    const summaryFirst = await runFiscal(first.tx);
    const snapshot = invoiceRows(first.collections)
      .map((row) => ({ id: row.id, number: row.number, status: row.status }))
      .sort((left, right) => String(left.id).localeCompare(String(right.id)));

    // Reexecução no MESMO banco (mesma janela).
    const summarySecond = await runFiscal(first.tx);
    expect(summarySecond).toEqual(summaryFirst);
    expect(first.collections.taxInvoice.rows).toHaveLength(summaryFirst.invoiceCount);
    expect(first.collections.taxInvoiceSettings.rows).toHaveLength(1);
    expect(
      invoiceRows(first.collections)
        .map((row) => ({ id: row.id, number: row.number, status: row.status }))
        .sort((left, right) => String(left.id).localeCompare(String(right.id)))
    ).toEqual(snapshot);

    // Nova instância (mesma entrada) → mesmas linhas: determinismo puro.
    const second = buildFakeTransaction();
    await runFiscal(second.tx);
    expect(
      invoiceRows(second.collections)
        .map((row) => ({ id: row.id, number: row.number, status: row.status }))
        .sort((left, right) => String(left.id).localeCompare(String(right.id)))
    ).toEqual(snapshot);
    expect(second.collections.taxInvoiceSettings.rows[0]!.id).toBe(
      first.collections.taxInvoiceSettings.rows[0]!.id
    );
  });

  it("remove linhas fixture fora do plano e ignora combos/fora da janela/sem valor", async () => {
    const { tx, collections } = buildFakeTransaction();
    const staleId = `${DEMO_FISCAL_NAMESPACES.invoice}-0000-4000-8000-000000000099`;
    collections.taxInvoice.rows.push({
      id: staleId,
      barbershopId: SHOP_ID,
      status: "PENDING",
    });

    await runFiscal(tx);

    expect(collections.taxInvoice.rows.some((row) => row.id === staleId)).toBe(false);
    const appointmentIds = invoiceRows(collections).map((row) => row.appointmentId);
    expect(new Set(appointmentIds).size).toBe(appointmentIds.length);
    expect(appointmentIds).not.toContain("appt-combo");
    expect(appointmentIds).not.toContain("appt-old");
    expect(appointmentIds).not.toContain("appt-sem-valor");
  });

  it("grava settings coerentes com o negócio e sem certificado/chave reais", async () => {
    const { tx, collections } = buildFakeTransaction();
    await runFiscal(tx);

    const settings = collections.taxInvoiceSettings.rows[0]!;
    expect(settings.barbershopId).toBe(SHOP_ID);
    expect(settings.enabled).toBe(true);
    expect(settings.provider).toBe("SIMULATED");
    expect(settings.environment).toBe("HOMOLOGATION");
    expect(settings.taxRegime).toBe("SIMPLES_NACIONAL");
    expect(settings.legalName).toBe("Barbearia Central Serviços Ltda");
    expect(settings.city).toBe("São Paulo");
    expect(settings.state).toBe("SP");

    // Sem certificado, sem chave da Notaas e sem projeto.
    expect(settings.certificateEnc).toBeNull();
    expect(settings.certificatePasswordEnc).toBeNull();
    expect(settings.certificateFileName).toBeNull();
    expect(settings.certificateUploadedAt).toBeNull();
    expect(settings.certificateExpiresAt).toBeNull();
    expect(settings.notaasApiKeyEnc).toBeNull();
    expect(settings.projectId).toBeNull();

    // CNPJ fictício com DV válido (não é de pessoa real).
    const cnpj = String(settings.cnpj);
    expect(cnpj).toMatch(/^\d{14}$/u);
    expect(isValidCnpj(cnpj)).toBe(true);

    // Flags automáticas variam por negócio (booleanos gravados).
    expect(typeof settings.autoIssue).toBe("boolean");
    expect(typeof settings.autoEmail).toBe("boolean");
    expect(typeof settings.autoWhatsapp).toBe("boolean");

    // Regras de serviço: uma por serviço do tenant, mesmo ISS e códigos válidos.
    const serviceTaxes = settings.serviceTaxes as Array<Row>;
    expect(serviceTaxes).toHaveLength(services.length);
    for (const rule of serviceTaxes) {
      expect(Number(rule.issRate)).toBe(Number(settings.issRate));
      expect(isValidNationalServiceCode(String(rule.serviceCode))).toBe(true);
      expect(String(rule.municipalServiceCode)).toMatch(/^\d{3}$/u);
      expect(services.map((service) => service.id)).toContain(rule.serviceId);
    }
  });

  it("grava tomador fictício válido e e-mail no domínio do fixture", async () => {
    const { tx, collections } = buildFakeTransaction();
    await runFiscal(tx);

    const rows = invoiceRows(collections);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(isValidCpfOrCnpj(String(row.recipientDoc))).toBe(true);
      expect(String(row.recipientEmail)).toMatch(/^[^@\s]+@agendai\.local$/u);
      expect(String(row.recipientDoc)).not.toContain(".");
      expect(String(row.description).length).toBeGreaterThan(0);
      const items = row.items as Array<Row>;
      expect(items).toHaveLength(1);
      expect(Number(items[0]!.unitAmountCents)).toBe(Math.round(Number(row.serviceValue) * 100));
      expect(items[0]!.serviceId).toBeTruthy();
    }

    // O CPF do cadastro (notas do cliente) é reaproveitado normalizado e os
    // demais tomadores caem no gerador local de CPF fictício válido.
    expect(rows.some((row) => row.recipientDoc === CLIENT_NOTES_CPF)).toBe(true);
    expect(rows.filter((row) => row.recipientDoc !== CLIENT_NOTES_CPF).length).toBeGreaterThan(0);
    // O e-mail do cadastro vira parte local no domínio do fixture.
    expect(rows.some((row) => row.recipientEmail === "joao.silva@agendai.local")).toBe(true);
  });

  it("autoDelivery segue exatamente o formato lido pelo módulo de notas", async () => {
    const { tx, collections } = buildFakeTransaction();
    await runFiscal(tx);

    const rows = invoiceRows(collections);
    const emailStates = new Set<string>();
    const whatsappStates = new Set<string>();
    for (const row of rows) {
      const isAuthorized = row.status === "AUTHORIZED";
      // readAutoStatus é o leitor do módulo: fora do padrão vira null.
      const email = readAutoStatus({ autoDelivery: row.autoDelivery }, "EMAIL");
      const whatsapp = readAutoStatus({ autoDelivery: row.autoDelivery }, "WHATSAPP");
      if (!isAuthorized) {
        expect(email).toBeNull();
        expect(whatsapp).toBeNull();
        continue;
      }
      expect(email).not.toBeNull();
      expect(whatsapp).not.toBeNull();
      emailStates.add(email!);
      whatsappStates.add(whatsapp!);
      const payload = row.autoDelivery as Record<string, { status: string; updatedAt: string }>;
      expect(Object.keys(payload).sort()).toEqual(["EMAIL", "WHATSAPP"]);
      for (const channel of ["EMAIL", "WHATSAPP"] as const) {
        expect(["PENDING", "SENT", "FAILED"]).toContain(payload[channel]!.status);
        expect(Number.isNaN(Date.parse(payload[channel]!.updatedAt))).toBe(false);
      }
      expect(Date.parse(payload.EMAIL!.updatedAt)).toBeLessThanOrEqual(NOW.getTime());
    }
    // Estados distribuídos (não tudo SENT nem tudo PENDING).
    expect(emailStates.size).toBeGreaterThanOrEqual(2);
    expect(whatsappStates.size).toBeGreaterThanOrEqual(2);
  });

  it("preenche mensagens de rejeição/erro/cancelamento em português", async () => {
    const { tx, collections } = buildFakeTransaction();
    await runFiscal(tx);
    const rows = invoiceRows(collections);

    const rejected = rows.filter((row) => row.status === "REJECTED");
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0]!.errorMessage)).toContain("tomador");

    const errored = rows.filter((row) => row.status === "ERROR");
    expect(errored).toHaveLength(1);
    expect(String(errored[0]!.errorMessage)).toContain("Timeout");

    const canceled = rows.filter((row) => row.status === "CANCELED");
    expect(canceled).toHaveLength(1);
    expect(canceled[0]!.canceledAt).toBeInstanceOf(Date);
    expect(String(canceled[0]!.cancelReason).length).toBeGreaterThanOrEqual(15);
    expect(canceled[0]!.cancelRequestedAt).toBeNull();
    // O gatilho do banco zera operationKey em CANCELED — o helper já grava null.
    expect(canceled[0]!.operationKey).toBeNull();

    // Pelo menos uma AUTORIZADA com pedido de cancelamento em análise.
    const inAnalysis = rows.filter((row) => row.status === "AUTHORIZED" && row.cancelRequestedAt);
    expect(inAnalysis.length).toBeGreaterThanOrEqual(1);
    expect(inAnalysis[0]!.errorMessage).toBe(CANCEL_ANALYSIS_NOTICE);
    expect(inAnalysis[0]!.cancelReason).toBeTruthy();
    expect(inAnalysis[0]!.issuedAt).toBeInstanceOf(Date);

    // Demais notas sem resíduo de cancelamento.
    for (const row of rows.filter(
      (item) => item.status !== "CANCELED" && !item.cancelRequestedAt
    )) {
      expect(row.canceledAt).toBeNull();
      expect(row.cancelReason).toBeNull();
      expect(row.cancelRequestedAt).toBeNull();
    }
  });

  it("mantém operationKey/idempotencyKey determinísticos e únicos por nota", async () => {
    const { tx, collections } = buildFakeTransaction();
    await runFiscal(tx);

    const rows = invoiceRows(collections);
    const operationKeys = rows
      .filter((row) => row.operationKey)
      .map((row) => String(row.operationKey).toLowerCase());
    expect(new Set(operationKeys).size).toBe(operationKeys.length);
    for (const row of rows.filter((item) => item.operationKey)) {
      expect(String(row.operationKey).toLowerCase()).toContain(SHOP_ID.toLowerCase());
    }

    const idempotencyKeys = rows.map((row) => String(row.idempotencyKey));
    expect(new Set(idempotencyKeys).size).toBe(idempotencyKeys.length);
    for (const key of idempotencyKeys) {
      expect(key).toMatch(/^demo-showcase:d1a0b033-/u);
    }
  });

  it("grava fiscalSnapshot com requestHash e escopo do provedor simulado", async () => {
    const { tx, collections } = buildFakeTransaction();
    await runFiscal(tx);

    const settings = collections.taxInvoiceSettings.rows[0]!;
    for (const row of invoiceRows(collections)) {
      const snapshot = row.fiscalSnapshot as Row;
      expect(snapshot.provider).toBe("SIMULATED");
      expect(snapshot.environment).toBe("HOMOLOGATION");
      expect(snapshot.cnpj).toBe(settings.cnpj);
      expect(String(snapshot.requestHash)).toMatch(/^[0-9a-f]{64}$/u);
      expect(Number(snapshot.issRate)).toBe(Number(settings.issRate));
      expect(snapshot.projectId).toBeNull();
    }
  });
});
