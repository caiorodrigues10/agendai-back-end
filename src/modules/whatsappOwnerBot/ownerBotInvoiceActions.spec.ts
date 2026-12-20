import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/shared/errors/AppError";
import {
  buildBotIssueInput,
  createOwnerBotInvoiceActions,
  blockReason,
  isComboRow,
  type InvoiceableRow,
  type OwnerBotInvoiceDb,
} from "./ownerBotInvoiceActions";

const row = (over: Partial<InvoiceableRow> = {}): InvoiceableRow => ({
  id: "11111111-1111-4111-8111-111111111111",
  status: "COMPLETED",
  customerName: "Maria Silva",
  finalPrice: 79.9,
  completedAt: new Date("2026-10-27T01:30:00Z"), // 26/10 22:30 em São Paulo
  serviceId: "22222222-2222-4222-8222-222222222222",
  serviceName: "Corte",
  comboId: null,
  paymentMethod: "pix",
  clientPackageId: null,
  itemKinds: ["SERVICE"],
  itemNames: ["Corte"],
  timezone: "America/Sao_Paulo",
  ...over,
});

describe("buildBotIssueInput", () => {
  it("consumidor final, um item com o valor cobrado e competência no fuso do salão", () => {
    const input = buildBotIssueInput(row());
    expect(input.customerDocument).toBeNull();
    expect(input.customerEmail).toBeNull();
    expect(input.items).toHaveLength(1);
    expect(input.items[0]).toMatchObject({ quantity: 1, unitAmountCents: 7990 });
    expect(input.competence).toBe("2026-10-26");
    expect(input.appointmentId).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("arredonda centavos sem erro de ponto flutuante", () => {
    expect(buildBotIssueInput(row({ finalPrice: 19.99 })).items[0].unitAmountCents).toBe(1999);
    expect(buildBotIssueInput(row({ finalPrice: 0.29 })).items[0].unitAmountCents).toBe(29);
  });

  it.each([
    ["comboId", { comboId: "c1" }],
    ["item que não é SERVICE", { itemKinds: ["SERVICE", "COMBO"] }],
  ])("combo (%s) é recusado e vai para o painel", (_name, over) => {
    expect(isComboRow(row(over))).toBe(true);
    expect(() => buildBotIssueInput(row(over))).toThrow(AppError);
  });

  it.each([
    ["fiado", { paymentMethod: "fiado" }],
    ["pacote", { clientPackageId: "pkg-1" }],
  ])("%s é recusado e vai para o painel", (_name, over) => {
    expect(blockReason(row(over))).not.toBeNull();
    expect(() => buildBotIssueInput(row(over))).toThrow(AppError);
  });

  it("pix, dinheiro e cartão (e sem forma de pagamento) podem ser emitidos", () => {
    for (const paymentMethod of ["pix", "cash", "credit_card", "debit_card", null]) {
      expect(blockReason(row({ paymentMethod }))).toBeNull();
    }
  });

  it("recusa atendimento não concluído ou sem valor cobrado", () => {
    expect(() => buildBotIssueInput(row({ status: "SCHEDULED" }))).toThrow(AppError);
    expect(() => buildBotIssueInput(row({ finalPrice: 0 }))).toThrow(AppError);
    expect(() => buildBotIssueInput(row({ finalPrice: null }))).toThrow(AppError);
  });
});

describe("createOwnerBotInvoiceActions", () => {
  const db = (over: Partial<OwnerBotInvoiceDb> = {}): OwnerBotInvoiceDb => ({
    completedSince: vi.fn(async () => []),
    appointment: vi.fn(async () => row()),
    invoicedAppointmentIds: vi.fn(async () => new Set<string>()),
    ...over,
  });

  it("issueInvoice chama o use case com a entrada do bot e a chave de idempotência", async () => {
    const issue = vi.fn(async () => ({
      id: "i1",
      status: "ISSUED",
      customerName: "Maria Silva",
      totalCents: 7990,
      createdAt: new Date(),
      cancelPending: false,
    }));
    const actions = createOwnerBotInvoiceActions({ useCases: { issue } as never, db: db() });
    await actions.issueInvoice(
      "11111111-1111-4111-8111-111111111111",
      { userId: "u", role: "OWNER", barbershopId: "shop-1" },
      "ownerbot:invoice-issue:op-1"
    );
    expect(issue).toHaveBeenCalledWith(
      "shop-1",
      expect.objectContaining({ customerDocument: null }),
      "ownerbot:invoice-issue:op-1"
    );
  });

  it("issueInvoice não chama o use case para combo", async () => {
    const issue = vi.fn();
    const actions = createOwnerBotInvoiceActions({
      useCases: { issue } as never,
      db: db({ appointment: vi.fn(async () => row({ comboId: "c1" })) }),
    });
    await expect(
      actions.issueInvoice("a", { userId: "u", role: "OWNER", barbershopId: "shop-1" }, "k")
    ).rejects.toBeInstanceOf(AppError);
    expect(issue).not.toHaveBeenCalled();
  });

  it("listInvoiceable marca bloqueio (combo/fiado/pacote) e atendimentos já notados", async () => {
    const actions = createOwnerBotInvoiceActions({
      useCases: {} as never,
      db: db({
        completedSince: vi.fn(async () => [
          row({ id: "a1" }),
          row({ id: "a2", comboId: "c1" }),
          row({ id: "a3", finalPrice: 0 }),
          row({ id: "a4", paymentMethod: "fiado" }),
          row({ id: "a5", clientPackageId: "pkg-1" }),
        ]),
        invoicedAppointmentIds: vi.fn(async () => new Set(["a1"])),
      }),
    });
    const items = await actions.listInvoiceable("shop-1", 10);
    expect(items.map((i) => [i.id, i.blocked, i.invoiced])).toEqual([
      ["a1", null, true],
      ["a2", "COMBO", false],
      ["a4", "FIADO", false],
      ["a5", "PACKAGE", false],
    ]);
  });

  it("listInvoiceable respeita a janela pedida e limita a 365 dias", async () => {
    const completedSince = vi.fn(async () => []);
    const actions = createOwnerBotInvoiceActions({
      useCases: {} as never,
      db: db({ completedSince }),
    });
    const day = 86_400_000;
    const days = async (windowDays?: number) => {
      completedSince.mockClear();
      const before = Date.now();
      await actions.listInvoiceable("shop-1", 10, windowDays);
      const since = (completedSince.mock.calls[0] as unknown as [string, Date, number])[1];
      return Math.round((before - since.getTime()) / day);
    };
    expect(await days()).toBe(30);
    expect(await days(365)).toBe(365);
    expect(await days(5000)).toBe(365);
    expect(await days(0)).toBe(1);
  });

  it("getFiscalReadiness espelha o use case (ativo, chave, certificado)", async () => {
    const readiness = async (s: Record<string, unknown>) =>
      createOwnerBotInvoiceActions({
        useCases: { getSettings: vi.fn(async () => s) } as never,
        db: db(),
      }).getFiscalReadiness("shop-1");
    const past = new Date(Date.now() - 86_400_000).toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();

    expect(await readiness({ enabled: false, provider: "NOTAAS" })).toEqual({
      ready: false,
      reason: "DISABLED",
    });
    expect(
      await readiness({ enabled: true, provider: "NOTAAS", notaasKeyConfigured: false })
    ).toEqual({ ready: false, reason: "MISSING_KEY" });
    expect(
      await readiness({
        enabled: true,
        provider: "NOTAAS",
        notaasKeyConfigured: true,
        certificateExpiresAt: past,
      })
    ).toEqual({ ready: false, reason: "CERTIFICATE_EXPIRED" });
    expect(
      await readiness({
        enabled: true,
        provider: "NOTAAS",
        notaasKeyConfigured: true,
        certificateExpiresAt: future,
      })
    ).toEqual({ ready: true });
    // Provedor simulado não exige chave nem certificado.
    expect(await readiness({ enabled: true, provider: "SIMULATED" })).toEqual({ ready: true });
  });

  it("a visão da nota não expõe CPF/CNPJ nem e-mail", async () => {
    const list = vi.fn(async () => ({
      items: [
        {
          id: "i1",
          number: "1",
          status: "ISSUED",
          customerName: "Maria",
          customerDocument: "12345678909",
          customerEmail: "maria@x.com",
          customerPhone: null,
          totalCents: 100,
          issuedAt: null,
          createdAt: new Date(),
          rejectionReason: null,
          pendingNotice: null,
          cancelPending: false,
          cancelStage: null,
          appointmentId: null,
          homologationNotice: false,
        },
      ],
      summary: { issuedMonthCents: 0, issuedMonthCount: 0, pendingCount: 0, rejectedCount: 0 },
    }));
    const actions = createOwnerBotInvoiceActions({ useCases: { list } as never, db: db() });
    const { items } = await actions.listInvoices("shop-1", { limit: 5 });
    expect(JSON.stringify(items)).not.toContain("12345678909");
    expect(JSON.stringify(items)).not.toContain("maria@x.com");
    expect(items[0].hasCustomerEmail).toBe(true);
  });
});
